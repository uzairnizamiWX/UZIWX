#!/usr/bin/env bash
# End-to-end pipeline test on synthetic GFS files (no network). CI runs this on every push.
set -euo pipefail
T=$(mktemp -d)
python3 scripts/models/tests/make_fake_gfs.py "$T/src" 2026010100 0,3,6,9,12
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/models/gfs.py --source "http://localhost:$PORT" --cycle 2026010100 --hours 0,3,6,9,12 --out "local:$T/out"
python3 - "$T/out" <<'PY'
import json, math, sys
sys.path.insert(0, "scripts/models")
import encode, numpy as np
root = sys.argv[1] + "/models/gfs"
m = json.load(open(root + "/2026010100/manifest.json")); f = m["fields"]["mslp"]
v = encode.decode_png(root + "/2026010100/mslp/f012.png", f["offset"], f["scale"])
r, c = np.unravel_index(np.nanargmin(v), v.shape); d = m["domain"]
lon = d["lon_min"] + c * (d["lon_max"] - d["lon_min"]) / (f["width"] - 1)
y0, y1 = encode.merc_y(d["lat_max"]), encode.merc_y(d["lat_min"]); y = y0 + (y1 - y0) * r / (f["height"] - 1)
lat = math.degrees(2 * math.atan(math.exp(y)) - math.pi / 2)
assert abs(lat - 45) < 0.6 and abs(lon + 102) < 0.6, (lat, lon)
assert f["hours"] == [0, 3, 6, 9, 12] and json.load(open(root + "/latest.json"))["run"] == "2026010100"
print(f"pipeline test passed: low at {lat:.2f}N {lon:.2f}E as expected")
PY
