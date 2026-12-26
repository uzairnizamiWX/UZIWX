#!/usr/bin/env python3
"""Phase 2 starter: FEMA disaster declarations -> small static JSON for the map.

Pattern every insurance overlay should follow:
  1. Pull from the source in a scheduled job (never from the visitor's browser).
  2. Aggregate to the grain the map needs (state x peril x year here).
  3. Write a small, versioned file under data/derived/ with a provenance block.
  4. The site reads only that file.

Run:  python scripts/phase2/fetch_fema_declarations.py --since 2000
"""
import argparse
import collections
import datetime as dt
import json
import pathlib
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
API = "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries"
UA = "UziWx phase2 pipeline (github.com/YOUR_USER/uziwx)"
PAGE = 1000  # OpenFEMA page size limit
WEATHER_PERILS = {"Hurricane", "Severe Storm", "Flood", "Tornado", "Fire", "Winter Storm", "Snowstorm",
                  "Severe Ice Storm", "Coastal Storm", "Tropical Storm", "Typhoon", "Mud/Landslide", "Drought"}


def fetch(since):
    rows, skip = [], 0
    flt = f"declarationDate ge '{since}-01-01T00:00:00.000Z'"
    sel = "disasterNumber,state,incidentType,declarationDate,declarationType,designatedArea,fipsStateCode,fipsCountyCode"
    while True:
        q = urllib.parse.urlencode({"$filter": flt, "$select": sel, "$top": PAGE, "$skip": skip, "$orderby": "declarationDate"})
        req = urllib.request.Request(f"{API}?{q}", headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=120) as r:
            batch = json.load(r).get("DisasterDeclarationsSummaries", [])
        rows += batch
        if len(batch) < PAGE:
            return rows
        skip += PAGE


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", type=int, default=2000)
    a = ap.parse_args()
    rows = fetch(a.since)
    # One declaration has many county rows. Count unique disasters per state/peril/year.
    seen, agg = set(), collections.Counter()
    counties = collections.Counter()
    for r in rows:
        if r.get("incidentType") not in WEATHER_PERILS:
            continue
        yr = r["declarationDate"][:4]
        key = (r["disasterNumber"], r["state"])
        if key not in seen:
            seen.add(key)
            agg[(r["state"], r["incidentType"], yr)] += 1
        if r.get("fipsCountyCode") and r["fipsCountyCode"] != "000":
            counties[(r["fipsStateCode"] + r["fipsCountyCode"], r["incidentType"])] += 1
    out = {
        "provenance": {
            "source": "FEMA OpenFEMA DisasterDeclarationsSummaries v2",
            "url": API,
            "pulled_utc": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "filter": f"declarationDate >= {a.since}-01-01, weather perils only",
            "rows_in": len(rows),
            "note": "Declarations are a political and administrative signal, not a loss measure. Never label them as losses.",
        },
        "by_state": [{"state": s, "peril": p, "year": int(y), "n": n} for (s, p, y), n in sorted(agg.items())],
        "by_county": [{"fips": f, "peril": p, "n": n} for (f, p), n in sorted(counties.items())],
    }
    dest = ROOT / "data" / "derived" / "fema_declarations.json"
    dest.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {dest} ({len(out['by_state'])} state rows, {len(out['by_county'])} county rows)")


if __name__ == "__main__":
    main()
