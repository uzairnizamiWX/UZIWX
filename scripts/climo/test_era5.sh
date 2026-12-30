#!/usr/bin/env bash
# Synthetic test for era5.py: fake daily fields (no network) for three years, then checks the
# percentile grids; also checks the NetCDF reader and the averaging on a small synthetic file.
set -euo pipefail
T=$(mktemp -d)
python3 scripts/climo/era5.py --source fake --years 2001-2003 --work "$T/work" --out "local:$T/out"
python3 - "$T" <<'PY'
import json, sys, pathlib
import numpy as np
sys.path.insert(0, "scripts/models"); sys.path.insert(0, "scripts/climo")
import encode, era5
T = pathlib.Path(sys.argv[1]); r = T / "out/models/climo/era5"; m = json.load(open(r / "manifest.json"))
assert len(m["grids"]) == 2 * 12 * len(m["percentiles"]), len(m["grids"])
g50 = encode.decode_png(r / m["grids"]["gust_m07_p50"], m["offset"], m["scale"])
g99 = encode.decode_png(r / m["grids"]["gust_m07_p99"], m["offset"], m["scale"])
assert g50.shape == (m["height"], m["width"]), g50.shape
ok = np.isfinite(g50) & np.isfinite(g99)
assert ok.mean() > 0.99 and (g99[ok] >= g50[ok]).all(), "p99 below p50"
# the fake gust grows 0.1 m/s per degree of latitude: the top rows are windier than the bottom ones
assert np.nanmean(g50[:20]) > np.nanmean(g50[-20:]) + 5, (np.nanmean(g50[:20]), np.nanmean(g50[-20:]))
assert 15 < np.nanmedian(g50) < 40, np.nanmedian(g50)        # mph
r50 = encode.decode_png(r / m["grids"]["rain_m01_p50"], m["offset"], m["scale"]); r99 = encode.decode_png(r / m["grids"]["rain_m01_p99"], m["offset"], m["scale"])
assert np.nanmax(r50) <= 0.05 and 0.4 < np.nanmedian(r99) < 2.0, (np.nanmax(r50), np.nanmedian(r99))   # dry median day, wet 99th (inches)
# NetCDF reader and averaging: a 0.25-degree file with descending latitude and 0..360 longitude
import netCDF4
nc = T / "t.nc"; ds = netCDF4.Dataset(nc, "w")
lat = np.arange(75, 9.99, -0.25); lon = np.arange(190, 310.01, 0.25)
ds.createDimension("valid_time", 3); ds.createDimension("latitude", lat.size); ds.createDimension("longitude", lon.size)
t = ds.createVariable("valid_time", "i8", ("valid_time",)); t.units = "seconds since 1970-01-01"; t[:] = [0, 86400, 2 * 86400]
ds.createVariable("latitude", "f8", ("latitude",))[:] = lat; ds.createVariable("longitude", "f8", ("longitude",))[:] = lon
v = ds.createVariable("fg10", "f4", ("valid_time", "latitude", "longitude")); v[:] = np.broadcast_to(lat[None, :, None], (3, lat.size, lon.size)); ds.close()
vals, days, la, lo = era5.read_nc(nc)
assert vals.shape == (3, lat.size, lon.size) and str(days[1]) == "1970-01-02", (vals.shape, days)
c = era5.regrid(vals, la, lo, 0.5)
cl, cn = era5.coarse_axes(0.5)
assert c.shape == (3, cl.size, cn.size)
assert abs(c[0, 10, 5] - cl[10]) < 0.2 and abs(c[2, -1, -1] - cl[-1]) < 0.2 and np.isfinite(c).all(), (c[0, 10, 5], cl[10])
print("era5 test passed:", len(m["grids"]), "grids", g50.shape, "median July p50 gust %.1f mph" % np.nanmedian(g50))
PY
