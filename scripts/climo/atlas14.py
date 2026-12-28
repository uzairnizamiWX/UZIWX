#!/usr/bin/env python3
"""One-off: NOAA Atlas 14 24-hour precipitation frequency grids (1 to 100-year) for the
contiguous US, averaged onto the model grid (0.25 degrees, same domain and Mercator rows
as the GFS/ECMWF frames) and written as value PNGs plus models/climo/atlas14/manifest.json (served at /data/models/climo/atlas14/).

  python scripts/climo/atlas14.py --out local:/tmp/climo
  python scripts/climo/atlas14.py --out r2

Source: NWS Hydrometeorological Design Studies Center, https://hdsc.nws.noaa.gov/pub/hdsc/data/
Files: <region><ARI>yr24ha.zip, each an ASCII grid at 30 arc-seconds in thousandths of an inch.
These are partial-duration (PDS) estimates at a point; averaging them over a 0.25-degree cell
makes a screening comparison with model rain, not a hydrologic analysis. US public domain.
"""
import argparse
import io
import json
import pathlib
import sys
import zipfile

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "models"))
from fields import DOMAIN  # noqa: E402
import encode  # noqa: E402
from gfs import LocalStore, R2Store, http  # noqa: E402

BASE = "https://hdsc.nws.noaa.gov/pub/hdsc/data"
REGIONS = ["sw", "orb", "mw", "se", "ne", "tx", "inw"]   # together: the contiguous US
ARIS = [1, 2, 5, 10, 25, 50, 100]
RES = 0.25
OFFSET, SCALE = 0.0, 0.001   # inches


def read_asc(raw):
    """ESRI ASCII grid -> (values[nrows, ncols] in inches with NaN, header dict)."""
    head, pos = {}, 0
    lines = raw.split(b"\n", 6)
    for ln in lines[:6]:
        k, v = ln.split()
        head[k.decode().lower()] = float(v)
        pos += len(ln) + 1
    ncols, nrows = int(head["ncols"]), int(head["nrows"])
    vals = np.array(raw[pos:].split(), dtype=np.float32)
    if vals.size != ncols * nrows:
        raise ValueError(f"grid size {vals.size} != {ncols}x{nrows}")
    vals = vals.reshape(nrows, ncols)
    nod = head.get("nodata_value", -9)
    vals = np.where((vals == nod) | (vals < 0), np.nan, vals / 1000.0)
    return vals, head


def to_model_grid(vals, head, lats, lons):
    """Mean of all 30-arcsec cells within half a model cell of each model grid point."""
    cs = head["cellsize"]
    x0 = head["xllcorner"]; ytop = head["yllcorner"] + head["nrows"] * cs
    half = RES / 2
    out = np.full((lats.size, lons.size), np.nan)
    for i, la in enumerate(lats):
        r0, r1 = int(np.floor((ytop - (la + half)) / cs)), int(np.ceil((ytop - (la - half)) / cs))
        if r1 <= 0 or r0 >= vals.shape[0]:
            continue
        band = vals[max(r0, 0):min(r1, vals.shape[0])]
        for j, lo in enumerate(lons):
            c0, c1 = int(np.floor((lo - half - x0) / cs)), int(np.ceil((lo + half - x0) / cs))
            if c1 <= 0 or c0 >= vals.shape[1]:
                continue
            blk = band[:, max(c0, 0):min(c1, vals.shape[1])]
            if blk.size and np.isfinite(blk).any():
                out[i, j] = np.nanmean(blk)
    return out


def fetch(region, ari, src):
    raw = http(f"{src}/{region}/{region}{ari}yr24ha.zip")
    z = zipfile.ZipFile(io.BytesIO(raw))
    name = next(n for n in z.namelist() if n.lower().endswith(".asc"))
    return read_asc(z.read(name))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/climo")
    ap.add_argument("--source", default=BASE)
    ap.add_argument("--regions", default=",".join(REGIONS))
    a = ap.parse_args()
    lats = np.arange(DOMAIN["lat_max"], DOMAIN["lat_min"] - 1e-9, -RES)
    lons = np.arange(DOMAIN["lon_min"], DOMAIN["lon_max"] + 1e-9, RES)
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    work = pathlib.Path("/tmp/uziwx-atlas14"); work.mkdir(parents=True, exist_ok=True)
    grids, shape = {}, None
    for ari in ARIS:
        acc = np.full((lats.size, lons.size), np.nan)
        for reg in a.regions.split(","):
            vals, head = fetch(reg, ari, a.source)
            g = to_model_grid(vals, head, lats, lons)
            acc = np.where(np.isnan(acc), g, np.where(np.isnan(g), acc, np.fmax(acc, g)))  # overlaps: larger estimate
            print(f"  {ari:>3}-yr {reg}: {np.isfinite(g).sum()} cells")
        merc = encode.to_mercator_rows(acc, lats, DOMAIN)
        shape = merc.shape
        path = work / f"pf24h_{ari:03d}yr.png"
        encode.encode_png(merc, OFFSET, SCALE, path)
        store.put(f"models/climo/atlas14/pf24h_{ari:03d}yr.png", path, "image/png", "public, max-age=2592000")
        grids[str(ari)] = f"pf24h_{ari:03d}yr.png"
        print(f"{ari}-yr 24 h: {np.nanmin(acc):.2f} to {np.nanmax(acc):.2f} in")
    man = {"name": "NOAA Atlas 14 24-hour precipitation frequency (partial-duration), contiguous US",
           "source": "NWS HDSC NOAA Atlas 14, averaged to 0.25 degrees", "units": "in", "offset": OFFSET, "scale": SCALE,
           "nodata": encode.NODATA, "domain": DOMAIN, "projection": "mercator-rows", "width": shape[1], "height": shape[0],
           "aris": ARIS, "grids": grids, "version": 1}
    store.put("models/climo/atlas14/manifest.json", json.dumps(man, indent=1).encode(), "application/json", "public, max-age=86400")
    print("done:", ", ".join(f"{k}-yr" for k in grids))


if __name__ == "__main__":
    main()
