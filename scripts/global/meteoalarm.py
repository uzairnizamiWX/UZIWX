#!/usr/bin/env python3
"""Europe's official weather warnings from MeteoAlarm (EUMETNET), summarised for the map.

Reads each member country's public CAP feed (feeds.meteoalarm.org, JSON), keeps one language
per warning (English when offered), drops expired ones, merges repeats of the same warning across
areas, and writes one small file: models/global/meteoalarm.json (served at
/data/models/global/meteoalarm.json). The browser colours each country by its highest awareness
level and lists the warnings when the country is clicked.

  python scripts/global/meteoalarm.py --out local:/tmp/eu
  python scripts/global/meteoalarm.py --out r2

MeteoAlarm's awareness levels: 1 green (none), 2 yellow (be aware), 3 orange (be prepared),
4 red (take action).
"""
import argparse
import datetime as dt
import json
import pathlib
import re
import sys
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "models"))
from gfs import LocalStore, R2Store  # noqa: E402

FEED = "https://feeds.meteoalarm.org/api/v1/warnings/feeds-{slug}"
# ISO 3166 code -> MeteoAlarm feed name (alternatives tried in order)
COUNTRIES = {
    "AT": ["austria"], "BE": ["belgium"], "BA": ["bosnia-herzegovina", "bosnia-and-herzegovina"], "BG": ["bulgaria"],
    "HR": ["croatia"], "CY": ["cyprus"], "CZ": ["czechia", "czech-republic"], "DK": ["denmark"], "EE": ["estonia"],
    "FI": ["finland"], "FR": ["france"], "DE": ["germany"], "GR": ["greece"], "HU": ["hungary"], "IS": ["iceland"],
    "IE": ["ireland"], "IL": ["israel"], "IT": ["italy"], "LV": ["latvia"], "LT": ["lithuania"], "LU": ["luxembourg"],
    "MT": ["malta"], "MD": ["moldova", "republic-of-moldova"], "ME": ["montenegro"], "NL": ["netherlands"],
    "MK": ["republic-of-north-macedonia", "north-macedonia"], "NO": ["norway"], "PL": ["poland"], "PT": ["portugal"],
    "RO": ["romania"], "RS": ["serbia"], "SK": ["slovakia"], "SI": ["slovenia"], "ES": ["spain"], "SE": ["sweden"],
    "CH": ["switzerland"], "UA": ["ukraine"], "GB": ["united-kingdom"],
}
LEVEL_WORDS = {"green": 1, "yellow": 2, "orange": 3, "red": 4}
SEVERITY_LEVEL = {"Minor": 1, "Moderate": 2, "Severe": 3, "Extreme": 4}
UA = "UziWx (personal, non-commercial weather site)"


def get(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def param(info, name):
    for p in info.get("parameter") or []:
        if str(p.get("valueName", "")).lower() == name:
            return str(p.get("value", ""))
    return ""


def level_of(info):
    """Awareness level 1 to 4 from the awareness_level parameter ("3; orange; Severe"), else severity."""
    v = param(info, "awareness_level")
    m = re.match(r"\s*(\d)", v)
    if m:
        return int(m.group(1))
    for w, n in LEVEL_WORDS.items():
        if w in v.lower():
            return n
    return SEVERITY_LEVEL.get(info.get("severity"), 1)


def type_of(info):
    v = param(info, "awareness_type")                 # "1; Wind"
    return v.split(";", 1)[1].strip() if ";" in v else (v or info.get("event", "")).strip()


def pick_info(alert):
    infos = alert.get("info") or []
    for i in infos:
        if str(i.get("language", "")).lower().startswith("en"):
            return i
    return infos[0] if infos else None


def parse_time(s):
    try:
        return dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


def summarise(items, now):
    """Items from one country's feed -> list of merged, unexpired warnings, most severe first."""
    merged = {}
    for it in items or []:
        a = it.get("alert") or it
        if a.get("msgType") == "Cancel" or a.get("status", "Actual") != "Actual":
            continue
        info = pick_info(a)
        if not info:
            continue
        exp = parse_time(info.get("expires"))
        if exp and exp < now:
            continue
        lvl = level_of(info)
        if lvl < 2:
            continue
        areas = [str(x.get("areaDesc", "")).strip() for x in info.get("area") or [] if x.get("areaDesc")]
        key = (type_of(info), lvl, info.get("onset"), info.get("expires"))
        w = merged.get(key)
        if not w:
            w = merged[key] = {"type": type_of(info), "event": str(info.get("event", ""))[:120], "level": lvl,
                               "onset": info.get("onset"), "expires": info.get("expires"),
                               "headline": str(info.get("headline", ""))[:200],
                               "text": str(info.get("description", ""))[:600], "web": info.get("web") or "", "areas": []}
        for ar in areas:
            if ar not in w["areas"]:
                w["areas"].append(ar)
    out = sorted(merged.values(), key=lambda w: (-w["level"], w["onset"] or ""))
    for w in out:
        w["n_areas"] = len(w["areas"])
        w["areas"] = w["areas"][:12]
    return out[:150]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/eu")
    ap.add_argument("--feed", default=FEED, help="feed URL template with {slug} (tests point this at a local server)")
    a = ap.parse_args()
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    now = dt.datetime.now(dt.timezone.utc)
    countries, failed = {}, []
    for iso, slugs in COUNTRIES.items():
        items = None
        for slug in slugs:
            try:
                j = get(a.feed.format(slug=slug))
                items = j.get("warnings", j) if isinstance(j, dict) else j
                break
            except Exception as e:  # noqa: BLE001
                err = f"{type(e).__name__}: {e}"
        if items is None:
            failed.append(f"{iso} ({err})")
            continue
        ws = summarise(items, now)
        countries[iso] = {"max": max([w["level"] for w in ws] or [1]), "n": len(ws), "warnings": ws}
        print(f"{iso}: {len(ws)} warnings, highest level {countries[iso]['max']}")
    if len(countries) < len(COUNTRIES) / 2:
        raise SystemExit(f"too many feeds failed ({len(failed)}): " + "; ".join(failed[:6]))
    doc = {"generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "source": "MeteoAlarm (EUMETNET), https://meteoalarm.org",
           "countries": countries, "failed": failed, "version": 1}
    store.put("models/global/meteoalarm.json", json.dumps(doc, separators=(",", ":")).encode(), "application/json", "public, max-age=300")
    if failed:
        print("feeds that failed:", "; ".join(failed))
    print(f"done: {len(countries)} countries")


if __name__ == "__main__":
    main()
