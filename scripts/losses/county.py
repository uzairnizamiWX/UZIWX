#!/usr/bin/env python3
"""County loss data for the Losses tab, the point report and per-event flood insurance totals.

Writes (to R2, or a local folder for testing):
  models/losses/se/{ST}.json      NWS Storm Events property and crop damage by county (C) and forecast zone (Z),
                                  by year and peril group, 1996 on (NOAA NCEI, public domain)
  models/losses/nfip/{ST}.json    NFIP flood claims paid by county and year (OpenFEMA, public domain)
  models/losses/nfip-events.json  NFIP claims paid by named flood event and year, with dates and top states
  models/losses/decl/{ST}.json    FEMA disaster declarations by county (and statewide, key 000) since 1953
  models/losses/nfip-pif.json     NFIP residential contracts in force and take-up rate by county (exposure proxy)
  models/losses/meta.json         what was built and when

  python scripts/losses/county.py --out r2
  python scripts/losses/county.py --out local:/tmp/losses --se-index URL --fema-base URL --from 2020   (tests)

Storm Events damage is the NWS estimate entered for each event, a different and usually lower measure than the
billion-dollar totals. NFIP figures are paid building, contents and ICC amounts; they cover only NFIP policies.
"""
import argparse
import csv
import datetime as dt
import gzip
import io
import json
import pathlib
import re
import sys
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "hist"))
from common import http, store_for  # noqa: E402

SE_INDEX = "https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/"
FEMA = "https://www.fema.gov/api/open"
FIPS = {"01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI",
        "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
        "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH",
        "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
        "54": "WV", "55": "WI", "56": "WY", "60": "AS", "66": "GU", "69": "MP", "72": "PR", "78": "VI"}
GROUP = [("Tropical Cyclone", r"hurricane|typhoon|tropical|storm surge|storm tide"), ("Flooding", r"flood|heavy rain|seiche|debris flow"),
         ("Winter Storm", r"winter|ice storm|blizzard|snow|sleet|freezing fog|avalanche|lake-effect"), ("Wildfire", r"wildfire"),
         ("Drought", r"drought|heat"), ("Freeze", r"frost|freeze|cold|wind chill"), ("Severe Storm", r"tornado|thunderstorm|hail|lightning|funnel|dust devil|waterspout"),
         ("Windstorm", r"high wind|strong wind|marine|dust storm|rip current|high surf|sneaker")]
GKEY = [g for g, _ in GROUP] + ["Other"]


def group_of(t):
    t = t.lower()
    return next((g for g, rx in GROUP if re.search(rx, t)), "Other")


def money(s):
    """'10.00K' -> 10000; '1.5M' -> 1.5e6; '' -> 0."""
    s = (s or "").strip().upper()
    if not s:
        return 0.0
    m = re.fullmatch(r"([\d.]+)\s*([KMBT]?)", s)
    if not m:
        return 0.0
    try:
        v = float(m.group(1) or 0)
    except ValueError:
        return 0.0
    return v * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9, "T": 1e12}[m.group(2)]


def storm_events(index, y0, y1):
    """{ST: {"C" or "Z": {code: {year: {group: [prop, crop, n, deaths]}}}}} from the yearly details files."""
    page = http(index).decode("utf-8", "replace")
    base = index.rsplit("/", 1)[0] + "/"
    files = {}
    for name in set(re.findall(r"StormEvents_details-ftp_v1\.0_d(\d{4})_c(\d{8})\.csv\.gz", page)):
        y, c = int(name[0]), name[1]
        if y0 <= y <= y1 and (y not in files or c > files[y]):
            files[y] = c
    out, n = {}, 0
    for y in sorted(files):
        raw = gzip.decompress(http(f"{base}StormEvents_details-ftp_v1.0_d{y}_c{files[y]}.csv.gz")).decode("latin-1")
        for r in csv.DictReader(io.StringIO(raw)):
            st = FIPS.get(str(r.get("STATE_FIPS", "")).zfill(2))
            if not st:
                continue
            p, c = money(r.get("DAMAGE_PROPERTY")), money(r.get("DAMAGE_CROPS"))
            d = int(r.get("DEATHS_DIRECT") or 0) + int(r.get("DEATHS_INDIRECT") or 0)
            if not (p or c or d):
                continue
            kind = "Z" if (r.get("CZ_TYPE") or "C").strip().upper() in ("Z", "M") else "C"
            code = str(r.get("CZ_FIPS", "")).zfill(3)
            cell = out.setdefault(st, {}).setdefault(kind, {}).setdefault(code, {}).setdefault(y, {}).setdefault(group_of(r.get("EVENT_TYPE", "")), [0.0, 0.0, 0, 0])
            cell[0] += p; cell[1] += c; cell[2] += 1; cell[3] += d
            n += 1
        print(f"storm events {y}: {n:,} damaging events so far", flush=True)
    return out, sorted(files)


