#!/usr/bin/env python3
"""One-off: NASA GPM IMERG precipitation normals (annual, June 2000 to May 2023, and the
12 monthly normals, 2001 to 2022), averaged from 0.1 degrees onto the model grid (0.25 degrees,
same domain and Mercator rows as the GFS/ECMWF frames) and written as value PNGs plus
models/climo/imerg/manifest.json (served at /data/models/climo/imerg/).

  python scripts/climo/imerg.py --out local:/tmp/climo
  python scripts/climo/imerg.py --out r2

Source: NASA GPM, https://gpm.nasa.gov/data/imerg/precipitation-climatology (IMERG Final V07B).
Values are stored in inches: total per year (annual) or per month (monthly).
The script reads each variable's units and converts mm/hr, mm/day, mm/month or mm/year;
it prints the units and value ranges it found so they can be checked in the Actions log.
"""
import argparse
import calendar
import json
import pathlib
import re
import shutil
import sys
import urllib.request
import zipfile

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "models"))
from fields import DOMAIN  # noqa: E402
import encode  # noqa: E402
from gfs import LocalStore, R2Store  # noqa: E402

BASE = "https://gpm.nasa.gov/sites/default/files/data/climatologies/2024"
ANNUAL = "IMERG-Final.CLIM.200006-202305.V07B.nc4.zip"
MONTHLY = "IMERG%20Monthly%20Climatology%20NetCDF.zip"
RES = 0.25
OFFSET, SCALE = 0.0, 0.01          # inches; 16-bit PNG holds up to 655 in
MM_PER_IN = 25.4
MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
DAYS = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]


def download(url, dest):
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    print("downloading", url)
    req = urllib.request.Request(url, headers={"User-Agent": "UziWx climatology builder (personal, non-commercial)"})
    with urllib.request.urlopen(req, timeout=600) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    print(f"  {dest.stat().st_size / 1e6:.0f} MB")
    return dest


def pick_var(ds):
    """The precipitation variable: prefer a name with 'precip', else the largest float array with lat and lon dims."""
    best = None
    for name, v in ds.variables.items():
        dims = [d.lower() for d in v.dimensions]
        if v.ndim < 2 or not any(d.startswith("lat") for d in dims) or not any(d.startswith("lon") for d in dims):
            continue
        if "precip" in name.lower():
            return name
        if best is None or v.size > ds.variables[best].size:
            best = name
    if best is None:
        raise ValueError("no lat/lon precipitation variable found")
    return best


def coord(ds, prefix):
    for name, v in ds.variables.items():
        if name.lower().startswith(prefix) and v.ndim == 1:
            return np.asarray(v[:], dtype=np.float64)
    raise ValueError(f"no {prefix} coordinate")


def read_grids(path):
    """Yield (array[time?, lat, lon] as float with NaN, lats, lons, units, var name) from one NetCDF file."""
    import netCDF4
    with netCDF4.Dataset(path) as ds:
        name = pick_var(ds)
        v = ds.variables[name]
        v.set_auto_maskandscale(True)
        a = np.ma.filled(v[:].astype(np.float64), np.nan)
        dims = [d.lower() for d in v.dimensions]
        ilat = next(i for i, d in enumerate(dims) if d.startswith("lat"))
        ilon = next(i for i, d in enumerate(dims) if d.startswith("lon"))
        other = [i for i in range(a.ndim) if i not in (ilat, ilon)]
        a = np.transpose(a, other + [ilat, ilon])                 # IMERG files are often (time, lon, lat)
        a = a.reshape((-1,) + a.shape[-2:])
        a[a < 0] = np.nan
        return a, coord(ds, "lat"), coord(ds, "lon"), (getattr(v, "units", "") or "").strip(), name


def to_inches(a, units, kind, month=None):
    """Convert to inches per year (annual) or per month (monthly)."""
    u = units.lower().replace(" ", "")
    hours = 8766.0 if kind == "annual" else DAYS[month] * 24
    days = hours / 24
    if not u:  # guess from magnitude
        mx = np.nanmax(a)
        u = "mm/yr" if kind == "annual" and mx > 1000 else "mm/month" if kind == "monthly" and mx > 60 else "mm/hr"
        print(f"  no units attribute; guessed {u} from max {mx:.2f}")
    if re.search(r"mm/h|mmh|mm/hr|mmhr|mm\s*h-1|mmh-1", u):
        mm = a * hours
    elif re.search(r"mm/d|mmd-1|mm/day", u):
        mm = a * days
    elif re.search(r"mm/mo|mm/month", u):
        mm = a if kind == "monthly" else a * 12
    elif re.search(r"mm/y|mm/yr|mm/year|mma-1", u):
        mm = a if kind == "annual" else a / 12
    elif u in ("mm", "kgm-2", "kg/m2", "kgm**-2"):
        mm = a
    else:
        raise ValueError(f"unknown units {units!r}")
    return mm / MM_PER_IN


