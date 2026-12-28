#!/usr/bin/env bash
# Synthetic tests for the history and ENSO pipelines (no network): SPC, HURDAT2, ENSO.
set -euo pipefail
T=$(mktemp -d)
python3 - "$T/src" <<'PY'
import sys, pathlib, io, zipfile, datetime as dt
r = pathlib.Path(sys.argv[1]); (r / "wcm" / "data").mkdir(parents=True); (r / "climo").mkdir()
(r / "wcm" / "index.html").write_text('<a href="data/1950-2023_actual_tornadoes.csv">old</a><a href="data/1950-2024_actual_tornadoes.csv">t</a>'
    '<a href="data/1955-2024_hail.csv.zip">h</a><a href="data/1955-2024_wind.csv.zip">w</a>')
hdr = "om,yr,mo,dy,date,time,tz,st,stf,stn,mag,inj,fat,loss,closs,slat,slon,elat,elon,len,wid\n"
(r / "wcm" / "data" / "1950-2024_actual_tornadoes.csv").write_text(hdr +
    "1,2011,4,27,2011-04-27,17:10:00,3,AL,1,1,4,1500,65,0,0,33.03,-87.98,33.69,-86.69,80.7,2600\n"
    "2,2024,5,6,2024-05-06,22:30:00,3,OK,40,1,3,10,1,0,0,36.6,-97.2,36.8,-96.9,20,500\n")
for kind, mag in [("hail", "2.75"), ("wind", "70")]:
    b = io.BytesIO(); z = zipfile.ZipFile(b, "w")
    z.writestr(f"1955-2024_{kind}.csv", hdr + f"9,2024,6,1,2024-06-01,15:00:00,3,TX,48,1,{mag},0,0,0,0,32.7,-97.3,0,0,0,0\n"); z.close()
    (r / "wcm" / "data" / f"1955-2024_{kind}.csv.zip").write_bytes(b.getvalue())
day = dt.date.today() - dt.timedelta(days=2)
(r / "climo" / f"{day:%y%m%d}_rpts_filtered.csv").write_text(
    "Time,F_Scale,Location,County,State,Lat,Lon,Comments\n1830,EF2,2 N Moore,Cleveland,OK,35.37,-97.48,Damage survey (OUN)\n"
    "Time,Speed,Location,County,State,Lat,Lon,Comments\n0130,65,Tulsa,Tulsa,OK,36.15,-95.99,Trees down (TSA)\n"
    "Time,Size,Location,County,State,Lat,Lon,Comments\n2005,175,Norman,Cleveland,OK,35.22,-97.44,Golf ball (OUN)\n")
PY
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T/src" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 scripts/hist/spc.py --out "local:$T/out" --wcm "http://localhost:$PORT/wcm/index.html" --daily "http://localhost:$PORT/climo/{d:%y%m%d}_rpts_filtered.csv"
python3 - "$T/out" <<'PY'
import json, sys, datetime as dt
r = sys.argv[1] + "/models/hist/spc"; idx = json.load(open(r + "/index.json"))
t11 = json.load(open(r + "/torn/2011.json"))
assert t11["n"] == 1 and t11["mag"] == [4.0] and t11["fat"] == [65] and t11["elat"] == [33.69]
assert dt.datetime.fromtimestamp(t11["t"][0], dt.timezone.utc).hour == 23, "17:10 CST is 23:10 UTC"
assert json.load(open(r + "/hail/2024.json"))["mag"] == [2.75] and idx["db_last_year"] == 2024
y = str(dt.date.today().year if (dt.date.today() - dt.timedelta(days=2)).year == dt.date.today().year else dt.date.today().year - 1)
cur = {k: json.load(open(f"{r}/{k}/{(dt.date.today() - dt.timedelta(days=2)).year}.json")) for k in ("torn", "hail", "wind")}
assert cur["torn"]["mag"] == [2.0] and cur["hail"]["mag"] == [1.75] and cur["wind"]["n"] == 1
w = dt.datetime.fromtimestamp(cur["wind"]["t"][0], dt.timezone.utc); assert w.hour == 1 and w.date() == dt.date.today() - dt.timedelta(days=1), "0130 is the next UTC day"
print("SPC test passed: database years, CST to UTC, hail zip, preliminary daily reports (12Z day boundary)")
PY

# ---- HURDAT2 + ENSO ----
python3 - "$T/src" <<'PY'
import sys, pathlib
r = pathlib.Path(sys.argv[1]); (r / "hurdat").mkdir(); (r / "cpc").mkdir()
seas = "<tr><th>Year</th>" + "".join(f"<th>{s}</th>" for s in "DJF JFM FMA MAM AMJ MJJ JJA JAS ASO SON OND NDJ".split()) + "</tr>"
def row(y, aso): return f"<tr><td>{y}</td>" + "".join(f"<td>{aso if i == 8 else 0.1}</td>" for i in range(12)) + "</tr>"
(r / "cpc" / "roni.html").write_text("<table>" + seas + row(2015, 2.1) + row(2016, -0.7) + row(2017, -0.6) + row(2018, 0.2) +
    "<tr><td>2026</td>" + "".join(f"<td>{v}</td>" for v in [0.1, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.0, 2.1, "", "", ""]) + "</tr></table>")
