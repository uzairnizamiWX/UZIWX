#!/usr/bin/env python3
"""Builds lab/data/metros.json: the cities the synthetic sample portfolio is built around, each with a
small land and built-up-area grid (about 1 km cells), so that sample locations fall on land, mostly in
built-up areas, and never in the sea or a lake.

Inputs: Natural Earth 1:10m land, lakes, urban areas and admin_0_countries (public domain), as GeoJSON:
  https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
  python scripts/exposure/build_metro_masks.py --ne DIR --metros lab/data/metros.json --out lab/data/metros.json

Cell values: 0 water or outside, 1 land, 2 built-up land. Land is shrunk by one cell at the coast and
lakeshores so locations keep about a kilometre from the water. Each grid is stored deflate-compressed
and base64 encoded.
"""
import argparse
import base64
import json
import math
import zlib

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from shapely.geometry import box, shape
from shapely.strtree import STRtree

STEP = 0.01      # degrees per cell
FINE = 4         # drawn at STEP / FINE (about 250 m); a cell counts as land only if all its fine cells are land
HALF = 1.2       # half-height of each city's grid, degrees of latitude


FIX = {"Somaliland": "SO", "Northern Cyprus": "CY", "Siachen Glacier": "IN"}


def load(path):
    feats = json.load(open(path))["features"]
    geoms = [shape(f["geometry"]) for f in feats if f.get("geometry")]
    return geoms, STRtree(geoms)


def draw(img, geom, x0, y1, value, step):
    d = ImageDraw.Draw(img)
    polys = [geom] if geom.geom_type == "Polygon" else list(getattr(geom, "geoms", []))
    for p in polys:
        if p.geom_type != "Polygon" or p.is_empty:
            continue
        px = lambda c: [((x - x0) / step, (y1 - y) / step) for x, y in c]
        d.polygon(px(p.exterior.coords), fill=value)
        for h in p.interiors:
            d.polygon(px(h.coords), fill=0)


def raster(layer, bx, x0, y1, nx, ny, step):
    geoms, tree = layer
    img = Image.new("L", (nx, ny), 0)
    for i in tree.query(bx):
        g = geoms[i].intersection(bx)
        if not g.is_empty:
            draw(img, g, x0, y1, 255, step)
    return np.array(img) > 0


def pool(fine, how):
    """Fine grid to cells: all() for land (narrow channels stay water), any() for built-up."""
    ny, nx = fine.shape[0] // FINE, fine.shape[1] // FINE
    b = fine[:ny * FINE, :nx * FINE].reshape(ny, FINE, nx, FINE)
    return b.all(axis=(1, 3)) if how == "all" else b.any(axis=(1, 3))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ne", required=True)
    ap.add_argument("--metros", required=True, help="JSON list of [city, country, area, lat, lon, weight, value factor]")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    land, lakes, urban = (load(f"{a.ne}/ne_10m_{n}.geojson") for n in ("land", "lakes", "urban_areas"))
    # Countries, so a city's sample stays on its own side of a border (Hong Kong and Shenzhen, Singapore and Johor).
    nations = {}
    for f in json.load(open(f"{a.ne}/ne_10m_admin_0_countries.geojson"))["features"]:
        p = f["properties"]
        cc = p.get("ISO_A2_EH") if p.get("ISO_A2_EH") not in (None, "-99") else p.get("ISO_A2")
        if cc in (None, "-99"):
            cc = FIX.get(p.get("ADMIN"))
        if cc and f.get("geometry"):
            nations.setdefault(cc, []).append(shape(f["geometry"]))
    out = []
    src = json.load(open(a.metros))
    if isinstance(src, dict):   # an existing metros.json: rebuild its grids (edit its city list first to add cities)
        src = [[c["city"], c["cc"], c["area"], c["lat"], c["lon"], c["w"], c["f"]] for c in src["cities"]]
    for name, cc, area, lat, lon, w, fac in src:
        halfx = min(3.0, HALF / max(0.3, math.cos(math.radians(lat))))
        x0, x1, y0, y1 = lon - halfx, lon + halfx, lat - HALF, lat + HALF
        nx, ny = round((x1 - x0) / STEP), round((y1 - y0) / STEP)
        bx = box(x0, y0, x1, y1)
        fx, fy, fs = nx * FINE, ny * FINE, STEP / FINE
        fine_land = raster(land, bx, x0, y1, fx, fy, fs) & ~raster(lakes, bx, x0, y1, fx, fy, fs)
        own = nations.get(cc)
        if own:
            fine_land &= raster((own, STRtree(own)), bx, x0, y1, fx, fy, fs)
        m_land = pool(fine_land, "all")
        m_land = np.array(Image.fromarray((m_land * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(3))) > 0   # keep off the shoreline
        m_urb = pool(raster(urban, bx, x0, y1, fx, fy, fs), "any") & m_land
        grid = np.where(m_urb, 2, np.where(m_land, 1, 0)).astype(np.uint8)
        nu, nl = int((grid == 2).sum()), int((grid >= 1).sum())
        c = zlib.compressobj(9, zlib.DEFLATED, -15)
        b64 = base64.b64encode(c.compress(grid.tobytes()) + c.flush()).decode()
        out.append({"city": name, "cc": cc, "area": area, "lat": lat, "lon": lon, "w": w, "f": fac,
                    "grid": {"lat1": round(y1, 4), "lon0": round(x0, 4), "step": STEP, "nx": nx, "ny": ny, "urban": nu, "land": nl, "deflate": b64}})
        print(f"{name:20s} {cc}  built-up cells {nu:6d}  land cells {nl:6d}  {len(b64) // 1024} KB")
    json.dump({"source": "Natural Earth 1:10m land, lakes and urban areas (public domain), drawn at 0.0025 degrees and pooled to 0.01-degree cells (land only where all of a cell is land, inside the city's own country)", "cities": out},
              open(a.out, "w"), ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
