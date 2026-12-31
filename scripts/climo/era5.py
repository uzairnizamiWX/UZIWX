#!/usr/bin/env python3
"""One-off: ERA5 daily climate percentiles for North America, by calendar month, on the model grid
(0.25 degrees, same domain and Mercator rows as the GFS/ECMWF frames). Lets the lab say how a
forecast compares with an ordinary day at each location, for example "windier than 99% of days
in December there, 1995 to 2024".

  python scripts/climo/era5.py --out local:/tmp/climo           (needs CDSAPI_KEY, see below)
  python scripts/climo/era5.py --out r2
  python scripts/climo/era5.py --source fake --years 2001-2003 --out local:/tmp/climo   (test, no network)

Source: Copernicus Climate Change Service, ERA5 post-processed daily statistics on single levels
(dataset derived-era5-single-levels-daily-statistics), from the Climate Data Store. Licence: CC BY 4.0;
credit "Contains modified Copernicus Climate Change Service information".
  - daily maximum of the 10 m wind gust (10m_wind_gust_since_previous_post_processing), in mph
  - daily total precipitation (total_precipitation, daily sum), in inches
Days are UTC days. Each year is downloaded once per variable into --work, averaged to --res degrees
(0.5 by default, which keeps the work files small), and kept, so a re-run picks up where it stopped.
Percentiles are of daily values across all the years for each calendar month. ERA5 is a 31 km
reanalysis: it smooths the strongest local gusts and rain, so this is a screening comparison.

CDS access: a free account at https://cds.climate.copernicus.eu, the ERA5 daily statistics licence
accepted once on the dataset page, and the personal access token from your profile saved as the
GitHub secret CDSAPI_KEY. The script reads CDSAPI_URL (default https://cds.climate.copernicus.eu/api)
and CDSAPI_KEY from the environment.
"""
import argparse
import json
import os
import pathlib
import sys
import zipfile

import numpy as np

# cdsapi loads the "ecmwf.datastores" package when a client is made. scripts/models/ holds our own ecmwf.py,
# and gfs.py puts that folder first on the path, so load the real package now, before ours can shadow it.
try:
    import ecmwf.datastores  # noqa: F401,E402
except ImportError:
    pass
sys.path.append(str(pathlib.Path(__file__).resolve().parents[1] / "models"))
from fields import DOMAIN  # noqa: E402
import encode  # noqa: E402
from gfs import LocalStore, R2Store  # noqa: E402

DATASET = "derived-era5-single-levels-daily-statistics"
VARS = {
    "gust": {"cds": "10m_wind_gust_since_previous_post_processing", "stat": "daily_maximum", "conv": 2.2369363, "units": "mph", "scale": 0.01,
             "label": "daily peak 10 m wind gust"},
    "rain": {"cds": "total_precipitation", "stat": "daily_sum", "conv": 39.370079, "units": "in", "scale": 0.01,
             "label": "daily total precipitation"},
}
PCTS = [50, 75, 90, 95, 99]
RES = 0.25                    # the model grid
AREA = [DOMAIN["lat_max"], DOMAIN["lon_min"], DOMAIN["lat_min"], DOMAIN["lon_max"]]   # N, W, S, E


def coarse_axes(res):
    lats = np.round(np.arange(DOMAIN["lat_max"], DOMAIN["lat_min"] - 1e-9, -res), 4)
    lons = np.round(np.arange(DOMAIN["lon_min"], DOMAIN["lon_max"] + 1e-9, res), 4)
    return lats, lons


def regrid(vals, lat, lon, res):
    """(days, lat, lon) on ERA5's 0.25-degree grid -> (days, coarse lat, coarse lon): mean of the cells
    within half a coarse cell of each coarse point."""
    clats, clons = coarse_axes(res)
    if lat[0] < lat[-1]:
        lat = lat[::-1]; vals = vals[:, ::-1, :]
    lon = np.where(lon > 180, lon - 360, lon)
    o = np.argsort(lon); lon = lon[o]; vals = vals[:, :, o]
    ri = np.clip(np.floor((DOMAIN["lat_max"] - lat) / res + 0.5).astype(int), -1, clats.size)
    ci = np.clip(np.floor((lon - DOMAIN["lon_min"]) / res + 0.5).astype(int), -1, clons.size)
    out = np.zeros((vals.shape[0], clats.size, clons.size), np.float64)
    cnt = np.zeros((clats.size, clons.size), np.float64)
    okr = (ri >= 0) & (ri < clats.size); okc = (ci >= 0) & (ci < clons.size)
    for a in np.nonzero(okr)[0]:
        row = vals[:, a, :][:, okc]
        np.add.at(out, (slice(None), ri[a], ci[okc]), np.nan_to_num(row))
        np.add.at(cnt, (ri[a], ci[okc]), 1)
    with np.errstate(invalid="ignore"):
        return (out / np.where(cnt > 0, cnt, np.nan)).astype(np.float32)


