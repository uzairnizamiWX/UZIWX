# Build fake GFS 0.25 files (3 records each: HGT 500 mb, PRMSL, TMP 2 m) plus .idx files.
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
            ("TMP", "2 m above ground", rec(280 + 0 * LA, 0, 0, 103, 2, "t2m"))]
    d = root / f"gfs.{cyc[:8]}" / cyc[8:] / "atmos"; d.mkdir(parents=True, exist_ok=True)
    name = f"gfs.t{cyc[8:]}z.pgrb2.0p25.f{fh:03d}"; off = 0; idx = []; data = b""
    for i, (v, lvl, b) in enumerate(recs, 1):
        idx.append(f"{i}:{off}:d={cyc}:{v}:{lvl}:{'anl' if fh == 0 else f'{fh} hour fcst'}:"); off += len(b); data += b
    (d / name).write_bytes(data); (d / (name + ".idx")).write_text("\n".join(idx) + "\n")
print("made", len(hours), "files")
