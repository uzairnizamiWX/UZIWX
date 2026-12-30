#!/usr/bin/env python3
"""Builds lab/data/geo.bin: a world grid (0.05 degrees, about 5 km) of sea, coast and country, used by the
lab's data-quality check to flag locations that sit in the sea or a lake, or in a different country from the
one their row names, and coordinates that look swapped.

Inputs (Natural Earth 1:10m, public domain, GeoJSON): admin_0_countries and lakes.
  python scripts/exposure/build_geo_grid.py --ne DIR --out lab/data/geo.bin

File: 4-byte header length, a JSON header (grid size and the country list), then the cells deflate-compressed,
one byte each: 0 sea or lake, 255 coast (part land, part water), 1 to 254 the country index.
Drawn at 0.025 degrees and pooled to 0.05: a cell is sea only if all of it is water, and coast if any part is.
"""
import argparse
import json
import struct
import zlib

import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import shape

STEP, FINE = 0.05, 2
FIX = {"Somaliland": "SO", "Northern Cyprus": "CY", "Cyprus No Mans Area": "CY", "US Naval Base Guantanamo Bay": "CU", "Siachen Glacier": "IN",
       "Dhekelia Sovereign Base Area": "CY", "Akrotiri Sovereign Base Area": "CY"}


def polys(g):
    return [g] if g.geom_type == "Polygon" else list(g.geoms) if g.geom_type == "MultiPolygon" else []


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ne", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    fs = FINE_STEP = STEP / FINE
    W, H = int(360 / fs), int(180 / fs)
    img = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(img)
    codes, names = [], {}
    feats = json.load(open(f"{a.ne}/ne_10m_admin_0_countries.geojson"))["features"]
    for f in feats:
        p = f["properties"]
        cc = p.get("ISO_A2_EH") if p.get("ISO_A2_EH") not in (None, "-99") else p.get("ISO_A2")
        if cc in (None, "-99"):
            cc = FIX.get(p.get("ADMIN"), "?" + str(p.get("ADMIN")))
        if cc not in codes:
            codes.append(cc)
            names[cc] = [p.get("ISO_A3_EH") if p.get("ISO_A3_EH") not in (None, "-99") else p.get("ISO_A3"), p.get("ADMIN"), p.get("NAME"), p.get("NAME_LONG")]
        v = codes.index(cc) + 1
        for poly in polys(shape(f["geometry"])):
            px = lambda c: [((x + 180) / fs, (90 - y) / fs) for x, y in c]
            d.polygon(px(poly.exterior.coords), fill=v)   # holes in countries are enclaves (Lesotho, San Marino), drawn as their own countries
    lake = Image.new("1", (W, H), 0)
    dl = ImageDraw.Draw(lake)
    for f in json.load(open(f"{a.ne}/ne_10m_lakes.geojson"))["features"]:
        for poly in polys(shape(f["geometry"])):
            px = lambda c: [((x + 180) / fs, (90 - y) / fs) for x, y in c]
            dl.polygon(px(poly.exterior.coords), fill=1)
            for hole in poly.interiors:           # islands in lakes are land (Flevoland in the IJsselmeer, Manitoulin)
                dl.polygon(px(hole.coords), fill=0)
    fine = np.array(img)
    fine[np.array(lake, dtype=bool)] = 0
    b = fine.reshape(H // FINE, FINE, W // FINE, FINE).transpose(0, 2, 1, 3).reshape(H // FINE, W // FINE, FINE * FINE)
    water = (b == 0)
    grid = b.max(axis=2).astype(np.uint8)          # a country present in the cell (one of its fine cells)
    grid[water.any(axis=2)] = 255                   # part water: coast
    grid[water.all(axis=2)] = 0                     # all water: sea or lake
    head = json.dumps({"step": STEP, "w": W // FINE, "h": H // FINE, "lon0": -180, "lat1": 90, "countries": [[c] + names[c] for c in codes],
                       "source": "Natural Earth 1:10m admin 0 countries and lakes (public domain)"}, ensure_ascii=False).encode()
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    body = c.compress(grid.tobytes()) + c.flush()
    with open(a.out, "wb") as fh:
        fh.write(struct.pack("<I", len(head)) + head + body)
    print(f"done: {W // FINE} x {H // FINE} cells, {len(codes)} countries, sea {np.mean(grid == 0) * 100:.1f}%, coast {np.mean(grid == 255) * 100:.1f}%, {len(body) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
