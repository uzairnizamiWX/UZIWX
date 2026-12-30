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
# (all fields by default: mslp, z500, gust, apcp, pwat, mucape)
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
assert set(m["fields"]) == {"mslp", "z500", "gust", "apcp", "pwat", "mucape", "t2m", "t850", "u10", "v10", "snow", "ice"}, list(m["fields"])
# snow and freezing rain: 12 mm in the box by f012, snow where CSNOW (30-35N), freezing rain where CFRZR (35-40N)
sn = encode.decode_png(root + "/2026010100/snow/f012.png", m["fields"]["snow"]["offset"], m["fields"]["snow"]["scale"])
ic = encode.decode_png(root + "/2026010100/ice/f012.png", m["fields"]["ice"]["offset"], m["fields"]["ice"]["scale"])
assert abs(np.nanmax(sn) - 120 / 25.4) < 0.05 and abs(np.nanmax(ic) - 12 / 25.4) < 0.005, (np.nanmax(sn), np.nanmax(ic))
assert m["fields"]["snow"]["hours"] == [0, 3, 6, 9, 12]
# precipitation: buckets 0-3,0-6,6-9,6-12 chained into a running total; 12 mm at f012 inside the box
a = m["fields"]["apcp"]; assert a["hours"] == [0, 3, 6, 9, 12], a["hours"]
p12 = encode.decode_png(root + "/2026010100/apcp/f012.png", a["offset"], a["scale"])
p9 = encode.decode_png(root + "/2026010100/apcp/f009.png", a["offset"], a["scale"])
p0 = encode.decode_png(root + "/2026010100/apcp/f000.png", a["offset"], a["scale"])
assert abs(np.nanmax(p12) - 12 / 25.4) < 0.002 and abs(np.nanmax(p9) - 9 / 25.4) < 0.002 and np.nanmax(p0) == 0, (np.nanmax(p12), np.nanmax(p9))
for fid, want in [("z500", 560), ("gust", 20 * 2.236936), ("pwat", 1.0), ("mucape", 1500), ("t2m", 44.33), ("t850", -5.0), ("u10", 22.37), ("v10", -11.18)]:
    q = m["fields"][fid]; v2 = encode.decode_png(root + f"/2026010100/{fid}/f006.png", q["offset"], q["scale"])
    assert abs(np.nanmedian(v2) - want) < 0.05 * abs(want), (fid, np.nanmedian(v2))
assert [r["run"] for r in json.load(open(root + "/runs.json"))["runs"]] == ["2026010100"]
print(f"pipeline test passed: low at {lat:.2f}N {lon:.2f}E, precip chain 12 mm, all 12 fields, snow and freezing rain")
PY
