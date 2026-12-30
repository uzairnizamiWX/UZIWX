#!/usr/bin/env python3
"""Hail swaths: NOAA MRMS MESH (Maximum Estimated Size of Hail), the 24-hour maximum, for the
contiguous US. Written as value PNGs (inches, on Mercator rows like the model frames) plus an index
the map and the lab read.

  python scripts/models/mesh.py --out r2                       latest 24 h, and any finished day not yet saved
  python scripts/models/mesh.py --out r2 --days 2024-04-01:2024-06-30   backfill whole days (12z to 12z)
  python scripts/models/mesh.py --source local:/tmp/mrms --out local:/tmp/mesh   (tests)

Source: NOAA MRMS on NOAA Open Data Dissemination (AWS bucket noaa-mrms-pds), product
MESH_Max_1440min_00.50 (updated every 30 minutes). A day is the 24 hours ending 12z, the
convention of SPC's storm reports, so a day's swath is the file stamped 12:00 UTC the next morning.
MESH is a radar estimate of the largest hail aloft: it often runs larger than hail at the ground,
especially in tall storms, and smaller in tilted ones. Read it as where hail fell and how large it may
have been, not as a measurement. US public domain.

Written:
  models/mesh/latest.png, latest.json   the rolling last 24 hours
  models/mesh/days/YYYYMMDD.png          each finished day (12z to 12z, labelled by the day it starts)
  models/mesh/index.json                 the saved days with their largest value
"""
import argparse
import datetime as dt
import gzip
import json
import pathlib
import re
import shutil
import sys
import urllib.parse

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import encode  # noqa: E402
from gfs import LocalStore, R2Store, decode_grib, http  # noqa: E402

SOURCE = "https://noaa-mrms-pds.s3.amazonaws.com"
PRODUCT = "CONUS/MESH_Max_1440min_00.50"
DOMAIN = {"lat_min": 20.0, "lat_max": 55.0, "lon_min": -130.0, "lon_max": -60.0}
RES = 0.02            # block maximum of 2 x 2 MRMS cells (0.01 degrees)
OFFSET, SCALE = 0.0, 0.01   # inches
STAMP = re.compile(r"_(\d{8})-(\d{6})\.grib2\.gz$")


def list_keys(src, day):
    """Object keys for one UTC day, oldest first."""
    prefix = f"{PRODUCT}/{day:%Y%m%d}/"
    if src.startswith("local:"):
        root = pathlib.Path(src.split(":", 1)[1])
        return sorted(str(p.relative_to(root)) for p in (root / prefix).glob("*.grib2.gz"))
    keys, token = [], None
    while True:
        q = {"list-type": "2", "prefix": prefix, **({"continuation-token": token} if token else {})}
        x = http(f"{src}/?{urllib.parse.urlencode(q)}").decode()
        keys += re.findall(r"<Key>([^<]+)</Key>", x)
        m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", x)
        if not m:
            break
        token = m.group(1)
    return sorted(k for k in keys if k.endswith(".grib2.gz"))


def key_time(k):
    m = STAMP.search(k)
    return dt.datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S").replace(tzinfo=dt.timezone.utc) if m else None


def fetch(src, key):
    raw = pathlib.Path(src.split(":", 1)[1], key).read_bytes() if src.startswith("local:") else http(f"{src}/{key}")
    return gzip.decompress(raw)


