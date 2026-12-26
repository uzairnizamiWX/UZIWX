"""Field registry for the model pipeline. One entry per field; the browser reads the
same settings from each run's manifest.json, so this file is the single place to add a field.

Encoding: each value is stored as a 16-bit code in a PNG (red = high byte, green = low byte).
    value = offset + code * scale        code 65535 = no data
Choose offset/scale so the field's full physical range fits in 0..65534.
"""

FIELDS = {
    "mslp": {
        "name": "Mean sea-level pressure",
        "units": "hPa",
        # GRIB index match: ":<var>:<level>:" in the GFS .idx file
        "gfs": {"var": "PRMSL", "level": "mean sea level"},
        "ecmwf": {"param": "msl"},          # for the ECMWF step later in v0.3
        "convert": lambda pa: pa / 100.0,   # Pa -> hPa
        "offset": 850.0,
        "scale": 0.01,                      # 0.01 hPa steps, 850 to 1505 hPa
        "palette": "pressure",
        "contour": {"interval": 4, "base": 1000},
    },
    # Next in v0.3: z500 (HGT:500 mb), gust (GUST:surface), apcp (APCP:surface),
    # pwat (PWAT:entire atmosphere (considered as a single layer)), mucape (CAPE:255-0 mb above ground).
}

# North America domain (degrees). GFS longitudes run 0..360; -170..-50 is 190..310.
DOMAIN = {"lat_min": 10.0, "lat_max": 75.0, "lon_min": -170.0, "lon_max": -50.0}

# Forecast hours: 0 to 168 every 3 hours (7 days), cycles 00z and 12z only.
HOURS = list(range(0, 169, 3))
CYCLES = (0, 12)

# Storage policy (decided 2026-12-26): forecasts only. Each new run replaces the oldest, so storage
# stays flat (about 3.5 GB worst case for GFS + ECMWF), well inside R2's free 10 GB.
# KEEP_RUNS = 4 gives a two-day trend loop (how the last four runs changed).
# ARCHIVE = True would also keep every run's hour-0 analysis forever (archive mode); about
# 3 GB a year with ECMWF archived at 0.25 degrees. Switching it on later only archives from that date.
KEEP_RUNS = 4
ARCHIVE = False
