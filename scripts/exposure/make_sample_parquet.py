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

# city, country, area, lat, lon, weight, value factor (a subset of the lab's list)
METROS = [("New York", "US", "NY", 40.71, -74.0, 19, 1.2), ("Los Angeles", "US", "CA", 34.05, -118.24, 13, 1.15), ("Chicago", "US", "IL", 41.88, -87.63, 9.5, 1),
          ("Houston", "US", "TX", 29.76, -95.37, 7.1, 0.95), ("Miami", "US", "FL", 25.76, -80.19, 6.1, 1.05), ("Dallas", "US", "TX", 32.78, -96.8, 7.6, 0.95),
          ("Toronto", "CA", "ON", 43.65, -79.38, 6.2, 1), ("Mexico City", "MX", "CMX", 19.43, -99.13, 9, 0.45), ("São Paulo", "BR", "SP", -23.55, -46.63, 11, 0.5),
          ("London", "GB", "", 51.51, -0.13, 11, 1.3), ("Paris", "FR", "", 48.86, 2.35, 9.5, 1.2), ("Frankfurt", "DE", "", 50.11, 8.68, 2.5, 1.15), ("Madrid", "ES", "", 40.42, -3.7, 6.5, 0.9),
          ("Milan", "IT", "", 45.46, 9.19, 4.5, 1), ("Istanbul", "TR", "", 41.01, 28.98, 12, 0.5), ("Dubai", "AE", "", 25.2, 55.27, 3.3, 1), ("Lagos", "NG", "", 6.52, 3.38, 8, 0.25),
          ("Johannesburg", "ZA", "", -26.2, 28.05, 5, 0.4), ("Mumbai", "IN", "MH", 19.08, 72.88, 12, 0.3), ("Delhi", "IN", "DL", 28.61, 77.21, 12, 0.3), ("Bangkok", "TH", "", 13.76, 100.5, 8, 0.45),
          ("Jakarta", "ID", "", -6.21, 106.85, 10, 0.4), ("Manila", "PH", "", 14.6, 120.98, 9, 0.4), ("Singapore", "SG", "", 1.35, 103.82, 5, 1.2), ("Shanghai", "CN", "SH", 31.23, 121.47, 16, 0.65),
          ("Shenzhen", "CN", "GD", 22.54, 114.06, 10, 0.7), ("Hong Kong", "HK", "", 22.32, 114.17, 6, 1.3), ("Taipei", "TW", "", 25.03, 121.57, 5, 0.9), ("Seoul", "KR", "", 37.57, 126.98, 12, 0.95),
          ("Tokyo", "JP", "13", 35.68, 139.69, 20, 1.15), ("Osaka", "JP", "27", 34.69, 135.5, 9, 1), ("Sydney", "AU", "NSW", -33.87, 151.21, 5.3, 1.15), ("Auckland", "NZ", "", -36.85, 174.76, 1.7, 1)]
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
    n, rng = a.rows, np.random.default_rng(a.seed)
    w = np.array([m[5] for m in METROS], float); mi = rng.choice(len(METROS), n, p=w / w.sum())
    ow = np.array([o[6] for o in OCCS], float); oi = rng.choice(len(OCCS), n, p=ow / ow.sum())
    M = np.array([(m[3], m[4], m[6]) for m in METROS]); O = np.array([o[1:6] for o in OCCS])
    sp = 0.1 + 0.25 * rng.random(n)
    lat = M[mi, 0] + rng.standard_normal(n) * sp * 0.8
    lon = M[mi, 1] + rng.standard_normal(n) * sp
    lo, hi = O[oi, 3], O[oi, 4]
    st = (lo + np.floor(rng.random(n) ** 2 * (hi - lo + 1))).astype(np.int16)
    bv = np.round(O[oi, 0] * M[mi, 2] * np.exp(0.75 * rng.standard_normal(n)), -3)
    cv = np.round(bv * O[oi, 1] * (0.6 + 0.8 * rng.random(n)), -3)
    bi = np.round(bv * O[oi, 2] * (0.5 + rng.random(n)), -3)
    yr = np.minimum(2025, np.round(1950 + 75 * rng.random(n) ** 0.8)).astype(np.int16)
    u = rng.random(n)
    cons = np.where(st >= 7, np.where(u < 0.6, 5, 4), np.where(st >= 3, np.array([3, 2, 4, 1])[(u * 4).astype(int)], np.array([0, 1, 2, 3, 0])[(u * 5).astype(int)]))
    city = np.array([m[0] for m in METROS])[mi]; occ = np.array([o[0] for o in OCCS])[oi]; co = COMPANY[rng.integers(0, len(COMPANY), n)]
    ids = np.char.add("SAMPLE-", np.char.zfill(np.arange(1, n + 1).astype(str), 8))
    names = np.char.add(np.char.add(np.char.add(co, " "), occ), np.char.add(" ", city))
    t = pa.table({"LocNumber": ids, "LocName": names, "AccNumber": np.char.add(co, " Holdings"), "City": city,
                  "AreaCode": np.array([m[2] for m in METROS])[mi], "CountryCode": np.array([m[1] for m in METROS])[mi], "Latitude": lat.round(5), "Longitude": lon.round(5),
                  "ConstructionCode": CONS[cons], "OccupancyCode": occ, "NumberOfStoreys": st, "YearBuilt": yr, "BuildingTIV": bv, "ContentsTIV": cv, "BITIV": bi})
    pq.write_table(t, a.out, compression="zstd", row_group_size=250_000, use_dictionary=["AccNumber", "City", "AreaCode", "CountryCode", "ConstructionCode", "OccupancyCode"])
    print(f"done: {n:,} synthetic locations -> {a.out}")


if __name__ == "__main__":
    main()
