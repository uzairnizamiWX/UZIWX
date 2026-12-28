"""Shared helpers for the history and ENSO pipelines: stores, HTTP, HTML table rows, RONI phases."""
import html
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "models"))
from gfs import LocalStore, R2Store, http  # noqa: E402,F401

RONI_URL = "https://cpc.ncep.noaa.gov/products/analysis_monitoring/enso/roni"
SEASONS = ["DJF", "JFM", "FMA", "MAM", "AMJ", "MJJ", "JJA", "JAS", "ASO", "SON", "OND", "NDJ"]


def store_for(out):
    return R2Store() if out == "r2" else LocalStore(out.split(":", 1)[1])


def table_rows(page):
    """All <tr> rows of an HTML page as lists of cell text."""
    rows = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S | re.I):
        cells = [html.unescape(re.sub(r"<[^>]+>", "", c)).strip() for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S | re.I)]
        if cells:
            rows.append(cells)
    return rows


def parse_roni(page):
    """CPC RONI HTML table -> {year: {season: value}} (blank cells skipped)."""
    out = {}
    for r in table_rows(page):
        if len(r) >= 2 and re.fullmatch(r"(19|20)\d\d", r[0]):
            vals = {}
            for s, c in zip(SEASONS, r[1:13]):
                try:
                    vals[s] = float(c)
                except ValueError:
                    pass
            if vals:
                out[int(r[0])] = vals
    return out


def phase_of(v, thr=0.5):
    if v is None:
        return None
    return "nino" if v >= thr else "nina" if v <= -thr else "neutral"


def strength_of(v):
    a = abs(v or 0)
    return "very strong" if a >= 2 else "strong" if a >= 1.5 else "moderate" if a >= 1 else "weak" if a >= 0.5 else ""
