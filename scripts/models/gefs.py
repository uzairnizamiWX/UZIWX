#!/usr/bin/env python3
"""GEFS ensemble chances: for the latest complete 00z or 12z run, the share of the 31 members
(control plus 30 perturbed) that bring a peak gust, or a wettest 24 hours of rain, over set
thresholds within the next 7 days, on the North America model grid. Written as value PNGs plus a
manifest the lab reads to give each location its chances.

  python scripts/models/gefs.py --out local:/tmp/gefs
  python scripts/models/gefs.py --out r2
  python scripts/models/gefs.py --members c00,p01,p02 --hours 0,3,6,...  (quick test)

Source: NOAA NCEP GEFS v12 on NOAA Open Data Dissemination (AWS, noaa-gefs-pds), the 0.25-degree
"pgrb2s" files (gecNN/gepNN.tCCz.pgrb2s.0p25.fFFF). Only the GUST and APCP records are fetched,
with HTTP range requests guided by the .idx files. US public domain.

Products (all on the same grid as the GFS frames):
  pgust40 / pgust58 / pgust74   % of members with a 7-day peak gust of at least 40, 58, 74 mph
  prain2 / prain4 / prain8      % of members with a wettest 24 hours of at least 2, 4, 8 in
  gust_p50 / gust_p90           member median and 90th percentile of the 7-day peak gust (mph)
  rain_p50 / rain_p90           the same for the wettest 24 hours (in)
"""
import argparse
import concurrent.futures as cf
import datetime as dt
import json
import pathlib
import shutil
import sys
import time

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from fields import CYCLES, DOMAIN  # noqa: E402
import encode  # noqa: E402
from gfs import LocalStore, R2Store, accum_record, chain, decode_grib, http, idx_range  # noqa: E402

SOURCE = "https://noaa-gefs-pds.s3.amazonaws.com"
MEMBERS = ["c00"] + [f"p{k:02d}" for k in range(1, 31)]
HOURS = list(range(0, 169, 3))
GUST_T = [40, 58, 74]          # mph
RAIN_T = [2, 4, 8]             # inches in 24 h
KEEP = 2


def file_url(src, cycle, mem, fh):
    return f"{src}/gefs.{cycle:%Y%m%d}/{cycle:%H}/atmos/pgrb2sp25/ge{mem}.t{cycle:%H}z.pgrb2s.0p25.f{fh:03d}"


def latest_cycle(src, last_hour):
    now = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    for back in range(0, 48):
        c = now - dt.timedelta(hours=back)
        if c.hour not in CYCLES:
            continue
        try:
            http(file_url(src, c, MEMBERS[-1], last_hour) + ".idx")   # the last member's last hour: the run is complete
            return c
        except Exception:  # noqa: BLE001
            continue
    raise RuntimeError("no complete GEFS run found in the last 48 hours")


def grid(msg, conv):
    vals, lats, lons = decode_grib(msg)
    sub, slat, _ = encode.subset(vals, lats, lons, DOMAIN)
    return encode.to_mercator_rows(conv(sub), slat, DOMAIN).astype(np.float32)


def one_hour(src, cycle, mem, fh):
    """(fh, gust mph or None, (rain window start, end, inches) or None) for one member and hour."""
    url = file_url(src, cycle, mem, fh)
    idx = http(url + ".idx").decode()
    g = r = None
    if fh > 0:
        try:
            g = grid(http(url, idx_range(idx, "GUST", "surface")), lambda ms: ms * 2.236936)
        except KeyError:
            pass
        try:
            rng, s, e = accum_record(idx, "APCP", "surface", fh)
            r = (s, e, grid(http(url, rng), lambda mm: np.maximum(mm, 0) / 25.4))
        except KeyError:
            pass
    return fh, g, r


