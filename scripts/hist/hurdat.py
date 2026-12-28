#!/usr/bin/env python3
"""HURDAT2 best tracks (Atlantic 1851 on, Northeast and North Central Pacific 1949 on), each season tagged
with its ENSO phase from CPC's Relative Oceanic Niño Index (RONI, Aug-Oct, from 1950), plus US hurricane
landfall return periods by ENSO phase and coastal region.

  python scripts/hist/hurdat.py --out local:/tmp/hist
Writes models/hist/hurdat/tracks.json and models/hist/hurdat/landfalls.json. Data: NHC (US public domain), CPC RONI.
"""
import argparse
import datetime as dt
import json
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from common import RONI_URL, http, parse_roni, phase_of, store_for, strength_of  # noqa: E402

INDEX = "https://www.nhc.noaa.gov/data/hurdat/"
FILES = {"atl": r"hurdat2-1851-\d{4}-\d{6}\.txt", "pac": r"hurdat2-nepac-1949-\d{4}-\d{6}\.txt"}
# US coastal regions for landfalls (rough boxes along the coast, west to east / south to north)
REGIONS = [("Texas", lambda la, lo: lo < -93.85),
           ("Louisiana to Alabama", lambda la, lo: -93.85 <= lo < -87.6 and la >= 28.8),
           ("Florida", lambda la, lo: (lo >= -87.6 and la < 30.7)),
           ("Georgia to North Carolina", lambda la, lo: lo > -82.0 and 30.7 <= la < 36.6),
           ("Virginia to Maine", lambda la, lo: lo > -82.0 and la >= 36.6)]


def cat_of(kt):
    for lim, c in [(34, 0), (64, 0.5), (83, 1), (96, 2), (113, 3), (137, 4)]:
        if kt < lim:
            return c
    return 5


def parse_hurdat(text, basin):
    """HURDAT2 text -> storms with points [lon, lat, wind_kt, epoch_h] and US hurricane landfall flags."""
    storms, cur = [], None
    for line in text.splitlines():
        p = [x.strip() for x in line.split(",")]
        if len(p) >= 3 and re.fullmatch(r"(AL|EP|CP)\d{6}", p[0]):
            cur = {"id": p[0], "name": p[1].title(), "year": int(p[0][4:8]), "basin": basin, "pts": [], "status": [], "landfalls": []}
            storms.append(cur)
            continue
        if cur is None or len(p) < 8 or not re.fullmatch(r"\d{8}", p[0]):
            continue
        t = dt.datetime.strptime(p[0] + p[1].zfill(4), "%Y%m%d%H%M").replace(tzinfo=dt.timezone.utc)
        la = float(p[4][:-1]) * (1 if p[4][-1] == "N" else -1)
        lo = float(p[5][:-1]) * (-1 if p[5][-1] == "W" else 1)
        w = int(p[6]) if p[6] not in ("", "-999") else None
        mslp = int(p[7]) if p[7] not in ("", "-999") else None
        cur["pts"].append([round(lo, 1), round(la, 1), w, int(t.timestamp() // 3600), mslp])
        cur["status"].append(p[3])
        if p[2] == "L" and p[3] == "HU" and w:
            cur["landfalls"].append((la, lo, w))
    out = []
    for s in storms:
        ws = [x[2] for x in s["pts"] if x[2] is not None]
        ps = [x[4] for x in s["pts"] if x[4] is not None]
        us = []
        for la, lo, w in s["landfalls"]:
            if -98 < lo < -66 and 24 < la < 46:
                reg = next((n for n, f in REGIONS if f(la, lo)), None)
                if reg:
                    us.append({"region": reg, "cat": cat_of(w), "kt": w})
        out.append({"id": s["id"], "name": s["name"], "year": s["year"], "basin": s["basin"], "maxkt": max(ws) if ws else None,
                    "minp": min(ps) if ps else None, "cat": cat_of(max(ws)) if ws else 0,
                    "us_landfalls": us, "pts": [x[:4] for x in s["pts"]]})
    return out


def landfall_table(storms, phases, first, last):
    """Return periods (years) of at least one US hurricane / major hurricane landfall per region, by ENSO phase."""
    years = {ph: [y for y in range(first, last + 1) if phases.get(y) == ph] for ph in ("nino", "neutral", "nina")}
    years["all"] = [y for y in range(first, last + 1) if phases.get(y)]
    out = {}
    for reg in [n for n, _ in REGIONS] + ["US coast"]:
        row = {}
        for ph, ys in years.items():
            hit = {y: [0, 0] for y in ys}
            for s in storms:
                if s["year"] in hit:
                    lf = [l for l in s["us_landfalls"] if reg == "US coast" or l["region"] == reg]
                    if lf:
                        hit[s["year"]][0] = 1
                        if max(l["cat"] for l in lf) >= 3:
                            hit[s["year"]][1] = 1
            n = len(ys) or 1
            hy, my = sum(v[0] for v in hit.values()), sum(v[1] for v in hit.values())
            row[ph] = {"years": len(ys), "hurricane_years": hy, "major_years": my,
                       "rp_hurricane": round(n / hy, 1) if hy else None, "rp_major": round(n / my, 1) if my else None}
        out[reg] = row
    return {"first": first, "last": last, "basis": "Aug-Oct RONI >= +0.5 El Nino, <= -0.5 La Nina", "regions": out}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/hist")
    ap.add_argument("--index", default=INDEX)
    ap.add_argument("--roni", default=RONI_URL)
    a = ap.parse_args()
    store = store_for(a.out)
    roni = parse_roni(http(a.roni).decode(errors="replace"))
    phases = {y: phase_of(v.get("ASO")) for y, v in roni.items() if "ASO" in v}
    page = http(a.index).decode(errors="replace")
    storms = []
    for basin, pat in FILES.items():
        names = sorted(set(re.findall(pat, page)))
        if not names:
            print(f"  no {basin} file found on the index page")
            continue
        url = a.index.rstrip("/") + "/" + names[-1] if not a.index.endswith(".html") else a.index.rsplit("/", 1)[0] + "/" + names[-1]
        got = parse_hurdat(http(url).decode(errors="replace"), basin)
        print(f"  {basin}: {names[-1]}, {len(got)} storms, {got[0]['year']} to {got[-1]['year']}")
        storms += got
    for s in storms:
        v = roni.get(s["year"], {}).get("ASO")
        s["roni"] = v
        s["phase"] = phase_of(v)
        s["strength"] = strength_of(v) if s["phase"] in ("nino", "nina") else ""
    last = max(s["year"] for s in storms if s["basin"] == "atl")
    lf = landfall_table([s for s in storms if s["basin"] == "atl"], phases, 1950, last)
    gen = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    store.put("models/hist/hurdat/tracks.json", json.dumps({"generated": gen, "storms": storms}, separators=(",", ":")).encode(), "application/json", "public, max-age=86400")
    store.put("models/hist/hurdat/landfalls.json", json.dumps(lf | {"generated": gen}).encode(), "application/json", "public, max-age=86400")
    us = lf["regions"]["US coast"]
    print(f"done: {len(storms)} storms; US hurricane landfall every {us['all']['rp_hurricane']} yr overall, "
          f"El Nino {us['nino']['rp_hurricane']}, neutral {us['neutral']['rp_hurricane']}, La Nina {us['nina']['rp_hurricane']}")


if __name__ == "__main__":
    main()
