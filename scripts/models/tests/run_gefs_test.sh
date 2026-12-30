#!/usr/bin/env bash
# End-to-end test of gefs.py on synthetic GEFS files (no network): 4 members, 48 hours.
set -euo pipefail
T=$(mktemp -d)
H=$(python3 -c "print(','.join(str(h) for h in range(0, 49, 3)))")
python3 scripts/models/tests/make_fake_gefs.py "$T/src" 2026010100 c00,p01,p02,p03 "$H"
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/models/gefs.py --source "http://localhost:$PORT" --cycle 2026010100 --members c00,p01,p02,p03 --hours "$H" --threads 4 --out "local:$T/out"
python3 - "$T/out" <<'PY'
import json, sys
sys.path.insert(0, "scripts/models")
import encode, numpy as np
root = sys.argv[1] + "/models/gefs"; m = json.load(open(root + "/2026010100/manifest.json"))
assert json.load(open(root + "/latest.json"))["run"] == "2026010100" and m["members"] == 4 and m["members_rain"] == 4, m
g = lambda k: encode.decode_png(root + "/" + m["grids"][k]["file"], m["offset"], m["scale"])
# gusts in the box: 10, 16, 22, 28 m/s = 22, 36, 49, 63 mph -> 50% at 40 mph, 25% at 58, 0% at 74; 0% outside
p40, p58, p74 = g("pgust40"), g("pgust58"), g("pgust74")
assert abs(np.nanmax(p40) - 50) < 0.1 and abs(np.nanmax(p58) - 25) < 0.1 and np.nanmax(p74) == 0, (np.nanmax(p40), np.nanmax(p58))
assert np.nanmin(p40) == 0 and p40.shape == (m["height"], m["width"])
assert abs(np.nanmax(g("gust_p90")) - (49.2 + 0.7 * (62.6 - 49.2))) < 1.0, np.nanmax(g("gust_p90"))
# rain: odd members get 1 mm/h from hour 6 -> 24 mm (0.94 in) in 24 h; even members none -> 50% at... none reach 2 in
r50 = g("rain_p50"); p2 = g("prain2")
assert np.nanmax(p2) == 0 and abs(np.nanmax(g("rain_p90")) - 24 / 25.4) < 0.02, (np.nanmax(g("rain_p90")),)
assert 0.4 < np.nanmax(r50) < 0.5, np.nanmax(r50)   # median of 0, 0, 0.94, 0.94
print("gefs test passed: chances 50/25/0% in the box, rain 24 mm in 24 h for half the members")
PY
