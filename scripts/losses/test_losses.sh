#!/usr/bin/env bash
# Synthetic tests for the loss pipelines (no network): the event list build and the county loss pipeline.
set -euo pipefail
T=$(mktemp -d)
python3 - "$T" <<'PY'
import sys, pathlib, gzip, json
r = pathlib.Path(sys.argv[1]); (r / "se").mkdir(); (r / "fema" / "v1").mkdir(parents=True); (r / "fema" / "v3").mkdir()
# NOAA's own events file layout: title lines first, costs in millions
noaa = ["Billion-Dollar Weather and Climate Disasters: Events", "United States (CPI-Adjusted)",
        "Name,Disaster,Begin Date,End Date,CPI-Adjusted Cost,Unadjusted Cost,Deaths"]
for k in range(310):
    noaa.append(f"Severe Storms {k} (May 2010),Severe Storm,201005{k % 28 + 1:02d},201005{k % 28 + 1:02d},1500.5,1100.0,2")
noaa += ["Hurricane Ian (September 2022),Tropical Cyclone,20220923,20221002,119600.0,112900.0,152",
         "Hurricanes Frances and Ivan (September 2004),Tropical Cyclone,20040903,20040918,50000.0,30000.0,10",
         "Typhoon Mawar (May 2023),Tropical Cyclone,20230524,20230525,4300.0,4300.0,0"]
(r / "noaa.csv").write_text("\n".join(noaa) + "\n")
hdr = "BEGIN_YEARMONTH,BEGIN_DAY,STATE,STATE_FIPS,EVENT_TYPE,CZ_TYPE,CZ_FIPS,CZ_NAME,DEATHS_DIRECT,DEATHS_INDIRECT,DAMAGE_PROPERTY,DAMAGE_CROPS\n"
rows = ["202005,1,OKLAHOMA,40,Tornado,C,27,CLEVELAND,1,0,2.50M,10.00K", "202005,2,OKLAHOMA,40,Hail,C,27,CLEVELAND,0,0,500.00K,",
        "202008,27,LOUISIANA,22,Hurricane,Z,73,CAMERON,0,1,1.2B,5.00M", "202006,1,TEXAS,48,Flash Flood,C,201,HARRIS,0,0,0.00K,0.00K"]
(r / "se" / "StormEvents_details-ftp_v1.0_d2020_c20260101.csv.gz").write_bytes(gzip.compress((hdr + "\n".join(rows) + "\n").encode()))
(r / "se" / "StormEvents_details-ftp_v1.0_d2020_c20250101.csv.gz").write_bytes(gzip.compress(hdr.encode()))
(r / "se" / "index.html").write_text('<a href="StormEvents_details-ftp_v1.0_d2020_c20250101.csv.gz">old</a> <a href="StormEvents_details-ftp_v1.0_d2020_c20260101.csv.gz">new</a>'
                                     ' <a href="StormEvents_details-ftp_v1.0_d1990_c20260101.csv.gz">too early</a>')
(r / "fema" / "v1" / "DataSets").write_text(json.dumps({"DataSets": [
    {"name": "FimaNfipClaims", "version": 2, "webService": "/v2/FimaNfipClaims", "deprecated": True},
    {"name": "NfipClaims", "version": 3, "webService": "/v3/NfipClaims", "deprecated": False}]}))
claims = [{"yearOfLoss": 2020, "dateOfLoss": "2020-08-27T00:00:00.000Z", "state": "LA", "countyCode": "22023", "floodEvent": "Hurricane Laura",
           "netBuildingPaymentAmount": 900000, "netContentsPaymentAmount": 150000, "netIccPaymentAmount": 0}] * 3 + \
         [{"yearOfLoss": 2020, "dateOfLoss": "2020-08-28T00:00:00.000Z", "state": "TX", "countyCode": "48245", "floodEvent": "Hurricane Laura",
           "amountPaidOnBuildingClaim": 400000, "amountPaidOnContentsClaim": 0}, {"yearOfLoss": 2021, "state": "NJ", "countyCode": "34025",
           "dateOfLoss": "2021-09-01", "floodEvent": "", "netBuildingPaymentAmount": 5000}]
