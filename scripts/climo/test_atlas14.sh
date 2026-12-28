#!/usr/bin/env bash
# Synthetic test for atlas14.py: two fake regions as zipped ASCII grids served locally (no network).
set -euo pipefail
T=$(mktemp -d)
python3 - "$T/src" <<'PY'
import io, sys, zipfile, pathlib, numpy as np
root = pathlib.Path(sys.argv[1])
def grid(x0, y0, ncols, nrows, base):
    cs = 1 / 120
    v = np.full((nrows, ncols), base, dtype=np.int32)
    v[:, :10] = -9                                   # some no-data
    head = f"ncols {ncols}\nnrows {nrows}\nxllcorner {x0}\nyllcorner {y0}\ncellsize {cs}\nNODATA_value -9\n"
    return (head + "\n".join(" ".join(map(str, r)) for r in v) + "\n").encode()
for reg, x0, y0, base in [("aa", -100.0, 30.0, 2000), ("bb", -95.0, 30.0, 3000)]:
    d = root / reg; d.mkdir(parents=True)
    for ari in [1, 2, 5, 10, 25, 50, 100]:
        b = io.BytesIO(); z = zipfile.ZipFile(b, "w")
        z.writestr(f"{reg}{ari}yr24ha.asc", grid(x0, y0, 600, 360, base * (1 + ari / 50)))
        z.close(); (d / f"{reg}{ari}yr24ha.zip").write_bytes(b.getvalue())
PY
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/climo/atlas14.py --source "http://localhost:$PORT" --regions aa,bb --out "local:$T/out"
python3 - "$T/out" <<'PY'
import json, sys, math
sys.path.insert(0, "scripts/models"); import encode, numpy as np
r = sys.argv[1] + "/models/climo/atlas14"; m = json.load(open(r + "/manifest.json"))
v = encode.decode_png(r + "/" + m["grids"]["10"], m["offset"], m["scale"])
d = m["domain"]
def at(lon, lat):
    x = round((lon - d["lon_min"]) / (d["lon_max"] - d["lon_min"]) * (m["width"] - 1))
    y0, y1 = encode.merc_y(d["lat_max"]), encode.merc_y(d["lat_min"])
    y = round((encode.merc_y(lat) - y0) / (y1 - y0) * (m["height"] - 1)); return v[y, x]
a, b, out = at(-97.5, 31.5), at(-93.0, 31.5), at(-80, 45)
assert abs(a - 2.4) < 0.01 and abs(b - 3.6) < 0.01 and math.isnan(out), (a, b, out)
print(f"atlas14 test passed: 10-yr 2.40 in and 3.60 in where expected, no data outside the US")
PY