def fema_entity(base):
    """Newest NFIP claims entity: name, version and URL, from the OpenFEMA dataset catalogue."""
    q = urllib.parse.quote("contains(name,'NfipClaims')")
    try:
        cat = json.loads(http(f"{base}/v1/DataSets?$filter={q}&$top=50"))
        rows = [r for r in cat.get("DataSets", []) if r.get("webService")]
    except Exception as e:  # noqa: BLE001  (catalogue down: fall back to the known names)
        print("OpenFEMA catalogue not readable:", e, flush=True)
        rows = [{"name": "NfipClaims", "version": 3, "webService": "/v3/NfipClaims"}, {"name": "FimaNfipClaims", "version": 2, "webService": "/v2/FimaNfipClaims", "deprecated": True}]
    rows.sort(key=lambda r: (not r.get("deprecated"), int(r.get("version") or 0)), reverse=True)
    if not rows:
        raise RuntimeError("no NFIP claims dataset found in OpenFEMA")
    r = rows[0]
    url = r["webService"] if r["webService"].startswith("http") else base.rstrip("/") + "/" + r["webService"].lstrip("/")
    return r["name"], r.get("version"), url


def first(r, *keys):
    for k in keys:
        v = r.get(k)
        if v not in (None, ""):
            return v
    return None


def nfip(base, y0):
    name, ver, url = fema_entity(base)
    print(f"NFIP claims: {name} v{ver} {url}", flush=True)
    by_cty, by_ev, skip, n = {}, {}, 0, 0
    filt = urllib.parse.quote(f"yearOfLoss ge {y0}")
    while True:
        page = json.loads(http(f"{url}?$filter={filt}&$top=10000&$skip={skip}&$orderby=id&$metadata=off"))
        rows = page.get(name) or next((v for v in page.values() if isinstance(v, list)), [])
        if not rows:
            break
        for r in rows:
            paid = sum(float(first(r, a, b) or 0) for a, b in (("netBuildingPaymentAmount", "amountPaidOnBuildingClaim"),
                                                                 ("netContentsPaymentAmount", "amountPaidOnContentsClaim"),
                                                                 ("netIccPaymentAmount", "amountPaidOnIncreasedCostOfComplianceClaim")))
            y = first(r, "yearOfLoss")
            st, cty, day = r.get("state"), str(r.get("countyCode") or ""), str(r.get("dateOfLoss") or "")[:10]
            if not y or not st:
                continue
            y = int(y)
            c = by_cty.setdefault(st, {}).setdefault(cty[-3:] if len(cty) >= 3 else "", {}).setdefault(y, [0, 0.0])
            c[0] += 1; c[1] += paid
            ev = (r.get("floodEvent") or "").strip()
            if ev:
                e = by_ev.setdefault((ev, y), {"claims": 0, "paid": 0.0, "first": day, "last": day, "states": {}})
                e["claims"] += 1; e["paid"] += paid
                e["first"] = min(e["first"], day) if day else e["first"]; e["last"] = max(e["last"], day)
                e["states"][st] = e["states"].get(st, 0.0) + paid
        n += len(rows); skip += len(rows)
        if skip % 200000 < 10000:
            print(f"NFIP: {n:,} claims read", flush=True)
        if len(rows) < 10000:
            break
    events = []
    for (ev, y), e in by_ev.items():
        if e["paid"] < 1e6:
            continue
        top = sorted(e["states"].items(), key=lambda kv: -kv[1])[:5]
        events.append({"event": ev, "year": y, "first": e["first"], "last": e["last"], "claims": e["claims"], "paid": round(e["paid"]),
                       "states": [[s, round(v)] for s, v in top]})
    events.sort(key=lambda e: -e["paid"])
    return by_cty, events, {"entity": name, "version": ver, "claims": n}


def fema_pages(url, name, select, top=10000):
    skip = 0
    while True:
        page = json.loads(http(f"{url}?$select={select}&$top={top}&$skip={skip}&$metadata=off"))
        rows = page.get(name) or next((v for v in page.values() if isinstance(v, list)), [])
        yield from rows
        skip += len(rows)
        if len(rows) < top:
            break


