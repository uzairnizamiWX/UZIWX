#!/usr/bin/env python3
"""ECMWF IFS pipeline: the same fields as gfs.py, from ECMWF's free open data (CC BY 4.0),
cut to North America and written as value-encoded PNGs plus a manifest under models/ecmwf/.

  python scripts/models/ecmwf.py --out local:data/models
  python scripts/models/ecmwf.py --out r2
  python scripts/models/ecmwf.py --fields mslp,apcp --hours 0,3,6 --out local:/tmp/ec   # quick test

Files: [ROOT]/YYYYMMDD/HHz/ifs/0p25/oper/YYYYMMDDHH0000-<step>h-oper-fc.grib2, each with a .index
(one JSON object per record: param, levtype, levelist, _offset, _length). At 0.1 degrees the files
are split into -sfc and -pl. Only the needed records are downloaded (HTTP range requests).

Attribution required by the licence: "Contains modified ECMWF open data (CC BY 4.0)".
"""
import argparse
import concurrent.futures as cf
import datetime as dt
import functools
import json
import pathlib
import shutil
import sys
import time
import urllib.error

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from fields import ARCHIVE, CYCLES, DOMAIN, ECMWF_HOURS, ECMWF_RES, FIELDS, KEEP_RUNS  # noqa: E402
import encode  # noqa: E402
import derived  # noqa: E402
from gfs import LocalStore, R2Store, accumulate, decode_grib, http  # noqa: E402

# Google Cloud mirror of ECMWF open data (no connection cap, kept longer than data.ecmwf.int's ~4 days).
SOURCES = ["https://storage.googleapis.com/ecmwf-open-data", "https://data.ecmwf.int/forecasts"]


MODEL = {"dir": "ifs"}   # "ifs", or "aifs-single" for the AI model (set by --model)


def file_url(src, cycle, fh, res, levtype):
    split = f"-{levtype}" if res == "0p1" else ""
    return (f"{src}/{cycle:%Y%m%d}/{cycle:%H}z/{MODEL['dir']}/{res}/oper/"
            f"{cycle:%Y%m%d%H}0000-{fh}h-oper-fc{split}.grib2")


# AIFS Single (ECMWF's machine-learning model, open data under CC BY 4.0): 6-hourly steps and fewer
# parameters than the IFS (no gusts, no CAPE, no precipitation type). Where its parameter differs, it is here.
AIFS_FIELDS = {"mslp": {"param": "msl", "levtype": "sfc"},
               "z500": {"param": "z", "levtype": "pl", "levelist": "500", "pre": lambda z: z / 9.80665},   # geopotential -> metres
               "t2m": {"param": "2t", "levtype": "sfc"}, "t850": {"param": "t", "levtype": "pl", "levelist": "850"},
               "u10": {"param": "10u", "levtype": "sfc"}, "v10": {"param": "10v", "levtype": "sfc"},
               "apcp": {"param": "tp", "levtype": "sfc", "auto_accum": True}}


def spec(fid):
    return AIFS_FIELDS[fid] if MODEL["dir"] != "ifs" else FIELDS[fid]["ecmwf"]


@functools.lru_cache(maxsize=None)
def get_index(src, run, fh, res, levtype):
    cycle = dt.datetime.strptime(run, "%Y%m%d%H")
    url = file_url(src, cycle, fh, res, levtype)[:-len(".grib2")] + ".index"
    return [json.loads(l) for l in http(url).decode().splitlines() if l.strip()]


def find(index, e, with_step=False):
    for r in index:
        if r.get("param") == e["param"] and r.get("levtype") == e["levtype"] and \
                (e.get("levelist") is None or str(r.get("levelist")) == str(e["levelist"])):
            return (r["_offset"], r["_length"], str(r.get("step", ""))) if with_step else (r["_offset"], r["_length"])
    raise KeyError(f"{e['param']} {e.get('levelist', '')} not in index")


