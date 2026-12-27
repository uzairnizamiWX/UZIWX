#!/usr/bin/env python3
"""GFS pipeline: download selected fields for the latest complete 00z or 12z run, cut out
North America, and write value-encoded PNGs plus a manifest the browser reads.

  python scripts/models/gfs.py --out local:data/models            # write into the site folder
  python scripts/models/gfs.py --out r2                            # upload to Cloudflare R2
  python scripts/models/gfs.py --fields mslp --hours 0,3,6 --out local:/tmp/gfs   # quick test

Only the bytes for each field are downloaded (HTTP range requests guided by NOAA's .idx files),
so a 7-day run of one field is about 57 small requests, not 57 full 500 MB files.

R2 upload needs environment variables R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY
and optionally R2_BUCKET (default uziwx-data). These come from GitHub Secrets; never commit them.
"""
import argparse
import concurrent.futures as cf
import datetime as dt
import json
import os
import pathlib
import shutil
import sys
import time
import urllib.error
import urllib.request

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from fields import ARCHIVE, CYCLES, DOMAIN, FIELDS, HOURS, KEEP_RUNS  # noqa: E402
import encode  # noqa: E402

SOURCE = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"   # NOAA Open Data on AWS (public, no key)
UA = "UziWx model pipeline (github.com/YOUR_USER/uziwx)"


def http(url, rng=None, tries=4):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, **({"Range": f"bytes={rng}"} if rng else {})})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise
            time.sleep(2 * (k + 1))
        except Exception:  # noqa: BLE001  (timeouts, resets)
            time.sleep(2 * (k + 1))
    raise RuntimeError(f"failed after {tries} tries: {url}")


def file_url(src, cycle, fh):
    return f"{src}/gfs.{cycle:%Y%m%d}/{cycle:%H}/atmos/gfs.t{cycle:%H}z.pgrb2.0p25.f{fh:03d}"


def latest_cycle(src, last_hour):
    """Newest 00z/12z run whose final forecast hour has been published."""
    now = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    for back in range(0, 48):
        c = now - dt.timedelta(hours=back)
        if c.hour not in CYCLES:
            continue
        try:
            http(file_url(src, c, last_hour) + ".idx")
            return c
        except Exception:  # noqa: BLE001
            continue
    raise RuntimeError("no complete GFS run found in the last 48 hours")


def idx_range(idx_text, var, level):
    """Byte range of the record matching ':VAR:LEVEL:' in a GRIB2 .idx file."""
    lines = [l for l in idx_text.splitlines() if l.strip()]
    for i, line in enumerate(lines):
        parts = line.split(":")
        if len(parts) >= 5 and parts[3] == var and parts[4] == level:
            start = int(parts[1])
            end = int(lines[i + 1].split(":")[1]) - 1 if i + 1 < len(lines) else ""
            return f"{start}-{end}"
    raise KeyError(f"{var}:{level} not in index")


def decode_grib(msg):
    import eccodes
    h = eccodes.codes_new_from_message(msg)
    try:
        ni, nj = eccodes.codes_get(h, "Ni"), eccodes.codes_get(h, "Nj")
        la1 = eccodes.codes_get(h, "latitudeOfFirstGridPointInDegrees")
        la2 = eccodes.codes_get(h, "latitudeOfLastGridPointInDegrees")
        lo1 = eccodes.codes_get(h, "longitudeOfFirstGridPointInDegrees")
        lo2 = eccodes.codes_get(h, "longitudeOfLastGridPointInDegrees")
        vals = eccodes.codes_get_values(h).reshape(nj, ni)
        missing = eccodes.codes_get(h, "missingValue")
    finally:
        eccodes.codes_release(h)
    vals = np.where(vals == missing, np.nan, vals)
    lats = np.linspace(la1, la2, nj)
    if lo2 < lo1:
        lo2 += 360
    lons = np.linspace(lo1, lo2, ni) % 360
    return vals, lats, lons


def process(src, cycle, fid, fh, workdir):
    f = FIELDS[fid]
    idx = http(file_url(src, cycle, fh) + ".idx").decode()
    msg = http(file_url(src, cycle, fh), idx_range(idx, f["gfs"]["var"], f["gfs"]["level"]))
    vals, lats, lons = decode_grib(msg)
    sub, slat, slon = encode.subset(vals, lats, lons, DOMAIN)
    merc = encode.to_mercator_rows(f["convert"](sub), slat, DOMAIN)
    out = workdir / fid / f"f{fh:03d}.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    bad = encode.encode_png(merc, f["offset"], f["scale"], out)
    return fid, fh, merc.shape, float(np.nanmin(merc)), float(np.nanmax(merc)), bad


class LocalStore:
    def __init__(self, root):
        self.root = pathlib.Path(root)

    def put(self, key, path_or_bytes, ctype, cache):
        dest = self.root / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(path_or_bytes, (bytes, bytearray)):
            dest.write_bytes(path_or_bytes)
        else:
            shutil.copyfile(path_or_bytes, dest)

    def runs(self, prefix):
        d = self.root / prefix
        return sorted(p.name for p in d.iterdir() if p.is_dir() and p.name.isdigit()) if d.exists() else []

    def delete_run(self, prefix, run):
        shutil.rmtree(self.root / prefix / run, ignore_errors=True)


