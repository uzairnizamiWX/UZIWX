window.WX_SOURCES = {
  "_comment": "Single source of truth for every external feed. The browser app and scripts/check_sources.py both read this file. Change a feed here, nowhere else. Keep it valid JSON after the '=' sign.",
  "version": "0.3.0",
  "sources": [
    {
      "id": "models",
      "name": "UziWx model data (GFS)",
      "owner": "UziWx pipeline from NOAA NCEP GFS (NOAA Open Data Dissemination on AWS)",
      "region": "NA",
      "kind": "pipeline",
      "url": "data/models/",
      "refresh_sec": 0,
      "license": "GFS: US public domain",
      "attribution": "Model data: NOAA NCEP GFS",
      "docs": "https://registry.opendata.aws/noaa-gfs-bdp-pds/",
      "note": "Built by .github/workflows/models-gfs.yml; served from R2 at /data/models by worker.mjs.",
      "phase": 1
    },
    {
      "id": "hist_spc",
      "name": "SPC storm reports (tornado, hail, wind)",
      "owner": "NOAA Storm Prediction Center",
      "region": "US",
      "kind": "pipeline",
      "url": "data/models/hist/spc/",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "Storm reports: NOAA SPC (database 1950 on; recent years preliminary)",
      "docs": "https://www.spc.noaa.gov/wcm/",
      "note": "Built by .github/workflows/hist-data.yml (database monthly, preliminary daily reports weekly).",
      "phase": 1
    },
    {
      "id": "hist_hurdat",
      "name": "Hurricane tracks (HURDAT2) with ENSO phase",
      "owner": "NOAA National Hurricane Center; ENSO phase from NOAA CPC RONI",
      "region": "NA",
      "kind": "pipeline",
      "url": "data/models/hist/hurdat/",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "Hurricane tracks: NHC HURDAT2; ENSO phase: NOAA CPC RONI",
      "docs": "https://www.nhc.noaa.gov/data/#hurdat",
      "note": "Atlantic 1851 on, NE and NC Pacific 1949 on. Built by .github/workflows/hist-data.yml.",
      "phase": 1
    },
    {
      "id": "enso",
      "name": "ENSO status and forecasts (CPC)",
      "owner": "NOAA Climate Prediction Center",
      "region": "Global",
      "kind": "pipeline",
      "url": "data/models/enso/latest.json",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "ENSO: NOAA CPC (Relative Oceanic Niño Index, probabilities, discussions)",
      "docs": "https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso/roni/",
      "note": "Built daily by .github/workflows/enso.yml; each monthly forecast issue is archived.",
      "phase": 1
    },
    {
      "id": "wfigs",
      "name": "Wildfire perimeters (NIFC WFIGS)",
      "owner": "National Interagency Fire Center",
      "region": "US",
      "kind": "arcgis",
      "url": "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services",
      "test_url": "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0?f=json",
      "refresh_sec": 1800,
      "license": "US public domain",
      "attribution": "Fire perimeters: NIFC WFIGS",
      "docs": "https://data-nifc.opendata.arcgis.com/",
      "phase": 1
    },
    {
      "id": "models_tc",
      "name": "Model cyclone tracks (ECMWF, GFS)",
      "owner": "ECMWF tropical cyclone track archive (AWS) and NHC model guidance a-decks",
      "region": "NA",
      "kind": "pipeline",
      "url": "data/models/tc/latest.json",
      "refresh_sec": 1800,
      "license": "ECMWF: CC BY 4.0; NHC: US public domain",
      "attribution": "Cyclone tracks: contains modified ECMWF open data (CC BY 4.0); GFS tracker via NHC",
      "docs": "https://confluence.ecmwf.int/display/FUG/Tropical+cyclone+track+archive",
      "note": "Built every 6 h by .github/workflows/tc-tracks.yml into models/tc/latest.json.",
      "phase": 1
    },
    {
      "id": "nws_dat",
      "name": "NWS Damage Assessment Toolkit (tornado surveys)",
      "owner": "NOAA National Weather Service",
      "region": "US",
      "kind": "proxy",
      "url": "api/dat",
      "refresh_sec": 0,
      "license": "US government public data (preliminary; official statistics are in NCEI Storm Data)",
      "attribution": "Tornado surveys: NOAA/NWS Damage Assessment Toolkit",
      "docs": "https://apps.dat.noaa.gov/stormdamage/damageviewer/",
      "note": "Surveyed paths and EF damage swaths, relayed and cached by worker.mjs at /api/dat.",
      "phase": 1
    },
    {
      "id": "acis",
      "name": "ACIS station climate data",
      "owner": "NOAA Regional Climate Centers (Applied Climate Information System)",
      "region": "US",
      "kind": "proxy",
      "url": "api/acis/",
      "refresh_sec": 0,
      "license": "US public data from the NOAA Regional Climate Centers",
      "attribution": "Station records: NOAA RCC ACIS",
      "docs": "https://www.rcc-acis.org/docs_webservices.html",
      "note": "Daily records and 1991-2020 normals for the nearest long-record station, relayed and cached 6 h by worker.mjs.",
      "phase": 1
    },
    {
      "id": "imerg",
      "name": "NASA GPM IMERG precipitation normals",
      "owner": "NASA Goddard Space Flight Center, GPM mission",
      "region": "Global",
      "kind": "pipeline",
      "url": "data/models/climo/imerg/",
      "refresh_sec": 0,
      "license": "NASA data, freely available (credit NASA GPM)",
      "attribution": "Precipitation normals: NASA GPM IMERG",
      "docs": "https://gpm.nasa.gov/data/imerg/precipitation-climatology",
      "note": "Annual and monthly normals averaged to the 0.25-degree model grid by .github/workflows/climo-imerg.yml (run once).",
      "phase": 1
    },
    {
      "id": "atlas14",
      "name": "NOAA Atlas 14 return periods",
      "owner": "NWS Hydrometeorological Design Studies Center (HDSC)",
      "region": "US",
      "kind": "pipeline",
      "url": "data/models/climo/atlas14/",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "Return periods: NOAA Atlas 14 (NWS HDSC)",
      "docs": "https://hdsc.nws.noaa.gov/pfds/",
      "note": "24-hour partial-duration depths, 1 to 100-year, averaged to the 0.25-degree model grid by .github/workflows/climo-atlas14.yml (run once).",
      "phase": 1
    },
    {
      "id": "models_ecmwf",
      "name": "UziWx model data (ECMWF)",
      "owner": "UziWx pipeline from ECMWF IFS open data (Google Cloud mirror, fallback data.ecmwf.int)",
      "region": "NA",
      "kind": "pipeline",
      "url": "data/models/ecmwf/",
      "refresh_sec": 0,
      "license": "CC BY 4.0, ECMWF open data terms of use",
      "attribution": "Contains modified ECMWF open data (CC BY 4.0)",
      "docs": "https://www.ecmwf.int/en/forecasts/datasets/open-data",
      "note": "Built by .github/workflows/models-ecmwf.yml; served from R2 at /data/models/ecmwf by worker.mjs. Modified: cut to North America, units converted, re-gridded.",
      "phase": 1
    },
    {
      "id": "geomet",
      "name": "MSC GeoMet WMS (radar, GOES, Canadian models)",
      "owner": "Environment and Climate Change Canada",
      "region": "NA",
      "kind": "wms",
      "url": "https://geo.weather.gc.ca/geomet",
      "test_url": "https://geo.weather.gc.ca/geomet?service=WMS&version=1.3.0&request=GetCapabilities&layer=RADAR_1KM_RRAI",
      "refresh_sec": 0,
      "license": "ECCC Data Servers End-use Licence",
      "attribution": "Environment and Climate Change Canada",
      "docs": "https://eccc-msc.github.io/open-data/msc-geomet/wms_en",
      "wms_check": [
        "RADAR_1KM_RRAI",
        "RADAR_1KM_RSNO",
        "GOES-East_1km_NaturalColor",
        "GOES-East_2km_NightIR",
        "GOES-West_1km_NaturalColor",
        "GOES-West_2km_NightIR",
        "GDPS_15km_AirTemp_2m",
        "GDPS_15km_PrecipType-Significant1h"
      ],
      "phase": 1
    },
    {
      "id": "nowcoast",
      "name": "NOAA nowCOAST lightning WMS",
      "owner": "NOAA NOS nowCOAST",
      "region": "US",
      "kind": "wms",
      "url": "https://nowcoast.noaa.gov/geoserver/observations/lightning_detection/ows",
      "test_url": "https://nowcoast.noaa.gov/geoserver/observations/lightning_detection/ows?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "NOAA nowCOAST",
      "docs": "https://nowcoast.noaa.gov/",
      "phase": 1
    },
    {
      "id": "ndfd",
      "name": "NWS NDFD forecast grids WMS",
      "owner": "NOAA National Weather Service",
      "region": "US",
      "kind": "wms",
      "url": "https://digital.weather.gov/ndfd.conus/wms",
      "test_url": "https://digital.weather.gov/ndfd.conus/wms?REQUEST=GetCapabilities",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "NOAA/NWS NDFD",
      "docs": "https://digital.weather.gov/staticpages/mapservices.php",
      "wms_check": [
        "ndfd.conus.maxt"
      ],
      "phase": 3,
      "note": "WMS 1.1.1 only: use srs=EPSG:3857, not crs. Sends no CORS header, so MapLibre cannot load its tiles in the browser (confirmed in testing 2026-12-18). Render through the v0.3 pipeline instead.",
      "wms_version": "1.1.1"
    },
    {
      "id": "nws_mapservices",
      "name": "NWS map services (WWA, NHC)",
      "owner": "NOAA National Weather Service",
      "region": "US",
      "kind": "arcgis",
      "url": "https://mapservices.weather.noaa.gov",
      "test_url": "https://mapservices.weather.noaa.gov/tropical/rest/services/tropical/NHC_tropical_weather/MapServer?f=json",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "NOAA/NWS, NOAA/NHC",
      "docs": "https://www.weather.gov/gis/cloudgiswebservices",
      "phase": 1
    },
    {
      "id": "basemaps",
      "name": "Base maps (OpenFreeMap, NASA GIBS)",
      "owner": "OpenFreeMap; NASA GIBS",
      "region": "Global",
      "kind": "json",
      "url": "https://tiles.openfreemap.org/styles/positron",
      "refresh_sec": 0,
      "license": "OpenFreeMap: free, no key, commercial use allowed; data \u00a9 OpenMapTiles, \u00a9 OpenStreetMap contributors (ODbL). GIBS imagery open with acknowledgement.",
      "attribution": "OpenFreeMap \u00a9 OpenMapTiles Data from OpenStreetMap; NASA GIBS",
      "docs": "https://openfreemap.org/quick_start/",
      "phase": 1,
      "test_url": "https://tiles.openfreemap.org/styles/positron",
      "note": "Dark style URL follows the documented pattern but is not listed on the quick-start page; app falls back to imagery if it fails."
    },
    {
      "id": "nws_alerts",
      "name": "NWS active alerts",
      "owner": "NOAA National Weather Service",
      "region": "US",
      "kind": "geojson",
      "url": "https://api.weather.gov/alerts/active?status=actual",
      "refresh_sec": 120,
      "license": "US public domain",
      "attribution": "NOAA/NWS",
      "docs": "https://www.weather.gov/documentation/services-web-api",
      "expect": {
        "type": "FeatureCollection",
        "feature_props": [
          "event",
          "severity",
          "headline"
        ]
      },
      "phase": 1
    },
    {
      "id": "nws_points",
      "name": "NWS point forecast",
      "owner": "NOAA National Weather Service",
      "region": "US",
      "kind": "json",
      "url": "https://api.weather.gov/points/{lat},{lon}",
      "test_url": "https://api.weather.gov/points/40.71,-74.01",
      "refresh_sec": 0,
      "license": "US public domain",
      "attribution": "NOAA/NWS",
      "docs": "https://www.weather.gov/documentation/services-web-api",
      "expect": {
        "props": [
          "forecast",
          "relativeLocation"
        ]
      },
      "phase": 1
    },
    {
      "id": "eccc_alerts",
      "name": "ECCC weather alerts",
      "owner": "Environment and Climate Change Canada (MSC GeoMet)",
      "region": "CA",
      "kind": "geojson",
      "url": "https://api.weather.gc.ca/collections/weather-alerts/items?f=json&lang=en&limit=1000",
      "refresh_sec": 300,
      "license": "ECCC Data Servers End-use Licence",
      "attribution": "Environment and Climate Change Canada",
      "docs": "https://eccc-msc.github.io/open-data/msc-data/alerts/readme_alerts-geomet_en",
      "expect": {
        "type": "FeatureCollection"
      },
      "phase": 1
    },
    {
      "id": "iem_tiles",
      "name": "IEM tile cache (radar, GOES, HRRR, MRMS)",
      "owner": "Iowa Environmental Mesonet (from NWS NEXRAD)",
      "region": "US",
      "kind": "tiles",
      "url": "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/{layer}/{z}/{x}/{y}.png",
      "test_url": "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/ridge::USCOMP-N0Q-0/4/3/6.png",
      "refresh_sec": 300,
      "license": "Free public service, credit the IEM",
      "attribution": "Iowa Environmental Mesonet (radar: NWS NEXRAD; satellite: NOAA GOES; model: NOAA HRRR; MRMS: NOAA NSSL)",
      "docs": "https://mesonet.agron.iastate.edu/ogc/",
      "phase": 1
    },
    {
      "id": "spc_day1",
      "name": "SPC Day 1 categorical outlook",
      "owner": "NOAA Storm Prediction Center",
      "region": "US",
      "kind": "geojson",
      "url": "https://www.spc.noaa.gov/products/outlook/day1otlk_cat.nolyr.geojson",
      "refresh_sec": 900,
      "license": "US public domain",
      "attribution": "NOAA/SPC",
      "docs": "https://www.spc.noaa.gov/gis/",
      "expect": {
        "type": "FeatureCollection"
      },
      "cors_verified": false,
      "phase": 1
    },
    {
      "id": "usgs_quakes",
      "name": "USGS earthquakes M2.5+ (24 h)",
      "owner": "US Geological Survey",
      "region": "NA+",
      "kind": "geojson",
      "url": "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson",
      "refresh_sec": 300,
      "license": "US public domain",
      "attribution": "USGS",
      "docs": "https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php",
      "expect": {
        "type": "FeatureCollection",
        "feature_props": [
          "mag",
          "place",
          "time"
        ]
      },
      "phase": 1
    },
    {
      "id": "openmeteo_geocode",
      "name": "Open-Meteo geocoding (place search)",
      "owner": "Open-Meteo (GeoNames data)",
      "region": "Global",
      "kind": "json",
      "url": "https://geocoding-api.open-meteo.com/v1/search",
      "test_url": "https://geocoding-api.open-meteo.com/v1/search?name=Albany&count=1",
      "refresh_sec": 0,
      "license": "Free for non-commercial use; GeoNames data CC BY 4.0",
      "attribution": "Place search: Open-Meteo, GeoNames",
      "docs": "https://open-meteo.com/en/docs/geocoding-api",
      "note": "Searched only when you type in the place box.",
      "phase": 1
    },
    {
      "id": "openmeteo_forecast",
      "name": "Open-Meteo forecast",
      "owner": "Open-Meteo",
      "region": "Global",
      "kind": "json",
      "url": "https://api.open-meteo.com/v1/forecast",
      "test_url": "https://api.open-meteo.com/v1/forecast?latitude=45.42&longitude=-75.69&daily=temperature_2m_max&forecast_days=1",
      "refresh_sec": 0,
      "license": "CC BY 4.0, free API is non-commercial only",
      "attribution": "Weather data by Open-Meteo.com",
      "docs": "https://open-meteo.com/en/docs",
      "expect": {
        "keys": [
          "daily"
        ]
      },
      "phase": 1
    },
    {
      "id": "openmeteo_archive",
      "name": "Open-Meteo ERA5 archive (climatology)",
      "owner": "Open-Meteo / Copernicus ECMWF ERA5",
      "region": "Global",
      "kind": "json",
      "url": "https://archive-api.open-meteo.com/v1/archive",
      "test_url": "https://archive-api.open-meteo.com/v1/archive?latitude=45.42&longitude=-75.69&start_date=2020-01-01&end_date=2020-01-02&daily=wind_gusts_10m_max",
      "refresh_sec": 0,
      "license": "CC BY 4.0 (contains Copernicus data), free API is non-commercial only",
      "attribution": "ERA5 via Open-Meteo.com",
      "docs": "https://open-meteo.com/en/docs/historical-weather-api",
      "expect": {
        "keys": [
          "daily"
        ]
      },
      "phase": 1
    },
    {
      "id": "fema_declarations",
      "name": "FEMA disaster declarations",
      "owner": "FEMA OpenFEMA",
      "region": "US",
      "kind": "pipeline",
      "url": "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries",
      "test_url": "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries?$top=1",
      "refresh_sec": 0,
      "license": "US government work, cite per OpenFEMA terms",
      "attribution": "FEMA OpenFEMA",
      "docs": "https://www.fema.gov/about/openfema/data-sets",
      "expect": {
        "keys": [
          "DisasterDeclarationsSummaries"
        ]
      },
      "phase": 2
    },
    {
      "id": "nfip_claims",
      "name": "NFIP redacted claims (v3)",
      "owner": "FEMA OpenFEMA",
      "region": "US",
      "kind": "pipeline",
      "url": "https://www.fema.gov/openfema-data-page/nfip-redacted-claims-v3",
      "refresh_sec": 0,
      "license": "US government work, cite per OpenFEMA terms",
      "attribution": "FEMA OpenFEMA",
      "docs": "https://www.fema.gov/openfema-data-page/nfip-redacted-claims-v3",
      "note": "v2 endpoint data frozen as of 2026-06-01. Use v3.",
      "phase": 2
    }
  ]
};
