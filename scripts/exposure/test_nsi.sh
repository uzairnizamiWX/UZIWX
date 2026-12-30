#!/usr/bin/env bash
# NSI converter test with a fake NSI service: categories, construction and Hazus labels, sampling.
set -euo pipefail
cd "$(dirname "$0")/../.."
T=$(mktemp -d); trap 'rm -rf "$T"; kill $SRV 2>/dev/null || true' EXIT
python3 - "$T" <<'PY'
import json, sys
f = lambda i, cat, occ, bt, st, yr, vs, vc: {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-96.8 + i * 0.01, 32.8]},
  "properties": {"fd_id": 1000 + i, "st_damcat": cat, "occtype": occ, "bldgtype": bt, "num_story": st, "med_yr_blt": yr, "val_struct": vs, "val_cont": vc}}
fc = {"type": "FeatureCollection", "features": [f(1, "COM", "COM1", "M", 1, 1985, 900000, 450000), f(2, "RES", "RES1-1SNB", "W", 2, 1999, 250000, 125000),
  f(3, "IND", "IND2", "S", 1, 2005, 3000000, 2000000), f(4, "COM", "COM6", "C", 8, 1970, 50000000, 30000000)]}
open(sys.argv[1] + "/structures", "w").write(json.dumps(fc))
PY
# Pick a free port here (reading it from the server's output is unreliable when output is buffered),
# then wait until the server answers.
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$T" > "$T/log" 2>&1 & SRV=$!
for _ in $(seq 100); do python3 -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:$PORT/structures', timeout=1)" 2>/dev/null && break; sleep 0.1; done
python3 scripts/exposure/nsi_to_oed.py --fips 48113 --damcat COM,IND --out "$T/out.csv" --url "http://127.0.0.1:$PORT/structures"
python3 - "$T/out.csv" <<'PY'
import csv, sys
r = list(csv.DictReader(open(sys.argv[1])))
assert len(r) == 3, r
h = {x["LocNumber"]: x for x in r}
assert h["1001"]["ConstructionCode"] == "Masonry" and h["1001"]["OccupancyCode"] == "Retail" and h["1001"]["OccupancyScheme"] == "Hazus COM1"
assert h["1001"]["LocName"] == "Retail (NSI 1001)"
assert h["1004"]["OccupancyCode"] == "Hospital" and h["1004"]["NumberOfStoreys"] == "8" and h["1004"]["BuildingTIV"] == "50000000" and h["1004"]["BITIV"] == ""
assert h["1003"]["ConstructionCode"] == "Steel" and h["1003"]["Latitude"] == "32.800000"
assert "1002" not in h, "residential should be filtered out"
print("NSI converter test passed:", len(r), "rows")
PY
python3 scripts/exposure/nsi_to_oed.py --fips 48113 --damcat COM --out "$T/out.parquet" --url "http://127.0.0.1:$PORT/structures"
python3 -c "import pyarrow.parquet as pq,sys; t=pq.read_table(sys.argv[1]); assert t.num_rows==2 and t.column_names[1]=='LocName', t; print('NSI parquet output ok')" "$T/out.parquet"