def member(src, cycle, mem, hours, threads):
    """One member's 7-day peak gust and wettest 24 hours (running window over the 3-hourly totals)."""
    gmax, buckets = None, {}
    with cf.ThreadPoolExecutor(max_workers=threads) as ex:
        for fh, g, r in ex.map(lambda h: one_hour(src, cycle, mem, h), hours):
            if g is not None:
                gmax = g if gmax is None else np.fmax(gmax, g)
            if r is not None:
                buckets[(r[0], r[1])] = r[2]
    rmax = None
    if buckets:
        shape = next(iter(buckets.values())).shape
        tot, cache = {0: np.zeros(shape, np.float32)}, {}
        for fh in hours:
            if fh == 0:
                continue
            path = chain(list(buckets), fh)
            if path is None:
                continue
            t = np.zeros(shape, np.float32)
            for w in path:
                t += np.nan_to_num(buckets[w])
            tot[fh] = t
        for fh in sorted(tot):
            if fh >= 24 and (fh - 24) in tot:
                d = tot[fh] - tot[fh - 24]
                rmax = d if rmax is None else np.fmax(rmax, d)
        if rmax is None and tot:            # under 24 h of rain data: the total so far
            rmax = tot[max(tot)]
    return gmax, rmax


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/gefs")
    ap.add_argument("--source", default=SOURCE)
    ap.add_argument("--cycle", default="")
    ap.add_argument("--members", default=",".join(MEMBERS))
    ap.add_argument("--hours", default="")
    ap.add_argument("--threads", type=int, default=12)
    a = ap.parse_args()
    mems = [m for m in a.members.split(",") if m]
    hours = [int(h) for h in a.hours.split(",") if h] or HOURS
    cycle = (dt.datetime.strptime(a.cycle, "%Y%m%d%H").replace(tzinfo=dt.timezone.utc) if a.cycle else latest_cycle(a.source, max(hours)))
    run = f"{cycle:%Y%m%d%H}"
    print(f"GEFS run {run}, {len(mems)} members, hours {hours[0]} to {hours[-1]}", flush=True)
    t0 = time.time()
    G, R, failed = [], [], []
    for mem in mems:
        try:
            g, r = member(a.source, cycle, mem, hours, a.threads)
        except Exception as e:  # noqa: BLE001
            failed.append(f"{mem}: {e}"); print(f"  {mem}: failed ({e})", flush=True); continue
        if g is not None:
            G.append(g)
        if r is not None:
            R.append(r)
        print(f"  {mem}: peak gust {np.nanmax(g) if g is not None else float('nan'):.0f} mph, wettest 24 h {np.nanmax(r) if r is not None else float('nan'):.2f} in ({time.time() - t0:.0f} s)", flush=True)
    if len(G) < max(2, int(0.8 * len(mems))):
        sys.exit(f"only {len(G)} of {len(mems)} members came through; not publishing ({'; '.join(failed[:5])})")
    work = pathlib.Path("/tmp/uziwx-gefs") / run
    shutil.rmtree(work, ignore_errors=True); work.mkdir(parents=True)
    Gs = np.stack(G)
    prods = {}
    for t in GUST_T:
        prods[f"pgust{t}"] = (100.0 * np.mean(Gs >= t, axis=0), "%", f"Chance of a peak gust of {t} mph or more")
    prods["gust_p50"] = (np.nanpercentile(Gs, 50, axis=0), "mph", "Peak gust, member median")
    prods["gust_p90"] = (np.nanpercentile(Gs, 90, axis=0), "mph", "Peak gust, 90th percentile of members")
    if len(R) >= max(2, int(0.8 * len(mems))):
        Rs = np.stack(R)
        for t in RAIN_T:
            prods[f"prain{t}"] = (100.0 * np.mean(Rs >= t, axis=0), "%", f"Chance of {t} in or more of rain in 24 hours")
        prods["rain_p50"] = (np.nanpercentile(Rs, 50, axis=0), "in", "Wettest 24 hours, member median")
        prods["rain_p90"] = (np.nanpercentile(Rs, 90, axis=0), "in", "Wettest 24 hours, 90th percentile of members")
    else:
        print("  no rain from enough members: publishing gust chances only", flush=True)
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    prefix, scale, grids = "models/gefs", 0.01, {}
    shape = Gs.shape[1:]
    for k, (v, units, label) in prods.items():
        p = work / f"{k}.png"
        encode.encode_png(v, 0.0, scale, p)
        store.put(f"{prefix}/{run}/{k}.png", p, "image/png", "public, max-age=604800, immutable")
        grids[k] = {"file": f"{run}/{k}.png", "units": units, "label": label, "max": round(float(np.nanmax(v)), 2)}
    man = {"model": "gefs", "name": "GEFS 0.25° ensemble chances, next 7 days", "source": "NOAA NCEP GEFS v12 via NOAA Open Data Dissemination (AWS)",
           "run": run, "run_time": cycle.isoformat().replace("+00:00", "Z"), "generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
           "members": len(G), "members_rain": len(R), "hours": [hours[0], hours[-1]], "gust_thresholds": GUST_T, "rain_thresholds": RAIN_T,
           "domain": DOMAIN, "projection": "mercator-rows", "offset": 0.0, "scale": scale, "nodata": encode.NODATA,
           "width": int(shape[1]), "height": int(shape[0]), "grids": grids, "failed": failed}
    store.put(f"{prefix}/{run}/manifest.json", json.dumps(man, indent=1).encode(), "application/json", "public, max-age=604800, immutable")
    store.put(f"{prefix}/latest.json", json.dumps({"run": run, "manifest": f"{run}/manifest.json", "generated": man["generated"]}).encode(), "application/json", "no-cache")
    for old in store.runs(prefix)[:-KEEP]:
        print(f"  removing old run {old}"); store.delete_run(prefix, old)
    print(f"done: {len(grids)} products from {len(G)} members in {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
