#!/usr/bin/env python3
"""Model tropical cyclone forecast tracks for every basin (Atlantic, Pacific, Indian Ocean, Southern Hemisphere).

  python scripts/tc/tracks.py --out local:/tmp/tc
  python scripts/tc/tracks.py --out r2           # writes models/tc/latest.json, served at /data/models/tc/

Sources (both public, no key):
- ECMWF: tropical cyclone track archive on AWS (s3://ecmwf-static-datasets/tropical-cyclone-tracks/), BUFR
  sequence 316082, one file per cycle with every ensemble member plus the deterministic forecast. Includes
  developing lows not yet designated by a warning centre (storm identifiers 70 and up). CC BY 4.0.
- GFS: NHC model guidance files (a-decks, ftp.nhc.noaa.gov/atcf/aid_public/), GFS tracker (GFSO / AVNO)
  for designated storms and invests. US public domain.

Output: one GeoJSON FeatureCollection. LineStrings per track (model, kind det|ens, storm, name, init),
Points along deterministic tracks (time, lead, wind_kt, mslp_hpa, cat).
"""
import argparse
import datetime as dt
import gzip
import json
import math
import pathlib
import re
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "models"))
from gfs import LocalStore, R2Store, http  # noqa: E402

ECMWF_S3 = "https://ecmwf-static-datasets.s3.amazonaws.com"
NHC_CURRENT = "https://www.nhc.noaa.gov/CurrentStorms.json"
NHC_AIDS = "https://ftp.nhc.noaa.gov/atcf/aid_public"
REGION = {"lon_min": -180.0, "lon_max": 180.0, "lat_min": -60.0, "lat_max": 65.0}   # all basins (was North America only before v0.5)
GFS_TECHS = ("GFSO", "AVNO")
MS_TO_KT = 1.943844


def cat_of(kt):
    if kt is None:
        return "?"
    for lim, c in [(34, "TD"), (64, "TS"), (83, "C1"), (96, "C2"), (113, "C3"), (137, "C4")]:
        if kt < lim:
            return c
    return "C5"


def in_region(pts):
    return any(REGION["lat_min"] <= la <= REGION["lat_max"] and REGION["lon_min"] <= lo <= REGION["lon_max"] for lo, la in pts)


def lon180(lo):
    return ((lo + 180.0) % 360.0) - 180.0


# ---------------- ECMWF (BUFR 316082) ----------------
def ecmwf_latest_key(now):
    """Newest track file in this month's or last month's folder of the public archive."""
    keys = []
    for d in (now, now.replace(day=1) - dt.timedelta(days=1)):
        prefix = f"tropical-cyclone-tracks/{d:%Y}/{d:%m}/"
        xml = http(f"{ECMWF_S3}/?list-type=2&prefix={prefix}").decode()
        keys += re.findall(r"<Key>([^<]+\.bufr)</Key>", xml)
        if keys:
            break
    if not keys:
        raise RuntimeError("no ECMWF track files listed")
    # names carry the base time: ..._tf_YYYYMMDDTHHMMSSZ_...
    return max(keys, key=lambda k: re.search(r"_tf_(\d{8}T\d{6}Z)", k).group(1))


def _arr(get, key, n):
    v = get(key)
    v = list(v) if hasattr(v, "__len__") and not isinstance(v, str) else [v]
    if len(v) == 1 and n > 1:
        v = v * n
    return [None if x is None or (isinstance(x, float) and (x != x or abs(x) > 1e90)) else x for x in v]


def decode_message(get, has):
    """One BUFR message (one storm, one subset per ensemble member) -> list of tracks.
    get(key) returns a value or array; has(key) says whether a key exists. Rank pattern after ECMWF's
    bufr_read_tropical_cyclone example: step i uses #(2i+2)#latitude/longitude for the centre,
    #(i+1)#pressureReducedToMeanSeaLevel and #(i+1)#windSpeedAt10M."""
    storm = str(get("stormIdentifier")).strip()
    try:
        name = str(get("longStormName")).strip()
    except Exception:  # noqa: BLE001
        name = ""
    base = dt.datetime(int(get("year")), int(get("month")), int(get("day")), int(get("hour")), int(get("minute")), tzinfo=dt.timezone.utc)
    members = [int(m) if m is not None else 0 for m in _arr(get, "ensembleMemberNumber", 1)]
    n = len(members)
    # analysis position (step 0)
    tracks = [{"member": members[k], "pts": []} for k in range(n)]
    la0, lo0 = _arr(get, "#2#latitude", n), _arr(get, "#2#longitude", n)
    p0, w0 = _arr(get, "#1#pressureReducedToMeanSeaLevel", n), _arr(get, "#1#windSpeedAt10M", n)
    for k in range(n):
        if la0[k] is not None and lo0[k] is not None:
            tracks[k]["pts"].append((0, lo0[k], la0[k], p0[k], w0[k]))
    i = 1
    while has("#%d#timePeriod" % i):
        tp = _arr(get, "#%d#timePeriod" % i, 1)[0]
        r1 = i * 2 + 2
        la, lo = _arr(get, "#%d#latitude" % r1, n), _arr(get, "#%d#longitude" % r1, n)
        pr, wd = _arr(get, "#%d#pressureReducedToMeanSeaLevel" % (i + 1), n), _arr(get, "#%d#windSpeedAt10M" % (i + 1), n)
        for k in range(n):
            if tp is not None and la[k] is not None and lo[k] is not None:
                tracks[k]["pts"].append((int(tp), lo[k], la[k], pr[k], wd[k]))
        i += 1
    out = []
    for t in tracks:
        if len(t["pts"]) < 2:
            continue
        det = t["member"] in (51, 52) if n > 1 else True   # 51 = control (ex-HRES) after 50r1; 52 = HRES before
        out.append({"model": "ECMWF", "kind": "det" if det else "ens", "storm": storm, "name": name,
                    "genesis": storm.isdigit() and int(storm) >= 70, "init": base, "member": t["member"],
                    "pts": [(h, lon180(lo), la, None if p is None else p / 100.0, None if w is None else w * MS_TO_KT)
                            for h, lo, la, p, w in t["pts"]]})
    return out


