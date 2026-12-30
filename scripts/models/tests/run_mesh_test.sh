#!/usr/bin/env bash
# Synthetic test of mesh.py (no network): fake MRMS MESH files on a coarse grid, read from a local folder.
set -euo pipefail
T=$(mktemp -d)
python3 - "$T/src" <<'PY'
import eccodes, gzip, numpy as np, pathlib, sys
root = pathlib.Path(sys.argv[1])
# a 0.04-degree stand-in for the 0.01-degree MRMS grid, same corners
lat = np.arange(54.98, 20.0, -0.04); lon = np.arange(230.02, 300.0, 0.04)
LO, LA = np.meshgrid(lon, lat)
def grib(v):
    h = eccodes.codes_grib_new_from_samples("GRIB2")
    for k, x in [("gridType", "regular_ll"), ("Ni", lon.size), ("Nj", lat.size), ("latitudeOfFirstGridPointInDegrees", float(lat[0])),
                 ("longitudeOfFirstGridPointInDegrees", float(lon[0])), ("latitudeOfLastGridPointInDegrees", float(lat[-1])),
                 ("longitudeOfLastGridPointInDegrees", float(lon[-1])), ("iDirectionIncrementInDegrees", 0.04), ("jDirectionIncrementInDegrees", 0.04),
                 ("bitsPerValue", 16)]:
        eccodes.codes_set(h, k, x)
    eccodes.codes_set_values(h, v.ravel()); b = eccodes.codes_get_message(h); eccodes.codes_release(h); return b
def put(stamp, mm_in_box):
    v = np.where((LA > 35) & (LA < 36) & (LO > 262) & (LO < 263), mm_in_box, -3.0)   # a hail swath near Oklahoma City, missing elsewhere
    d = root / "CONUS/MESH_Max_1440min_00.50" / stamp[:8]; d.mkdir(parents=True, exist_ok=True)
    (d / f"MRMS_MESH_Max_1440min_00.50_{stamp}.grib2.gz").write_bytes(gzip.compress(grib(v)))
put("20240521-113039", 30.0); put("20240521-120039", 50.8)   # day of May 20 ends 12z May 21: 2 in
put("20240522-120038", 25.4)                                 # May 21: 1 in
put("20240522-153039", 76.2)                                 # latest: 3 in
PY
python3 scripts/models/mesh.py --source "local:$T/src" --out "local:$T/out" --now 2024-05-22T16:00 --days 2024-05-20:2024-05-21
python3 - "$T/out" <<'PY'
import json, sys
sys.path.insert(0, "scripts/models")
import encode, numpy as np
r = sys.argv[1] + "/models/mesh"; idx = json.load(open(r + "/index.json")); lt = json.load(open(r + "/latest.json"))
assert idx["days"] == {"20240520": 2.0, "20240521": 1.0}, idx["days"]
assert lt["valid"] == "2024-05-22T15:30:39Z" and abs(lt["max_in"] - 3.0) < 0.01, lt
v = encode.decode_png(r + "/days/20240520.png", idx["offset"], idx["scale"])
assert v.shape == (idx["height"], idx["width"]) and abs(np.nanmax(v) - 2.0) < 0.01 and (v > 0).mean() < 0.01, (v.shape, np.nanmax(v))
d = idx["domain"]; rr, cc = np.unravel_index(np.nanargmax(v), v.shape)
lon = d["lon_min"] + cc * (d["lon_max"] - d["lon_min"]) / (idx["width"] - 1)
assert -98.1 < lon < -96.9, lon
print("mesh test passed: two days and the latest 24 h, swath where it was put")
PY
