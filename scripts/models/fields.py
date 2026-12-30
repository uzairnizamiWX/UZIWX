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
        "ecmwf": {"param": "msl", "levtype": "sfc"},
        "convert": lambda pa: pa / 100.0,   # Pa -> hPa
        "offset": 850.0,
        "scale": 0.01,                      # 0.01 hPa steps, 850 to 1505 hPa
        "palette": "pressure",
        "contour": {"interval": 4, "base": 1000},
    },
    "z500": {
        "name": "500 mb geopotential height",
        "units": "dam",
        "gfs": {"var": "HGT", "level": "500 mb"},
        "ecmwf": {"param": "gh", "levtype": "pl", "levelist": "500"},
        "convert": lambda gpm: gpm / 10.0,  # geopotential metres -> decametres
        "offset": 400.0,
        "scale": 0.01,                      # 400 to 1055 dam
        "palette": "height500",
        "contour": {"interval": 6, "base": 540},
    },
    "gust": {
        "name": "Surface wind gust",
        "units": "mph",
        "gfs": {"var": "GUST", "level": "surface"},
        "ecmwf": {"param": "10fg", "levtype": "sfc", "skip_hours": [0]},  # max gust since the previous step; none at hour 0
        "convert": lambda ms: ms * 2.236936,  # m/s -> mph
        "offset": 0.0,
        "scale": 0.01,                        # 0 to 655 mph
        "palette": "gust",
        "decimals": 0,
    },
    "apcp": {
        "name": "Total precipitation since run start",
        "units": "in",
        # Accumulated field: GFS files hold buckets (0-3, 0-6, 6-9, 6-12 h ...). The pipeline
        # chains buckets into a running total from hour 0 (see accumulate() in gfs.py).
        "gfs": {"var": "APCP", "level": "surface", "accum": True},
        "ecmwf": {"param": "tp", "levtype": "sfc", "pre": lambda m: m * 1000.0, "from_start": True},  # metres, already a running total
        "convert": lambda kgm2: kgm2 / 25.4,  # kg/m2 = mm -> inches
        "offset": 0.0,
        "scale": 0.001,                       # 0 to 65 in
        "palette": "qpf",
        "decimals": 2,
    },
    "pwat": {
        "name": "Precipitable water",
        "units": "in",
        "gfs": {"var": "PWAT", "level": "entire atmosphere (considered as a single layer)"},
        "ecmwf": {"param": "tcwv", "levtype": "sfc"},
        "convert": lambda kgm2: kgm2 / 25.4,
        "offset": 0.0,
        "scale": 0.0001,                      # 0 to 6.5 in
        "palette": "pwat",
        "decimals": 2,
    },
    "mucape": {
        "name": "Most-unstable CAPE (lowest 255 mb parcel)",
        "units": "J/kg",
        "gfs": {"var": "CAPE", "level": "255-0 mb above ground"},
        "ecmwf": {"param": "mucape", "levtype": "sfc"},
        "convert": lambda x: x,
        "offset": 0.0,
        "scale": 0.2,                         # 0 to 13,100 J/kg
        "palette": "cape",
        "decimals": 0,
    },
    "t2m": {
        "name": "2 m temperature",
        "units": "°F",
        "gfs": {"var": "TMP", "level": "2 m above ground"},
        "ecmwf": {"param": "2t", "levtype": "sfc"},
        "convert": lambda k: (k - 273.15) * 1.8 + 32,   # K -> °F
        "offset": -100.0,
        "scale": 0.01,                                   # -100 to 555 °F
        "palette": "temp",
        "decimals": 0,
        "contour": {"interval": 10, "base": 32},
    },
    "t850": {
        "name": "850 mb temperature",
        "units": "°C",
        "gfs": {"var": "TMP", "level": "850 mb"},
        "ecmwf": {"param": "t", "levtype": "pl", "levelist": "850"},
        "convert": lambda k: k - 273.15,                 # K -> °C (forecasters read 850 mb in °C)
        "offset": -80.0,
        "scale": 0.01,
        "palette": "temp850",
        "decimals": 0,
        "contour": {"interval": 5, "base": 0},
    },
    # Derived after the run is processed (scripts/models/derived.py): new precipitation in each step,
    # counted where the model's precipitation type is snow or freezing rain. Needs apcp in the same run.
    "snow": {
        "name": "Snowfall since run start (10:1 ratio)",
        "units": "in",
        "gfs": {"derived": True, "var": "CSNOW", "level": "surface"},
        "ecmwf": {"derived": True, "param": "ptype", "levtype": "sfc"},
        "convert": lambda x: x,
        "offset": 0.0,
        "scale": 0.01,                        # 0 to 655 in
        "palette": "snow",
        "decimals": 1,
    },
    "ice": {
        "name": "Freezing rain since run start (liquid)",
        "units": "in",
        "gfs": {"derived": True, "var": "CFRZR", "level": "surface"},
        "ecmwf": {"derived": True, "param": "ptype", "levtype": "sfc"},
        "convert": lambda x: x,
        "offset": 0.0,
        "scale": 0.001,                       # 0 to 65 in
        "palette": "ice",
        "decimals": 2,
    },
    # Wind components for the animated wind layer (not drawn as colour maps). mph, east and north.
    "u10": {
        "name": "10 m wind, east component",
        "units": "mph",
        "gfs": {"var": "UGRD", "level": "10 m above ground"},
        "ecmwf": {"param": "10u", "levtype": "sfc"},
        "convert": lambda ms: ms * 2.236936,
        "offset": -300.0,
        "scale": 0.01,
        "palette": "none",
    },
    "v10": {
        "name": "10 m wind, north component",
        "units": "mph",
        "gfs": {"var": "VGRD", "level": "10 m above ground"},
        "ecmwf": {"param": "10v", "levtype": "sfc"},
        "convert": lambda ms: ms * 2.236936,
        "offset": -300.0,
        "scale": 0.01,
        "palette": "none",
    },
}

# North America domain (degrees). GFS longitudes run 0..360; -170..-50 is 190..310.
DOMAIN = {"lat_min": 10.0, "lat_max": 75.0, "lon_min": -170.0, "lon_max": -50.0}

# Forecast hours: 0 to 168 every 3 hours (7 days), cycles 00z and 12z only.
HOURS = list(range(0, 169, 3))
# ECMWF open data (00z/12z): 3-hourly to 144 h, then 6-hourly. Same 7 days.
ECMWF_HOURS = list(range(0, 145, 3)) + list(range(150, 169, 6))
# ECMWF resolution tier: "0p25" (same grid as GFS, light) or "0p1" (~9 km, about 6x the pixels and storage).
ECMWF_RES = "0p25"
CYCLES = (0, 12)

# Storage policy (decided 2026-12-26): forecasts only. Each new run replaces the oldest, so storage
# stays flat (about 3.5 GB worst case for GFS + ECMWF), well inside R2's free 10 GB.
# KEEP_RUNS = 4 gives a two-day trend loop (how the last four runs changed).
# ARCHIVE = True would also keep every run's hour-0 analysis forever (archive mode); about
# 3 GB a year with ECMWF archived at 0.25 degrees. Switching it on later only archives from that date.
KEEP_RUNS = 4
ARCHIVE = False
