# Build fake GEFS pgrb2s 0.25 files (GUST and APCP buckets) plus .idx files for a few members.
# Member k has a gust of 10 + 6k m/s inside a box (30-40N, 100-90W) and 5 m/s elsewhere, and
# 1 mm/h of rain in the same box from hour 6 on for odd members only. APCP uses 6-hour buckets.
import eccodes, numpy as np, pathlib, sys
root = pathlib.Path(sys.argv[1]); cyc = sys.argv[2]; mems = sys.argv[3].split(","); hours = [int(h) for h in sys.argv[4].split(",")]
lat = np.linspace(90, -90, 721); lon = np.arange(1440) * 0.25
LO, LA = np.meshgrid(lon, lat); box = (LA >= 30) & (LA <= 40) & (LO >= 260) & (LO <= 270)
def rec(values, cat, num, surf, level):
    h = eccodes.codes_grib_new_from_samples("GRIB2")
    for k, v in [("gridType", "regular_ll"), ("Ni", 1440), ("Nj", 721), ("latitudeOfFirstGridPointInDegrees", 90.0),
                 ("longitudeOfFirstGridPointInDegrees", 0.0), ("latitudeOfLastGridPointInDegrees", -90.0),
                 ("longitudeOfLastGridPointInDegrees", 359.75), ("iDirectionIncrementInDegrees", 0.25),
                 ("jDirectionIncrementInDegrees", 0.25), ("discipline", 0), ("parameterCategory", cat),
                 ("parameterNumber", num), ("typeOfFirstFixedSurface", surf), ("level", level), ("bitsPerValue", 16)]:
        eccodes.codes_set(h, k, v)
    eccodes.codes_set_values(h, values.ravel()); b = eccodes.codes_get_message(h); eccodes.codes_release(h)
    return b
for k, mem in enumerate(mems):
    for fh in hours:
        recs = [("GUST", "surface", rec(np.where(box, 10.0 + 6 * k, 5.0), 2, 22, 1, 0), "anl" if fh == 0 else f"{fh} hour fcst")]
        if fh:
            s0 = 6 * ((fh - 1) // 6)
            mm = np.where(box & (k % 2 == 1), float(max(0, fh - max(s0, 6))), 0.0)
            recs.append(("APCP", "surface", rec(mm, 1, 8, 1, 0), f"{s0}-{fh} hour acc fcst"))
        d = root / f"gefs.{cyc[:8]}" / cyc[8:] / "atmos" / "pgrb2sp25"; d.mkdir(parents=True, exist_ok=True)
        name = f"ge{mem}.t{cyc[8:]}z.pgrb2s.0p25.f{fh:03d}"; off = 0; idx = []; data = b""
        for i, (v, lvl, b, desc) in enumerate(recs, 1):
            idx.append(f"{i}:{off}:d={cyc}:{v}:{lvl}:{desc}:"); off += len(b); data += b
        (d / name).write_bytes(data); (d / (name + ".idx")).write_text("\n".join(idx) + "\n")
print("made", len(mems), "members x", len(hours), "hours")