def read_nc(path):
    """NetCDF (or a zip holding one) -> (values[days, lat, lon], times as datetime64[D], lat, lon)."""
    import netCDF4
    path = pathlib.Path(path)
    if zipfile.is_zipfile(path):
        z = zipfile.ZipFile(path); name = next(n for n in z.namelist() if n.endswith(".nc"))
        inner = path.with_suffix(".inner.nc"); inner.write_bytes(z.read(name)); path = inner
    ds = netCDF4.Dataset(path)
    try:
        lat = np.array(ds.variables["latitude"][:], np.float64); lon = np.array(ds.variables["longitude"][:], np.float64)
        tname = "valid_time" if "valid_time" in ds.variables else "time"
        tv = ds.variables[tname]
        times = netCDF4.num2date(tv[:], tv.units, only_use_cftime_datetimes=False, only_use_python_datetimes=True)
        days = np.array([np.datetime64(t.strftime("%Y-%m-%d")) for t in times])
        var = next(v for k, v in ds.variables.items() if v.ndim == 3)
        vals = np.ma.filled(var[:].astype(np.float32), np.nan)
    finally:
        ds.close()
    return vals, days, lat, lon


def real_cdsapi():
    """Import cdsapi with the real "ecmwf" package, never our scripts/models/ecmwf.py."""
    models = os.path.abspath(str(pathlib.Path(__file__).resolve().parents[1] / "models"))
    m = sys.modules.get("ecmwf")
    if m is not None and not hasattr(m, "__path__"):   # our single-file ecmwf.py got in first: drop it
        del sys.modules["ecmwf"]
    saved = sys.path[:]
    sys.path[:] = [q for q in sys.path if os.path.abspath(q or ".") != models]
    try:
        import ecmwf.datastores  # noqa: F401
    except ImportError as e:
        sys.exit("ERA5: the ecmwf-datastores-client package is missing (" + str(e) + "). "
                 "Add it to the pip install line in .github/workflows/climo-era5.yml.")
    finally:
        sys.path[:] = saved
    import cdsapi
    return cdsapi


def download(vkey, year, dest):
    cdsapi = real_cdsapi()
    v = VARS[vkey]
    req = {"product_type": "reanalysis", "variable": [v["cds"]], "year": str(year),
           "month": [f"{m:02d}" for m in range(1, 13)], "day": [f"{d:02d}" for d in range(1, 32)],
           "daily_statistic": v["stat"], "time_zone": "utc+00:00", "frequency": "1_hourly", "area": AREA}
    c = cdsapi.Client(url=os.environ.get("CDSAPI_URL", "https://cds.climate.copernicus.eu/api"), key=os.environ.get("CDSAPI_KEY"), quiet=True)
    tmp = dest.with_suffix(".part")
    c.retrieve(DATASET, req).download(str(tmp))
    tmp.rename(dest)


def fake_year(vkey, year, res):
    """Synthetic daily fields for tests: gusts in m/s and rain in m, with a known spread by latitude."""
    clats, clons = coarse_axes(res)
    days = np.arange(np.datetime64(f"{year}-01-01"), np.datetime64(f"{year + 1}-01-01"))
    rng = np.random.default_rng(year * 7 + (1 if vkey == "gust" else 2))
    shape = (days.size, clats.size, clons.size)
    if vkey == "gust":
        base = 8 + 0.1 * (clats[None, :, None] - 10)
        vals = base * rng.gamma(9, 1 / 9, shape)
    else:
        vals = np.where(rng.random(shape) < 0.35, rng.exponential(0.006, shape), 0.0)
    return vals.astype(np.float32), days