def declarations(base):
    """FEMA declarations (major disaster DR, emergency EM, fire management FM) per county, one row per
    declaration: [date, incident type, title, disaster number, kind]."""
    out, n = {}, 0
    sel = "fipsStateCode,fipsCountyCode,declarationDate,incidentType,declarationTitle,disasterNumber,declarationType"
    for r in fema_pages(f"{base}/v2/DisasterDeclarationsSummaries", "DisasterDeclarationsSummaries", sel):
        st = FIPS.get(str(r.get("fipsStateCode") or "").zfill(2))
        if not st:
            continue
        cty = str(r.get("fipsCountyCode") or "000").zfill(3)[-3:]
        row = [str(r.get("declarationDate") or "")[:10], r.get("incidentType") or "", str(r.get("declarationTitle") or "")[:80].title(),
               r.get("disasterNumber"), r.get("declarationType") or ""]
        lst = out.setdefault(st, {}).setdefault(cty, [])
        if row not in lst:
            lst.append(row); n += 1
    for st in out.values():
        for lst in st.values():
            lst.sort(reverse=True)
    return out, n


def penetration(base):
    """NFIP residential contracts in force and take-up (share of residential structures insured) by county."""
    out, asof = {}, None
    sel = "fipsCode,resContractsInForce,resPenetrationRate,totalResStructures,asOfDate"
    for r in fema_pages(f"{base}/v1/NfipResidentialPenetrationRates", "NfipResidentialPenetrationRates", sel):
        f = str(r.get("fipsCode") or "")
        if len(f) != 5:
            continue
        st = FIPS.get(f[:2])
        if not st:
            continue
        out.setdefault(st, {})[f[2:]] = [int(r.get("resContractsInForce") or 0), round(float(r.get("resPenetrationRate") or 0), 4), int(r.get("totalResStructures") or 0)]
        asof = asof or str(r.get("asOfDate") or "")[:10]
    return out, asof


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True)
    ap.add_argument("--se-index", default=SE_INDEX)
    ap.add_argument("--fema-base", default=FEMA)
    ap.add_argument("--from", dest="y0", type=int, default=1996, help="first year (Storm Events records every event type from 1996)")
    ap.add_argument("--nfip-from", type=int, default=1978)
    ap.add_argument("--skip-nfip", action="store_true")
    ap.add_argument("--skip-fema", action="store_true", help="skip declarations and NFIP take-up")
    a = ap.parse_args()
    store = store_for(a.out)
    y1 = dt.date.today().year
    meta = {"generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), "groups": GKEY}
    se, years = storm_events(a.se_index, a.y0, y1)
    for st, d in se.items():
        packed = {k: {code: [[y, GKEY.index(g), round(v[0]), round(v[1]), v[2], v[3]] for y, gs in sorted(ys.items()) for g, v in gs.items()]
                      for code, ys in codes.items()} for k, codes in d.items()}
        store.put(f"models/losses/se/{st}.json", json.dumps({"state": st, "years": [years[0], years[-1]], "rows": "year, group, property, crops, events, deaths",
                                                             **packed}, separators=(",", ":")).encode(), "application/json", "public, max-age=86400")
    meta["storm_events"] = {"years": [years[0], years[-1]] if years else None, "states": len(se)}
    if not a.skip_nfip:
        cty, events, info = nfip(a.fema_base, a.nfip_from)
        for st, d in cty.items():
            store.put(f"models/losses/nfip/{st}.json", json.dumps({"state": st, "rows": "year, claims, paid", **{c: [[y, v[0], round(v[1])] for y, v in sorted(ys.items())] for c, ys in d.items()}},
                                                                   separators=(",", ":")).encode(), "application/json", "public, max-age=86400")
        store.put("models/losses/nfip-events.json", json.dumps({"generated": meta["generated"], "events": events}, separators=(",", ":")).encode(),
                  "application/json", "public, max-age=86400")
        meta["nfip"] = {**info, "states": len(cty), "events": len(events)}
    if not a.skip_fema:
        try:
            dec, nd = declarations(a.fema_base)
            for st, d in dec.items():
                store.put(f"models/losses/decl/{st}.json", json.dumps({"state": st, "rows": "date, incident type, title, disaster number, kind (DR major disaster, EM emergency, FM fire management)", **d},
                                                                       separators=(",", ":")).encode(), "application/json", "public, max-age=86400")
            meta["declarations"] = {"records": nd, "states": len(dec)}
        except Exception as e:  # noqa: BLE001
            print("declarations failed:", e); meta["declarations"] = {"error": str(e)[:200]}
        try:
            pif, asof = penetration(a.fema_base)
            store.put("models/losses/nfip-pif.json", json.dumps({"as_of": asof, "rows": "residential contracts in force, take-up rate, residential structures", **pif},
                                                              separators=(",", ":")).encode(), "application/json", "public, max-age=86400")
            meta["nfip_pif"] = {"as_of": asof, "states": len(pif)}
        except Exception as e:  # noqa: BLE001
            print("NFIP take-up failed:", e); meta["nfip_pif"] = {"error": str(e)[:200]}
    store.put("models/losses/meta.json", json.dumps(meta).encode(), "application/json", "no-cache")
    print("done:", json.dumps(meta))


if __name__ == "__main__":
    main()
