#!/usr/bin/env bash
# Synthetic test for meteoalarm.py: fake CAP JSON feeds for a few countries, served locally.
set -euo pipefail
T=$(mktemp -d)
python3 - "$T/src" <<'PY'
import sys, json, pathlib, datetime as dt
root = pathlib.Path(sys.argv[1]); root.mkdir(parents=True)
now = dt.datetime.now(dt.timezone.utc)
iso = lambda h: (now + dt.timedelta(hours=h)).isoformat()
def alert(level, word, typ, area, langs=("de-DE", "en-GB"), exp=12):
    return {"uuid": "x", "alert": {"msgType": "Alert", "status": "Actual", "info": [
        {"language": l, "event": ("Sturm" if l.startswith("de") else "Wind warning"), "headline": "h-" + l, "description": "d",
         "onset": iso(-1), "expires": iso(exp), "severity": "Severe",
         "parameter": [{"valueName": "awareness_level", "value": f"{level}; {word}; Severe"}, {"valueName": "awareness_type", "value": f"1; {typ}"}],
         "area": [{"areaDesc": area}]} for l in langs]}}
de = [alert(3, "orange", "Wind", "Kreis A"), alert(3, "orange", "Wind", "Kreis B"), alert(2, "yellow", "Snow-ice", "Kreis C"),
      alert(4, "red", "Wind", "Old", exp=-2)]
(root / "feeds-germany").write_text(json.dumps(de))
(root / "feeds-france").write_text(json.dumps({"warnings": [alert(2, "yellow", "Rain", "Var", langs=("fr-FR",))]}))
for slug in ["austria", "belgium", "bosnia-herzegovina", "bulgaria", "croatia", "cyprus", "czechia", "denmark", "estonia", "finland",
             "greece", "hungary", "iceland", "ireland", "israel", "italy", "latvia", "lithuania", "luxembourg", "malta", "moldova",
             "montenegro", "netherlands", "republic-of-north-macedonia", "norway", "poland", "portugal", "romania", "serbia"]:
    (root / f"feeds-{slug}").write_text("[]")
PY
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/global/meteoalarm.py --feed "http://localhost:$PORT/feeds-{slug}" --out "local:$T/out" > "$T/log" 2>&1 || { cat "$T/log"; exit 1; }
python3 - "$T/out/models/global/meteoalarm.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); c = d["countries"]
de = c["DE"]; fr = c["FR"]
assert de["max"] == 3 and de["n"] == 2, de                       # expired red dropped, two wind areas merged
w = de["warnings"][0]; assert w["areas"] == ["Kreis A", "Kreis B"] and w["headline"] == "h-en-GB", w
assert fr["max"] == 2 and fr["warnings"][0]["type"] == "Rain", fr     # French-only feed still read
assert "SK" in " ".join(d["failed"]), d["failed"]                     # missing feeds are listed, not fatal
print("meteoalarm test passed:", len(c), "countries,", len(d["failed"]), "missing feeds reported")
PY
