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
assert set(m["fields"]) == {"mslp", "z500", "gust", "apcp", "pwat", "mucape", "t2m", "t850", "u10", "v10"}, list(m["fields"])
assert m["fields"]["gust"]["hours"] == [3, 6, 9, 12], m["fields"]["gust"]["hours"]       # no gust at hour 0
a = m["fields"]["apcp"]; assert a["hours"] == [0, 3, 6, 9, 12]
p12 = encode.decode_png(run + "/apcp/f012.png", a["offset"], a["scale"])
assert abs(np.nanmax(p12) - 12 / 25.4) < 0.002, np.nanmax(p12)
for fid, want, fh in [("z500", 560, 6), ("gust", 20 * 2.236936, 6), ("pwat", 1.0, 6), ("mucape", 1500, 6), ("t2m", 44.33, 6), ("t850", -5.0, 6), ("u10", 22.37, 6), ("v10", -11.18, 6)]:
    q = m["fields"][fid]; v2 = encode.decode_png(run + f"/{fid}/f{fh:03d}.png", q["offset"], q["scale"])
    assert abs(np.nanmedian(v2) - want) < 0.05 * abs(want), (fid, np.nanmedian(v2))
assert json.load(open(root + "/latest.json"))["run"] == "2026010100"
assert [r["run"] for r in json.load(open(root + "/runs.json"))["runs"]] == ["2026010100"]
print(f"ECMWF pipeline test passed: low at {lat:.2f}N {lon:.2f}E, longitudes from -180 handled, precip 12 mm, all 10 fields")
PY
