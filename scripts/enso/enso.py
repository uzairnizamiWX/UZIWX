#!/usr/bin/env python3
"""ENSO status and forecasts from NOAA CPC (Relative Oceanic Niño Index era, from Feb 2026), archived each month
so the site can show how the forecast has changed.

  python scripts/enso/enso.py --out local:/tmp/enso
Writes models/enso/latest.json and, for each new issue, models/enso/issues/YYYY-MM.json. US public domain.
"""
import argparse
import datetime as dt
import html
import json
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "hist"))
from common import RONI_URL, SEASONS, http, parse_roni, store_for, table_rows  # noqa: E402

CPC = "https://www.cpc.ncep.noaa.gov"
URLS = {
    "roni": RONI_URL,
    "probs": CPC + "/products/analysis_monitoring/enso/roni/probabilities",
    "strengths": CPC + "/products/analysis_monitoring/enso/roni/strengths/",
    "disc": CPC + "/products/analysis_monitoring/enso_advisory/ensodisc.shtml",
    "monthly": CPC + "/data/indices/rel_mthsst9120.txt",
    "weekly": CPC + "/data/indices/wksst9120.for",
}
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


def parse_probs(page):
    rows = []
    for r in table_rows(page):
        code = re.sub(r"[^A-Z]", "", r[0].split("(")[0].upper())[:3]
        if code in SEASONS and len(r) >= 4:
            try:
                nina, neu, nino = (int(float(x)) for x in r[1:4])
            except ValueError:
                continue
            rows.append({"season": code, "nina": nina, "neutral": neu, "nino": nino})
    m = re.search(r"(?:Issued|Issue date|Updated)[^A-Za-z]*(" + "|".join(MONTHS) + r")\s+(?:\d{1,2},?\s+)?(\d{4})", page, re.I)
    issued = f"{m.group(2)}-{MONTHS.index(m.group(1).title()) + 1:02d}" if m else dt.date.today().strftime("%Y-%m")
    return {"issued": issued, "rows": rows}


def parse_strengths(page):
    """Season rows with several percentage columns; the header row names them."""
    head, rows = None, []
    for r in table_rows(page):
        code = re.sub(r"[^A-Z]", "", r[0].split("(")[0].upper())[:3]
        if code in SEASONS and len(r) >= 4:
            try:
                vals = [int(float(x)) for x in r[1:]]
            except ValueError:
                continue
            rows.append({"season": code, "p": vals})
        elif head is None and len(r) >= 4 and (re.search(r"index", " ".join(r[1:]), re.I) or not any(ch.isdigit() for ch in "".join(r[1:]))):
            head = [re.sub(r"\s+", " ", x).strip() for x in r[1:]]   # CPC labels the bins "Index <= -2.0C" and so on
    return {"labels": head, "rows": rows}


def parse_status(page):
    txt = html.unescape(re.sub(r"<[^>]+>", " ", page))
    txt = re.sub(r"\s+", " ", txt)
    st = re.search(r"ENSO Alert System Status:\s*(.+?)(?:Synopsis:|$)", txt)
    syn = re.search(r"Synopsis:\s*(.+?\.)(?:\s|$)", txt)
    return {"status": st.group(1).strip()[:120] if st else None, "synopsis": syn.group(1).strip()[:400] if syn else None}


def parse_monthly(text):
    """Monthly relative index file: YR MON then pairs of (value, anomaly) per region; Niño 3.4 anomaly is last."""
    out = []
    for line in text.splitlines():
        p = line.split()
        if len(p) >= 3 and re.fullmatch(r"(19|20)\d\d", p[0]) and p[1].isdigit():
            try:
                out.append([int(p[0]), int(p[1]), float(p[-1])])
            except ValueError:
                pass
    return out


def parse_weekly(text):
    """wksst9120.for: week date then SST and anomaly for Niño 1+2, 3, 3.4, 4 (anomaly of 3.4 is the 6th number)."""
    out = []
    for line in text.splitlines():
        m = re.match(r"\s*(\d{2})([A-Z]{3})(\d{4})(.*)", line)
        if not m:
            continue
        nums = re.findall(r"-?\d+\.\d", m.group(4))
        if len(nums) >= 8:
            d = dt.datetime.strptime(m.group(1) + m.group(2).title() + m.group(3), "%d%b%Y").date()
            out.append([d.isoformat(), float(nums[5])])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/enso")
    for k, v in URLS.items():
        ap.add_argument("--" + k, default=v)
    a = ap.parse_args()
    store = store_for(a.out)
    prev = json.loads(store.get("models/enso/latest.json") or b"{}")
    out = {"source": "NOAA Climate Prediction Center (RONI, official from Feb 2026)", "links": URLS}

    def get(k, fn):
        try:
            v = fn(http(getattr(a, k)).decode(errors="replace"))
            print(f"  {k}: ok")
            return v
        except Exception as e:  # noqa: BLE001
            print(f"  {k}: unavailable ({e}); keeping the last copy")
            return prev.get(k)

    out["roni"] = get("roni", lambda t: {str(y): v for y, v in parse_roni(t).items()})
    out["probs"] = get("probs", parse_probs)
    out["strengths"] = get("strengths", parse_strengths)
    out.update(get("disc", parse_status) or {"status": prev.get("status"), "synopsis": prev.get("synopsis")})
    out["monthly"] = get("monthly", parse_monthly)
    out["weekly"] = get("weekly", parse_weekly)
    issues = list(prev.get("issues", []))
    pr = out.get("probs") or {}
    if pr.get("issued") and pr.get("rows") and pr["issued"] not in issues:
        store.put(f"models/enso/issues/{pr['issued']}.json", json.dumps(pr).encode(), "application/json", "public, max-age=31536000")
        issues.append(pr["issued"])
        print(f"  archived the {pr['issued']} issue")
    out["issues"] = sorted(issues)
    out["generated"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    store.put("models/enso/latest.json", json.dumps(out, separators=(",", ":")).encode(), "application/json", "no-cache")
    last = (out.get("monthly") or [[None, None, None]])[-1]
    print(f"done: status {out.get('status')!r}, issue {pr.get('issued')}, latest monthly relative Nino 3.4 {last}")


if __name__ == "__main__":
    main()
