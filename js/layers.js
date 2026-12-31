// Layer catalogue. Every map overlay is defined here, nowhere else.
// Each layer says WHERE its images come from (src, matching an id in sources.js)
// and HOW it moves in time:
//   time.kind "past"     -> archive or recent frames, t <= now
//   time.kind "forecast" -> model frames, t >= model run
//   time.kind "wms"      -> server lists its own times (probed at load)
//   time.kind "none"     -> latest only ("live" badge)
// url(t, ctx) returns a tile URL template for time t (ms), or null if the
// layer has nothing for that time (the layer then hides itself).
(function () {
  "use strict";

  var IEM = "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/";      // 5-min cache: latest products
  var IEM_C = "https://mesonet.agron.iastate.edu/c/tile.py/1.0.0/";        // 14-day cache: fixed timestamps (IEM's advice)
  var GEOMET = "https://geo.weather.gc.ca/geomet";
  var NWS_MS = "https://mapservices.weather.noaa.gov";

  function pad(n, w) { return String(n).padStart(w || 2, "0"); }
  function stamp(t) { var d = new Date(t); return d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + pad(d.getUTCHours()) + pad(d.getUTCMinutes()); }
  function floorTo(t, min) { var ms = min * 60000; return Math.floor(t / ms) * ms; }
  // util.iemRelay: tiles through our Worker (/api/iem/...) when the browser cannot reach IEM directly
  function relayOn() { return !!(window.WX_LAYERS && window.WX_LAYERS.util.iemRelay); }
  function iem(name) { return (relayOn() ? "api/iem/cache/tile.py/1.0.0/" : IEM) + name + "/{z}/{x}/{y}.png"; }
  function isoMin(t) { return new Date(t).toISOString().slice(0, 16) + ":00Z"; }
  // Geostationary imagery is published 20 to 40 minutes after the scan: use the newest image that exists.
  function geoTime(t, c, latencyMin, step) { return Math.min(floorTo(t, step), floorTo(c.now - latencyMin * 60000, step)); }
  // NOAA radar backup: an ArcGIS ImageServer drawn per tile. With no time it returns the newest mosaic.
  var NOAA_RADAR_H = 4;
  function noaaRadar(t) {
    return NWS_MS + "/eventdriven/rest/services/radar/radar_base_reflectivity_time/ImageServer/exportImage" +
      "?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png&transparent=true&f=image" + (t ? "&time=" + t : "");
  }
  function iemC(name) { return (relayOn() ? "api/iem/c/tile.py/1.0.0/" : IEM_C) + name + "/{z}/{x}/{y}.png"; }
  function wms(base, layer, extra, style) {
    return base + "?service=WMS&version=1.3.0&request=GetMap&layers=" + encodeURIComponent(layer) +
      "&styles=" + encodeURIComponent(style || "") + "&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true" + (extra || "");
  }
  // WMS 1.1.1 servers (e.g. NDFD) use SRS instead of CRS.
  function wms111(base, layer) {
    return base + "?service=WMS&version=1.1.1&request=GetMap&layers=" + encodeURIComponent(layer) +
      "&styles=&srs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true";
  }
  function arcgis(service, layers) {
    return service + "/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&f=image" +
      (layers ? "&layers=" + encodeURIComponent(layers) : "");
  }
  // HRRR: use the run from 2 h ago so it is reliably complete on the server.
  // app.js probes IEM for the newest run it actually serves and stores it in util.hrrr.
  function hrrrRun(now) { var h = window.WX_LAYERS && window.WX_LAYERS.util.hrrr; return h && h.run ? h.run : floorTo(now - 2 * 3600000, 60); }

  var L = [
    // ---------------- Live observations ----------------
    {
      id: "nexrad", group: "obs", name: "Radar: US NEXRAD mosaic", src: "iem_tiles", on: true, opacity: 0.75,
      time: { kind: "past", step: 5, maxAgeH: 24 * 365.25 * 32 },
      legend: "dbz",
      url: function (t, c) {
        if (t < Date.UTC(1995, 0, 1)) return null;
        // Always a fixed scan time, never IEM's moving "latest" tiles: those are cached tile by tile, so tiles
        // loaded minutes apart showed different scans side by side, with straight seams between them.
        // Live is the newest composite IEM reports (util.n0q, from its n0q_0.json), or 10 minutes back until known.
        var U = window.WX_LAYERS && window.WX_LAYERS.util, latest = ((U && U.n0q) || floorTo(c.now - 10 * 60000, 5)) - ((U && U.n0qBack) || 0) * 60000;
        var tt = c.now - t < 10 * 60000 ? latest : Math.min(floorTo(t, 5), latest);
        // Backup: when IEM's tiles fail, NOAA's own radar service covers the last four hours (app.js sets util.radarAlt).
        if (U && U.radarAlt && c.now - t <= NOAA_RADAR_H * 3600000) return noaaRadar(c.now - t < 10 * 60000 ? null : floorTo(t, 5));
        // IEM's high-resolution N0Q composite starts in November 2010; the older N0R one goes back to 1995.
        return iemC("ridge::USCOMP-" + (tt < Date.UTC(2010, 10, 13) ? "N0R-" : "N0Q-") + stamp(tt));
      },
      note: "Archive at any 5-minute time back to 1995 (coarser before November 2010). Iowa Environmental Mesonet."
    },
    {
      id: "ca_radar", group: "obs", name: "Radar: North America rain rate", src: "geomet", on: false, opacity: 0.75,
      time: { kind: "wms" }, wmsLayer: "RADAR_1KM_RRAI", legendWms: true,
      url: function (t, c) { return wms(GEOMET, "RADAR_1KM_RRAI", c.wmsTime ? "&time=" + c.wmsTime : ""); },
      note: "ECCC composite including Canadian radars. Last 3 hours."
    },
    {
      id: "ca_radar_snow", group: "obs", name: "Radar: North America snow rate", src: "geomet", on: false, opacity: 0.75,
      time: { kind: "wms" }, wmsLayer: "RADAR_1KM_RSNO", legendWms: true,
      url: function (t, c) { return wms(GEOMET, "RADAR_1KM_RSNO", c.wmsTime ? "&time=" + c.wmsTime : ""); }
    },
    {
      id: "goes_e_nc", group: "obs", name: "Satellite: GOES-East natural colour", src: "geomet", on: false, opacity: 0.9,
      time: { kind: "wms" }, wmsLayer: "GOES-East_1km_NaturalColor",
      url: function (t, c) { return wms(GEOMET, "GOES-East_1km_NaturalColor", c.wmsTime ? "&time=" + c.wmsTime : ""); },
      note: "Daytime only: blank at night. Use night IR after dark."
    },
    {
      id: "rv_radar", group: "obs", name: "Radar: Worldwide (RainViewer)", src: "rainviewer", on: false, opacity: 0.8, maxzoom: 7,
      time: { kind: "past", step: 10, maxAgeH: 2 },
      url: function (t, c) {
        var R = window.WX_LAYERS.util.rv; if (!R || !R.frames.length) return null;
        var best = null, bd = Infinity;
        R.frames.forEach(function (f) { var d = Math.abs(f.time * 1000 - t); if (d < bd) { bd = d; best = f; } });
        if (!best || bd > 11 * 60000) return null;
        return R.host + best.path + "/256/{z}/{x}/{y}/4/1_1.png";
      },
      note: "Composite of over 1,000 national radars in about 150 countries, every 10 minutes for the past 2 hours. Coarser than NEXRAD (detail up to zoom 7). Weather data by RainViewer, personal and educational use."
    },
    {
      id: "sat_hima_ir", group: "obs", name: "Satellite: Himawari IR (Asia-Pacific)", src: "gibs", on: false, opacity: 0.85, maxzoom: 6,
      time: { kind: "past", step: 10, maxAgeH: 24 * 30 },
      url: function (t, c) {
        return "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Himawari_AHI_Band13_Clean_Infrared/default/" + isoMin(geoTime(t, c, 40, 10)) +
          "/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png";
      },
      note: "Japan's Himawari geostationary satellite, clean longwave infrared (10.4 µm) every 10 minutes: East Asia, Australia and the West Pacific. Via NASA GIBS, about 40 minutes behind real time."
    },
    {
      id: "sat_mtg_ir", group: "obs", name: "Satellite: Meteosat (MTG) IR (Europe, Africa)", src: "eumetview", on: false, opacity: 0.85,
      time: { kind: "past", step: 10, maxAgeH: 24 * 14 },
      url: function (t, c) { return wms("https://view.eumetsat.int/geoserver/wms", "mtg_fd:ir105_hrfi", "&time=" + isoMin(geoTime(t, c, 30, 10))); },
      note: "EUMETSAT's Meteosat Third Generation full disc, infrared 10.5 µm every 10 minutes: Europe, Africa and the Atlantic."
    },
    {
      id: "goes_e_ir", group: "obs", name: "Satellite: GOES-East night IR", src: "geomet", on: false, opacity: 0.85,
      time: { kind: "wms" }, wmsLayer: "GOES-East_2km_NightIR",
      url: function (t, c) { return wms(GEOMET, "GOES-East_2km_NightIR", c.wmsTime ? "&time=" + c.wmsTime : ""); }
    },
    {
      id: "goes_w_nc", group: "obs", name: "Satellite: GOES-West natural colour", src: "geomet", on: false, opacity: 0.9,
      time: { kind: "wms" }, wmsLayer: "GOES-West_1km_NaturalColor",
      url: function (t, c) { return wms(GEOMET, "GOES-West_1km_NaturalColor", c.wmsTime ? "&time=" + c.wmsTime : ""); }
    },
    {
      id: "goes_w_ir", group: "obs", name: "Satellite: GOES-West night IR", src: "geomet", on: false, opacity: 0.85,
      time: { kind: "wms" }, wmsLayer: "GOES-West_2km_NightIR",
      url: function (t, c) { return wms(GEOMET, "GOES-West_2km_NightIR", c.wmsTime ? "&time=" + c.wmsTime : ""); }
    },
    {
      id: "goes_ir13", group: "obs", name: "Satellite: GOES-East IR band 13 (CONUS)", src: "iem_tiles", on: false, opacity: 0.8,
      time: { kind: "none" },
      url: function () { return iem("goes_east_conus_ch13"); }
    },
    {
      id: "goes_wv09", group: "obs", name: "Satellite: GOES-East water vapour band 9", src: "iem_tiles", on: false, opacity: 0.8,
      time: { kind: "none" },
      url: function () { return iem("goes_east_conus_ch09"); }
    },
    {
      id: "mrms_p24", group: "obs", name: "MRMS 24 h rainfall", src: "iem_tiles", on: false, opacity: 0.75,
      time: { kind: "past", step: 60, maxAgeH: 24 * 365 * 10 },
      url: function (t, c) {
        if (c.now - t < 60 * 60000) return iem("q2-p24h");
        return iemC("mrms::p24h-" + stamp(floorTo(t, 60)));
      },
      note: "Radar-plus-gauge 24 h totals ending at the selected hour. Archive since 2015."
    },
    {
      id: "lightning", group: "obs", name: "Lightning strike density", src: "nowcoast", on: false, opacity: 0.85,
      time: { kind: "none" }, wmsBase: "https://nowcoast.noaa.gov/geoserver/observations/lightning_detection/ows", wmsLayer: "auto",
      url: function (t, c) { return c.wmsName ? wms(this.wmsBase, c.wmsName) : null; },
      note: "Layer name read from the service at load. Experimental."
    },

    // ---------------- Forecast models ----------------
    {
      id: "gfs_mslp", group: "model", name: "GFS sea-level pressure (isobars, H/L)", src: "models", on: false, opacity: 0.6,
      gridded: { model: "gfs", field: "mslp", palette: "pressure" }, legendTitle: "GFS sea-level pressure (hPa)", hoverLabel: "GFS MSLP",
      note: ""
    },
    {
      id: "gfs_z500", group: "model", name: "GFS 500 mb height (contours every 6 dam)", src: "models", on: false, opacity: 0.75,
      gridded: { model: "gfs", field: "z500", palette: "height500" }, legendTitle: "GFS 500 mb height (dam)", hoverLabel: "GFS 500 mb",
      note: "Steering-level pattern: troughs (cold colours) and ridges (warm colours)."
    },
    {
      id: "gfs_t2m", group: "model", name: "GFS 2 m temperature", src: "models", on: false, opacity: 0.8,
      gridded: { model: "gfs", field: "t2m", palette: "temp" }, legendTitle: "GFS 2 m temperature (°F)", hoverLabel: "GFS temp",
      note: "Air temperature about head height. The colour break at 32 °F marks freezing."
    },
    {
      id: "gfs_t850", group: "model", name: "GFS 850 mb temperature", src: "models", on: false, opacity: 0.8,
      gridded: { model: "gfs", field: "t850", palette: "temp850" }, legendTitle: "GFS 850 mb temperature (°C)", hoverLabel: "GFS 850 mb",
      note: "About 1.5 km up. The 0 °C line is the classic rain and snow divider; warm air here over cold ground means sleet or freezing rain."
    },
    {
      id: "gfs_wind", group: "model", name: "GFS wind animation", src: "models", on: false, opacity: 0.9,
      wind: { model: "gfs" }, legendTitle: "GFS 10 m wind (mph)", hoverLabel: "GFS wind",
      note: "Moving streaks follow the 10 m wind; brighter and faster means stronger. Follows the timeline."
    },
    {
      id: "gfs_gust", group: "model", name: "GFS surface wind gust", src: "models", on: false, opacity: 0.85,
      gridded: { model: "gfs", field: "gust", palette: "gust" }, legendTitle: "GFS surface wind gust (mph)", hoverLabel: "GFS gust",
      note: "Shown from 20 mph."
    },
    {
      id: "gfs_apcp", group: "model", name: "GFS total precipitation", src: "models", on: false, opacity: 0.9,
      gridded: { model: "gfs", field: "apcp", palette: "qpf" }, legendTitle: "GFS total precipitation since run start (in)", hoverLabel: "GFS precip",
      note: "Running total from the start of the run (liquid equivalent, so snow shows as melted water)."
    },
    {
      id: "gfs_pwat", group: "model", name: "GFS precipitable water", src: "models", on: false, opacity: 0.8,
      gridded: { model: "gfs", field: "pwat", palette: "pwat" }, legendTitle: "GFS precipitable water (in)", hoverLabel: "GFS PWAT",
      note: "Total water vapour in the column; high values flag heavy-rain and flood setups."
    },
    {
      id: "gfs_cape", group: "model", name: "GFS most-unstable CAPE", src: "models", on: false, opacity: 0.85,
      gridded: { model: "gfs", field: "mucape", palette: "cape" }, legendTitle: "GFS most-unstable CAPE (J/kg)", hoverLabel: "GFS MUCAPE",
      note: "Instability for thunderstorms (parcel from the lowest 255 mb). Shown from 100 J/kg."
    },
    {
      id: "gfs_snow", group: "model", name: "GFS snowfall (10:1)", src: "models", on: false, opacity: 0.85,
      gridded: { model: "gfs", field: "snow", palette: "snow" }, legendTitle: "GFS snowfall since run start, 10:1 (in)", hoverLabel: "GFS snow",
      note: "Each step's new precipitation counted as snow where GFS says snow is falling, times 10. Real ratios run from about 5:1 (wet) to 20:1 (dry powder)."
    },
    {
      id: "gfs_ice", group: "model", name: "GFS freezing rain", src: "models", on: false, opacity: 0.85,
      gridded: { model: "gfs", field: "ice", palette: "ice" }, legendTitle: "GFS freezing rain since run start, liquid (in)", hoverLabel: "GFS freezing rain",
      note: "New precipitation where GFS says freezing rain is falling. Liquid amount: the ice that actually builds up on wires and trees is usually less. A quarter inch starts to bring down limbs and lines."
    },
    {
      id: "ec_mslp", group: "model", name: "ECMWF sea-level pressure (isobars, H/L)", src: "models_ecmwf", on: false, opacity: 0.6,
      gridded: { model: "ecmwf", field: "mslp", palette: "pressure" }, legendTitle: "ECMWF sea-level pressure (hPa)", hoverLabel: "ECMWF MSLP",
      note: ""
    },
    {
      id: "ec_z500", group: "model", name: "ECMWF 500 mb height (contours every 6 dam)", src: "models_ecmwf", on: false, opacity: 0.75,
      gridded: { model: "ecmwf", field: "z500", palette: "height500" }, legendTitle: "ECMWF 500 mb height (dam)", hoverLabel: "ECMWF 500 mb",
      note: ""
    },
    {
      id: "ec_t2m", group: "model", name: "ECMWF 2 m temperature", src: "models_ecmwf", on: false, opacity: 0.8,
      gridded: { model: "ecmwf", field: "t2m", palette: "temp" }, legendTitle: "ECMWF 2 m temperature (°F)", hoverLabel: "ECMWF temp",
      note: "Air temperature about head height. The colour break at 32 °F marks freezing."
    },
    {
      id: "ec_t850", group: "model", name: "ECMWF 850 mb temperature", src: "models_ecmwf", on: false, opacity: 0.8,
      gridded: { model: "ecmwf", field: "t850", palette: "temp850" }, legendTitle: "ECMWF 850 mb temperature (°C)", hoverLabel: "ECMWF 850 mb",
      note: "About 1.5 km up. The 0 °C line is the classic rain and snow divider."
    },
    {
      id: "ec_wind", group: "model", name: "ECMWF wind animation", src: "models_ecmwf", on: false, opacity: 0.9,
      wind: { model: "ecmwf" }, legendTitle: "ECMWF 10 m wind (mph)", hoverLabel: "ECMWF wind",
      note: "Moving streaks follow the 10 m wind; brighter and faster means stronger. Follows the timeline."
    },
    {
      id: "ec_gust", group: "model", name: "ECMWF 10 m wind gust", src: "models_ecmwf", on: false, opacity: 0.85,
      gridded: { model: "ecmwf", field: "gust", palette: "gust" }, legendTitle: "ECMWF 10 m wind gust, max in previous 3 to 6 h (mph)", hoverLabel: "ECMWF gust",
      note: "Strongest gust since the previous step (3 or 6 h), so it runs a little higher than GFS's instant gust. None at hour 0."
    },
    {
      id: "ec_apcp", group: "model", name: "ECMWF total precipitation", src: "models_ecmwf", on: false, opacity: 0.9,
      gridded: { model: "ecmwf", field: "apcp", palette: "qpf" }, legendTitle: "ECMWF total precipitation since run start (in)", hoverLabel: "ECMWF precip",
      note: ""
    },
    {
      id: "ec_pwat", group: "model", name: "ECMWF precipitable water", src: "models_ecmwf", on: false, opacity: 0.8,
      gridded: { model: "ecmwf", field: "pwat", palette: "pwat" }, legendTitle: "ECMWF precipitable water (in)", hoverLabel: "ECMWF PWAT",
      note: ""
    },
    {
      id: "ec_cape", group: "model", name: "ECMWF most-unstable CAPE", src: "models_ecmwf", on: false, opacity: 0.85,
      gridded: { model: "ecmwf", field: "mucape", palette: "cape" }, legendTitle: "ECMWF most-unstable CAPE (J/kg)", hoverLabel: "ECMWF MUCAPE",
      note: ""
    },
    {
      id: "ec_snow", group: "model", name: "ECMWF snowfall (10:1)", src: "models_ecmwf", on: false, opacity: 0.85,
      gridded: { model: "ecmwf", field: "snow", palette: "snow" }, legendTitle: "ECMWF snowfall since run start, 10:1 (in)", hoverLabel: "ECMWF snow",
      note: "New precipitation where ECMWF's precipitation type is snow (or half of it in a rain and snow mix), times 10."
    },
    {
      id: "ec_ice", group: "model", name: "ECMWF freezing rain", src: "models_ecmwf", on: false, opacity: 0.85,
      gridded: { model: "ecmwf", field: "ice", palette: "ice" }, legendTitle: "ECMWF freezing rain since run start, liquid (in)", hoverLabel: "ECMWF freezing rain",
      note: "New precipitation where ECMWF's precipitation type is freezing rain or freezing drizzle. Liquid amount, an upper bound on ice accretion."
    },
    {
      id: "ai_mslp", group: "model", name: "ECMWF AIFS (AI) sea-level pressure", src: "models_aifs", on: false, opacity: 0.6,
      gridded: { model: "aifs", field: "mslp", palette: "pressure" }, legendTitle: "AIFS sea-level pressure (hPa)", hoverLabel: "AIFS MSLP",
      note: "ECMWF's machine-learning model, run alongside the IFS. Often as skilful as the IFS for large-scale patterns and storm tracks; 6-hourly steps."
    },
    {
      id: "ai_z500", group: "model", name: "ECMWF AIFS (AI) 500 mb height", src: "models_aifs", on: false, opacity: 0.7,
      gridded: { model: "aifs", field: "z500", palette: "height500" }, legendTitle: "AIFS 500 mb height (dam)", hoverLabel: "AIFS 500 mb", note: ""
    },
    {
      id: "ai_t2m", group: "model", name: "ECMWF AIFS (AI) 2 m temperature", src: "models_aifs", on: false, opacity: 0.75,
      gridded: { model: "aifs", field: "t2m", palette: "temp" }, legendTitle: "AIFS 2 m temperature (°F)", hoverLabel: "AIFS 2 m temp", note: ""
    },
    {
      id: "ai_apcp", group: "model", name: "ECMWF AIFS (AI) total precipitation", src: "models_aifs", on: false, opacity: 0.9,
      gridded: { model: "aifs", field: "apcp", palette: "qpf" }, legendTitle: "AIFS total precipitation since run start (in)", hoverLabel: "AIFS precip",
      note: "AI models tend to smooth the heaviest rain: read it for where, more than how much."
    },
    {
      id: "pct", group: "model", name: "Forecast against climate (ERA5)", src: "era5_daily", on: false, opacity: 0.85,
      gridded: { pct: true, palette: "pct" }, legendTitle: "Forecast against ERA5 days in this month", hoverLabel: "Against climate",
      note: "The GFS or ECMWF peak gust or 24 h rain at the selected time, ranked among ERA5 days in the same calendar month, 1995 to 2024, at each place. Red: windier (or wetter) than 99 days in 100 there. ERA5 is a 31 km reanalysis, so read it as a screening guide."
    },
    {
      id: "cmp", group: "model", name: "Compare and trend", src: "models", on: false, opacity: 0.85,
      gridded: { compare: true, model: "gfs", field: "d", palette: "diff_mslp" }, legendTitle: "Difference", hoverLabel: "Difference",
      note: "ECMWF minus GFS at the same time, or how the latest run changed from an earlier one. Warm or green: higher or wetter; cool or brown: lower or drier."
    },
    {
      id: "rp", group: "model", name: "Rain vs return period (US)", src: "atlas14", on: false, opacity: 0.85,
      gridded: { rp: true, model: "gfs", field: "rp", palette: "rp" }, legendTitle: "24 h rain as a return period (years)", hoverLabel: "24 h rain",
      note: "Model rain over the 24 h ending at the selected time, ranked against NOAA Atlas 14 24-hour depths (1 to 100-year, averaged to 0.25°). A screening signal for flood risk, not a hydrologic analysis. Contiguous US only."
    },
    {
      id: "tc", group: "model", name: "Cyclone tracks: ECMWF ensemble and GFS", src: "models_tc", on: false, opacity: 0.9, vector: true, timeline: true,
      note: "Forecast tracks for the Atlantic and Pacific basins: ECMWF deterministic (white) and its 50 ensemble members (violet), GFS (blue). Includes developing lows not yet named. Dots: intensity; ring: position at the selected time. Updated every 6 h."
    },
    {
      id: "hrrr_refd", group: "model", name: "HRRR simulated radar", src: "iem_tiles", on: false, opacity: 0.75,
      time: { kind: "forecast", step: 60, maxH: 18 }, legend: "dbz",
      url: function (t, c) {
        var run = hrrrRun(c.now), min = Math.round((t - run) / 60000);
        if (min < 0 || min > 18 * 60) return null;
        min = Math.round(min / 60) * 60;
        var h = window.WX_LAYERS.util.hrrr;
        if (h && h.latest) return iem("hrrr::REFD-F" + pad(min, 4) + "-0");   // fallback: IEM's "latest run" form
        return iemC("hrrr::REFD-F" + pad(min, 4) + "-" + stamp(run));
      },
      runLabel: function (c) { var h = window.WX_LAYERS.util.hrrr; return h && h.latest ? "HRRR latest run (time approximate)" : "HRRR " + new Date(hrrrRun(c.now)).toISOString().slice(11, 13) + "z run"; },
      note: "3 km convection-allowing model, hourly runs, 18 h shown."
    },
    {
      id: "gdps_tt", group: "model", name: "Canadian GDPS 2 m temperature", src: "geomet", on: false, opacity: 0.65,
      time: { kind: "wms" }, wmsLayer: "GDPS_15km_AirTemp_2m", legendWms: true,
      url: function (t, c) { return wms(GEOMET, "GDPS_15km_AirTemp_2m", c.wmsTime ? "&time=" + c.wmsTime : ""); },
      note: "Global model, latest run. Valid time follows the slider."
    },
    {
      id: "gdps_ptype", group: "model", name: "Canadian GDPS precipitation type", src: "geomet", on: false, opacity: 0.75,
      time: { kind: "wms" }, wmsLayer: "GDPS_15km_PrecipType-Significant1h", legendWms: true,
      url: function (t, c) { return wms(GEOMET, "GDPS_15km_PrecipType-Significant1h", c.wmsTime ? "&time=" + c.wmsTime : ""); }
    },

    // ---------------- Hazards and outlooks ----------------
    {
      id: "wwa", group: "hazard", name: "NWS watches, warnings, advisories (all zones)", src: "nws_mapservices", on: false, opacity: 0.6,
      time: { kind: "none" },
      url: function () { return arcgis(NWS_MS + "/eventdriven/rest/services/WWA/watch_warn_adv/MapServer"); },
      note: "Includes zone-based hazards that have no polygon in the alert feed."
    },
    {
      id: "nhc", group: "hazard", name: "NHC tropical cyclones and outlooks", src: "nws_mapservices", on: false, opacity: 0.9,
      time: { kind: "none" },
      url: function () { return arcgis(NWS_MS + "/tropical/rest/services/tropical/NHC_tropical_weather/MapServer"); }
    },
    { id: "nws_alerts", group: "hazard", name: "US warning polygons", src: "nws_alerts", on: true, opacity: 0.35, vector: true },
    { id: "eccc_alerts", group: "hazard", name: "Canada alerts", src: "eccc_alerts", on: true, opacity: 0.3, vector: true },
    { id: "warn_eu", group: "hazard", name: "Europe warnings by country (MeteoAlarm)", src: "meteoalarm", on: false, opacity: 0.4, vector: true,
      note: "Official warnings from about 38 national weather services, coloured by each country's highest level today: yellow be aware, orange be prepared, red take action. Click a country for its warnings." },
    { id: "warn_jp", group: "hazard", name: "Japan warnings and advisories (JMA)", src: "jma", on: false, opacity: 0.45, vector: true,
      note: "Japan Meteorological Agency warnings by municipality: yellow advisory, red warning, purple emergency warning. Heavy rain, flood, wind, snow, waves, storm surge and tsunami." },
    { id: "gdacs", group: "hazard", name: "Global disasters, last 14 days (GDACS)", src: "gdacs", on: false, opacity: 0.9, vector: true,
      note: "Earthquakes, tropical cyclones, floods, volcanoes, droughts and wildfires worldwide with the UN/EU alert level (green, orange, red) for likely humanitarian impact." },
    { id: "spc", group: "hazard", name: "SPC convective outlook (days 1 to 3)", src: "spc_day1", on: false, opacity: 0.4, vector: true, legend: "spc" },
    { id: "mesh", group: "hazard", name: "Hail swaths (MRMS MESH)", src: "mrms_mesh", on: false, opacity: 0.85,
      gridded: { mesh: true, palette: "mesh" }, legendTitle: "Largest hail estimated by radar (in)", hoverLabel: "Hail (MESH)",
      note: "NOAA MRMS Maximum Estimated Size of Hail over 24 hours: the last 24 hours, or any day (12z to 12z) since the archive began. A radar estimate of the largest hail aloft, often larger than what reached the ground. Pair it with storm reports." },
    {
      id: "sat_flood", group: "hazard", name: "Flood water seen by satellite (daily)", src: "ssec_realearth", on: false, opacity: 0.85, maxzoom: 10,
      time: { kind: "none" },
      url: function () { return "https://realearth.ssec.wisc.edu/tiles/ABI-Flood-DCOM/{z}/{x}/{y}.png"; },
      note: "Standing water detected by GOES ABI satellites over the last day, cloud-free views combined (NOAA JPSS/GOES flood mapping, George Mason University and SSEC). Shows where water is now, not a forecast; clouds can hide flooding. Source: SSEC RealEarth, UW-Madison."
    },
    { id: "warn_mx", group: "hazard", name: "Mexico alerts (SMN)", src: "smn", on: false, opacity: 0.45, vector: true,
      note: "Servicio Meteorológico Nacional (CONAGUA) alerts by state from its official CAP feed: tropical cyclones, heavy rain, cold fronts, heat, wind. Text in Spanish, as issued." },
    {
      id: "cpc_sea_t", group: "hazard", name: "CPC seasonal outlook: temperature (next 3 months)", src: "nws_mapservices", on: false, opacity: 0.6,
      time: { kind: "none" }, url: function () { return arcgis(NWS_MS + "/vector/rest/services/outlooks/cpc_sea_temp_outlk/MapServer", "show:0"); },
      note: "Chances of above (red) or below (blue) normal temperature for the coming 3-month season. Strongly shaped by ENSO in winter."
    },
    {
      id: "cpc_sea_p", group: "hazard", name: "CPC seasonal outlook: precipitation (next 3 months)", src: "nws_mapservices", on: false, opacity: 0.6,
      time: { kind: "none" }, url: function () { return arcgis(NWS_MS + "/vector/rest/services/outlooks/cpc_sea_precip_outlk/MapServer", "show:0"); },
      note: "Chances of above (green) or below (brown) normal precipitation for the coming 3-month season."
    },
    {
      id: "nfhl", group: "hazard", name: "FEMA flood zones (US, zoom in)", src: "fema_nfhl", on: false, opacity: 0.55, vector: true, minzoom: 13,
      note: "FEMA's effective flood maps (National Flood Hazard Layer), drawn from FEMA's own zone shapes. Blue shades are the 1% annual chance Special Flood Hazard Area (Zones A, AE, AH, AO, AR and A99, and V and VE on the coast, darkest), where flood insurance is required for federally backed mortgages; red is the regulatory floodway; orange is shaded Zone X (0.2% annual chance, the old Zone B); grey is unshaded Zone X (minimal hazard, the old Zone C). Click a zone for what it means. Shows from zoom 13; not every county has digital maps."
    },
    { id: "nhc_storms", group: "hazard", name: "NHC active storms", src: "models_tc", on: false, opacity: 0.95, vector: true,
      note: "Current position and intensity from NHC advisories, with links to the storm page, advisory and discussion. Pair with the NHC cone layer." },
    { id: "imerg", group: "hist", name: "Precipitation normals (NASA IMERG)", src: "imerg", on: false, opacity: 0.8,
      gridded: { climo: "imerg", palette: "normal_m" }, legendTitle: "Normal precipitation", hoverLabel: "Normal",
      note: "Satellite-based average precipitation from NASA GPM IMERG (Final V07B): monthly normals 2001 to 2022, annual June 2000 to May 2023, averaged to 0.25°. Covers land and ocean alike. Auto follows the month of the selected time." },
    { id: "hist_spc", group: "hist", name: "Storm reports: tornado, hail, wind (SPC)", src: "hist_spc", on: false, opacity: 0.85, vector: true,
      note: "Tornado tracks (by EF rating), hail (by size) and wind reports, 1950 to now; the latest years are preliminary. Click a report for details and the day's SPC page." },
    { id: "hist_hur", group: "hist", name: "Hurricane tracks since 1851 (HURDAT2)", src: "hist_hurdat", on: false, opacity: 0.85, vector: true,
      note: "Best tracks coloured by peak strength. Filter by years, ENSO phase (from CPC RONI, Aug to Oct, 1950 on), strength, basin and US landfall." },
    { id: "hist_dat", group: "hist", name: "Surveyed tornado paths (NWS)", src: "nws_dat", on: false, opacity: 0.75, vector: true,
      note: "Tornado paths as surveyed on the ground by the NWS (Damage Assessment Toolkit), with damage swaths shaded by EF rating. Surveys are preliminary; most cover about 2015 onward." },
    { id: "hist_gdacs", group: "hist", name: "Global disasters by year (GDACS)", src: "gdacs", on: false, opacity: 0.9, vector: true,
      note: "Every GDACS-alerted earthquake, cyclone, flood, volcano, drought and wildfire for a chosen year, worldwide, since 2008." },
    { id: "hist_fire", group: "hist", name: "Wildfire perimeters (US)", src: "wfigs", on: false, opacity: 0.6, vector: true,
      note: "Interagency perimeters: current fires, this year so far, or any past year (fires over 1,000 acres). The same year menu drives the Canada layer." },
    { id: "ca_fire", group: "hist", name: "Wildfires in Canada (CWFIS)", src: "cwfis", on: false, opacity: 0.65, vector: true,
      note: "Current: active fires from the provinces and territories (sized by area, coloured by stage of control) with satellite perimeter estimates. Past years: burned areas of 400 ha (about 1,000 acres) and up from the National Burned Area Composite, 1972 on, clickable. Uses the same year menu as the US layer." },
    { id: "lsr", group: "hazard", name: "Storm reports: tornado, hail, wind, snow, ice (live and by day)", src: "iem_lsr", on: false, opacity: 0.9, vector: true,
      note: "NWS local storm reports as they come in: the last 24 hours, following the timeline into the past, or any chosen day (12z to 12z, like SPC's daily pages). Hail sized by diameter, wind by speed. Preliminary until NCEI's Storm Data; for 1950 on, use Storm reports in History." },
    { id: "quakes", group: "hazard", name: "Earthquakes M2.5+, 24 h", src: "usgs_quakes", on: false, opacity: 0.8, vector: true }
  ];

  window.WX_LAYERS = {
    groups: [
      { id: "obs", name: "Live observations" },
      { id: "model", name: "Forecast models" },
      { id: "hazard", name: "Hazards and outlooks" },
      { id: "hist", name: "Historical" }
    ],
    layers: L,
    // Base maps: OpenFreeMap (free, no key, no request limits, commercial use allowed; attribution
    // is added by MapLibre from the style). CARTO was dropped in v0.2.4: it now needs an API key and
    // shows a watermark without one. Blue Marble draws NASA imagery under OpenFreeMap's labels.
    bases: [
      { id: "dark", name: "Dark", style: "https://tiles.openfreemap.org/styles/dark" },
      { id: "light", name: "Light", style: "https://tiles.openfreemap.org/styles/positron" },
      { id: "marble", name: "Blue Marble", style: "https://tiles.openfreemap.org/styles/dark", labelsOnly: true,
        underlay: "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg",
        underlayMaxzoom: 8, underlayAttribution: "Imagery: NASA GIBS Blue Marble" }
    ],
    // Used only if a base style fails to load: imagery with no labels, from a different provider.
    fallbackBase: { raster: "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg",
      maxzoom: 8, attribution: "Imagery: NASA GIBS Blue Marble" },
    util: { stamp: stamp, floorTo: floorTo, wmsBase: GEOMET, iemC: iemC, hrrr: null, rv: null, n0q: null, n0qBack: 0, iemRelay: false, radarAlt: false }
  };
})();
