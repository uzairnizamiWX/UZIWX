"""Unit tests for scripts/tc/tracks.py (no network): a-deck parsing, the BUFR key walk (mocked), GeoJSON."""
import datetime as dt, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import tracks as T

# a-deck: two GFSO runs (newest wins), 34/50 kt radii rows repeat a tau, other techs ignored
adeck = """AL, 09, 2026090100, 03, GFSO,   0, 200N,  600W,  45, 1002, TS,  34, NEQ,
AL, 09, 2026090106, 03, GFSO,   0, 205N,  610W,  50, 1000, TS,  34, NEQ,
AL, 09, 2026090106, 03, GFSO,   0, 205N,  610W,  50, 1000, TS,  50, NEQ,
AL, 09, 2026090106, 03, GFSO,  12, 215N,  630W,  65,  990, HU,  34, NEQ,
AL, 09, 2026090106, 03, GFSO,  24, 225N,  650W,  85,  975, HU,  34, NEQ,
AL, 09, 2026090106, 03, OFCL,  24, 225N,  650W,  85,  975, HU,  34, NEQ,
EP, 91, 2026090106, 03, AVNO,   0, 120N, 1050W,  25, 1008, LO,   0,    ,
EP, 91, 2026090106, 03, AVNO,  12, 125N, 1060W,  30, 1006, TD,   0,    ,
"""
g = T.parse_adeck(adeck)
by = {t["storm"]: t for t in g}
assert set(by) == {"09L", "91E"}, by.keys()
assert by["09L"]["init"].hour == 6 and [p[0] for p in by["09L"]["pts"]] == [0, 12, 24]
assert by["09L"]["pts"][2][1:3] == (-65.0, 22.5) and by["91E"]["genesis"] is True

# BUFR walk: a mocked message with ECMWF's key layout (51 members, 2 forecast steps, genesis id 71)
n = 51
keys = {"stormIdentifier": "71", "longStormName": "", "year": 2026, "month": 9, "day": 1, "hour": 0, "minute": 0,
        "ensembleMemberNumber": list(range(1, n + 1)),
        "#2#latitude": [15.0] * n, "#2#longitude": [300.0] * n,
        "#1#pressureReducedToMeanSeaLevel": [100800.0] * n, "#1#windSpeedAt10M": [12.0] * n,
        "#1#timePeriod": 6, "#4#latitude": [15.5] * n, "#4#longitude": [299.0] * n,
        "#2#pressureReducedToMeanSeaLevel": [100500.0] * n, "#2#windSpeedAt10M": [15.0] * n,
        "#2#timePeriod": 12, "#6#latitude": [16.0] * (n - 1) + [-1e100], "#6#longitude": [298.0] * n,
        "#3#pressureReducedToMeanSeaLevel": [100000.0] * n, "#3#windSpeedAt10M": [20.0] * n}
tr = T.decode_message(lambda k: keys[k], lambda k: k in keys)
assert len(tr) == 51
det = [t for t in tr if t["kind"] == "det"]
assert len(det) == 1 and det[0]["member"] == 51 and det[0]["genesis"] is True
assert len(det[0]["pts"]) == 2, "missing position at the last step is dropped for member 51"
assert tr[0]["pts"][1] == (6, -61.0, 15.5, 1005.0, 15.0 * T.MS_TO_KT)

gj = T.to_geojson(tr + g, {"test": True})
lines = [f for f in gj["features"] if f["geometry"]["type"] == "LineString"]
pts = [f for f in gj["features"] if f["geometry"]["type"] == "Point"]
assert len(lines) == 53 and len(pts) == 2 + 3 + 2, (len(lines), len(pts))
assert {s["storm"] for s in gj["properties"]["storms"]} == {"71", "09L", "91E"}
assert [p["properties"]["cat"] for p in pts if p["properties"]["storm"] == "09L"] == ["TS", "C1", "C2"]
assert lines[0]["properties"]["lead"] == [0, 6, 12] and all("t_ms" in p["properties"] for p in pts)
ns = T.nhc_storms(json.dumps({"activeStorms": [{"id": "al092026", "name": "Irma", "classification": "HU", "intensity": "130", "pressure": "929",
    "latitudeNumeric": 18.1, "longitudeNumeric": -63.3, "publicAdvisory": {"url": "https://x/adv"}, "forecastGraphics": {"url": "https://x/g"}}]}))
assert ns[0]["intensity"] == 130 and ns[0]["lon"] == -63.3 and ns[0]["advisory"] == "https://x/adv" and ns[0]["graphics"] == "https://x/g"
print("tc tracks test passed: a-deck newest run and radii rows, 51-member BUFR walk, genesis flag, categories")
