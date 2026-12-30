#!/usr/bin/env python3
"""One-time backfill of past CPC ENSO probability issues (RONI era, February 2026 on) for the
"how the forecast has changed" chart.

CPC's probabilities page has an archive menu (forecast type, year, month). How that menu loads a past
month is not documented, so this script reads the page, collects every archive address it can find
(links, form fields, script strings) and tries them along with a few likely patterns. A month is saved
only when the page it gets says "Issued <that month> <year>" and holds a full season table, so a wrong
guess can never store the wrong month. Existing issues are never overwritten.

  python scripts/enso/backfill.py --out local:/tmp/enso [--start 2026-02] [--html saved_page.html]
"""
import argparse
import datetime as dt
import html as htmllib
import json
import pathlib
import re
import sys
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "hist"))
from common import http, store_for  # noqa: E402
from enso import MONTHS, URLS, parse_probs  # noqa: E402

CPC = "https://www.cpc.ncep.noaa.gov"
MON3 = [m[:3].lower() for m in MONTHS]


def months_between(start, end):
    y, m = start
    while (y, m) <= end:
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def discover(page, base):
    """Archive URL templates found in the page: links and script strings mentioning archive/year/month,
    and the archive form's own fields (select names and option values)."""
    found = set()
    for u in re.findall(r"""["'(]([^"'()\s<>]*(?:archive|year|month)[^"'()\s<>]*)["')]""", page, re.I):
        if u.lower().endswith((".png", ".gif", ".jpg", ".css", ".js")) or u.startswith("#"):
            continue
        found.add(urllib.parse.urljoin(base, htmllib.unescape(u)))
    forms = []
    for f in re.findall(r"<form([^>]*)>(.*?)</form>", page, re.S | re.I):
        action = re.search(r"""action=["']([^"']*)["']""", f[0], re.I)
        selects = {}
        for name, body in re.findall(r"""<select[^>]*name=["']([^"']+)["'][^>]*>(.*?)</select>""", f[1], re.S | re.I):
            selects[name] = [(v, htmllib.unescape(re.sub(r"<[^>]+>", "", t)).strip()) for v, t in
                             re.findall(r"""<option[^>]*value=["']([^"']*)["'][^>]*>(.*?)</option>""", body, re.S | re.I)]
        if selects:
            forms.append({"action": urllib.parse.urljoin(base, action.group(1) if action else ""), "selects": selects})
    return sorted(found), forms


def candidates(y, m, found, forms):
    mm, mon = f"{m:02d}", MON3[m - 1]
    out = []
    # 1. the archive form, filled in the way a visitor would
    for f in forms:
        q = {}
        for name, opts in f["selects"].items():
            # Tell the menus apart by what they offer, not by their names (which CPC may change).
            texts = " ".join(t.lower() for _, t in opts)
            is_year = any(re.fullmatch(r"(19|20)\d\d", (t or v).strip()) for v, t in opts)
            is_month = sum(1 for _, t in opts if t[:3].lower() in MON3) >= 3
            is_type = "probab" in texts
            pick = None
            for v, t in opts:
                tl, vl = t.lower().strip(), v.lower().strip()
                if is_year and (vl == str(y) or tl == str(y)):
                    pick = v
                elif is_month and tl[:3] == mon:
                    pick = v
                elif is_type and "probab" in tl and "strength" not in tl:
                    pick = v
            if pick is not None:
                q[name] = pick
        if q:
            sep = "&" if "?" in f["action"] else "?"
            out.append(f["action"] + sep + urllib.parse.urlencode(q))
    # 2. templates seen in the page with this year and month put in
    for u in found:
        t = re.sub(r"(?<!\d)20\d\d(?!\d)", str(y), u)
        t = re.sub(r"(?i)(month=)\w+", r"\g<1>" + str(m), t)
        t = re.sub(r"(?i)/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?=[/._-])", "/" + mon, t)
        out.append(t)
    # 3. likely patterns
    p = CPC + "/products/analysis_monitoring/enso/roni/"
    out += [p + f"probabilities.php?year={y}&month={m}", p + f"probabilities.php?year={y}&month={mm}",
            p + f"probabilities.php?type=probabilities&year={y}&month={m}",
            CPC + f"/archives/enso/roni/probabilities/{y}/{mm}/", CPC + f"/archives/enso/roni/{y}/{mm}/probabilities.html",
            CPC + f"/archives/enso/roni/{y}/{mon}/probabilities.html", CPC + f"/archives/enso/roni/probabilities/{y}{mm}.html"]
    seen, uniq = set(), []
    for u in out:
        if u not in seen:
            seen.add(u)
            uniq.append(u)
    return uniq


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/enso")
    ap.add_argument("--start", default="2026-02", help="first issue month, YYYY-MM (RONI forecasts began Feb 2026)")
    ap.add_argument("--html", help="use a saved copy of the probabilities page (for testing)")
    a = ap.parse_args()
    store = store_for(a.out)
    latest = json.loads(store.get("models/enso/latest.json") or b"{}")
    have = set(latest.get("issues", []))
    base = URLS["probs"]
    page = open(a.html).read() if a.html else http(base).decode(errors="replace")
    found, forms = discover(page, base)
    print(f"archive clues on the page: {len(found)} addresses, {len(forms)} forms")
    for u in found[:20]:
        print("   ", u)
    for f in forms:
        print("    form", f["action"], {k: [t for _, t in v][:6] for k, v in f["selects"].items()})
    today = dt.date.today()
    end = (today.year, today.month - 1) if today.month > 1 else (today.year - 1, 12)
    sy, sm = (int(x) for x in a.start.split("-"))
    added, missing = [], []
    for y, m in months_between((sy, sm), end):
        key = f"{y}-{m:02d}"
        if key in have:
            print(f"  {key}: already stored")
            continue
        got = None
        for u in candidates(y, m, found, forms):
            try:
                pr = parse_probs(http(u, tries=1).decode(errors="replace"))
            except Exception:  # noqa: BLE001  (404s and dead guesses are expected)
                continue
            if pr.get("issued") == key and len(pr.get("rows") or []) >= 5:   # the page itself names this month
                got = (u, pr)
                break
        if not got:
            missing.append(key)
            print(f"  {key}: not found")
            continue
        u, pr = got
        pr["source"] = u
        store.put(f"models/enso/issues/{key}.json", json.dumps(pr).encode(), "application/json", "public, max-age=31536000")
        have.add(key)
        added.append(key)
        print(f"  {key}: saved from {u} ({len(pr['rows'])} seasons)")
    if added:
        latest["issues"] = sorted(have)
        store.put("models/enso/latest.json", json.dumps(latest, separators=(",", ":")).encode(), "application/json", "no-cache")
    print(f"done: added {len(added)} issue(s) {added}; not found {missing}")
    if missing and not added:
        print("No past issues could be read automatically. Share this log and the archive menu's address bar "
              "after picking a past month on the CPC page, and the address pattern can be added here.")


if __name__ == "__main__":
    main()