def to_grid(msg):
    """GRIB2 message -> (inches on Mercator rows, max inches). Missing (-1, -3) and no hail become 0."""
    vals, lats, lons = decode_grib(msg)
    vals = np.where(np.isfinite(vals) & (vals > 0), vals, 0.0)
    # block maximum to 0.02 degrees: trim to an even size first
    ny, nx = (vals.shape[0] // 2) * 2, (vals.shape[1] // 2) * 2
    v = vals[:ny, :nx].reshape(ny // 2, 2, nx // 2, 2).max(axis=(1, 3))
    la = lats[:ny].reshape(-1, 2).mean(axis=1); lo = lons[:nx].reshape(-1, 2).mean(axis=1)
    sub, slat, _ = encode.subset(v, la, lo, DOMAIN)
    merc = encode.to_mercator_rows(sub / 25.4, slat, DOMAIN)
    merc = np.where(merc < 0.05, 0.0, merc)          # under about 1/20 inch: none
    return merc, float(merc.max())


def nearest(keys, target, tol_min=20):
    best = None
    for k in keys:
        t = key_time(k)
        if t is None:
            continue
        d = abs((t - target).total_seconds()) / 60
        if d <= tol_min and (best is None or d < best[0]):
            best = (d, k, t)
    return best


def write(store, work, name, merc, meta_key=None, meta=None):
    p = work / name.replace("/", "_")
    encode.encode_png(merc, OFFSET, SCALE, p)
    store.put(f"models/mesh/{name}", p, "image/png", "public, max-age=300" if name == "latest.png" else "public, max-age=2592000, immutable")
    if meta_key:
        store.put(f"models/mesh/{meta_key}", json.dumps(meta).encode(), "application/json", "no-cache")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/mesh")
    ap.add_argument("--source", default=SOURCE)
    ap.add_argument("--days", default="", help="FIRST:LAST (YYYY-MM-DD) to backfill whole days; default: yesterday and the day before, if missing")
    ap.add_argument("--now", default="", help="pretend time (YYYY-MM-DDTHH:MM, UTC) for tests")
    a = ap.parse_args()
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    now = dt.datetime.strptime(a.now, "%Y-%m-%dT%H:%M").replace(tzinfo=dt.timezone.utc) if a.now else dt.datetime.now(dt.timezone.utc)
    work = pathlib.Path("/tmp/uziwx-mesh"); shutil.rmtree(work, ignore_errors=True); work.mkdir(parents=True)
    idx = json.loads(store.get("models/mesh/index.json") or b'{"days": {}}') if hasattr(store, "get") else {"days": {}}
    days = idx.setdefault("days", {})
    shape = None
    # 1. the rolling last 24 hours
    keys = []
    for back in (0, 1):
        try:
            keys += list_keys(a.source, (now - dt.timedelta(days=back)).date())
        except Exception as e:  # noqa: BLE001
            print(f"  listing failed: {e}")
    keys = [k for k in keys if key_time(k) and key_time(k) <= now]
    if keys:
        k = max(keys, key=key_time); t = key_time(k)
        merc, mx = to_grid(fetch(a.source, k)); shape = merc.shape
        write(store, work, "latest.png", merc, "latest.json", {"valid": t.isoformat().replace("+00:00", "Z"), "start": (t - dt.timedelta(hours=24)).isoformat().replace("+00:00", "Z"),
              "max_in": round(mx, 2), "file": "latest.png", **grid_meta(shape)})
        print(f"latest: {k} (max {mx:.2f} in)")
    else:
        print("no MESH files found for the last day")
    # 2. finished days: the 24 h ending 12z the next morning
    if a.days:
        d0, d1 = (dt.date.fromisoformat(x) for x in a.days.split(":"))
        want = [d0 + dt.timedelta(days=i) for i in range((d1 - d0).days + 1)]
    else:
        want = [(now - dt.timedelta(hours=12) - dt.timedelta(days=i)).date() - dt.timedelta(days=1) for i in (0, 1)]
    for day in want:
        ds = f"{day:%Y%m%d}"
        if ds in days and not a.days:
            continue
        end = dt.datetime.combine(day + dt.timedelta(days=1), dt.time(12), dt.timezone.utc)
        if end > now:
            continue
        try:
            hit = nearest(list_keys(a.source, end.date()), end)
        except Exception as e:  # noqa: BLE001
            print(f"  {ds}: listing failed ({e})"); continue
        if not hit:
            print(f"  {ds}: no file near {end:%Y-%m-%d %H:%M}Z"); continue
        merc, mx = to_grid(fetch(a.source, hit[1])); shape = merc.shape
        write(store, work, f"days/{ds}.png", merc)
        days[ds] = round(mx, 2)
        print(f"  {ds}: {hit[1]} (max {mx:.2f} in)")
    if shape is not None or days:
        idx.update({"generated": now.isoformat(timespec="seconds").replace("+00:00", "Z"), "source": "NOAA MRMS MESH_Max_1440min via NOAA Open Data Dissemination (AWS)",
                    "units": "in", "day": "24 h ending 12z the next morning", **(grid_meta(shape) if shape is not None else {k: idx[k] for k in ("domain", "width", "height", "offset", "scale", "nodata", "projection") if k in idx})})
        idx["days"] = dict(sorted(days.items()))
        store.put("models/mesh/index.json", json.dumps(idx, separators=(",", ":")).encode(), "application/json", "no-cache")
    print(f"done: {len(days)} days saved")


def grid_meta(shape):
    return {"domain": DOMAIN, "width": int(shape[1]), "height": int(shape[0]), "offset": OFFSET, "scale": SCALE, "nodata": encode.NODATA, "projection": "mercator-rows"}


if __name__ == "__main__":
    main()