def year_months(vkey, year, work, res, source):
    """One year of one variable, averaged to res degrees and split by month: work/<var>/<year>-<mm>.npy (float16, native units)."""
    d = work / vkey; d.mkdir(parents=True, exist_ok=True)
    if all((d / f"{year}-{m:02d}.npy").exists() for m in range(1, 13)):
        return
    if source == "fake":
        vals, days = fake_year(vkey, year, res)
    else:
        nc = work / f"{vkey}_{year}.nc"
        if not nc.exists():
            print(f"  downloading {vkey} {year} from the CDS…", flush=True)
            download(vkey, year, nc)
        raw, days, lat, lon = read_nc(nc)
        vals = regrid(raw, lat, lon, res)
        nc.unlink()          # keep only the small averaged copy
    months = days.astype("datetime64[M]").astype(int) % 12 + 1
    for m in range(1, 13):
        np.save(d / f"{year}-{m:02d}.npy", vals[months == m].astype(np.float16))
    print(f"  {vkey} {year}: {vals.shape[0]} days", flush=True)


def upsample(field, res):
    """res-degree grid -> the 0.25-degree model grid, nearest cell."""
    lats = np.arange(DOMAIN["lat_max"], DOMAIN["lat_min"] - 1e-9, -RES)
    lons = np.arange(DOMAIN["lon_min"], DOMAIN["lon_max"] + 1e-9, RES)
    ri = np.clip(np.round((DOMAIN["lat_max"] - lats) / res).astype(int), 0, field.shape[0] - 1)
    ci = np.clip(np.round((lons - DOMAIN["lon_min"]) / res).astype(int), 0, field.shape[1] - 1)
    return field[np.ix_(ri, ci)], lats


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="local:/tmp/climo")
    ap.add_argument("--years", default="1995-2024")
    ap.add_argument("--work", default="/tmp/uziwx-era5")
    ap.add_argument("--res", type=float, default=0.5)
    ap.add_argument("--source", default="cds", choices=["cds", "fake"])
    ap.add_argument("--only-download", action="store_true", help="fetch and average the years, then stop (for a run split in parts)")
    a = ap.parse_args()
    y0, y1 = (int(x) for x in a.years.split("-"))
    years = list(range(y0, y1 + 1))
    work = pathlib.Path(a.work); work.mkdir(parents=True, exist_ok=True)
    if a.source == "cds" and not os.environ.get("CDSAPI_KEY"):
        sys.exit("CDSAPI_KEY is not set: add your CDS personal access token as the GitHub secret CDSAPI_KEY")
    for vkey in VARS:
        for y in years:
            year_months(vkey, y, work, a.res, a.source)
    if a.only_download:
        return
    store = R2Store() if a.out == "r2" else LocalStore(a.out.split(":", 1)[1])
    outd = work / "png"; outd.mkdir(exist_ok=True)
    grids, shape, ranges = {}, None, {}
    for vkey, v in VARS.items():
        for m in range(1, 13):
            stack = np.concatenate([np.load(work / vkey / f"{y}-{m:02d}.npy").astype(np.float32) for y in years])
            stack *= v["conv"]
            with np.errstate(invalid="ignore"):
                pc = np.nanpercentile(stack, PCTS, axis=0)
            for p, f in zip(PCTS, pc):
                g, lats = upsample(f, a.res)
                merc = encode.to_mercator_rows(g, lats, DOMAIN); shape = merc.shape
                key = f"{vkey}_m{m:02d}_p{p}"
                path = outd / f"{key}.png"
                encode.encode_png(merc, 0.0, v["scale"], path)
                store.put(f"models/climo/era5/{key}.png", path, "image/png", "public, max-age=2592000")
                grids[key] = f"{key}.png"
                ranges[key] = [round(float(np.nanmin(f)), 3), round(float(np.nanmax(f)), 3)]
            print(f"{vkey} month {m:02d}: {stack.shape[0]} days, p50 {np.nanmedian(pc[0]):.2f} {v['units']}, p99 {np.nanmedian(pc[-1]):.2f} {v['units']} (median over the map)", flush=True)
    man = {"name": "ERA5 daily climate percentiles by calendar month, North America",
           "source": "Copernicus Climate Change Service, ERA5 post-processed daily statistics on single levels (CDS), CC BY 4.0. Contains modified Copernicus Climate Change Service information.",
           "years": f"{y0} to {y1}", "res_source": a.res, "percentiles": PCTS, "fields": [{"key": k, "label": v["label"], "units": v["units"], "scale": v["scale"]} for k, v in VARS.items()],
           "scale": 0.01, "offset": 0.0, "nodata": encode.NODATA, "domain": DOMAIN, "projection": "mercator-rows",
           "width": shape[1], "height": shape[0], "grids": grids, "ranges": ranges, "synthetic": a.source == "fake", "version": 1}
    store.put("models/climo/era5/manifest.json", json.dumps(man, indent=1).encode(), "application/json", "public, max-age=86400")
    print("done:", len(grids), "grids")


if __name__ == "__main__":
    main()
