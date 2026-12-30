#!/usr/bin/env bash
# Backfill test with a fake CPC: the archive form is discovered and filled in, only pages that name
# the requested month are saved, existing issues are kept.
set -euo pipefail
cd "$(dirname "$0")/../.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/out/models/enso/issues"
echo '{"issues":["2026-12"],"status":"x"}' > "$T/out/models/enso/latest.json"
cat > "$T/page.html" <<'H'
<h1>Official NOAA CPC ENSO Probabilities</h1><p>Issued December 2026</p>
<form action="probabilities.php" method="get"><select name="ftype"><option value="outlook">ENSO RONI Outlook</option><option value="probs">ENSO Probabilities</option><option value="str">ENSO Strength Probabilities</option></select>
<select name="yr"><option value="2026">2026</option></select><select name="mo"><option value="1">January</option><option value="2">February</option><option value="3">March</option><option value="11">November</option></select></form>
H
python3 - "$T" <<'PY'
import sys, json, types, importlib.util, pathlib
T = sys.argv[1]
sys.path.insert(0, "scripts/enso"); sys.path.insert(0, "scripts/hist")
import common
def fake_http(u, rng=None, tries=4):
    import re, urllib.parse
    q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(u).query))
    if q.get("ftype") != "probs": raise RuntimeError("404")
    m = int(q["mo"]); name = ["January","February","March","April","May","June","July","August","September","October","November","December"][m-1]
    if m == 3: name = "February"          # a page that answers with the wrong month must be ignored
    rows = "".join(f"<tr><td>{s}</td><td>{10}</td><td>{30}</td><td>{60 + m}</td></tr>" for s in ["DJF","JFM","FMA","MAM","AMJ","MJJ"])
    return f"<p>Issued {name} 2026</p><table>{rows}</table>".encode()
common.http = fake_http
spec = importlib.util.spec_from_file_location("backfill", "scripts/enso/backfill.py"); bf = importlib.util.module_from_spec(spec)
sys.argv = ["backfill", "--out", "local:" + T + "/out", "--start", "2026-02", "--html", T + "/page.html"]
spec.loader.exec_module(bf); bf.http = fake_http
import datetime as dt
class D(dt.date):
    @classmethod
    def today(cls): return dt.date(2026, 12, 29)
bf.dt.date = D
bf.main()
L = json.load(open(T + "/out/models/enso/latest.json"))
assert "2026-02" in L["issues"] and "2026-11" in L["issues"] and "2026-12" in L["issues"], L["issues"]
assert "2026-03" not in L["issues"], "wrong-month page was saved"
assert L["status"] == "x"
f = json.load(open(T + "/out/models/enso/issues/2026-02.json")); assert f["rows"][0]["nino"] == 62, f
print("backfill test passed:", L["issues"])
PY
