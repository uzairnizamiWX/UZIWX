#!/usr/bin/env python3
"""SPC severe weather reports: the official database (tornadoes 1950 on, hail and wind 1955 on) plus this
year's preliminary daily reports, written as one compact JSON file per type and year under models/hist/spc/.

  python scripts/hist/spc.py --out local:/tmp/hist           # everything
  python scripts/hist/spc.py --out r2 --recent-days 10        # weekly update: rebuild this year's daily reports

Files: models/hist/spc/<torn|hail|wind>/<year>.json with parallel arrays, and models/hist/spc/index.json.
Times are UTC epoch seconds. Database: https://www.spc.noaa.gov/wcm/ ; daily: /climo/reports/. US public domain.
"""
import argparse
import csv
import datetime as dt
import io
import json
import re
import sys
import zipfile
import pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from common import http, store_for  # noqa: E402

WCM = "https://www.spc.noaa.gov/wcm/"
DAILY = "https://www.spc.noaa.gov/climo/reports/{d:%y%m%d}_rpts_filtered.csv"
TYPES = ("torn", "hail", "wind")


def db_links(page, base=WCM):
    """Database CSV/zip links on the WCM page for each type (newest span wins)."""
    links = re.findall(r'href="([^"]+\.(?:csv|zip))"', page, re.I)
    pats = {"torn": r"\d{4}-\d{4}_actual_tornadoes\.csv$", "hail": r"\d{4}-\d{4}_hail\.(csv|zip|csv\.zip)$", "wind": r"\d{4}-\d{4}_wind\.(csv|zip|csv\.zip)$"}
    pick = {}
    for t, pat in pats.items():
        c = [l for l in links if re.search(pat, l, re.I)]
        if c:
            u = sorted(c, key=lambda l: re.search(r"(\d{4})-(\d{4})", l).group(2))[-1]
            pick[t] = u if u.startswith("http") else base.rsplit("/", 1)[0] + "/" + re.sub(r"^(\./|/wcm/)", "", u)
    return pick


def read_csv_bytes(raw):
    if raw[:2] == b"PK":
        z = zipfile.ZipFile(io.BytesIO(raw))
        raw = z.read(next(n for n in z.namelist() if n.lower().endswith(".csv")))
    return list(csv.DictReader(io.StringIO(raw.decode("latin-1"))))


def db_rows(rows, kind):
    """Database rows -> report dicts. tz 3 = CST (UTC-6), 9 = GMT; mag -9 = unknown."""
    out = []
    for r in rows:
        try:
            y, m, d = int(r["yr"]), int(r["mo"]), int(r["dy"])
            hh, mm = (r.get("time") or "00:00:00").split(":")[:2]
            off = 0 if str(r.get("tz", "3")).strip() == "9" else 6
            t = dt.datetime(y, m, d, int(hh), int(mm), tzinfo=dt.timezone.utc) + dt.timedelta(hours=off)
            slat, slon = float(r["slat"]), float(r["slon"])
        except (KeyError, ValueError):
            continue
        if not slat or not slon:
            continue
        rec = {"t": int(t.timestamp()), "lat": slat, "lon": slon, "mag": float(r.get("mag") or -9), "st": r.get("st", ""),
               "inj": int(float(r.get("inj") or 0)), "fat": int(float(r.get("fat") or 0))}
        if kind == "torn":
            try:
                el, eo = float(r.get("elat") or 0), float(r.get("elon") or 0)
            except ValueError:
                el = eo = 0
            rec.update(elat=el or slat, elon=eo or slon, len=float(r.get("len") or 0), wid=float(r.get("wid") or 0))
        out.append(rec)
    return out


