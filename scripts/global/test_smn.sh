#!/usr/bin/env bash
# Synthetic test of smn.py (no network): an RSS feed pointing at two CAP messages, one expired.
set -euo pipefail
T=$(mktemp -d); mkdir -p "$T/src"
FUT=$(python3 -c "import datetime as d;print((d.datetime.now(d.timezone.utc)+d.timedelta(days=1)).strftime('%Y-%m-%dT%H:%M:%S+00:00'))")
cat > "$T/src/feed.xml" <<X
<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>SMN</title>
<item><title>Ciclón</title><link>a.xml</link></item><item><title>Viejo</title><link>b.xml</link></item></channel></rss>
X
cat > "$T/src/a.xml" <<X
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>SMN-1</identifier><sent>2026-12-30T10:00:00-06:00</sent><status>Actual</status><msgType>Alert</msgType>
<info><language>es-MX</language><event>Ciclón tropical</event><urgency>Expected</urgency><severity>Severe</severity><expires>$FUT</expires>
<headline>Aviso de ciclón tropical</headline><description>Lluvias intensas.</description>
<area><areaDesc>Baja California Sur, Sinaloa y Estado de México</areaDesc><polygon>22.0,-110.0 23.0,-110.0 23.0,-109.0 22.0,-110.0</polygon></area></info></alert>
X
cat > "$T/src/b.xml" <<X
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>SMN-2</identifier><status>Actual</status><msgType>Alert</msgType>
<info><language>es-MX</language><event>Frente frío</event><severity>Moderate</severity><expires>2020-01-01T00:00:00+00:00</expires><area><areaDesc>Chihuahua</areaDesc></area></info></alert>
X
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/global/smn.py --feed "http://localhost:$PORT/feed.xml" --out "local:$T/out"
python3 - "$T/out/models/global/smn.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); a = d["alerts"]
assert len(a) == 1 and a[0]["id"] == "SMN-1" and a[0]["level"] == 3, a
assert sorted(a[0]["states"]) == ["MX-BCS", "MX-MEX", "MX-SIN"], a[0]["states"]
assert a[0]["polygons"][0][0] == [-110.0, 22.0] and d["states"] == {"MX-BCS": 3, "MX-SIN": 3, "MX-MEX": 3}, d["states"]
print("smn test passed: expired alert dropped, states matched by name (Baja California Sur, not Baja California), polygon kept")
PY