(r / "fema" / "v3" / "NfipClaims").write_text(json.dumps({"NfipClaims": claims}))
(r / "fema" / "v2").mkdir(exist_ok=True)
(r / "fema" / "v2" / "DisasterDeclarationsSummaries").write_text(json.dumps({"DisasterDeclarationsSummaries": [
    {"fipsStateCode": "40", "fipsCountyCode": "027", "declarationDate": "2013-05-20T00:00:00.000Z", "incidentType": "Severe Storm", "declarationTitle": "SEVERE STORMS, TORNADOES", "disasterNumber": 4117, "declarationType": "DR"},
    {"fipsStateCode": "40", "fipsCountyCode": "027", "declarationDate": "2013-05-20T00:00:00.000Z", "incidentType": "Severe Storm", "declarationTitle": "SEVERE STORMS, TORNADOES", "disasterNumber": 4117, "declarationType": "DR"},
    {"fipsStateCode": "40", "fipsCountyCode": "000", "declarationDate": "2020-03-13T00:00:00.000Z", "incidentType": "Biological", "declarationTitle": "COVID-19", "disasterNumber": 3434, "declarationType": "EM"}]}))
(r / "fema" / "v1" / "NfipResidentialPenetrationRates").write_text(json.dumps({"NfipResidentialPenetrationRates": [
    {"fipsCode": "22023", "resContractsInForce": 1500, "resPenetrationRate": 0.3123, "totalResStructures": 4800, "asOfDate": "2025-06-30T00:00:00.000Z"}]}))
PY
python3 scripts/losses/build_events.py --noaa "$T/noaa.csv" --out "$T/events.json"
PORT=$(python3 -c "import socket;s=socket.socket();s.bind(('',0));print(s.getsockname()[1])")
python3 scripts/models/tests/range_server.py "$T" "$PORT" & SRV=$!
trap 'kill $SRV' EXIT
for i in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:$PORT/se/index.html" && break; sleep 0.1; done
python3 scripts/losses/county.py --out "local:$T/out" --se-index "http://127.0.0.1:$PORT/se/index.html" --fema-base "http://127.0.0.1:$PORT/fema" --from 2015
python3 - "$T" <<'PY'
import json, sys, pathlib
r = pathlib.Path(sys.argv[1]); o = r / "out" / "models" / "losses"
ev = json.load(open(r / "events.json"))
ian = next(e for e in ev["events"] if e["name"].startswith("Hurricane Ian"))
assert ian["figures"][0]["value"] == 119600000000 and ian["figures"][0]["nominal"] == 112900000000, ian["figures"][0]
assert any(f["src"] == "floir" and f["value"] == 22235966358 for f in ian["figures"]), "Florida insured figure attached to Ian"
assert ian["tracks"] == [{"name": "IAN", "year": 2022}]
fi = next(e for e in ev["events"] if e["name"].startswith("Hurricanes Frances"))
assert [t["name"] for t in fi["tracks"]] == ["FRANCES", "IVAN"], fi["tracks"]
assert next(e for e in ev["events"] if "Mawar" in e["name"])["tracks"][0]["name"] == "MAWAR"
regions = {e["region"] for e in ev["events"]}
assert regions == {"US", "CA", "EU", "JP"}, regions
assert all(f["src"] in ev["sources"] for e in ev["events"] for f in e["figures"])
ok = json.load(open(o / "se" / "OK.json"))
row = {tuple(x[:2]): x for x in ok["C"]["027"]}
assert row[(2020, 6)][2] == 3000000 and row[(2020, 6)][3] == 10000 and row[(2020, 6)][4] == 2 and row[(2020, 6)][5] == 1, ok   # Severe Storm group, tornado + hail
la = json.load(open(o / "se" / "LA.json")); assert la["Z"]["073"][0][1] == 0 and la["Z"]["073"][0][2] == 1200000000, la   # zone, Tropical Cyclone
assert not (o / "se" / "TX.json").exists(), "events with no damage are skipped"
nf = json.load(open(o / "nfip" / "LA.json")); assert nf["023"] == [[2020, 3, 3150000]], nf
nt = json.load(open(o / "nfip" / "TX.json")); assert nt["245"] == [[2020, 1, 400000]], nt
evs = json.load(open(o / "nfip-events.json"))["events"]
assert evs[0]["event"] == "Hurricane Laura" and evs[0]["paid"] == 3550000 and evs[0]["states"][0] == ["LA", 3150000] and evs[0]["first"] == "2020-08-27", evs
meta = json.load(open(o / "meta.json")); assert meta["nfip"]["entity"] == "NfipClaims" and meta["storm_events"]["years"] == [2020, 2020], meta
dc = json.load(open(o / "decl" / "OK.json")); assert dc["027"] == [["2013-05-20", "Severe Storm", "Severe Storms, Tornadoes", 4117, "DR"]] and dc["000"][0][4] == "EM", dc
pf = json.load(open(o / "nfip-pif.json")); assert pf["LA"]["023"] == [1500, 0.3123, 4800] and pf["as_of"] == "2025-06-30", pf
print("loss pipeline test passed: NOAA file layout, Florida figures, track names, Storm Events by county and zone, NFIP by county and event, declarations, NFIP take-up")
PY
