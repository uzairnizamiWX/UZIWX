# Build fake ECMWF open-data files (0.25 deg, combined sfc+pl) with JSON .index files.
# Grid starts at -180 like ECMWF's; a low near 45N 102W; tp is a running total in metres (1 mm/h in a box).
import eccodes, json, numpy as np, pathlib, sys
root = pathlib.Path(sys.argv[1]); cyc = sys.argv[2]; hours = [int(h) for h in sys.argv[3].split(",")]
lat = np.linspace(90, -90, 721); lon = -180 + np.arange(1440) * 0.25
LO, LA = np.meshgrid(lon, lat)
def rec(values):
    h = eccodes.codes_grib_new_from_samples("GRIB2")
    for k, v in [("gridType", "regular_ll"), ("Ni", 1440), ("Nj", 721), ("latitudeOfFirstGridPointInDegrees", 90.0),
                 ("longitudeOfFirstGridPointInDegrees", 180.0), ("latitudeOfLastGridPointInDegrees", -90.0),
                 ("longitudeOfLastGridPointInDegrees", 179.75), ("iDirectionIncrementInDegrees", 0.25),
                 ("jDirectionIncrementInDegrees", 0.25), ("bitsPerValue", 16)]:
        eccodes.codes_set(h, k, v)
    # first column is 180E (= -180), the same column our arrays start with
    eccodes.codes_set_values(h, values.ravel()); b = eccodes.codes_get_message(h); eccodes.codes_release(h)
    return b
for fh in hours:
    d = np.hypot((LO - (-105 + fh * 0.25)) * np.cos(np.radians(45)), LA - 45)
    box = (LA >= 30) & (LA <= 40) & (LO >= -100) & (LO <= -90)
    recs = [({"param": "msl", "levtype": "sfc"}, (1013 - 20 * np.exp(-(d / 7) ** 2)) * 100.0),
            ({"param": "gh", "levtype": "pl", "levelist": "500"}, 5600 + 0 * LA),
            ({"param": "tcwv", "levtype": "sfc"}, 25.4 + 0 * LA),
            ({"param": "mucape", "levtype": "sfc"}, 1500 + 0 * LA),
            ({"param": "tp", "levtype": "sfc"}, np.where(box, fh / 1000.0, 0.0)),
            ({"param": "2t", "levtype": "sfc"}, 280 + 0 * LA),
            ({"param": "t", "levtype": "pl", "levelist": "850"}, 268.15 + 0 * LA),
            ({"param": "10u", "levtype": "sfc"}, 10 + 0 * LA),
            ({"param": "10v", "levtype": "sfc"}, -5 + 0 * LA),
            ({"param": "ptype", "levtype": "sfc"}, np.where(LA <= 35, 5.0, np.where(LA <= 40, 3.0, 1.0)))]
    if fh:
        recs.append(({"param": "10fg", "levtype": "sfc"}, 20 + 0 * LA))
    out = root / cyc[:8] / f"{cyc[8:]}z" / "ifs" / "0p25" / "oper"; out.mkdir(parents=True, exist_ok=True)
    name = f"{cyc}0000-{fh}h-oper-fc"; data = b""; idx = []
    for meta, v in recs:
        b = rec(v); idx.append(json.dumps({"domain": "g", "date": cyc[:8], "time": cyc[8:] + "00", "step": str(fh), **meta, "_offset": len(data), "_length": len(b)})); data += b
    (out / (name + ".grib2")).write_bytes(data); (out / (name + ".index")).write_text("\n".join(idx) + "\n")
print("made", len(hours), "files")