def latest_cycle(src, last_hour, res):
    now = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    for back in range(0, 48):
        c = now - dt.timedelta(hours=back)
        if c.hour not in CYCLES:
            continue
        try:
            http(file_url(src, c, last_hour, res, "sfc")[:-len(".grib2")] + ".index", tries=1)
            return c
        except Exception:  # noqa: BLE001
            continue
    raise RuntimeError("no complete ECMWF run found in the last 48 hours")


def process(src, cycle, fid, fh, workdir, res):
    f, e = FIELDS[fid], spec(fid)
    out = workdir / fid / f"f{fh:03d}.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    run = f"{cycle:%Y%m%d%H}"
    if e.get("derived"):           # precipitation type only; the field is built from apcp afterwards
        if fh == 0:
            return fid, fh, None, None, None, 0
        try:
            off, ln = find(get_index(src, run, fh, res, e["levtype"]), e)
        except KeyError:
            return fid, fh, None, None, None, 0
        vals, lats, lons = decode_grib(http(file_url(src, cycle, fh, res, e["levtype"]), f"{off}-{off + ln - 1}"))
        sub, slat, _ = encode.subset(vals, lats, lons, DOMAIN)
        codes = np.nan_to_num(encode.to_mercator_rows(sub, slat, DOMAIN))
        np.save(workdir / fid / f"cat_{fh:03d}.npy", derived.weight_from_ptype(fid, codes))
        return fid, fh, None, None, None, 0
    if e.get("auto_accum"):        # AIFS precipitation: a running total or a bucket, read from the index's step
        if fh == 0:
            return fid, fh, "zeros", 0.0, 0.0, 0
        off, ln, step = find(get_index(src, run, fh, res, e["levtype"]), e, with_step=True)
        s0 = int(step.split("-")[0]) if "-" in step else 0
        vals, lats, lons = decode_grib(http(file_url(src, cycle, fh, res, e["levtype"]), f"{off}-{off + ln - 1}"))
        if np.nanmax(vals) < 1.0:   # metres (no 6-hour total anywhere on Earth stays under 1 mm)
            vals = vals * 1000.0
        sub, slat, _ = encode.subset(vals, lats, lons, DOMAIN)
        merc = np.maximum(encode.to_mercator_rows(f["convert"](sub), slat, DOMAIN), 0)
        np.save(workdir / fid / f"raw_{s0:03d}_{fh:03d}.npy", merc.astype(np.float32))
        return fid, fh, "bucket", None, None, 0
    if fh in e.get("skip_hours", []):
        return fid, fh, None, None, None, 0
    try:
        off, ln = find(get_index(src, run, fh, res, e["levtype"]), e)
    except KeyError:
        if e.get("from_start") and fh == 0:   # nothing accumulated at hour 0
            return fid, fh, "zeros", 0.0, 0.0, 0
        raise
    vals, lats, lons = decode_grib(http(file_url(src, cycle, fh, res, e["levtype"]), f"{off}-{off + ln - 1}"))
    if e.get("pre"):
        vals = e["pre"](vals)
    sub, slat, _ = encode.subset(vals, lats, lons, DOMAIN)
    merc = encode.to_mercator_rows(f["convert"](sub), slat, DOMAIN)
    if e.get("from_start"):
        merc = np.maximum(merc, 0)
    bad = encode.encode_png(merc, f["offset"], f["scale"], out)
    return fid, fh, merc.shape, float(np.nanmin(merc)), float(np.nanmax(merc)), bad


