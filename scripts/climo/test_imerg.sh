#!/usr/bin/env bash
# Synthetic test for imerg.py: fake IMERG NetCDF files (0.1 degrees, (time, lon, lat) like IMERG)
# zipped and served locally (no network). Checks unit conversion, regridding and month detection.
set -euo pipefail
T=$(mktemp -d)
python3 - "$T/src" <<'PY'
import sys, zipfile, pathlib, numpy as np, netCDF4
root = pathlib.Path(sys.argv[1]); root.mkdir(parents=True)
lat = np.arange(-89.95, 90, 0.1); lon = np.arange(-179.95, 180, 0.1)
def nc(path, steps, units, value):
    with netCDF4.Dataset(path, "w") as d:
        d.createDimension("time", steps); d.createDimension("lon", lon.size); d.createDimension("lat", lat.size)
        d.createVariable("lat", "f4", ("lat",))[:] = lat
        d.createVariable("lon", "f4", ("lon",))[:] = lon
        v = d.createVariable("precipitation", "f4", ("time", "lon", "lat"), fill_value=-9999.9)
        a = np.full((steps, lon.size, lat.size), value, dtype=np.float32)
        a[:, lon < -120, :] *= 2                      # wetter west of 120W
        v[:] = a; v.units = units
w = root / "w"; w.mkdir()
nc(w / "IMERG-Final.CLIM.V07B.nc4", 1, "mm / yr", 876.6)  # real file says "mm / yr"; 876.6 mm = 34.51 in
with zipfile.ZipFile(root / "annual.zip", "w") as z: z.write(w / "IMERG-Final.CLIM.V07B.nc4", "IMERG-Final.CLIM.V07B.nc4")
with zipfile.ZipFile(root / "monthly.zip", "w") as z:
    for m in range(1, 13):
        p = w / f"IMERG-Final.CLIM.2001-2022.{m:02d}.V07B.nc4"   # NASA's real naming
        nc(p, 1, "mm/day" if m == 7 else "mm/hr", 3.0 if m == 7 else 0.1)
        z.write(p, f"IMERG Monthly Climatology NetCDF/{p.name}")
PY
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/climo/imerg.py --source "http://localhost:$PORT" --annual annual.zip --monthly monthly.zip --work "$T/work" --out "local:$T/out"
python3 - "$T/out" <<'PY'
import json, sys
sys.path.insert(0, "scripts/models"); import encode
r = sys.argv[1] + "/models/climo/imerg"; m = json.load(open(r + "/manifest.json"))
assert len(m["grids"]) == 13, m["grids"]
d = m["domain"]
def at(key, lon, lat):
    v = encode.decode_png(r + "/" + m["grids"][key], m["offset"], m["scale"])
    x = round((lon - d["lon_min"]) / (d["lon_max"] - d["lon_min"]) * (m["width"] - 1))
    y0, y1 = encode.merc_y(d["lat_max"]), encode.merc_y(d["lat_min"])
    y = round((encode.merc_y(lat) - y0) / (y1 - y0) * (m["height"] - 1)); return v[y, x]
ann_e, ann_w = at("annual", -90, 40), at("annual", -140, 50)
jan, jul = at("jan", -90, 40), at("jul", -90, 40)
assert abs(ann_e - 34.51) < 0.02 and abs(ann_w - 69.02) < 0.03, (ann_e, ann_w)
assert abs(jan - 0.1 * 744 / 25.4) < 0.02 and abs(jul - 93 / 25.4) < 0.02, (jan, jul)
print(f"imerg test passed: annual {ann_e:.2f} in east, {ann_w:.2f} in west; Jan {jan:.2f} in, Jul {jul:.2f} in")
PY