(r / "hurdat" / "index.html").write_text('<a href="hurdat2-1851-2024-040425.txt">a</a><a href="hurdat2-1851-2023-051124.txt">old</a><a href="hurdat2-nepac-1949-2024-031725.txt">p</a>')
(r / "hurdat" / "hurdat2-1851-2024-040425.txt").write_text(
    "AL092017,               IRMA,      3,\n"
    "20170905, 1200,  , HU, 16.7N,  57.7W, 155,  914,\n20170910, 1300, L, HU, 24.7N,  81.5W, 115,  931,\n20170911, 0000,  , TS, 28.0N,  82.0W,  60,  970,\n"
    "AL122015,            JOAQUIN,      2,\n20151001, 1200,  , HU, 23.0N,  74.0W, 115,  935,\n20151005, 1200,  , HU, 36.0N,  62.0W,  70,  970,\n"
    "AL052018,           FLORENCE,      2,\n20180912, 1200,  , HU, 31.0N,  74.0W, 110,  950,\n20180914, 1115, L, HU, 34.2N,  77.8W,  80,  958,\n")
(r / "hurdat" / "hurdat2-nepac-1949-2024-031725.txt").write_text("EP152015,           PATRICIA,      2,\n20151023, 0000,  , HU, 16.0N, 105.0W, 185,  872,\n20151023, 2300, L, HU, 19.4N, 105.0W, 130,  932,\n")
(r / "cpc" / "probs.html").write_text("<p>Issued December 11, 2026</p><table><tr><th>Season</th><th>La Nina</th><th>Neutral</th><th>El Nino</th></tr>"
    "<tr><td>NDJ (Nov Dec Jan)</td><td>0</td><td>0</td><td>100</td></tr><tr><td>MAM</td><td>0</td><td>15</td><td>85</td></tr><tr><td>JAS</td><td>51</td><td>44</td><td>5</td></tr></table>")
(r / "cpc" / "strengths.html").write_text("<table><tr><th>Season</th><th>Strong La Nina</th><th>Moderate La Nina</th><th>Weak El Nino</th><th>Strong El Nino</th></tr><tr><td>DJF</td><td>0</td><td>0</td><td>5</td><td>80</td></tr></table>")
(r / "cpc" / "disc.html").write_text("<p>ENSO Alert System Status: El Ni&ntilde;o Advisory</p><p>Synopsis: El Ni&ntilde;o is expected to continue into spring 2027. More text.</p>")
(r / "cpc" / "monthly.txt").write_text(" YR   MON  NINO1+2  ANOM   NINO3    ANOM   NINO4    ANOM NINO3.4    ANOM\n 2026   10   25.0   3.9   28.0   3.2   29.5   0.1   29.9   2.4\n 2026   11   25.5   4.4   28.4   3.6   29.6   0.0   30.1   2.5\n")
(r / "cpc" / "weekly.txt").write_text(" Week          Nino1+2      Nino3        Nino34        Nino4\n             SST SSTA     SST SSTA     SST SSTA     SST SSTA\n 09DEC2026     28.8 5.3     30.1 4.1     30.2 2.6     29.9 0.0\n")
PY
B="http://localhost:$PORT"
python3 scripts/hist/hurdat.py --out "local:$T/out" --index "$B/hurdat/index.html" --roni "$B/cpc/roni.html"
python3 scripts/enso/enso.py --out "local:$T/out" --roni "$B/cpc/roni.html" --probs "$B/cpc/probs.html" --strengths "$B/cpc/strengths.html" \
  --disc "$B/cpc/disc.html" --monthly "$B/cpc/monthly.txt" --weekly "$B/cpc/weekly.txt"
python3 - "$T/out" <<'PY'
import json, sys
r = sys.argv[1] + "/models"
tr = json.load(open(r + "/hist/hurdat/tracks.json"))["storms"]; by = {s["name"]: s for s in tr}
assert set(by) == {"Irma", "Joaquin", "Florence", "Patricia"}, by.keys()
assert by["Irma"]["phase"] == "nina" and by["Irma"]["us_landfalls"] == [{"region": "Florida", "cat": 4, "kt": 115}]
assert by["Joaquin"]["phase"] == "nino" and by["Joaquin"]["strength"] == "very strong" and by["Joaquin"]["us_landfalls"] == []
assert by["Florence"]["us_landfalls"][0]["region"] == "Georgia to North Carolina" and by["Patricia"]["basin"] == "pac" and by["Patricia"]["us_landfalls"] == []
lf = json.load(open(r + "/hist/hurdat/landfalls.json"))["regions"]
assert lf["Florida"]["nina"]["rp_hurricane"] == 2.0 and lf["Florida"]["nino"]["rp_hurricane"] is None and lf["US coast"]["all"]["hurricane_years"] == 2
e = json.load(open(r + "/enso/latest.json"))
assert e["status"] == "El Niño Advisory" and e["probs"]["issued"] == "2026-12" and e["probs"]["rows"][0] == {"season": "NDJ", "nina": 0, "neutral": 0, "nino": 100}
assert e["roni"]["2026"]["ASO"] == 2.1 and "SON" not in e["roni"]["2026"] and e["monthly"][-1] == [2026, 11, 2.5]
assert e["weekly"] == [["2026-12-09", 2.6]] and e["issues"] == ["2026-12"] and e["strengths"]["rows"][0]["p"] == [0, 0, 5, 80]
assert e["synopsis"].startswith("El Niño is expected")
print("HURDAT2 and ENSO tests passed: phases from Aug-Oct RONI, landfall regions and return periods, CPC tables, issue archive")
PY
