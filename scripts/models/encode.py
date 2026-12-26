"""Grid helpers: subset a global lat/lon grid to the domain, resample rows to Web Mercator
spacing (so MapLibre can place the image with four corner points), and write value PNGs."""
import math
import numpy as np
from PIL import Image

NODATA = 65535


def merc_y(lat_deg):
    return math.log(math.tan(math.pi / 4 + math.radians(lat_deg) / 2))


def subset(values, lats, lons, dom):
    """values: 2-D array [lat, lon] on a regular global grid. lats descending or ascending,
    lons in 0..360. Returns (sub, sub_lats_desc, sub_lons_-180..180)."""
    lons180 = np.where(lons > 180, lons - 360, lons)
    order = np.argsort(lons180)
    lons180, values = lons180[order], values[:, order]
    if lats[0] < lats[-1]:  # make latitude descending (north first, like an image)
        lats, values = lats[::-1], values[::-1, :]
    li = (lats >= dom["lat_min"] - 1e-6) & (lats <= dom["lat_max"] + 1e-6)
    lj = (lons180 >= dom["lon_min"] - 1e-6) & (lons180 <= dom["lon_max"] + 1e-6)
    return values[np.ix_(li, lj)], lats[li], lons180[lj]


def to_mercator_rows(sub, lats_desc, dom):
    """Linear interpolation in latitude onto rows evenly spaced in Mercator y.
    Row count chosen so pixels are roughly square at the domain's centre."""
    width = sub.shape[1]
    dlon = math.radians((dom["lon_max"] - dom["lon_min"]) / (width - 1))
    y0, y1 = merc_y(dom["lat_max"]), merc_y(dom["lat_min"])
    height = int(round((y0 - y1) / dlon)) + 1
    ys = np.linspace(y0, y1, height)
    target_lats = np.degrees(2 * np.arctan(np.exp(ys)) - math.pi / 2)
    asc = lats_desc[::-1]
    out = np.empty((height, width), dtype=np.float64)
    for j in range(width):
        out[:, j] = np.interp(target_lats, asc, sub[::-1, j])
    return out


def encode_png(field_values, offset, scale, path):
    codes = np.round((field_values - offset) / scale)
    bad = ~np.isfinite(codes) | (codes < 0) | (codes > NODATA - 1)
    codes = np.where(bad, NODATA, codes).astype(np.uint16)
    rgb = np.zeros(codes.shape + (3,), dtype=np.uint8)
    rgb[..., 0] = codes >> 8
    rgb[..., 1] = codes & 0xFF
    Image.fromarray(rgb, "RGB").save(path, compress_level=9)
    return int(bad.sum())


def decode_png(path, offset, scale):
    a = np.asarray(Image.open(path).convert("RGB")).astype(np.uint32)
    codes = (a[..., 0] << 8) | a[..., 1]
    vals = offset + codes * scale
    return np.where(codes == NODATA, np.nan, vals)
