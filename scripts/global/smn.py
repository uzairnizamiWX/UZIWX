#!/usr/bin/env python3
"""Mexico's official weather alerts from the Servicio Meteorológico Nacional (SMN, CONAGUA), for the map.

Reads SMN's public CAP feed (the one registered with the WMO Register of Alerting Authorities and listed by
WMO's Severe Weather Information Centre), follows each item to its CAP message, keeps unexpired ones,
and writes one small file: models/global/smn.json (served at /data/models/global/smn.json), with each
alert's states (matched by name to data/geo/mexico-states.geojson) and its own polygons when it has them.

  python scripts/global/smn.py --out local:/tmp/mx
  python scripts/global/smn.py --out r2

Levels follow CAP severity: 1 minor, 2 moderate, 3 severe, 4 extreme. The text stays in Spanish, as issued.
"""
import argparse
import datetime as dt
import json
import pathlib
import re
import sys
import unicodedata
import urllib.request
import xml.etree.ElementTree as ET

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "models"))
from gfs import LocalStore, R2Store  # noqa: E402

FEEDS = ["https://smn.conagua.gob.mx/tools/PHP/feedsmn/cap.php", "https://correo1.conagua.gob.mx/feedsmn/feedalert.aspx"]
UA = "UziWx (personal, non-commercial weather site)"
LEVEL = {"Minor": 1, "Moderate": 2, "Severe": 3, "Extreme": 4}
STATES = json.load(open(pathlib.Path(__file__).resolve().parents[2] / "data/geo/mexico-states.geojson"))["features"]


def norm(s):
    s = unicodedata.normalize("NFKD", str(s)).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z ]+", " ", s).strip()


ALIASES = {"cdmx": "MX-CMX", "ciudad de mexico": "MX-CMX", "distrito federal": "MX-CMX", "estado de mexico": "MX-MEX", "edomex": "MX-MEX",
           "coahuila de zaragoza": "MX-COA", "michoacan de ocampo": "MX-MIC", "veracruz de ignacio de la llave": "MX-VER", "baja california norte": "MX-BCN"}
NAMES = sorted([(norm(f["properties"]["name"]), f["properties"]["code"]) for f in STATES] + list(ALIASES.items()), key=lambda x: -len(x[0]))


def states_in(text):
    """State codes named in a text (longest names first, so 'Baja California Sur' wins over 'Baja California')."""
    t, found = " " + norm(text) + " ", []
    for name, code in NAMES:
        if name == "mexico":
            continue      # 'México' alone usually means the country
        if " " + name + " " in t:
            t = t.replace(" " + name + " ", " | ")
            if code not in found:
                found.append(code)
    if re.search(r"\bestado de mexico\b", norm(text)) and "MX-MEX" not in found:
        found.append("MX-MEX")
    return found


def get(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def local(tag):
    return tag.split("}", 1)[-1]


def kids(el, name):
    return [c for c in el if local(c.tag) == name]


def text(el, name):
    c = kids(el, name)
    return (c[0].text or "").strip() if c else ""


def feed_links(raw):
    """RSS or Atom -> CAP message URLs (or inline CAP alerts)."""
    root = ET.fromstring(raw)
    if local(root.tag) == "alert":
        return [root]
    out = []
    for it in root.iter():
        if local(it.tag) not in ("item", "entry"):
            continue
        inline = [c for c in it.iter() if local(c.tag) == "alert"]
        if inline:
            out.append(inline[0]); continue
        for l in kids(it, "link"):
            href = l.get("href") or (l.text or "").strip()
            if href:
                out.append(href); break
    return out


def parse_time(s):
    try:
        return dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


def summarise(alert, now):
    if text(alert, "status") not in ("", "Actual") or text(alert, "msgType") == "Cancel":
        return None
    infos = kids(alert, "info")
    info = next((i for i in infos if text(i, "language").lower().startswith("es")), infos[0] if infos else None)
    if info is None:
        return None
    exp = parse_time(text(info, "expires"))
    if exp and exp < now:
        return None
    areas, polys, codes = [], [], []
    for ar in kids(info, "area"):
        d = text(ar, "areaDesc")
        if d:
            areas.append(d)
        for p in kids(ar, "polygon"):
            pts = [[float(b), float(a)] for a, b in (xy.split(",")[:2] for xy in (p.text or "").split() if "," in xy)]
            if len(pts) >= 4:
                polys.append(pts)
        for g in kids(ar, "geocode"):
            v = text(g, "value")
            if re.fullmatch(r"MX-[A-Z]{3}", v):
                codes.append(v)
    blob = " ".join(areas + [text(info, "headline"), text(info, "description")])
    for c in states_in(" ".join(areas) or blob):
        if c not in codes:
            codes.append(c)
    return {"id": text(alert, "identifier"), "event": text(info, "event")[:120], "level": LEVEL.get(text(info, "severity"), 1),
            "severity": text(info, "severity"), "urgency": text(info, "urgency"), "onset": text(info, "onset") or text(info, "effective") or text(alert, "sent"),
            "expires": text(info, "expires"), "headline": text(info, "headline")[:220], "text": text(info, "description")[:700],
            "web": text(info, "web"), "areas": areas[:12], "states": codes, "polygons": polys[:20]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/mx")
    ap.add_argument("--feed", default="", help="feed URL (tests point this at a local server)")
    a = ap.parse_args()
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    now = dt.datetime.now(dt.timezone.utc)
    raw, used, errs = None, None, []
    for f in ([a.feed] if a.feed else FEEDS):
        try:
            raw, used = get(f), f
            break
        except Exception as e:  # noqa: BLE001
            errs.append(f"{f}: {e}")
    if raw is None:
        raise SystemExit("SMN feed not reachable: " + "; ".join(errs))
    alerts, failed = [], 0
    base = used.rsplit("/", 1)[0] + "/"
    for x in feed_links(raw):
        try:
            el = x if not isinstance(x, str) else ET.fromstring(get(x if re.match(r"https?:", x) else base + x))
            w = summarise(el, now)
            if w:
                alerts.append(w)
        except Exception as e:  # noqa: BLE001
            failed += 1
            print("  skipped one message:", e)
    seen, uniq = set(), []
    for w in sorted(alerts, key=lambda w: (-w["level"], w["onset"])):
        if w["id"] and w["id"] in seen:
            continue
        seen.add(w["id"]); uniq.append(w)
    by_state = {}
    for w in uniq:
        for c in w["states"]:
            by_state[c] = max(by_state.get(c, 0), w["level"])
    doc = {"generated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "source": "Servicio Meteorológico Nacional (CONAGUA), CAP feed " + used,
           "alerts": uniq[:200], "states": by_state, "failed": failed, "version": 1}
    store.put("models/global/smn.json", json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode(), "application/json", "public, max-age=300")
    print(f"done: {len(uniq)} alerts, {len(by_state)} states, {failed} messages skipped")


if __name__ == "__main__":
    main()