def ecmwf_tracks(path):
    import eccodes
    tracks, msgs, bad = [], 0, 0
    with open(path, "rb") as f:
        while True:
            h = eccodes.codes_bufr_new_from_file(f)
            if h is None:
                break
            msgs += 1
            try:
                eccodes.codes_set(h, "unpack", 1)
                get = lambda k, h=h: (eccodes.codes_get_array(h, k) if eccodes.codes_get_size(h, k) > 1 else eccodes.codes_get(h, k))
                has = lambda k, h=h: bool(eccodes.codes_is_defined(h, k))
                tracks += decode_message(get, has)
            except Exception as e:  # noqa: BLE001
                bad += 1
                if bad <= 3:
                    print(f"  ECMWF message {msgs}: {e}")
            finally:
                eccodes.codes_release(h)
    print(f"  ECMWF: {msgs} messages, {bad} unreadable, {len(tracks)} tracks worldwide")
    return tracks


# ---------------- GFS via NHC a-decks ----------------
def parse_adeck(text, techs=GFS_TECHS):
    """ATCF a-deck lines -> the newest forecast of each tech in techs."""
    rows = {}
    for line in text.splitlines():
        p = [x.strip() for x in line.split(",")]
        if len(p) < 9 or p[4] not in techs:
            continue
        try:
            init = dt.datetime.strptime(p[2], "%Y%m%d%H").replace(tzinfo=dt.timezone.utc)
            tau = int(p[5])
            la = int(p[6][:-1]) / 10.0 * (1 if p[6][-1] == "N" else -1)
            lo = int(p[7][:-1]) / 10.0 * (-1 if p[7][-1] == "W" else 1)
            vmax = int(p[8]) if p[8] else None
            mslp = int(p[9]) if len(p) > 9 and p[9] and int(p[9]) > 0 else None
        except ValueError:
            continue
        rows.setdefault((p[0] + p[1], p[4], init), {})[tau] = (tau, lo, la, mslp, vmax)   # one row per tau (34/50/64 kt radii repeat it)
    newest = {}
    for (storm, tech, init), pts in rows.items():
        if storm not in newest or init > newest[storm][1]:
            newest[storm] = (tech, init, pts)
    out = []
    for storm, (tech, init, pts) in newest.items():
        p = [pts[k] for k in sorted(pts)]
        if len(p) >= 2:
            sid = storm[2:4] + {"AL": "L", "EP": "E", "CP": "C"}.get(storm[:2], storm[:2])
            out.append({"model": "GFS", "kind": "det", "storm": sid, "name": "", "genesis": int(storm[2:4]) >= 90,
                        "init": init, "member": 0, "pts": p})
    return out


def gfs_tracks(now, days=3):
    html = http(NHC_AIDS + "/").decode(errors="replace")
    files = re.findall(r'href="(a(?:al|ep|cp)\d{2}%d\.dat\.gz)"[^\n]*?(\d{2}-\w{3}-\d{4} \d{2}:\d{2})' % now.year, html)
    recent = []
    for name, stamp in files:
        try:
            t = dt.datetime.strptime(stamp, "%d-%b-%Y %H:%M").replace(tzinfo=dt.timezone.utc)
        except ValueError:
            continue
        if now - t < dt.timedelta(days=days):
            recent.append(name)
    tracks = []
    for name in sorted(set(recent)):
        try:
            tracks += parse_adeck(gzip.decompress(http(f"{NHC_AIDS}/{name}")).decode(errors="replace"))
        except Exception as e:  # noqa: BLE001
            print(f"  a-deck {name}: {e}")
    print(f"  GFS: {len(recent)} recent a-decks, {len(tracks)} tracks")
    return tracks


