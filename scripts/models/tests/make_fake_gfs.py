# Build fake GFS 0.25 files (HGT 500 mb, PRMSL, TMP 2 m, GUST, PWAT, CAPE, APCP buckets) plus .idx files.
# APCP follows GFS's bucket pattern: 0-3, 0-6, 6-9, 6-12 ... with 1 mm/h inside a box (30-40N, 100-90W).
import eccodes, numpy as np, pathlib, sys
root = pathlib.Path(sys.argv[1]); cyc = sys.argv[2]; hours = [int(h) for h in sys.argv[3].split(",")]
lat = np.linspace(90, -90, 721); lon = np.arange(1440) * 0.25
LO, LA = np.meshgrid(lon, lat)
def rec(values, cat, num, surf, level, short):
    h = eccodes.codes_grib_new_from_samples("GRIB2")
    for k, v in [("gridType", "regular_ll"), ("Ni", 1440), ("Nj", 721), ("latitudeOfFirstGridPointInDegrees", 90.0),
                 ("longitudeOfFirstGridPointInDegrees", 0.0), ("latitudeOfLastGridPointInDegrees", -90.0),
                 ("longitudeOfLastGridPointInDegrees", 359.75), ("iDirectionIncrementInDegrees", 0.25),
                 ("jDirectionIncrementInDegrees", 0.25), ("discipline", 0), ("parameterCategory", cat),
                 ("parameterNumber", num), ("typeOfFirstFixedSurface", surf), ("level", level),
                 ("bitsPerValue", 16)]:
        eccodes.codes_set(h, k, v)
    eccodes.codes_set_values(h, values.ravel()); b = eccodes.codes_get_message(h); eccodes.codes_release(h)
    return b
for fh in hours:
    # a low tracking east and deepening, a high to the west
    clon = 360 - 105 + fh * 0.25; d = np.hypot((LO - clon) * np.cos(np.radians(45)), LA - 45)
    d2 = np.hypot((LO - (360 - 125)) * np.cos(np.radians(40)), LA - 40)
    mslp = (1013 - (18 + fh * 0.1) * np.exp(-(d / 7) ** 2) + 22 * np.exp(-(d2 / 10) ** 2)) * 100.0
    recs = [("HGT", "500 mb", rec(5600 + 0 * LA, 3, 5, 100, 500, "gh")),
            ("PRMSL", "mean sea level", rec(mslp, 3, 1, 101, 0, "prmsl")),
            ("TMP", "2 m above ground", rec(280 + 0 * LA, 0, 0, 103, 2, "t2m")),
            ("GUST", "surface", rec(20 + 0 * LA, 2, 22, 1, 0, "gust")),
            ("PWAT", "entire atmosphere (considered as a single layer)", rec(25.4 + 0 * LA, 1, 3, 200, 0, "pwat")),
            ("CAPE", "255-0 mb above ground", rec(1500 + 0 * LA, 7, 6, 1, 0, "cape")),
            ("TMP", "850 mb", rec(268.15 + 0 * LA, 0, 0, 100, 850, "t")),
            ("UGRD", "10 m above ground", rec(10 + 0 * LA, 2, 2, 103, 10, "u10")),
            ("VGRD", "10 m above ground", rec(-5 + 0 * LA, 2, 3, 103, 10, "v10")),
            ("CSNOW", "surface", rec(np.where(LA <= 35, 1.0, 0.0), 1, 36, 1, 0, "csnow")),
            ("CFRZR", "surface", rec(np.where((LA > 35) & (LA <= 40), 1.0, 0.0), 1, 34, 1, 0, "cfrzr"))]
    if fh:
        s0 = 6 * ((fh - 1) // 6)
        box = (LA >= 30) & (LA <= 40) & (LO >= 260) & (LO <= 270)
        recs.append(("APCP", "surface", rec(np.where(box, float(fh - s0), 0.0), 1, 8, 1, 0, "tp"), f"{s0}-{fh} hour acc fcst"))
    d = root / f"gfs.{cyc[:8]}" / cyc[8:] / "atmos"; d.mkdir(parents=True, exist_ok=True)
    name = f"gfs.t{cyc[8:]}z.pgrb2.0p25.f{fh:03d}"; off = 0; idx = []; data = b""
    for i, r in enumerate(recs, 1):
        v, lvl, b = r[:3]
        desc = r[3] if len(r) > 3 else ("anl" if fh == 0 else f"{fh} hour fcst")
        idx.append(f"{i}:{off}:d={cyc}:{v}:{lvl}:{desc}:"); off += len(b); data += b
    (d / name).write_bytes(data); (d / (name + ".idx")).write_text("\n".join(idx) + "\n")
print("made", len(hours), "files")