class R2Store:
    def __init__(self):
        import boto3
        self.bucket = os.environ.get("R2_BUCKET", "uziwx-data")
        self.s3 = boto3.client(
            "s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
            aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"], aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
            region_name="auto")

    def put(self, key, path_or_bytes, ctype, cache):
        body = path_or_bytes if isinstance(path_or_bytes, (bytes, bytearray)) else pathlib.Path(path_or_bytes).read_bytes()
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=body, ContentType=ctype, CacheControl=cache)

    def runs(self, prefix):
        r = self.s3.list_objects_v2(Bucket=self.bucket, Prefix=prefix + "/", Delimiter="/")
        return sorted(p["Prefix"].rstrip("/").split("/")[-1] for p in r.get("CommonPrefixes", []) if p["Prefix"].rstrip("/").split("/")[-1].isdigit())

    def delete_run(self, prefix, run):
        keys = []
        for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=f"{prefix}/{run}/"):
            keys += [{"Key": o["Key"]} for o in page.get("Contents", [])]
        for i in range(0, len(keys), 1000):
            self.s3.delete_objects(Bucket=self.bucket, Delete={"Objects": keys[i:i + 1000]})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:data/models", help="local:<dir> or r2")
    ap.add_argument("--fields", default=",".join(FIELDS))
    ap.add_argument("--hours", default="", help="comma list; default 0..168 every 3 h")
    ap.add_argument("--max-hour", type=int, default=None, help="forecast length: hours 0..N every 3 h (ignored if --hours is given)")
    ap.add_argument("--cycle", default="", help="YYYYMMDDHH; default latest complete 00z/12z")
    ap.add_argument("--source", default=SOURCE)
    a = ap.parse_args()

    fields = [x for x in a.fields.split(",") if x]
    hours = [int(x) for x in a.hours.split(",") if x] or (
        list(range(0, a.max_hour + 1, 3)) if a.max_hour is not None else HOURS)
    if len(hours) < 2 or 0 not in hours:
        sys.exit(f"refusing to publish a run with hours {hours}: need hour 0 and at least two frames")
    for fid in fields:
        if fid not in FIELDS:
            sys.exit(f"unknown field {fid}")
    cycle = (dt.datetime.strptime(a.cycle, "%Y%m%d%H").replace(tzinfo=dt.timezone.utc) if a.cycle
             else latest_cycle(a.source, max(hours)))
    run = f"{cycle:%Y%m%d%H}"
    print(f"GFS run {run}, fields {fields}, {len(hours)} hours")

    work = pathlib.Path("/tmp/uziwx-gfs") / run
    shutil.rmtree(work, ignore_errors=True)
    t0 = time.time()
    shapes, stats, failed = {}, {}, []
    with cf.ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(process, a.source, cycle, fid, fh, work): (fid, fh) for fid in fields for fh in hours}
        for fu in cf.as_completed(futs):
            fid, fh = futs[fu]
            try:
                _, _, shape, lo, hi, bad = fu.result()
                shapes[fid] = shape
                s = stats.setdefault(fid, [np.inf, -np.inf])
                s[0], s[1] = min(s[0], lo), max(s[1], hi)
                if bad:
                    print(f"  warning: {fid} f{fh:03d} has {bad} out-of-range or missing cells")
            except Exception as e:  # noqa: BLE001
                failed.append(f"{fid} f{fh:03d}: {e}")
    if failed:
        print("FAILED:\n  " + "\n  ".join(failed[:20]))
        if len(failed) > len(hours) * len(fields) // 10:
            sys.exit("too many failures; not publishing this run")

    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    prefix = "models/gfs"
    ok_hours = {fid: sorted(int(p.stem[1:]) for p in (work / fid).glob("f*.png")) for fid in fields}
    for fid in fields:
        for fh in ok_hours[fid]:
            store.put(f"{prefix}/{run}/{fid}/f{fh:03d}.png", work / fid / f"f{fh:03d}.png", "image/png", "public, max-age=604800, immutable")
        if ARCHIVE and 0 in ok_hours[fid]:  # archive mode (off by default): keep every analysis
            store.put(f"{prefix}/archive/{fid}/{run}.png", work / fid / "f000.png", "image/png", "public, max-age=604800, immutable")

    manifest = {
        "model": "gfs", "name": "GFS 0.25°", "source": "NOAA NCEP GFS via NOAA Open Data Dissemination (AWS)",
        "run": run, "run_time": cycle.isoformat().replace("+00:00", "Z"),
        "generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "domain": DOMAIN, "projection": "mercator-rows", "encoding": "png16-rg",
        "fields": {fid: {
            "name": FIELDS[fid]["name"], "units": FIELDS[fid]["units"], "offset": FIELDS[fid]["offset"],
            "scale": FIELDS[fid]["scale"], "nodata": encode.NODATA, "palette": FIELDS[fid]["palette"],
            "contour": FIELDS[fid].get("contour"), "hours": ok_hours[fid],
            "width": shapes[fid][1], "height": shapes[fid][0],
            "min": round(stats[fid][0], 2), "max": round(stats[fid][1], 2)} for fid in fields if fid in shapes},
    }
    body = json.dumps(manifest, indent=1).encode()
    store.put(f"{prefix}/{run}/manifest.json", body, "application/json", "public, max-age=604800, immutable")
    store.put(f"{prefix}/latest.json", json.dumps({"run": run, "manifest": f"{run}/manifest.json"}).encode(),
              "application/json", "public, max-age=300")

    for old in store.runs(prefix)[:-KEEP_RUNS]:  # rolling forecasts: keep the newest KEEP_RUNS runs
        print(f"  removing old run {old}")
        store.delete_run(prefix, old)
    print(f"done in {time.time() - t0:.0f} s: " + ", ".join(f"{k} {len(v)} frames" for k, v in ok_hours.items()))


if __name__ == "__main__":
    main()