def to_model_grid(a, lats, lons, mlats, mlons):
    """Mean of all source cells whose centres fall within each 0.25-degree model cell."""
    lons = np.where(lons > 180, lons - 360, lons)
    ri = np.rint((DOMAIN["lat_max"] - lats) / RES).astype(int)
    ci = np.rint((lons - DOMAIN["lon_min"]) / RES).astype(int)
    rok, cok = (ri >= 0) & (ri < mlats.size), (ci >= 0) & (ci < mlons.size)
    sub = a[np.ix_(rok, cok)]
    R, C = np.meshgrid(ri[rok], ci[cok], indexing="ij")
    good = np.isfinite(sub)
    tot = np.zeros((mlats.size, mlons.size)); n = np.zeros_like(tot)
    np.add.at(tot, (R[good], C[good]), sub[good])
    np.add.at(n, (R[good], C[good]), 1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(n > 0, tot / n, np.nan)


def month_of(name, ds_path=None):
    s = pathlib.Path(name).stem.lower()
    for i, m in enumerate(MONTHS):
        if re.search(r"(^|[^a-z])" + m, s) or calendar.month_name[i + 1].lower() in s:
            return i
    # A month number standing alone between separators, e.g. "IMERG-Final.CLIM.2001-2022.07.V07B"
    # (letters next to it don't count, so the "07" in "V07B" is not read as July).
    nums = re.findall(r"(?<![0-9a-z])(0[1-9]|1[0-2])(?![0-9a-z])", s)
    return int(nums[0]) - 1 if nums else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/climo")
    ap.add_argument("--source", default=BASE)
    ap.add_argument("--annual", default=ANNUAL)
    ap.add_argument("--monthly", default=MONTHLY)
    ap.add_argument("--work", default="/tmp/uziwx-imerg")
    a = ap.parse_args()
    mlats = np.arange(DOMAIN["lat_max"], DOMAIN["lat_min"] - 1e-9, -RES)
    mlons = np.arange(DOMAIN["lon_min"], DOMAIN["lon_max"] + 1e-9, RES)
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    work = pathlib.Path(a.work); work.mkdir(parents=True, exist_ok=True)
    grids, ranges, shape = {}, {}, None

    def publish(key, inches):
        nonlocal shape
        merc = encode.to_mercator_rows(inches, mlats, DOMAIN)
        shape = merc.shape
        path = work / f"{key}.png"
        encode.encode_png(merc, OFFSET, SCALE, path)
        store.put(f"models/climo/imerg/{key}.png", path, "image/png", "public, max-age=2592000")
        grids[key] = f"{key}.png"
        ranges[key] = [round(float(np.nanmin(inches)), 2), round(float(np.nanmax(inches)), 2)]
        print(f"  {key}: {ranges[key][0]} to {ranges[key][1]} in")

    def files_in(zipname, tag):
        z = download(f"{a.source}/{zipname}", work / (tag + ".zip"))
        d = work / tag; d.mkdir(exist_ok=True)
        with zipfile.ZipFile(z) as zf:
            names = [n for n in zf.namelist() if re.search(r"\.(nc4?|nc4\.nc|h5|hdf5?)$", n, re.I) and not n.startswith("__MACOSX")]
            for n in names:
                tgt = d / pathlib.Path(n).name
                if not tgt.exists():
                    with zf.open(n) as src, open(tgt, "wb") as f:
                        shutil.copyfileobj(src, f, 1 << 20)
        return sorted(d.iterdir())

    # Annual
    ann = files_in(a.annual, "annual")
    arr, lats, lons, units, var = read_grids(ann[0])
    print(f"annual: {ann[0].name} var={var} units={units!r} shape={arr.shape}")
    publish("annual", to_model_grid(to_inches(arr[0], units, "annual"), lats, lons, mlats, mlons))

    # Monthly: either one file holding 12 steps, or one file per month
    mon = files_in(a.monthly, "monthly")
    done = set()
    for p in mon:
        arr, lats, lons, units, var = read_grids(p)
        if arr.shape[0] == 12:
            seq = list(range(12))
        else:
            m = month_of(p.name)
            if m is None:
                print(f"  skipped {p.name}: month not found in the name"); continue
            seq = [m]
        print(f"monthly: {p.name} var={var} units={units!r} steps={arr.shape[0]}")
        for k, m in enumerate(seq):
            if m in done:
                continue
            publish(MONTHS[m], to_model_grid(to_inches(arr[k], units, "monthly", m), lats, lons, mlats, mlons))
            done.add(m)
    missing = [MONTHS[m] for m in range(12) if m not in done]
    if missing:
        raise SystemExit(f"monthly normals missing for: {', '.join(missing)}")

    man = {"name": "NASA GPM IMERG precipitation normals", "source": "NASA GPM IMERG Final V07B climatology, averaged to 0.25 degrees",
           "periods": {"annual": "June 2000 to May 2023", "monthly": "2001 to 2022"},
           "units": "in", "offset": OFFSET, "scale": SCALE, "nodata": encode.NODATA, "domain": DOMAIN,
           "projection": "mercator-rows", "width": shape[1], "height": shape[0], "grids": grids, "ranges": ranges, "version": 1}
    store.put("models/climo/imerg/manifest.json", json.dumps(man, indent=1).encode(), "application/json", "public, max-age=86400")
    print("done:", ", ".join(grids))


if __name__ == "__main__":
    main()