def derived_shape(work):
    import encode as _e  # noqa: F401
    from PIL import Image
    p = next((work / "apcp").glob("f*.png"))
    w, h = Image.open(p).size
    return (h, w)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:data/models", help="local:<dir> or r2")
    ap.add_argument("--fields", default=",".join(FIELDS))
    ap.add_argument("--hours", default="", help="comma list; default 0..144 by 3 h, then 150..168 by 6 h")
    ap.add_argument("--max-hour", type=int, default=None, help="forecast length in hours (uses ECMWF's step pattern)")
    ap.add_argument("--cycle", default="", help="YYYYMMDDHH; default latest complete 00z/12z")
    ap.add_argument("--source", default="", help="mirror root URL; default Google Cloud, then data.ecmwf.int")
    ap.add_argument("--res", default=ECMWF_RES, choices=["0p25", "0p1"])
    ap.add_argument("--model", default="ifs", choices=["ifs", "aifs"], help="aifs: ECMWF's AI model (AIFS Single), 6-hourly, fewer fields")
    a = ap.parse_args()
    ai = a.model == "aifs"
    if ai:
        MODEL["dir"] = "aifs-single"; a.res = "0p25"
        if a.fields == ",".join(FIELDS):
            a.fields = ",".join(AIFS_FIELDS)

    fields = [x for x in a.fields.split(",") if x]
    hours = [int(x) for x in a.hours.split(",") if x] or [h for h in (list(range(0, 169, 6)) if ai else ECMWF_HOURS) if a.max_hour is None or h <= a.max_hour]
    if len(hours) < 2 or 0 not in hours:
        sys.exit(f"refusing to publish a run with hours {hours}: need hour 0 and at least two frames")
    for fid in fields:
        if fid not in FIELDS or "ecmwf" not in FIELDS[fid] or (ai and fid not in AIFS_FIELDS):
            sys.exit(f"unknown field {fid}" + (" for AIFS" if ai else ""))

    sources = [a.source] if a.source else SOURCES
    cycle = src = None
    for s in sources:
        try:
            cycle = (dt.datetime.strptime(a.cycle, "%Y%m%d%H").replace(tzinfo=dt.timezone.utc) if a.cycle
                     else latest_cycle(s, max(hours), a.res))
            src = s
            break
        except Exception as e:  # noqa: BLE001
            print(f"  source {s}: {e}")
    if cycle is None:
        sys.exit("no ECMWF source reachable")
    run = f"{cycle:%Y%m%d%H}"
    print(f"ECMWF {'AIFS' if ai else 'IFS'} run {run} ({a.res}) from {src}, fields {fields}, {len(hours)} hours")

    work = pathlib.Path("/tmp/uziwx-" + ("aifs" if ai else "ecmwf")) / run
    shutil.rmtree(work, ignore_errors=True)
    t0 = time.time()
    shapes, stats, failed, zeros, buckets = {}, {}, [], [], set()
    with cf.ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(process, src, cycle, fid, fh, work, a.res): (fid, fh) for fid in fields for fh in hours}
        for fu in cf.as_completed(futs):
            fid, fh = futs[fu]
            try:
                _, _, shape, lo, hi, bad = fu.result()
                if shape == "zeros":
                    zeros.append((fid, fh))
                    continue
                if shape == "bucket":
                    buckets.add(fid)
                    continue
                if shape is None:
                    continue
                shapes[fid] = shape
                s = stats.setdefault(fid, [np.inf, -np.inf])
                s[0], s[1] = min(s[0], lo), max(s[1], hi)
                if bad:
                    print(f"  warning: {fid} f{fh:03d} has {bad} out-of-range or missing cells")
            except Exception as e:  # noqa: BLE001
                failed.append(f"{fid} f{fh:03d}: {e}")
    for fid in buckets:     # AIFS precipitation: chain the buckets into running totals (as for GFS)
        raws = sorted((work / fid).glob("raw_*.npy"))
        if raws:
            shapes[fid] = np.load(raws[0]).shape
            lo, hi, miss = accumulate(fid, hours, shapes[fid], work)
            stats[fid] = [lo, hi]
            failed += [f"{fid} f{fh:03d}: no bucket chain" for fh in miss]
            zeros = [z for z in zeros if z[0] != fid]
    for fid in fields:      # snow and freezing rain from the precipitation totals and type codes
        if spec(fid).get("derived"):
            if "apcp" not in shapes and not (work / "apcp" / "f003.png").exists():
                failed.append(f"{fid}: needs apcp in the same run"); continue
            d = work / fid
            wts = {int(p.stem[4:]): np.load(p) for p in d.glob("cat_*.npy")}
            done_h, mx = derived.build(fid, hours, lambda h: work / "apcp" / f"f{h:03d}.png", FIELDS["apcp"], wts, lambda h, d=d: d / f"f{h:03d}.png", FIELDS[fid])
            if done_h:
                shapes[fid] = shapes.get("apcp") or derived_shape(work); stats[fid] = [0.0, mx]
    for fid, fh in zeros:   # hour-0 totals: an empty field on the same grid
        if fid in shapes:
            f = FIELDS[fid]
            encode.encode_png(np.zeros(shapes[fid]), f["offset"], f["scale"], work / fid / f"f{fh:03d}.png")
    if failed:
        print("FAILED:\n  " + "\n  ".join(failed[:20]))
        if len(failed) > len(hours) * len(fields) // 10:
            sys.exit("too many failures; not publishing this run")

    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    prefix = "models/aifs" if ai else "models/ecmwf"
    ok_hours = {fid: sorted(int(p.stem[1:]) for p in (work / fid).glob("f*.png")) for fid in fields}
    for fid in fields:
        for fh in ok_hours[fid]:
            store.put(f"{prefix}/{run}/{fid}/f{fh:03d}.png", work / fid / f"f{fh:03d}.png", "image/png", "public, max-age=604800, immutable")
        if ARCHIVE and 0 in ok_hours[fid]:
            store.put(f"{prefix}/archive/{fid}/{run}.png", work / fid / "f000.png", "image/png", "public, max-age=604800, immutable")

    manifest = {
        "model": "aifs" if ai else "ecmwf", "name": "ECMWF AIFS Single 0.25° (machine learning)" if ai else f"ECMWF IFS {'0.25' if a.res == '0p25' else '0.1'}°",
        "source": f"ECMWF {'AIFS Single' if ai else 'IFS'} open data (CC BY 4.0), modified: cut to North America, units converted, re-gridded to Mercator rows",
        "run": run, "run_time": cycle.isoformat().replace("+00:00", "Z"),
        "generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "domain": DOMAIN, "projection": "mercator-rows", "encoding": "png16-rg",
        "fields": {fid: {
            "name": FIELDS[fid]["name"] + (" (max in previous 3 to 6 h)" if fid == "gust" else ""),
            "units": FIELDS[fid]["units"], "offset": FIELDS[fid]["offset"],
            "scale": FIELDS[fid]["scale"], "nodata": encode.NODATA, "palette": FIELDS[fid]["palette"],
            "contour": FIELDS[fid].get("contour"), "decimals": FIELDS[fid].get("decimals", 1), "hours": ok_hours[fid],
            "width": shapes[fid][1], "height": shapes[fid][0],
            "min": round(stats.get(fid, [0, 0])[0], 2), "max": round(stats.get(fid, [0, 0])[1], 2)} for fid in fields if fid in shapes},
    }
    store.put(f"{prefix}/{run}/manifest.json", json.dumps(manifest, indent=1).encode(), "application/json", "public, max-age=604800, immutable")
    store.put(f"{prefix}/latest.json", json.dumps({"run": run, "manifest": f"{run}/manifest.json", "generated": manifest["generated"]}).encode(),
              "application/json", "no-cache")
    keep = 2 if ai else KEEP_RUNS
    for old in store.runs(prefix)[:-keep]:
        print(f"  removing old run {old}")
        store.delete_run(prefix, old)
    # runs.json lists the kept runs (oldest first) for the browser's trend view
    kept = store.runs(prefix)[-keep:]
    store.put(f"{prefix}/runs.json", json.dumps({"runs": [{"run": r, "manifest": f"{r}/manifest.json"} for r in kept]}).encode(),
              "application/json", "no-cache")
    print(f"done in {time.time() - t0:.0f} s: " + ", ".join(f"{k} {len(v)} frames" for k, v in ok_hours.items()))


if __name__ == "__main__":
    main()
