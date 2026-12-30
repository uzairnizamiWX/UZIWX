#!/usr/bin/env python3
"""A synthetic global location file in Parquet (OED-style columns, including LocName), for testing the lab's
Parquet route with 1 to 10 million rows. Every value is invented: cities are real, locations are not.
The lab's "Make the sample" button builds a similar portfolio in the browser without any file.

  pip install pyarrow numpy
  python scripts/exposure/make_sample_parquet.py --rows 1000000 --out sample_1m.parquet
"""
import argparse

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

import base64
import json
import pathlib
import zlib

# Cities with land / built-up grids, shared with the lab's in-browser sample (scripts/exposure/build_metro_masks.py).
METROS_JSON = pathlib.Path(__file__).resolve().parents[2] / "lab" / "data" / "metros.json"
OUTSKIRTS = {"Warehouse": 0.45, "Light manufacturing": 0.45, "Data center": 0.5, "School": 0.15, "Hospital": 0.05}


def load_cities():
    out = []
    for c in json.load(open(METROS_JSON))["cities"]:
        g = c["grid"]
        cells = np.frombuffer(zlib.decompress(base64.b64decode(g["deflate"]), -15), np.uint8)
        out.append({**c, "cells": cells, "urb": np.flatnonzero(cells == 2), "land": np.flatnonzero(cells >= 1)})
    return out