def daily_rows(text, day):
    """Daily filtered CSV (three sections: tornado, wind, hail; times HHMM UTC from 12Z) -> {type: [reports]}."""
    out = {k: [] for k in TYPES}
    kind = None
    for line in text.splitlines():
        p = next(csv.reader([line])) if line.strip() else []
        if not p:
            continue
        if p[0] == "Time":
            kind = {"F_Scale": "torn", "Speed": "wind", "Size": "hail"}.get(p[1])
            continue
        if not kind or len(p) < 7:
            continue
        try:
            hhmm = int(p[0]); lat, lon = float(p[5]), float(p[6])
        except ValueError:
            continue
        base = dt.datetime(day.year, day.month, day.day, tzinfo=dt.timezone.utc)
        t = base + dt.timedelta(hours=hhmm // 100, minutes=hhmm % 100)
        if hhmm < 1200:
            t += dt.timedelta(days=1)            # the report day runs 12Z to 12Z
        mag = p[1]
        try:
            mag = float(mag) / (100.0 if kind == "hail" else 1.0)
        except ValueError:
            mag = float(re.sub(r"\D", "", mag) or -9) if kind == "torn" and re.search(r"\d", mag) else -9
        rec = {"t": int(t.timestamp()), "lat": lat, "lon": lon, "mag": mag, "st": p[4], "inj": 0, "fat": 0, "prelim": 1,
               "where": f"{p[2]}, {p[3]} {p[4]}".strip(", "), "note": p[7][:300] if len(p) > 7 else ""}
        if kind == "torn":
            rec.update(elat=lat, elon=lon, len=0, wid=0)
        out[kind].append(rec)
    return out


def columnar(recs):
    keys = sorted({k for r in recs for k in r})
    return {k: [r.get(k) for r in recs] for k in keys} | {"n": len(recs)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/hist")
    ap.add_argument("--recent-days", type=int, default=0, help="only rebuild this year's daily reports for the last N days (merging with the stored file)")
    ap.add_argument("--wcm", default=WCM)
    ap.add_argument("--daily", default=DAILY)
    a = ap.parse_args()
    store = store_for(a.out)
    now = dt.datetime.now(dt.timezone.utc)
    index = json.loads(store.get("models/hist/spc/index.json") or b'{"years":{}}')
    db_last = index.get("db_last_year", 0)

    if not a.recent_days:
        links = db_links(http(a.wcm).decode(errors="replace"), a.wcm)
        print("database files:", links)
        for kind, url in links.items():
            by_year = {}
            for r in db_rows(read_csv_bytes(http(url)), kind):
                by_year.setdefault(dt.datetime.fromtimestamp(r["t"], dt.timezone.utc).year, []).append(r)
            for y, recs in sorted(by_year.items()):
                recs.sort(key=lambda r: r["t"])
                store.put(f"models/hist/spc/{kind}/{y}.json", json.dumps(columnar(recs), separators=(",", ":")).encode(), "application/json", "public, max-age=86400")
                index["years"].setdefault(str(y), {})[kind] = len(recs)
            db_last = max(db_last, max(by_year))
            print(f"  {kind}: {sum(len(v) for v in by_year.values())} reports, {min(by_year)} to {max(by_year)}")
        index["db_last_year"] = db_last

    # preliminary daily reports for the years after the database
    for year in range(db_last + 1, now.year + 1):
        days = [dt.date(year, 1, 1) + dt.timedelta(days=i) for i in range((min(now.date(), dt.date(year, 12, 31)) - dt.date(year, 1, 1)).days + 1)]
        if a.recent_days:
            days = [d for d in days if (now.date() - d).days <= a.recent_days]
        kept = {k: [] for k in TYPES}
        if a.recent_days:   # merge: keep stored reports outside the rebuilt days
            first = int(dt.datetime(days[0].year, days[0].month, days[0].day, 12, tzinfo=dt.timezone.utc).timestamp()) if days else 1 << 40
            for k in TYPES:
                old = json.loads(store.get(f"models/hist/spc/{k}/{year}.json") or b"{}")
                n = old.get("n", 0)
                kept[k] = [{c: old[c][i] for c in old if c != "n"} for i in range(n) if old["t"][i] < first]
        got = 0
        for d in days:
            try:
                rows = daily_rows(http(a.daily.format(d=d)).decode(errors="replace"), d)
            except Exception:  # noqa: BLE001  (no file on quiet days or for today yet)
                continue
            got += 1
            for k in TYPES:
                kept[k] += rows[k]
        for k in TYPES:
            recs = sorted(kept[k], key=lambda r: r["t"])
            store.put(f"models/hist/spc/{k}/{year}.json", json.dumps(columnar(recs), separators=(",", ":")).encode(), "application/json", "public, max-age=3600")
            index["years"].setdefault(str(year), {})[k] = len(recs)
        index["years"][str(year)]["prelim"] = True
        print(f"  {year} preliminary: {got} daily files, " + ", ".join(f"{k} {index['years'][str(year)][k]}" for k in TYPES))
    index["generated"] = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    store.put("models/hist/spc/index.json", json.dumps(index).encode(), "application/json", "no-cache")
    print("done:", len(index["years"]), "years")


if __name__ == "__main__":
    main()
