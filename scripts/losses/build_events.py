#!/usr/bin/env python3
"""Builds data/losses/events.json for the Losses menu: every NOAA U.S. billion-dollar disaster 1980-2024 plus the
hand-entered official figures in scripts/losses/curated.json (US 2025 on, Canada, Europe, Japan, and official insured
figures attached to NOAA events).

  python scripts/losses/build_events.py --noaa events-US-1980-2024.csv --out data/losses/events.json
  python scripts/losses/build_events.py --out data/losses/events.json          (downloads the NOAA file)

The NOAA file can be NCEI's own events-US-1980-2024.csv (header rows, then Name, Disaster, Begin Date, End Date,
CPI-Adjusted Cost, Unadjusted Cost, Deaths) or the datahub.io mirror (name, type, start_date, ...). Public domain.
Every figure in the output keeps its source, as-of date and kind (economic, insured, insured_paid).
"""
import argparse
import csv
import datetime as dt
import io
import json
import os
import re
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
NOAA_URLS = ["https://www.ncei.noaa.gov/access/billions/events-US-1980-2024.csv",
             "https://raw.githubusercontent.com/datasets/us-billion-dollar-disasters/main/data/events.csv"]
PERILS = ["Tropical Cyclone", "Severe Storm", "Flooding", "Winter Storm", "Windstorm", "Wildfire", "Drought", "Freeze"]


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "UziWx losses builder (personal, non-commercial)"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8-sig", "replace")


def ymd(s):
    s = str(s).strip()
    if re.fullmatch(r"\d{8}", s):
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    return s[:10]


def read_noaa(text):
    """Rows from either the NCEI file (has a few title lines first) or the mirror."""
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if re.match(r'^"?(Name|name)"?,', l)), 0)
    out = []
    for r in csv.DictReader(io.StringIO("\n".join(lines[start:]))):
        k = {re.sub(r"[^a-z]", "", a.lower()): (b or "").strip() for a, b in r.items() if a}
        name = k.get("name")
        if not name:
            continue
        if "costusdmcpiadjusted" in k:
            cpi, raw = float(k["costusdmcpiadjusted"] or 0) * 1e6, float(k["costusdmunadjusted"] or 0) * 1e6
            peril, start_d, end_d = k["type"], k["startdate"], k["enddate"]
        else:
            cpi, raw = float(k.get("cpiadjustedcost") or 0) * 1e6, float(k.get("unadjustedcost") or 0) * 1e6
            peril, start_d, end_d = k.get("disaster"), k.get("begindate"), k.get("enddate")
        out.append({"name": name, "peril": peril, "start": ymd(start_d), "end": ymd(end_d), "cpi": cpi, "raw": raw,
                    "deaths": int(float(k.get("deaths") or 0))})
    return out


def track_names(name, year):
    """'Hurricane Ian (September 2022)' -> [IAN]; 'Hurricanes Frances and Ivan' -> [FRANCES, IVAN]."""
    m = re.match(r"^(?:Hurricanes?|Typhoons?|Tropical Storms?|Tropical Depression|Post-Tropical Cyclone|Remnants of (?:Hurricane|Tropical Storm))\s+(.+?)(?:\s*\(|$)", name)
    if not m:
        return []
    names = re.split(r",\s*|\s+and\s+|\s*&\s*", m.group(1))
    return [{"name": n.strip().upper(), "year": year} for n in names if re.fullmatch(r"[A-Za-z' -]+", n.strip())]


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:60]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--noaa", help="NOAA events CSV (path); downloaded when omitted")
    ap.add_argument("--curated", default=os.path.join(HERE, "curated.json"))
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    if a.noaa:
        text = open(a.noaa, encoding="utf-8-sig").read()
    else:
        text = None
        for u in NOAA_URLS:
            try:
                text = fetch(u)
                print("NOAA file:", u)
                break
            except Exception as e:   # noqa: BLE001
                print("could not read", u, e, file=sys.stderr)
        if text is None:
            sys.exit("no NOAA file")
    cur = json.load(open(a.curated))
    src = cur["sources"]
    noaa = read_noaa(text)
    if len(noaa) < 300:
        sys.exit(f"only {len(noaa)} NOAA events read: check the file")
    events, used = [], set()
    for r in noaa:
        year = int(r["start"][:4])
        e = {"id": "us-" + str(year) + "-" + slug(re.sub(r"\s*\(.*\)$", "", r["name"])), "region": "US", "country": "US", "name": r["name"],
             "peril": r["peril"], "start": r["start"], "end": r["end"], "year": year, "deaths": r["deaths"], "noaa": True,
             "figures": [{"kind": "economic", "value": round(r["cpi"]), "currency": "USD", "dollar_year": 2024, "nominal": round(r["raw"]),
                          "scope": "United States, total direct cost (insured and uninsured)", "src": "noaa", "asof": "2025-05"}]}
        tn = track_names(r["name"], year)
        if tn:
            e["tracks"] = tn
        for i, f in enumerate(cur["attach"]):
            if f["year"] == year and r["name"].startswith(f["match"] + " ") or f["year"] == year and r["name"] == f["match"]:
                fig = {k: v for k, v in f.items() if k not in ("match", "year")}
                e["figures"].append(fig)
                used.add(i)
        events.append(e)
    missed = [f["match"] + " " + str(f["year"]) for i, f in enumerate(cur["attach"]) if i not in used]
    if missed:
        print("WARNING: no NOAA event for", ", ".join(missed), file=sys.stderr)
    for c in cur["events"]:
        e = dict(c)
        e["year"] = int(e["start"][:4])
        if "track" in e:
            e["tracks"] = [e.pop("track")]
        events.append(e)
    for e in events:
        if e["peril"] not in PERILS:
            sys.exit(f"unknown peril {e['peril']} in {e['name']}")
        for f in e["figures"]:
            if f["src"] not in src:
                sys.exit(f"unknown source {f['src']} in {e['name']}")
            if f["kind"] not in ("economic", "insured", "insured_paid"):
                sys.exit(f"unknown kind {f['kind']} in {e['name']}")
    events.sort(key=lambda e: (e["start"], e["name"]))
    out = {"generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), "perils": PERILS, "sources": src,
           "annual": cur.get("annual", {}), "reference": cur.get("reference", []), "events": events}
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    by = {}
    for e in events:
        by[e["region"]] = by.get(e["region"], 0) + 1
    print(f"done: {len(events)} events {by}, {sum(len(e['figures']) for e in events)} figures, {os.path.getsize(a.out) / 1024:.0f} KB -> {a.out}")


if __name__ == "__main__":
    main()