# ---------------- NHC active storms ----------------
def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def nhc_storms(raw):
    """CurrentStorms.json -> compact list with position, intensity and the storm's NHC page links."""
    out = []
    for s in (json.loads(raw).get("activeStorms") or []):
        url = lambda k: (s.get(k) or {}).get("url") if isinstance(s.get(k), dict) else None
        out.append({"id": s.get("id"), "name": s.get("name"), "classification": s.get("classification"),
                    "intensity": _num(s.get("intensity")), "pressure": _num(s.get("pressure")),
                    "lat": _num(s.get("latitudeNumeric")), "lon": _num(s.get("longitudeNumeric")),
                    "movementDir": s.get("movementDir"), "movementSpeed": s.get("movementSpeed"), "lastUpdate": s.get("lastUpdate"),
                    "advisory": url("publicAdvisory"), "discussion": url("forecastDiscussion"),
                    "graphics": url("forecastGraphics") or "https://www.nhc.noaa.gov/"})
    return out


# ---------------- GeoJSON ----------------
def unwrap(coords):
    """Keep a track continuous across the 180th meridian (West Pacific storms), so it is not drawn across the map."""
    out = [list(coords[0])] if coords else []
    for lo, la in coords[1:]:
        prev = out[-1][0]
        while lo - prev > 180:
            lo -= 360
        while lo - prev < -180:
            lo += 360
        out.append([round(lo, 2), la])
    return [tuple(c) for c in out]


def to_geojson(tracks, sources):
    feats, storms = [], {}
    for t in tracks:
        coords = [(round(lo, 2), round(la, 2)) for _, lo, la, _, _ in t["pts"]]
        if not in_region(coords):
            continue
        coords = unwrap(coords)
        init = t["init"].strftime("%Y-%m-%dT%H:%MZ")
        winds = [w for *_, w in t["pts"] if w is not None]
        props = {"model": t["model"], "kind": t["kind"], "storm": t["storm"], "name": t["name"], "genesis": t["genesis"],
                 "init": init, "member": t["member"], "maxwind_kt": round(max(winds)) if winds else None,
                 "t0": int(t["init"].timestamp() * 1000), "lead": [h for h, *_ in t["pts"]]}   # lead hours per vertex, for drawing by time
        feats.append({"type": "Feature", "properties": props, "geometry": {"type": "LineString", "coordinates": coords}})
        k = (t["model"], t["storm"])
        s = storms.setdefault(k, {"model": t["model"], "storm": t["storm"], "name": t["name"], "genesis": t["genesis"], "init": init, "members": 0})
        s["members"] += 1
        if t["kind"] == "det":
            for h, lo, la, p, w in t["pts"]:
                vt = (t["init"] + dt.timedelta(hours=h)).strftime("%Y-%m-%dT%H:%MZ")
                feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(lo, 2), round(la, 2)]},
                              "properties": {"model": t["model"], "storm": t["storm"], "name": t["name"], "genesis": t["genesis"],
                                             "init": init, "t": vt, "t_ms": int((t["init"] + dt.timedelta(hours=h)).timestamp() * 1000), "lead_h": h, "wind_kt": None if w is None else round(w),
                                             "mslp_hpa": None if p is None else round(p), "cat": cat_of(w)}})
    return {"type": "FeatureCollection", "features": feats,
            "properties": {"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
                           "region": REGION, "sources": sources, "storms": list(storms.values())}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/tc")
    ap.add_argument("--ecmwf-file", default="", help="local BUFR file instead of downloading (testing)")
    ap.add_argument("--adeck", default="", help="local a-deck text file instead of NHC (testing)")
    ap.add_argument("--skip-ecmwf", action="store_true")
    ap.add_argument("--skip-gfs", action="store_true")
    a = ap.parse_args()
    now = dt.datetime.now(dt.timezone.utc)
    tracks, sources = [], {}
    if not a.skip_ecmwf:
        try:
            path = a.ecmwf_file
            if not path:
                key = ecmwf_latest_key(now)
                sources["ecmwf"] = key.rsplit("/", 1)[-1]
                path = pathlib.Path(tempfile.gettempdir()) / "ecmwf_tracks.bufr"
                path.write_bytes(http(f"{ECMWF_S3}/{key}"))
            tracks += ecmwf_tracks(path)
        except Exception as e:  # noqa: BLE001
            print(f"  ECMWF tracks unavailable: {e}")
    if not a.skip_gfs:
        try:
            tracks += parse_adeck(open(a.adeck).read()) if a.adeck else gfs_tracks(now)
            sources["gfs"] = "NHC a-decks"
        except Exception as e:  # noqa: BLE001
            print(f"  GFS tracks unavailable: {e}")
    gj = to_geojson(tracks, sources)
    try:
        gj["properties"]["nhc"] = nhc_storms(http(NHC_CURRENT))
        print(f"  NHC: {len(gj['properties']['nhc'])} active storms")
    except Exception as e:  # noqa: BLE001
        gj["properties"]["nhc"] = []
        print(f"  NHC active storms unavailable: {e}")
    st = gj["properties"]["storms"]
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    store.put("models/tc/latest.json", json.dumps(gj, separators=(",", ":")).encode(), "application/json", "no-cache")
    print(f"done: {len(st)} systems worldwide: " +
          (", ".join(f"{s['model']} {s['storm']}{' ' + s['name'] if s['name'] else ''} ({s['members']} tracks)" for s in st) or "none right now"))


if __name__ == "__main__":
    main()
