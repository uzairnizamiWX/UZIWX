#!/usr/bin/env bash
# End-to-end ECMWF pipeline test on synthetic files (no network). CI runs this on every push.
set -euo pipefail
T=$(mktemp -d)
python3 scripts/models/tests/make_fake_ecmwf.py "$T/src" 2026010100 0,3,6,9,12
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/models/ecmwf.py --source "http://localhost:$PORT" --cycle 2026010100 --hours 0,3,6,9,12 --out "local:$T/out"
python3 - "$T/out" <<'PY'
import json, math, sys
sys.path.insert(0, "scripts/models")
import encode, numpy as np
root = sys.argv[1] + "/models/ecmwf"; run = root + "/2026010100"
m = json.load(open(run + "/manifest.json")); f = m["fields"]["mslp"]
v = encode.decode_png(run + "/mslp/f012.png", f["offset"], f["scale"])
r, c = np.unravel_index(np.nanargmin(v), v.shape); d = m["domain"]
lon = d["lon_min"] + c * (d["lon_max"] - d["lon_min"]) / (f["width"] - 1)
y0, y1 = encode.merc_y(d["lat_max"]), encode.merc_y(d["lat_min"]); y = y0 + (y1 - y0) * r / (f["height"] - 1)
lat = math.degrees(2 * math.atan(math.exp(y)) - math.pi / 2)
assert abs(lat - 45) < 0.6 and abs(lon + 102) < 0.6, (lat, lon)
assert set(m["fields"]) == {"mslp", "z500", "gust", "apcp", "pwat", "mucape", "t2m", "t850", "u10", "v10", "snow", "ice"}, list(m["fields"])
sn = encode.decode_png(run + "/snow/f012.png", m["fields"]["snow"]["offset"], m["fields"]["snow"]["scale"])
ic = encode.decode_png(run + "/ice/f012.png", m["fields"]["ice"]["offset"], m["fields"]["ice"]["scale"])
assert abs(np.nanmax(sn) - 120 / 25.4) < 0.05 and abs(np.nanmax(ic) - 12 / 25.4) < 0.005, (np.nanmax(sn), np.nanmax(ic))
assert m["fields"]["gust"]["hours"] == [3, 6, 9, 12], m["fields"]["gust"]["hours"]       # no gust at hour 0
a = m["fields"]["apcp"]; assert a["hours"] == [0, 3, 6, 9, 12]
p12 = encode.decode_png(run + "/apcp/f012.png", a["offset"], a["scale"])
assert abs(np.nanmax(p12) - 12 / 25.4) < 0.002, np.nanmax(p12)
for fid, want, fh in [("z500", 560, 6), ("gust", 20 * 2.236936, 6), ("pwat", 1.0, 6), ("mucape", 1500, 6), ("t2m", 44.33, 6), ("t850", -5.0, 6), ("u10", 22.37, 6), ("v10", -11.18, 6)]:
    q = m["fields"][fid]; v2 = encode.decode_png(run + f"/{fid}/f{fh:03d}.png", q["offset"], q["scale"])
    assert abs(np.nanmedian(v2) - want) < 0.05 * abs(want), (fid, np.nanmedian(v2))
assert json.load(open(root + "/latest.json"))["run"] == "2026010100"
assert [r["run"] for r in json.load(open(root + "/runs.json"))["runs"]] == ["2026010100"]
print(f"ECMWF pipeline test passed: low at {lat:.2f}N {lon:.2f}E, longitudes from -180 handled, precip 12 mm, all 12 fields, snow and freezing rain from ptype")
PY
# AIFS: 6-hourly files under aifs-single/, geopotential (not height) at 500 hPa, precipitation as 6-hour buckets in metres
python3 - "$T/ai" 2026010100 <<'PY'
import eccodes, json, numpy as np, pathlib, sys
root = pathlib.Path(sys.argv[1]); cyc = sys.argv[2]
lat = np.linspace(90, -90, 721); lon = -180 + np.arange(1440) * 0.25; LO, LA = np.meshgrid(lon, lat)
box = (LA >= 30) & (LA <= 40) & (LO >= -100) & (LO <= -90)
def rec(v):
    h = eccodes.codes_grib_new_from_samples("GRIB2")
    for k, x in [("gridType", "regular_ll"), ("Ni", 1440), ("Nj", 721), ("latitudeOfFirstGridPointInDegrees", 90.0), ("longitudeOfFirstGridPointInDegrees", 180.0),
                 ("latitudeOfLastGridPointInDegrees", -90.0), ("longitudeOfLastGridPointInDegrees", 179.75), ("iDirectionIncrementInDegrees", 0.25),
                 ("jDirectionIncrementInDegrees", 0.25), ("bitsPerValue", 16)]:
        eccodes.codes_set(h, k, x)
    eccodes.codes_set_values(h, v.ravel()); b = eccodes.codes_get_message(h); eccodes.codes_release(h); return b
for fh in (0, 6, 12, 18):
    recs = [({"param": "msl", "levtype": "sfc"}, 101300 + 0 * LA), ({"param": "z", "levtype": "pl", "levelist": "500"}, 5600 * 9.80665 + 0 * LA),
            ({"param": "2t", "levtype": "sfc"}, 280 + 0 * LA), ({"param": "t", "levtype": "pl", "levelist": "850"}, 268.15 + 0 * LA),
            ({"param": "10u", "levtype": "sfc"}, 10 + 0 * LA), ({"param": "10v", "levtype": "sfc"}, -5 + 0 * LA)]
    if fh:
        recs.append(({"param": "tp", "levtype": "sfc", "step": f"{fh - 6}-{fh}"}, np.where(box, 0.006, 0.0)))   # 6 mm per 6 h
    out = root / cyc[:8] / f"{cyc[8:]}z" / "aifs-single" / "0p25" / "oper"; out.mkdir(parents=True, exist_ok=True)
    name = f"{cyc}0000-{fh}h-oper-fc"; data = b""; idx = []
    for meta, v in recs:
        b = rec(v); idx.append(json.dumps({"step": str(fh), **meta, "_offset": len(data), "_length": len(b)})); data += b
    (out / (name + ".grib2")).write_bytes(data); (out / (name + ".index")).write_text("\n".join(idx) + "\n")
PY
kill $SRV; python3 scripts/models/tests/range_server.py "$T/ai" "$PORT" & SRV=$!
sleep 1
python3 scripts/models/ecmwf.py --model aifs --source "http://localhost:$PORT" --cycle 2026010100 --hours 0,6,12,18 --out "local:$T/out"
python3 - "$T/out" <<'PY'
import json, sys
sys.path.insert(0, "scripts/models")
import encode, numpy as np
root = sys.argv[1] + "/models/aifs"; m = json.load(open(root + "/2026010100/manifest.json"))
assert m["model"] == "aifs" and set(m["fields"]) == {"mslp", "z500", "t2m", "t850", "u10", "v10", "apcp"}, list(m["fields"])
z = encode.decode_png(root + "/2026010100/z500/f006.png", m["fields"]["z500"]["offset"], m["fields"]["z500"]["scale"])
a = m["fields"]["apcp"]; p18 = encode.decode_png(root + "/2026010100/apcp/f018.png", a["offset"], a["scale"])
assert abs(np.nanmedian(z) - 560) < 0.5 and abs(np.nanmax(p18) - 18 / 25.4) < 0.003 and a["hours"] == [0, 6, 12, 18], (np.nanmedian(z), np.nanmax(p18), a["hours"])
print("AIFS test passed: geopotential to height, 6-hour buckets in metres chained to 18 mm")
PY