def place(c, n, want_urban, rng):
    """Locations on land near city c: spread around the centre, keeping tries that land on the wanted kind
    of cell (built-up or any land); rows still unplaced after 24 tries get a random cell of that kind."""
    g = c["grid"]; need = np.where(want_urban & (len(c["urb"]) >= 30), 2, 1)
    lat, lon, done = np.zeros(n), np.zeros(n), np.zeros(n, bool)
    sp = 0.08 + 0.22 * rng.random(n)
    for t in range(24):
        idx = np.flatnonzero(~done)
        if not len(idx): break
        s2 = sp[idx] * (1 + t / 8)
        la = c["lat"] + rng.standard_normal(len(idx)) * s2 * 0.8; lo = c["lon"] + rng.standard_normal(len(idx)) * s2
        r = np.floor((g["lat1"] - la) / g["step"]).astype(int); k = np.floor((lo - g["lon0"]) / g["step"]).astype(int)
        inside = (r >= 0) & (r < g["ny"]) & (k >= 0) & (k < g["nx"])
        ok = np.zeros(len(idx), bool)
        ok[inside] = c["cells"][r[inside] * g["nx"] + k[inside]] >= need[idx][inside]
        lat[idx[ok]], lon[idx[ok]], done[idx[ok]] = la[ok], lo[ok], True
    for kind, lst in ((2, c["urb"]), (1, c["land"])):
        idx = np.flatnonzero(~done & (need == kind))
        if not len(idx) or not len(lst): continue
        q = lst[rng.integers(0, len(lst), len(idx))]
        lat[idx] = g["lat1"] - (q // g["nx"] + rng.random(len(idx))) * g["step"]; lon[idx] = g["lon0"] + (q % g["nx"] + rng.random(len(idx))) * g["step"]
        done[idx] = True
    lat[~done], lon[~done] = c["lat"], c["lon"]
    return lat, lon


OCCS = [("Office", 9e6, 0.6, 0.35, 2, 12, 16), ("Retail", 3e6, 0.9, 0.25, 1, 2, 18), ("Warehouse", 7e6, 1.2, 0.15, 1, 1, 14), ("Light manufacturing", 8e6, 1, 0.3, 1, 2, 10),
        ("Restaurant", 1.2e6, 0.5, 0.3, 1, 1, 8), ("Hotel", 15e6, 0.4, 0.4, 3, 20, 6), ("Apartments", 12e6, 0.2, 0.1, 2, 15, 14), ("Hospital", 40e6, 0.8, 0.4, 3, 10, 3),
        ("School", 10e6, 0.3, 0.05, 1, 3, 6), ("Data center", 25e6, 1.2, 0.5, 1, 2, 2)]
CONS = np.array(["Wood frame", "Joisted masonry", "Non-combustible", "Masonry non-combustible", "Modified fire resistive", "Fire resistive"])
COMPANY = np.array(["Northwind", "Bluepeak", "Harborline", "Crescent", "Summit Ridge", "Ironwood", "Silverleaf", "Redstone", "Clearwater", "Granite Bay", "Lumen", "Meridian"])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--rows", type=int, default=1_000_000)
    ap.add_argument("--out", default="atmorisk_sample.parquet")
    ap.add_argument("--seed", type=int, default=20261229)
    a = ap.parse_args()
    n, rng, cities = a.rows, np.random.default_rng(a.seed), load_cities()
    w = np.array([c["w"] for c in cities], float); mi = rng.choice(len(cities), n, p=w / w.sum())
    ow = np.array([o[6] for o in OCCS], float); oi = rng.choice(len(OCCS), n, p=ow / ow.sum())
    M = np.array([(c["lat"], c["lon"], c["f"]) for c in cities]); O = np.array([o[1:6] for o in OCCS])
    occ_name = np.array([o[0] for o in OCCS])[oi]
    want_urban = rng.random(n) >= np.array([OUTSKIRTS.get(o, 0.08) for o in occ_name])
    lat, lon = np.zeros(n), np.zeros(n)
    for k, c in enumerate(cities):
        sel = np.flatnonzero(mi == k)
        if len(sel): lat[sel], lon[sel] = place(c, len(sel), want_urban[sel], rng)
    rounded = (np.abs(lat * 100 - np.round(lat * 100)) < 0.004) & (np.abs(lon * 100 - np.round(lon * 100)) < 0.004)
    lon[rounded] += 0.00037   # never look like rounded coordinates to the lab's data-quality check
    lo, hi = O[oi, 3], O[oi, 4]
    st = (lo + np.floor(rng.random(n) ** 2 * (hi - lo + 1))).astype(np.int16)
    bv = np.round(O[oi, 0] * M[mi, 2] * np.exp(0.75 * rng.standard_normal(n)), -3)
    cv = np.round(bv * O[oi, 1] * (0.6 + 0.8 * rng.random(n)), -3)
    bi = np.round(bv * O[oi, 2] * (0.5 + rng.random(n)), -3)
    yr = np.minimum(2025, np.round(1950 + 75 * rng.random(n) ** 0.8)).astype(np.int16)
    u = rng.random(n)
    cons = np.where(st >= 7, np.where(u < 0.6, 5, 4), np.where(st >= 3, np.array([3, 2, 4, 1])[(u * 4).astype(int)], np.array([0, 1, 2, 3, 0])[(u * 5).astype(int)]))
    city = np.array([c["city"] for c in cities])[mi]; occ = occ_name; co = COMPANY[rng.integers(0, len(COMPANY), n)]
    ids = np.char.add("SAMPLE-", np.char.zfill(np.arange(1, n + 1).astype(str), 8))
    names = np.char.add(np.char.add(np.char.add(co, " "), occ), np.char.add(" ", city))
    t = pa.table({"LocNumber": ids, "LocName": names, "AccNumber": np.char.add(co, " Holdings"), "City": city,
                  "AreaCode": np.array([c["area"] for c in cities])[mi], "CountryCode": np.array([c["cc"] for c in cities])[mi], "Latitude": lat.round(5), "Longitude": lon.round(5),
                  "ConstructionCode": CONS[cons], "OccupancyCode": occ, "NumberOfStoreys": st, "YearBuilt": yr, "BuildingTIV": bv, "ContentsTIV": cv, "BITIV": bi})
    pq.write_table(t, a.out, compression="zstd", row_group_size=250_000, use_dictionary=["AccNumber", "City", "AreaCode", "CountryCode", "ConstructionCode", "OccupancyCode"])
    print(f"done: {n:,} synthetic locations -> {a.out}")


if __name__ == "__main__":
    main()
