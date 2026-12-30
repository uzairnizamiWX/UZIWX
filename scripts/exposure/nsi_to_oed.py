#!/usr/bin/env python3
"""Public test exposure from the US Army Corps of Engineers National Structure Inventory (NSI), written
as an OED-style location CSV that the Atmorisk lab's exposure overlay reads directly.

NSI gives one point per structure with its Hazus occupancy type, construction type, stories, median year
built and estimated structure and contents values. It has no BI value, so BITIV is left blank. Values are
NSI's modelled estimates, not insured values: good for testing, not for decisions.

  python scripts/exposure/nsi_to_oed.py --fips 48113 --out dallas_nsi.csv            (a county)
  python scripts/exposure/nsi_to_oed.py --fips 12 --damcat COM,IND --limit 50000 ...  (a state, sampled)
"""
import argparse
import csv
import json
import random
import sys
import time
import urllib.request


def http(url, tries=3):
    """Plain standard-library download with retries (no numpy or other installs needed)."""
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Atmorisk-by-UziWX test-exposure builder"})
            with urllib.request.urlopen(req, timeout=300) as r:
                return r.read()
        except Exception:  # noqa: BLE001
            if k == tries - 1:
                raise
            time.sleep(3 * (k + 1))

NSI = "https://nsi.sec.usace.army.mil/nsiapi/structures"
CONSTRUCTION = {"W": "Wood", "M": "Masonry", "C": "Concrete", "S": "Steel", "H": "Manufactured"}
HAZUS = {"RES1": "Single family home", "RES2": "Manufactured home", "RES3": "Multi-family residential", "RES4": "Hotel or temporary lodging",
         "RES5": "Dormitory or institutional", "RES6": "Nursing home", "COM1": "Retail", "COM2": "Wholesale and warehouse", "COM3": "Personal and repair services",
         "COM4": "Professional and technical office", "COM5": "Bank", "COM6": "Hospital", "COM7": "Medical office or clinic", "COM8": "Entertainment and recreation",
         "COM9": "Theater", "COM10": "Parking garage", "IND1": "Heavy industry", "IND2": "Light industry", "IND3": "Food, drugs and chemicals",
         "IND4": "Metals and minerals processing", "IND5": "High technology", "IND6": "Construction", "AGR1": "Agriculture", "REL1": "Church or place of worship",
         "GOV1": "Government services", "GOV2": "Emergency response", "EDU1": "School or library", "EDU2": "College or university"}
HEAD = ["LocNumber", "LocName", "AccNumber", "StreetAddress", "City", "AreaCode", "PostalCode", "CountryCode", "Latitude", "Longitude",
        "ConstructionCode", "OccupancyCode", "OccupancyScheme", "NumberOfStoreys", "YearBuilt", "BuildingTIV", "ContentsTIV", "BITIV"]


def occ_label(occtype):
    base = str(occtype or "").split("-")[0].upper()
    return base, HAZUS.get(base, base or "Unknown")


def num(v, cast=float):
    try:
        x = cast(float(v))
        return x if x > 0 else ""
    except (TypeError, ValueError):
        return ""


def convert(features, fips, damcats=None, limit=None, seed=1):
    rows = []
    for f in features:
        p = f.get("properties") or {}
        cat = str(p.get("st_damcat") or "").upper()
        if damcats and cat not in damcats:
            continue
        g = f.get("geometry") or {}
        lon, lat = (g.get("coordinates") or [p.get("x"), p.get("y")])[:2]
        if lon is None or lat is None:
            continue
        code, label = occ_label(p.get("occtype"))
        fid = p.get("fd_id") or p.get("bid") or len(rows) + 1
        rows.append([fid, f"{label} (NSI {fid})", f"NSI-{fips}", "", "", "", "", "US", f"{float(lat):.6f}", f"{float(lon):.6f}",
                     CONSTRUCTION.get(str(p.get("bldgtype") or "").upper()[:1], "Unknown"), label, f"Hazus {code}" if code else "",
                     num(p.get("num_story"), int), num(p.get("med_yr_blt"), int), num(p.get("val_struct"), int), num(p.get("val_cont"), int), ""])
    if limit and len(rows) > limit:
        random.Random(seed).shuffle(rows)
        rows = rows[:limit]
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fips", required=True, help="2-digit state or 5-digit county FIPS code, e.g. 48 (Texas) or 48113 (Dallas County)")
    ap.add_argument("--damcat", default="", help="keep only these NSI categories: RES, COM, IND, PUB (comma separated); default keeps all")
    ap.add_argument("--limit", type=int, default=0, help="keep a random sample of this many structures (0 = all)")
    ap.add_argument("--out", default="nsi_exposure.csv")
    ap.add_argument("--url", default=NSI, help=argparse.SUPPRESS)
    a = ap.parse_args()
    if not (a.fips.isdigit() and len(a.fips) in (2, 5)):
        sys.exit("--fips must be a 2-digit state or 5-digit county code")
    print(f"fetching NSI structures for FIPS {a.fips}…")
    fc = json.loads(http(f"{a.url}?fips={a.fips}&fmt=fc").decode())
    feats = fc.get("features") or []
    damcats = {x.strip().upper() for x in a.damcat.split(",") if x.strip()} or None
    rows = convert(feats, a.fips, damcats, a.limit or None)
    if a.out.lower().endswith(".parquet"):   # Parquet loads faster in the lab for big states
        import pyarrow as pa
        import pyarrow.parquet as pq
        cols = list(zip(*rows)) if rows else [[] for _ in HEAD]
        pq.write_table(pa.table({h: pa.array([None if v == "" else v for v in c]) for h, c in zip(HEAD, cols)}), a.out, compression="zstd")
    else:
        with open(a.out, "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(HEAD)
            w.writerows(rows)
    tiv = sum((r[15] or 0) + (r[16] or 0) for r in rows)
    print(f"done: {len(feats)} structures from NSI, {len(rows)} written to {a.out}, building plus contents ${tiv:,.0f}")


if __name__ == "__main__":
    main()
