// UziWx app v0.2 (MapLibre GL). Classic script so index.html also runs from disk.
// Rules (see docs/GUARDRAILS.md): every JSON fetch goes through getJSON();
// every overlay is defined in js/layers.js; feed text is escaped before display.
(function () {
  "use strict";

  var C = window.WXClimate, CAT = window.WX_LAYERS, U = CAT.util;
  var SRC = {}; window.WX_SOURCES.sources.forEach(function (s) { SRC[s.id] = s; });
  var DEF = {}; CAT.layers.forEach(function (l) { DEF[l.id] = l; });

  var state = {
    imp: readPref("imp", true), base: readPref("base", "dark"), globe: readPref("globe", false),
    health: {}, alerts: { US: [], CA: [] }, ctry: "all", point: null, climoCache: {},
    data: {},          // vector data by layer id
    rs: {},            // raster double-buffer state by layer id
    probe: {},         // WMS probe results by layer id
    missingBySrc: {},  // WMS layers a server no longer lists, by source
    lstat: {},         // status text by layer id
    frames: [], idx: 0, nowIdx: 0, playing: null
  };

  // layer on/off, opacity, order (top first), restored from storage
  var saved = readPref("layers2", null) || {};
  CAT.layers.forEach(function (l) {
    var s = saved[l.id];
    if (!l.time && !l.vector) l.time = { kind: "none" };
    l._on = s ? !!s.on : !!l.on;
    l._op = s && typeof s.op === "number" ? s.op : l.opacity;
  });
  // Shareable views: ?at=lat,lon,zoom&layers=a,b&t=<ISO time>&p=lat,lon (opened point).
  // The address bar follows the view, so copying it (or "Copy link to this view") shares exactly this map.
  var LINK = (function () { try { var q = new URLSearchParams(location.search); return { at: q.get("at"), layers: q.get("layers"), t: q.get("t"), p: q.get("p") }; } catch (e) { return {}; } })();
  if (LINK.layers !== null && LINK.layers !== undefined) {
    var want = LINK.layers.split(",").filter(Boolean);
    if (want.some(function (id) { return DEF[id]; })) CAT.layers.forEach(function (l) { l._on = want.indexOf(l.id) >= 0; });
  }
  var linkAt = (LINK.at || "").split(",").map(Number);
  if (!(linkAt.length === 3 && linkAt.every(isFinite) && Math.abs(linkAt[0]) <= 85 && Math.abs(linkAt[1]) <= 180)) linkAt = null;
  var order = readPref("order2", null);
  if (order) order = order.filter(function (id) { return DEF[id]; });
  if (order && order.length >= 10) {          // keep the visitor's own order; new layers join at the end
    CAT.layers.forEach(function (l) { if (order.indexOf(l.id) < 0) { if (l.id === "lsr") order.unshift(l.id); else order.push(l.id); } });   // point layers go on top
  } else {
    order = ["lsr", "gdacs", "nhc_storms", "nws_alerts", "eccc_alerts", "warn_jp", "warn_eu", "quakes", "tc", "hist_dat", "hist_spc", "hist_hur", "hist_fire", "ca_fire", "spc", "nhc", "wwa", "lightning", "gfs_mslp", "nexrad", "ca_radar", "ca_radar_snow", "hrrr_refd",
      "mrms_p24", "gdps_ptype", "gdps_tt", "goes_ir13", "goes_wv09", "goes_e_ir", "goes_w_ir", "goes_e_nc", "goes_w_nc"];
    CAT.layers.forEach(function (l) { if (order.indexOf(l.id) < 0) order.push(l.id); });
  }

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v === null || v === undefined ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function readPref(k, d) { try { var v = localStorage.getItem("uziwx." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
  function savePref(k, v) { try { localStorage.setItem("uziwx." + k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } }
  function fmt(v, d) { return v === null || v === undefined || isNaN(v) ? "–" : (+v).toFixed(d || 0); }
  function pick(o, keys) { for (var i = 0; i < keys.length; i++) { if (o && o[keys[i]]) return o[keys[i]]; } return null; }
  function persistLayers() {
    var s = {}; CAT.layers.forEach(function (l) { s[l.id] = { on: l._on, op: l._op }; });
    savePref("layers2", s); savePref("order2", order);
    if (typeof updateLink === "function") updateLink();
  }

  // ---------- feed health ----------
  function setHealth(id, status, info) { state.health[id] = { status: status, info: info || "" }; renderHealth(); }
  function renderHealth() {
    $("health").innerHTML = window.WX_SOURCES.sources.filter(function (s) { return s.phase === 1; }).map(function (s) {
      var h = state.health[s.id] || { status: "idle", info: "not used yet" };
      var cls = h.status === "ok" ? "ok" : h.status === "bad" ? "bad" : h.status === "wait" ? "wait" : "";
      return '<li title="' + esc(s.owner + " · " + s.license) + '"><span class="dot ' + cls + '"></span><span>' + esc(s.name) +
        '</span><span class="ms">' + esc(h.info) + "</span></li>";
    }).join("");
    updateStatus();
  }
  // The pill in the top bar appears only when a layer you have on is affected; full Feed health is in the More menu.
  function updateStatus() {
    var bad = CAT.layers.filter(function (l) { return l._on && ((state.health[l.src] && state.health[l.src].status === "bad") || (state.lstat && state.lstat[l.id] && state.lstat[l.id].cls === "bad")); });
    $("statusBtn").hidden = !bad.length; $("statusBtn").setAttribute("data-n", String(bad.length));
    $("statusDot").className = "dot wait";
    $("statusText").textContent = bad.length + " layer" + (bad.length > 1 ? "s" : "") + " not loading";
    $("statusBtn").title = bad.map(function (l) { return l.name; }).join(", ") + ": not loading right now. Click for Feed health.";
  }
  function getJSON(id, url, timeoutMs) {
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeoutMs || 25000) : null;
    var t0 = performance.now();
    setHealth(id, "wait", "loading");
    return fetch(url, { signal: ctl ? ctl.signal : undefined, headers: { Accept: "application/geo+json, application/json" } })
      .then(function (r) { if (!r.ok) { var e = new Error("HTTP " + r.status); e.status = r.status; throw e; } return r.json(); })
      .then(function (j) { setHealth(id, "ok", Math.round(performance.now() - t0) + " ms"); return j; })
      .catch(function (e) {
        setHealth(id, "bad", e.name === "AbortError" ? "timeout" : e.status ? "HTTP " + e.status : "blocked or offline");
        throw e;
      })
      .finally(function () { if (timer) clearTimeout(timer); });
  }
  // NWS gridpoint forecasts fail now and then (500/503, sometimes a brief 404) and work on a retry.
  function fetchRetry(url, tries, wait) {
    wait = wait || 1500;
    return fetch(url, { headers: { Accept: "application/geo+json, application/json" } }).then(function (r) {
      if (r.ok) return r.json();
      if (tries > 1 && (r.status >= 500 || r.status === 404 || r.status === 429)) {
        return new Promise(function (res) { setTimeout(res, wait); }).then(function () { return fetchRetry(url, tries - 1, wait * 2); });
      }
      return null;
    }, function (e) {
      if (tries > 1) return new Promise(function (res) { setTimeout(res, wait); }).then(function () { return fetchRetry(url, tries - 1, wait * 2); });
      throw e;
    });
  }
  function schedule(id, fn) {
    fn();
    var sec = SRC[id] && SRC[id].refresh_sec;
    if (sec) setInterval(function () { if (!document.hidden) fn(); }, sec * 1000);
  }

  // ---------- map ----------
  function baseDef(id) { return CAT.bases.filter(function (x) { return x.id === id; })[0] || CAT.bases[0]; }
  function fallbackStyle() {
    var f = CAT.fallbackBase;
    return { version: 8,
      sources: { base: { type: "raster", tiles: [f.raster], tileSize: 256, maxzoom: f.maxzoom, attribution: f.attribution } },
      layers: [{ id: "bg", type: "background", paint: { "background-color": "#0b1726" } }, { id: "base", type: "raster", source: "base" }] };
  }
  var map = new maplibregl.Map({
    container: "map", style: baseDef(state.base).style, center: linkAt ? [linkAt[1], linkAt[0]] : [-97, 45], zoom: linkAt ? Math.min(14, Math.max(1.5, linkAt[2])) : 3.2, minZoom: 1.5, maxZoom: 14,
    attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  // Start the credits box collapsed (it opens expanded on wide screens and sits under the timeline).
  map.once("load", function () { var a = document.querySelector(".maplibregl-ctrl-attrib"); if (a) a.classList.remove("maplibregl-compact-show"); });
  // If a base style cannot load within 10 s (at start or after switching), fall back to NASA imagery
  // so the weather layers still work. Health panel shows it.
  var baseTimer = null, usingFallback = false;
  function watchBase() {
    clearTimeout(baseTimer);
    baseTimer = setTimeout(function () {
      if (styleReady) return;
      setHealth("basemaps", "bad", "style failed, using imagery fallback");
      usingFallback = true;
      map.setStyle(fallbackStyle(), { diff: false });
    }, 10000);
  }
  function setBase(id) { styleReady = false; usingFallback = false; map.setStyle(baseDef(id).style, { diff: false }); watchBase(); }
  watchBase();
  // Blue Marble: hide the vector map's land, water and roads, keep its labels and borders, and put NASA imagery underneath.
  function applyBaseExtras() {
    var b = baseDef(state.base); if (usingFallback || !b.labelsOnly) return;
    (map.getStyle().layers || []).forEach(function (l) {
      var keep = l.type === "symbol" || (l.type === "line" && /boundary|admin/.test(l.id));
      if (!keep) map.setLayoutProperty(l.id, "visibility", "none");
    });
    var first = (map.getStyle().layers || [])[0];
    map.addSource("underlay", { type: "raster", tiles: [b.underlay], tileSize: 256, maxzoom: b.underlayMaxzoom, attribution: b.underlayAttribution });
    map.addLayer({ id: "underlay", type: "raster", source: "underlay" }, first ? first.id : undefined);
  }
  // Map labels in the site's own style: cities in title case with clear sizes by importance, states and
  // provinces as spaced small capitals in the brand lavender, soft borders. Only layers that exist are touched,
  // and only Noto Sans Regular and Bold are used (the two fonts the map server is known to provide).
  function polishLabels() {
    if (usingFallback) return;
    var light = state.base === "light";
    var ink = light ? "#1d1730" : "#f1edff", ink2 = light ? "#3a3152" : "#d8d0f2", ink3 = light ? "#5d5375" : "#aea2cc";
    var halo = light ? "rgba(255,255,255,0.92)" : "rgba(7,6,12,0.88)", lav = light ? "rgba(98,52,170,0.62)" : "rgba(196,163,255,0.62)";
    var Z = function (a) { return ["interpolate", ["linear"], ["zoom"]].concat(a); };
    var spec = {
      place_country_major: { font: "Bold", size: Z([2, 11, 4, 14, 6, 16]), color: light ? "rgba(29,23,48,0.75)" : "rgba(241,237,255,0.78)", upper: true, spacing: 0.14 },
      place_country_minor: { font: "Bold", size: Z([2, 10, 6, 14]), color: light ? "rgba(29,23,48,0.7)" : "rgba(241,237,255,0.7)", upper: true, spacing: 0.12 },
      place_country_other: { font: "Bold", size: Z([2, 9, 6, 12]), color: light ? "rgba(29,23,48,0.65)" : "rgba(241,237,255,0.62)", upper: true, spacing: 0.1 },
      place_state: { font: "Regular", size: Z([3, 9.5, 6, 12.5, 8, 14]), color: lav, upper: true, spacing: 0.22, halo: 0.6 },
      place_city_large: { font: "Bold", size: Z([3, 12, 6, 15, 10, 19]), color: ink },
      place_city: { font: "Regular", size: Z([4, 11, 8, 14, 12, 17]), color: ink2 },
      place_town: { font: "Regular", size: Z([6, 10.5, 10, 13, 14, 16]), color: ink2 },
      place_village: { font: "Regular", size: Z([9, 10.5, 14, 14]), color: ink3 },
      place_suburb: { font: "Regular", size: Z([10, 10.5, 15, 14]), color: ink3, upper: true, spacing: 0.08 },
      place_other: { font: "Regular", size: Z([10, 10, 15, 13]), color: ink3 },
      water_name: { font: "Regular", size: Z([2, 10, 8, 13]), color: light ? "rgba(52,92,140,0.8)" : "rgba(130,160,210,0.7)", spacing: 0.12, halo: 0 }
    };
    Object.keys(spec).forEach(function (id) {
      if (!map.getLayer(id)) return;
      var o = spec[id];
      map.setLayoutProperty(id, "text-font", ["Noto Sans " + o.font]);
      map.setLayoutProperty(id, "text-size", o.size);
      map.setLayoutProperty(id, "text-transform", o.upper ? "uppercase" : "none");
      map.setLayoutProperty(id, "text-letter-spacing", o.spacing || 0.01);
      map.setPaintProperty(id, "text-color", o.color);
      map.setPaintProperty(id, "text-halo-color", halo);
      map.setPaintProperty(id, "text-halo-width", o.halo != null ? o.halo : 1.4);
      map.setPaintProperty(id, "text-halo-blur", 0.4);
    });
    var lines = { boundary_state: { c: light ? "rgba(98,52,170,0.32)" : "rgba(190,160,255,0.30)", w: Z([3, 0.6, 8, 1.2]), d: [3, 2] },
      "boundary_country_z0-4": { c: light ? "rgba(29,23,48,0.45)" : "rgba(214,196,255,0.5)", w: Z([0, 0.8, 4, 1.3]) },
      "boundary_country_z5-": { c: light ? "rgba(29,23,48,0.45)" : "rgba(214,196,255,0.5)", w: Z([5, 1.3, 10, 2]) } };
    Object.keys(lines).forEach(function (id) {
      if (!map.getLayer(id)) return;
      var o = lines[id];
      map.setPaintProperty(id, "line-color", o.c); map.setPaintProperty(id, "line-width", o.w);
      if (o.d) map.setPaintProperty(id, "line-dasharray", o.d);
    });
  }
  var anchor = null;       // first label layer: our overlays go beneath it
  var styleReady = false;  // no layer calls until the base style has loaded

  map.on("style.load", function () {
    state.rs = {}; styleReady = true; clearTimeout(baseTimer);
    if (!usingFallback) setHealth("basemaps", "ok", state.base + " loaded");
    try { applyBaseExtras(); } catch (e) { if (window.console) console.warn("[UziWx] base map extras failed:", e.message); }
    try { polishLabels(); } catch (e) { if (window.console) console.warn("[UziWx] label styling failed:", e.message); }
    var layers = map.getStyle().layers || [];
    var sym = layers.filter(function (l) { return l.type === "symbol" || l.id === "base_labels"; })[0];
    anchor = sym ? sym.id : undefined;
    try { map.setProjection({ type: state.globe ? "globe" : "mercator" }); } catch (e) { /* older engines */ }
    addVectorLayers();
    addGriddedLayers();
    applyAll();
    hook("styleHooks");
    if (!linkApplied) {
      linkApplied = true;
      var lt = LINK.t ? Date.parse(LINK.t) : NaN;
      if (isFinite(lt) && lt < Date.now() - 20 * 60000) setTimeout(function () { goArchive(lt, false); }, 0);
      var lp = (LINK.p || "").split(",").map(Number);
      if (lp.length === 2 && lp.every(isFinite) && Math.abs(lp[0]) <= 90) setTimeout(function () { openPoint(lp[0], lp[1]); }, 50);
    }
  });
  var linkApplied = false, linkTimer = null;
  function updateLink() {
    clearTimeout(linkTimer);
    linkTimer = setTimeout(function () {
      try {
        var c = map.getCenter(), q = new URLSearchParams();
        q.set("at", c.lat.toFixed(3) + "," + c.lng.toFixed(3) + "," + map.getZoom().toFixed(2));
        q.set("layers", CAT.layers.filter(function (l) { return l._on; }).map(function (l) { return l.id; }).join(","));
        if (state.anchor) q.set("t", new Date(state.anchor).toISOString().slice(0, 16) + "Z");
        if (state.point && !$("point").hidden) q.set("p", state.point.lat.toFixed(2) + "," + state.point.lon.toFixed(2));
        history.replaceState(history.state, "", location.pathname + "?" + q.toString().replace(/%2C/g, ",").replace(/%3A/g, ":") + location.hash);
      } catch (e) { /* old browsers: no shareable address */ }
    }, 400);
  }
  map.on("moveend", updateLink);
  // FEMA flood zones: the 0.02-degree squares in view, fetched through the Worker and drawn from FEMA's own shapes.
  var nfhlT = null, nfhlGen = 0;
  function loadNFHL() {
    var def = DEF.nfhl; if (!def._on || !window.WXFlood) return;
    renderLegend();
    var z = map.getZoom(), b = map.getBounds(), my = ++nfhlGen;
    if (z < def.minzoom) { state.lstat.nfhl = { cls: "na", txt: "zoom in to see" }; renderStatus("nfhl"); return; }
    var w = b.getWest(), e = b.getEast(), so = b.getSouth(), n = b.getNorth(), a = WXFlood.square(w, so), c = WXFlood.square(e, n), sq = [];
    for (var x = a[0]; x <= c[0]; x++) for (var y = a[1]; y <= c[1]; y++) { var cx = -180 + (x + 0.5) * WXFlood.STEP, cy = -90 + (y + 0.5) * WXFlood.STEP; if (WXFlood.inUS(cx, cy)) sq.push([x, y]); }
    if (!sq.length) { state.lstat.nfhl = { cls: "na", txt: "US only" }; renderStatus("nfhl"); return; }
    if (sq.length > 120) { state.lstat.nfhl = { cls: "na", txt: "zoom in a little" }; renderStatus("nfhl"); return; }
    var mid = [(w + e) / 2, (so + n) / 2];
    sq.sort(function (p, q) { return Math.hypot(p[0] - (mid[0] + 180) / WXFlood.STEP, p[1] - (mid[1] + 90) / WXFlood.STEP) - Math.hypot(q[0] - (mid[0] + 180) / WXFlood.STEP, q[1] - (mid[1] + 90) / WXFlood.STEP); });
    var got = {}, bad = 0, done = 0, i = 0, lastErr = "";
    state.lstat.nfhl = { cls: "", txt: "loading " + sq.length + " squares…" }; renderStatus("nfhl");
    var draw = function () {
      if (my !== nfhlGen) return;
      var seen = {}, feats = [];
      Object.keys(got).forEach(function (k) { got[k].forEach(function (f) { var id = f.oid; if (id != null) { if (seen[id]) return; seen[id] = 1; } feats.push(f.map); }); });
      setVectorData("nfhl", { type: "FeatureCollection", features: feats });
    };
    var next = function () {
      if (my !== nfhlGen || i >= sq.length) return Promise.resolve();
      var s2 = sq[i++];
      return WXFlood.fetchSquare(s2[0], s2[1]).then(function (f) { got[s2[0] + "," + s2[1]] = f; }, function (er) { bad++; lastErr = er.message; }).then(function () { done++; if (done % 6 === 0) draw(); }).then(next);
    };
    Promise.all([next(), next(), next(), next(), next(), next()]).then(function () {
      if (my !== nfhlGen) return;
      draw();
      var n2 = state.data.nfhl ? state.data.nfhl.features.length : 0;
      state.lstat.nfhl = bad === sq.length ? { cls: "bad", txt: "FEMA not answering" } : bad ? { cls: "", txt: n2 + " zones, " + bad + " squares failed (pan to retry)" } : { cls: "live", txt: n2 ? n2 + " zones in view" : "no digital map here" };
      renderStatus("nfhl"); setHealth("fema_nfhl", bad === sq.length ? "bad" : "ok", bad === sq.length ? lastErr : n2 + " zones");
    });
  }
  map.on("moveend", function () { if (DEF.nfhl && DEF.nfhl._on) { clearTimeout(nfhlT); nfhlT = setTimeout(loadNFHL, 250); } });
  // Layers that only draw close in (FEMA flood zones) say so in their status, and update as you zoom.
  map.on("zoomend", function () { CAT.layers.forEach(function (d) { if (d.minzoom && d._on) { var was = state.lstat[d.id] && state.lstat[d.id].txt; var now = map.getZoom() < d.minzoom ? "zoom in to see" : "latest"; if (was !== now && (was === "latest" || was === "zoom in to see")) { state.lstat[d.id] = { cls: now === "latest" ? "live" : "na", txt: now }; renderStatus(d.id); } } }); });
  // Tile health is judged per layer on the share of failed tiles, not on a single miss.
  // Every failure is logged to the console with the layer id and the URL, for diagnosis.
  var tileStats = {};
  function layerOf(sid) { return sid.replace(/_s[ab]$/, ""); }
  map.on("error", function (e) {
    var sid = e && e.sourceId;
    if (!sid) { if (window.console && e && e.error) console.warn("[UziWx] map error:", e.error.message || e.error); return; }   // e.g. a layer style the map rejected
    var id = layerOf(sid), def = DEF[id]; if (!def) return;
    var msg = (e.error && (e.error.message || e.error.status)) || "unknown";
    if (window.console) console.warn("[UziWx] " + (def.vector ? "data" : "tile") + " error on layer " + id + ":", msg, e.error && e.error.url ? e.error.url : "");
    if (def.vector) { state.lstat[id] = { cls: "bad", txt: "data error" }; setHealth(def.src, "bad", "data error (" + id + ")"); renderStatus(id); return; }
    if (id === "nexrad" && U.radarAlt && e.error && e.error.url && e.error.url.indexOf("radar_base_reflectivity") < 0) return;   // late IEM errors after the switch to NOAA
    var ts = tileStats[id] || (tileStats[id] = { ok: 0, bad: 0 }); ts.bad++;
    judgeTiles(id);
  });
  map.on("sourcedata", function (e) {
    if (e.sourceDataType === "metadata" || !e.sourceId || !e.tile) return;
    var id = layerOf(e.sourceId), def = DEF[id]; if (!def || def.vector) return;
    var ts = tileStats[id] || (tileStats[id] = { ok: 0, bad: 0 }); ts.ok++;
    judgeTiles(id);
  });
  function radarSrc(id) { return id === "nexrad" && U.radarAlt ? "noaa_radar" : DEF[id].src; }
  function judgeTiles(id) {
    var def = DEF[id], ts = tileStats[id], n = ts.ok + ts.bad, src = radarSrc(id);
    if (n < 4) return;
    var badShare = ts.bad / n;
    if (badShare >= 0.5 && def.src === "iem_tiles" && !U.iemRelay) {
      // IEM refused or blocked (an extension, firewall or VPN): send its tiles through our Worker instead
      U.iemRelay = true;
      CAT.layers.forEach(function (l) { if (l.src === "iem_tiles" && l._on) { tileStats[l.id] = { ok: 0, bad: 0 }; applyLayer(l); } });
      setHealth(def.src, "wait", "retrying through the site's relay");
      return;
    }
    if (badShare >= 0.5 && id === "nexrad" && state.idx === state.nowIdx && (U.n0qBack || 0) < 15) {
      // the newest composite can be listed a few minutes before its tiles exist: step back one scan and retry
      U.n0qBack = (U.n0qBack || 0) + 5; tileStats[id] = { ok: 0, bad: 0 }; applyLayer(def); return;
    }
    if (badShare >= 0.5 && id === "nexrad" && !U.radarAlt && Date.now() - curT() <= 4 * 3600000) {
      // IEM still failing, direct and relayed: switch recent radar to NOAA's own service until IEM answers again
      // Each failed return to IEM doubles the wait before the next try: 5, 10, 20, then 30 minutes.
      U.radarAlt = true; U.n0qBack = 0; tileStats[id] = { ok: 0, bad: 0 };
      U.radarRetryAt = Date.now() + Math.min(30, 5 * Math.pow(2, U.radarFails || 0)) * 60000;
      // Amber, not red: radar is still on the map, from NOAA. Red is kept for radar actually missing.
      setHealth(def.src, "wait", "IEM radar slow: NOAA backup covering the last 4 hours");
      setHealth("noaa_radar", "wait", "loading");
      resetRaster(def); applyLayer(def); applyOrder(); return;
    }
    if (badShare >= 0.5) {
      state.lstat[id] = { cls: "bad", txt: "tiles failing" };
      setHealth(src, "bad", "tiles failing (" + id + ")");
      if (src === "noaa_radar") setHealth("iem_tiles", "bad", "radar unavailable: IEM and the NOAA backup are both failing");
    } else if (!state.health[src] || state.health[src].status !== "bad" || state.health[src].info.indexOf("(" + id + ")") > -1) {
      if (state.lstat[id] && state.lstat[id].txt === "tiles failing") state.lstat[id] = { cls: "", txt: "" };   // recovered (for example through the relay)
      setHealth(src, "ok", ts.bad ? "tiles ok, " + ts.bad + " missing" : "tiles ok");
      if (src === "noaa_radar") {
        state.lstat[id] = { cls: "", txt: "NOAA backup" };
        var ih = state.health.iem_tiles;   // keep the IEM row amber (not red) while NOAA is covering radar
        if (!ih || ih.status !== "bad" || /nexrad|NOAA/.test(ih.info)) setHealth("iem_tiles", "wait", "IEM radar slow: NOAA backup covering the last 4 hours");
      }
      else if (id === "nexrad" && n >= 12) U.radarFails = 0;   // IEM radar is healthy again
    }
    renderStatus(id);
  }

  // ---------- time ----------
  function anyGridOn() { return CAT.layers.some(function (l) { return ((l.gridded && !l.gridded.climo) || l.timeline || l.wind) && l._on; }); }
  // Timeline: 3 h ago to 18 h ahead; extended to 7 days in 3-hourly steps when a model layer is on.
  // Archive mode: the timeline is centred on a past moment (state.anchor), 12 h either side every 10 min.
  state.anchor = null;
  var LIVE_VECTORS = { nws_alerts: 1, eccc_alerts: 1, spc: 1, quakes: 1, nhc_storms: 1, tc: 1, warn_eu: 1, warn_jp: 1, gdacs: 1 };
  function archiveFrames(a) {
    var f = [], c = U.floorTo(a, 10);
    for (var m = -720; m <= 720; m += 10) f.push(c + m * 60000);
    state.frames = f; state.nowIdx = 72;
  }
  function buildFrames() {
    if (state.anchor) { archiveFrames(state.anchor); $("tSlider").max = state.frames.length - 1; renderTicks(); document.body.classList.add("archive"); return; }
    document.body.classList.remove("archive");
    var now = Date.now(), f = [], base = U.floorTo(now, 10);
    for (var m = -180; m <= 0; m += 10) f.push(m === 0 ? now : base + m * 60000);
    var h0 = U.floorTo(now, 60);
    for (var h = 1; h <= 18; h++) f.push(h0 + h * 3600000);
    if (anyGridOn()) {
      var s3 = U.floorTo(now, 180);
      for (var k = 1; s3 + k * 10800000 <= now + 168 * 3600000; k++) { var t3 = s3 + k * 10800000; if (t3 > f[f.length - 1]) f.push(t3); }
    }
    state.frames = f; state.nowIdx = 18;
    $("tSlider").max = f.length - 1;
    renderTicks();
  }
  // Tick labels sit where those times really are on the slider (frames are 10 min in the past,
  // hourly to +18 h, then 3-hourly), so "Now" moves left when the timeline runs to 7 days.
  function renderTicks() {
    var f = state.frames, n = f.length - 1, now = f[state.nowIdx], box = $("tTicks"), out = [], lastPos = -1;
    function idxOf(t) { var b = 0, bd = Infinity; f.forEach(function (x, i) { var d = Math.abs(x - t); if (d < bd) { bd = d; b = i; } }); return b; }
    function pos(i) { var p = i / n; return "calc(" + (p * 100).toFixed(2) + "% + " + ((0.5 - p) * 16).toFixed(1) + "px)"; }
    var marks;
    if (state.anchor) {
      var ad = new Date(state.anchor);
      marks = [[0, "−12 h", "past"], [idxOf(now - 6 * 3600000), "−6 h", "minor"], [state.nowIdx, ad.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }), "now"],
        [idxOf(now + 6 * 3600000), "+6 h", "minor"], [n, "+12 h", ""]];
    } else {
      marks = [[0, "−3 h", "past"], [state.nowIdx, "Now", "now"]];
      [6, 12, 18].forEach(function (h) { marks.push([idxOf(now + h * 3600000), "+" + h + " h", h === 18 ? "" : "minor"]); });
      if (f[n] - now > 30 * 3600000) for (var d = 1; d <= 7; d++) { if (now + d * 86400000 <= f[n] + 3600000) marks.push([idxOf(now + d * 86400000), "+" + d + " d", d % 2 ? "minor" : ""]); }
    }
    marks.sort(function (a, b) { return a[0] - b[0]; });
    marks.forEach(function (m, k) {
      var p = m[0] / n;
      if (lastPos >= 0 && p - lastPos < 0.075 && m[2] !== "now") return;   // keep labels from overlapping
      lastPos = p;
      out.push('<span class="' + m[2] + (k === marks.length - 1 && p > 0.97 ? " last" : "") + '" style="left:' + pos(m[0]) + '">' + m[1] + "</span>");
    });
    box.innerHTML = out.join("");
    $("tNow").style.left = pos(state.nowIdx);
  }
  function rebuildFramesKeepTime() {
    var t = curT(); buildFrames();
    var best = 0, bd = Infinity;
    state.frames.forEach(function (x, i) { var d = Math.abs(x - t); if (d < bd) { bd = d; best = i; } });
    state.idx = best; renderTime();
  }
  function curT() { return state.frames[state.idx]; }
  function ctxFor(def, t) {
    var c = { now: Date.now() };
    if (def.time && def.time.kind === "wms") {
      var p = state.probe[def.id];
      if (p && p.times) {
        var snap = snapTime(p.times, t);
        if (snap === null) return null;
        c.wmsTime = new Date(snap).toISOString().replace(/\.\d{3}Z$/, "Z");
      } else if (Math.abs(t - c.now) > 15 * 60000) return null; // unprobed: latest only
    }
    if (def.wmsLayer === "auto") { var q = state.probe[def.id]; if (!q || !q.name) return null; c.wmsName = q.name; }
    return c;
  }
  function snapTime(T, t) {
    if (T.list) {
      var best = null, bd = Infinity;
      T.list.forEach(function (x) { var d = Math.abs(x - t); if (d < bd) { bd = d; best = x; } });
      return bd <= (T.tol || 3600000) ? best : null;
    }
    // Observations publish late: the newest satellite or radar image is often 10 to 30 minutes old.
    // Within 45 minutes after the newest image (or 3 steps, if longer), show the newest image.
    var late = Math.max(3 * T.step, 45 * 60000);
    if (t < T.start - T.step || t > T.end + late) return null;
    var k = Math.round((Math.min(Math.max(t, T.start), T.end) - T.start) / T.step);
    return T.start + k * T.step;
  }
  // Status tag for server-timed layers: the valid time of the image actually shown, e.g. "image 05:50 UTC".
  function wmsStamp(def, t) {
    var c = ctxFor(def, t);
    if (!c || !c.wmsTime) return { cls: "live", txt: "latest" };
    return { cls: "", txt: "image " + c.wmsTime.slice(11, 16) + " UTC" };
  }
  function urlFor(def, t) {
    var k = def.time ? def.time.kind : "none", now = Date.now();
    if (k === "past" && (t > now + 120000 || now - t > def.time.maxAgeH * 3600000)) return null;
    if (k === "none" && def.group === "obs" && Math.abs(t - now) > 15 * 60000) return null; // live-only obs
    if (def.id === "hrrr_refd" && !U.hrrr) return null;   // wait for the run probe
    var c = ctxFor(def, t); if (!c) return null;
    return def.url(t, c);
  }

  // ---------- raster layers (double-buffered so frames swap without flicker) ----------
  function rids(id) { return [id + "_a", id + "_b"]; }
  function addRasterBuffer(def, k, url) {
    var sid = def.id + "_s" + k, lid = def.id + "_" + k;
    map.addSource(sid, { type: "raster", tiles: [url], tileSize: 256, minzoom: def.minzoom || 0, maxzoom: def.maxzoom || 22, attribution: SRC[def.src] ? SRC[def.src].attribution : "" });
    map.addLayer({ id: lid, type: "raster", source: sid, minzoom: def.minzoom || 0, paint: { "raster-opacity": 0, "raster-fade-duration": 0 } }, anchor);
  }
  function setRaster(def, url) {
    var rs = state.rs[def.id] || (state.rs[def.id] = { front: "a", url: {}, token: 0 });
    var front = rs.front, back = front === "a" ? "b" : "a";
    if (!url) { hideRaster(def); return; }
    if (rs.url[front] === url) { showOnly(def, front); return; }
    rs.token++; var my = rs.token;
    if (!map.getSource(def.id + "_s" + back)) addRasterBuffer(def, back, url);
    else map.getSource(def.id + "_s" + back).setTiles([url]);
    map.setLayoutProperty(def.id + "_" + back, "visibility", "visible");
    rs.url[back] = url;
    tileStats[def.id] = { ok: 0, bad: 0 };
    applyOrder();
    var n = 0;
    (function wait() {
      if (my !== rs.token) return;
      var done = false; try { done = map.isSourceLoaded(def.id + "_s" + back); } catch (e) { done = true; }
      if (done || n++ > 50) { rs.front = back; showOnly(def, back); } else setTimeout(wait, 60);
    })();
  }
  function showOnly(def, k) {
    rids(def.id).forEach(function (lid) {
      if (!map.getLayer(lid)) return;
      var mine = lid === def.id + "_" + k;
      map.setPaintProperty(lid, "raster-opacity", mine ? def._op : 0);
      map.setLayoutProperty(lid, "visibility", mine ? "visible" : "none");
    });
  }
  // Drop both buffers so the next setRaster builds fresh sources (reusing one full of failed tiles can break drawing).
  function resetRaster(def) {
    ["a", "b"].forEach(function (k) {
      try { if (map.getLayer(def.id + "_" + k)) map.removeLayer(def.id + "_" + k); if (map.getSource(def.id + "_s" + k)) map.removeSource(def.id + "_s" + k); } catch (e) { /* already gone */ }
    });
    var rs = state.rs[def.id]; if (rs) rs.token++;
    delete state.rs[def.id];
  }
  function hideRaster(def) {
    rids(def.id).forEach(function (lid) { if (map.getLayer(lid)) map.setLayoutProperty(lid, "visibility", "none"); });
    var rs = state.rs[def.id]; if (rs) { rs.token++; rs.url = {}; }
  }

  // ---------- vector layers ----------
  var NWS_COLORS = {
    "Tornado Warning": "#FF0000", "Tornado Watch": "#FFFF00", "Severe Thunderstorm Warning": "#FFA500", "Severe Thunderstorm Watch": "#DB7093",
    "Flash Flood Warning": "#8B0000", "Flood Warning": "#00FF00", "Flood Watch": "#2E8B57", "Hurricane Warning": "#DC143C",
    "Hurricane Watch": "#FF00FF", "Tropical Storm Warning": "#B22222", "Tropical Storm Watch": "#F08080", "Storm Surge Warning": "#B524F7",
    "Blizzard Warning": "#FF4500", "Winter Storm Warning": "#FF69B4", "Winter Storm Watch": "#4682B4", "Ice Storm Warning": "#8B008B",
    "Winter Weather Advisory": "#7B68EE", "Lake Effect Snow Warning": "#008B8B", "Extreme Cold Warning": "#0000FF",
    "Cold Weather Advisory": "#AFEEEE", "High Wind Warning": "#DAA520", "Wind Advisory": "#D2B48C", "Red Flag Warning": "#FF1493",
    "Fire Weather Watch": "#FFDEAD", "Extreme Heat Warning": "#C71585", "Heat Advisory": "#FF7F50", "Dense Fog Advisory": "#708090",
    "Special Weather Statement": "#FFE4B5"
  };
  var SEV_COLORS = { Extreme: "#ff3b3b", Severe: "#ff8a1a", Moderate: "#ffd34d", Minor: "#7fb3ff", Unknown: "#9db0c6" };
  var SEV_RANK = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3, Unknown: 4 };
  var SPC_COLORS = { TSTM: "#c1e9c1", MRGL: "#66a366", SLGT: "#f6f67f", ENH: "#e6c27f", MDT: "#e67f7f", HIGH: "#ff66ff" };
  function nwsColor(p) { return NWS_COLORS[p.event] || SEV_COLORS[p.severity] || SEV_COLORS.Unknown; }
  function ecccNorm(p) {
    var name = pick(p, ["alert_name_en", "alert_name", "headline", "event", "alert_short_name_en", "alert_type"]) || "Alert";
    var type = String(pick(p, ["alert_type", "type"]) || "").toLowerCase();
    var colour = String(pick(p, ["risk_colour_en", "risk_colour", "colour"]) || "").toLowerCase();
    var col = colour.indexOf("red") > -1 ? "#ff3b3b" : colour.indexOf("orange") > -1 ? "#ff8a1a" : colour.indexOf("yellow") > -1 ? "#ffd34d"
      : type.indexOf("warning") > -1 ? "#ff3b3b" : type.indexOf("watch") > -1 ? "#ffd34d" : "#7fb3ff";
    return {
      name: String(name).replace(/\b\w/g, function (c) { return c.toUpperCase(); }), col: col,
      rank: col === "#ff3b3b" ? 1 : col === "#ff8a1a" ? 1.5 : col === "#ffd34d" ? 2 : 3,
      area: pick(p, ["feature_name_en", "area_name_en", "feature_name", "areaDesc"]) || "",
      expires: pick(p, ["expiration_datetime", "expires", "validity_datetime"]) || "",
      text: pick(p, ["alert_text_en", "text", "description"]) || ""
    };
  }
  var VEC = {
    nws_alerts: [
      { id: "nws_alerts_fill", type: "fill", paint: function (o) { return { "fill-color": ["get", "_col"], "fill-opacity": o }; } },
      { id: "nws_alerts_line", type: "line", paint: function () { return { "line-color": ["get", "_col"], "line-width": 1.6 }; } }
    ],
    eccc_alerts: [
      { id: "eccc_alerts_fill", type: "fill", paint: function (o) { return { "fill-color": ["get", "_col"], "fill-opacity": o }; } },
      { id: "eccc_alerts_line", type: "line", paint: function () { return { "line-color": ["get", "_col"], "line-width": 1.4 }; } }
    ],
    spc: [
      { id: "spc_fill", type: "fill", paint: function (o) { return { "fill-color": ["get", "_col"], "fill-opacity": o }; } },
      { id: "spc_line", type: "line", paint: function () { return { "line-color": ["get", "_col"], "line-width": 1.4 }; } }
    ],
    tc: [
      { id: "tc_ghost", type: "line", filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "kind"], "det"]],
        paint: function (o) { return { "line-color": ["case", ["==", ["get", "model"], "GFS"], "#4fb3e8", "#ffffff"], "line-opacity": 0.35 * o, "line-width": 1.2, "line-dasharray": [1, 2] }; } },
      { id: "tc_ens", type: "line", source: "tc_trim", filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "kind"], "ens"]],
        paint: function (o) { return { "line-color": "#b45cff", "line-opacity": 0.28 * o, "line-width": 1 }; } },
      { id: "tc_det", type: "line", source: "tc_trim", filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "kind"], "det"]],
        paint: function (o) { return { "line-color": ["case", ["==", ["get", "model"], "GFS"], "#4fb3e8", "#ffffff"], "line-opacity": o,
          "line-width": 2.2, "line-dasharray": ["case", ["get", "genesis"], ["literal", [2, 1.5]], ["literal", [1, 0]]] }; } },
      { id: "tc_pts", type: "circle", source: "tc_trim", filter: ["==", ["geometry-type"], "Point"],
        paint: function (o) { return { "circle-radius": ["case", ["==", ["%", ["get", "lead_h"], 24], 0], 4.5, 2.5],
          "circle-color": ["match", ["get", "cat"], "TD", "#5ebaff", "TS", "#00faf4", "C1", "#ffffcc", "C2", "#ffe775", "C3", "#ffc140", "C4", "#ff8f20", "C5", "#ff6060", "#cccccc"],
          "circle-opacity": o, "circle-stroke-color": ["case", ["==", ["get", "model"], "GFS"], "#4fb3e8", "#ffffff"], "circle-stroke-width": 0.8 }; } },
      { id: "tc_now", type: "circle", source: "tc_now",
        paint: function (o) { return { "circle-radius": 9, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": ["case", ["==", ["get", "model"], "GFS"], "#4fb3e8", "#ffffff"],
          "circle-stroke-width": 2.5, "circle-stroke-opacity": o }; } }
    ],
    hist_spc: [
      { id: "spc_torn", type: "line", filter: ["==", ["geometry-type"], "LineString"],
        paint: function (o) { return { "line-color": ["step", ["get", "mag"], "#9aa4b5", 0, "#8fd3ff", 1, "#4ade80", 2, "#facc15", 3, "#fb923c", 4, "#ef4444", 5, "#e879f9"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, ["+", 1, ["*", 0.5, ["max", 0, ["get", "mag"]]]], 9, ["+", 2.5, ["*", 1.2, ["max", 0, ["get", "mag"]]]]], "line-opacity": o }; } },
      { id: "spc_pts", type: "circle", filter: ["==", ["geometry-type"], "Point"],
        paint: function (o) { return {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, ["match", ["get", "k"], "hail", ["+", 1.2, ["*", 0.9, ["get", "mag"]]], "wind", ["+", 1.2, ["/", ["max", 0, ["-", ["get", "mag"], 40]], 18]], 2.5],
            9, ["match", ["get", "k"], "hail", ["+", 3, ["*", 2.2, ["get", "mag"]]], "wind", ["+", 3, ["/", ["max", 0, ["-", ["get", "mag"], 40]], 7]], 5]],
          "circle-color": ["match", ["get", "k"], "hail", "#3ccf8e", "wind", "#5aa9ff", ["step", ["get", "mag"], "#9aa4b5", 0, "#8fd3ff", 1, "#4ade80", 2, "#facc15", 3, "#fb923c", 4, "#ef4444", 5, "#e879f9"]],
          "circle-opacity": o, "circle-stroke-color": "#ffffff", "circle-stroke-width": ["case", ["==", ["get", "sig"], 1], 1.2, 0] }; } }
    ],
    hist_hur: [
      { id: "hur_l", type: "line", paint: function (o) { return { "line-color": ["step", ["coalesce", ["get", "maxkt"], 0], "#5ebaff", 34, "#00faf4", 64, "#ffffcc", 83, "#ffe775", 96, "#ffc140", 113, "#ff8f20", 137, "#ff6060"],
        "line-width": ["case", [">=", ["get", "cat"], 3], 2, 1.1], "line-opacity": o }; } }
    ],
    hist_dat: [
      { id: "dat_f", type: "fill", filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]], paint: function (o) { return { "fill-color": ["match", ["get", "efscale"], "EF5", "#a80084", "EF4", "#e60000", "EF3", "#e69800", "EF2", "#ffff00", "EF1", "#55ff00", "EF0", "#00ffc5", "#9c9c9c"],
        "fill-opacity": o * 0.55, "fill-outline-color": "rgba(255,255,255,0.35)" }; } },
      { id: "dat_l", type: "line", filter: ["in", ["geometry-type"], ["literal", ["LineString", "MultiLineString"]]], paint: function (o) { return { "line-color": ["match", ["get", "efscale"], "EF5", "#e879f9", "EF4", "#ef4444", "EF3", "#fb923c", "EF2", "#facc15", "EF1", "#4ade80", "EF0", "#8fd3ff", "#cbd5e1"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 4, ["+", 1, ["*", 0.4, ["coalesce", ["get", "efnum"], 0]]], 10, ["+", 2, ["*", 0.8, ["coalesce", ["get", "efnum"], 0]]]], "line-opacity": Math.min(1, o + 0.2) }; } }
    ],
    hist_fire: [
      { id: "fire_f", type: "fill", paint: function (o) { return { "fill-color": "#ff5a1f", "fill-opacity": o * 0.6 }; } },
      { id: "fire_l", type: "line", paint: function () { return { "line-color": "#ffb38a", "line-width": 1 }; } }
    ],
    ca_fire: [
      { id: "ca_fire_f", type: "fill", filter: ["in", ["get", "_k"], ["literal", ["perim", "burn"]]], paint: function (o) { return { "fill-color": "#ff7a1a", "fill-opacity": o * 0.55 }; } },
      { id: "ca_fire_l", type: "line", filter: ["in", ["get", "_k"], ["literal", ["perim", "burn"]]], paint: function () { return { "line-color": "#ffc08a", "line-width": 0.8 }; } },
      { id: "ca_fire_pts", type: "circle", filter: ["==", ["get", "_k"], "pt"], paint: function (o) {
        return { "circle-radius": ["interpolate", ["linear"], ["sqrt", ["max", ["get", "ha"], 0]], 0, 3, 30, 7, 300, 16], "circle-opacity": o + 0.2,
          "circle-color": ["match", ["get", "st"], "OC", "#ff3b30", "BH", "#ff9f0a", "UC", "#ffd60a", "#8e8e93"], "circle-stroke-color": "#07060c", "circle-stroke-width": 1 }; } }
    ],
    nhc_storms: [
      { id: "nhc_storms_c", type: "circle", paint: function (o) { return { "circle-radius": 9, "circle-color": ["match", ["get", "classification"], "HU", "#ff6060", "TS", "#00faf4", "STS", "#00faf4", "TD", "#5ebaff", "#cccccc"],
        "circle-opacity": o, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 }; } }
    ],
    warn_eu: [
      { id: "eu_f", type: "fill", paint: function (o) { return { "fill-color": ["match", ["get", "_lvl"], 4, "#e8212b", 3, "#ff9a1f", 2, "#ffe04a", "#3fb56a"], "fill-opacity": ["case", [">=", ["get", "_lvl"], 2], o, o * 0.35] }; } },
      { id: "eu_l", type: "line", paint: function () { return { "line-color": "rgba(241,237,255,0.55)", "line-width": 0.7 }; } }
    ],
    warn_mx: [
      { id: "mx_f", type: "fill", paint: function (o) { return { "fill-color": ["match", ["get", "_lvl"], 4, "#e8212b", 3, "#ff9a1f", 2, "#ffe04a", 1, "#7fc7ff", "#3fb56a"], "fill-opacity": ["case", [">=", ["get", "_lvl"], 1], o, 0] }; } },
      { id: "mx_l", type: "line", paint: function () { return { "line-color": "rgba(241,237,255,0.5)", "line-width": 0.6 }; } }
    ],
    nfhl: [
      { id: "nfhl_f", type: "fill", paint: function (o) { return { "fill-color": ["match", ["get", "c"]].concat(WXFlood.CATS.reduce(function (a, c, k) { return k ? a.concat([k, c[3]]) : a; }, [])).concat(["#3a3550"]),
        "fill-opacity": ["case", ["==", ["get", "c"], 10], o * 0.35, ["==", ["get", "c"], 13], 0, o] }; } },
      { id: "nfhl_l", type: "line", minzoom: 14, paint: function () { return { "line-color": ["case", ["==", ["get", "c"], 2], "#ff5a74", "rgba(255,255,255,0.35)"], "line-width": ["case", ["==", ["get", "c"], 2], 1.4, 0.5] }; } }
    ],
    warn_jp: [
      { id: "jp_f", type: "fill", filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]], paint: function (o) {
        return { "fill-color": ["match", ["get", "_lvl"], 3, "#b026ff", 2, "#ff2a1a", "#f2e700"], "fill-opacity": o }; } },
      { id: "jp_t", type: "line", filter: ["in", ["geometry-type"], ["literal", ["LineString", "MultiLineString"]]], paint: function () {
        return { "line-color": ["match", ["get", "_lvl"], 3, "#c800ff", 2, "#ff2800", "#faf500"], "line-width": 4 }; } }
    ],
    gdacs: [
      { id: "gd_c", type: "circle", paint: function (o) { return { "circle-radius": ["match", ["get", "alertlevel"], "Red", 11, "Orange", 9, 7], "circle-color": ["match", ["get", "alertlevel"], "Red", "#ff4d4d", "Orange", "#ff9d2e", "#3ddc84"],
        "circle-opacity": o, "circle-stroke-color": "#07060c", "circle-stroke-width": 1.5 }; } },
      { id: "gd_t", type: "symbol", layout: { "text-field": ["get", "eventtype"], "text-size": 9, "text-font": ["Noto Sans Bold"], "text-allow-overlap": true }, paint: function () { return { "text-color": "#07060c" }; } }
    ],
    hist_gdacs: [
      { id: "gdh_c", type: "circle", paint: function (o) { return { "circle-radius": ["match", ["get", "alertlevel"], "Red", 9, "Orange", 7, 5], "circle-color": ["match", ["get", "alertlevel"], "Red", "#ff4d4d", "Orange", "#ff9d2e", "#3ddc84"],
        "circle-opacity": o * 0.85, "circle-stroke-color": "#07060c", "circle-stroke-width": 1 }; } }
    ],
    lsr: [
      { id: "lsr_c", type: "circle", paint: function (o) { return {
        "circle-radius": ["interpolate", ["linear"], ["zoom"],
          3, ["match", ["get", "k"], "H", ["+", 2, ["*", 1.1, ["min", ["get", "mag"], 5]]], "W", ["+", 2, ["/", ["max", 0, ["-", ["get", "mag"], 50]], 15]], "T", 4.5, "S", ["+", 2, ["*", 0.15, ["min", ["get", "mag"], 30]]], "I", ["+", 2, ["*", 6, ["min", ["get", "mag"], 1]]], 2],
          9, ["match", ["get", "k"], "H", ["+", 4, ["*", 3, ["min", ["get", "mag"], 5]]], "W", ["+", 4, ["/", ["max", 0, ["-", ["get", "mag"], 50]], 5]], "T", 9, "S", ["+", 4, ["*", 0.4, ["min", ["get", "mag"], 30]]], "I", ["+", 4, ["*", 14, ["min", ["get", "mag"], 1]]], 4]],
        "circle-color": ["match", ["get", "k"], "T", "#ff3b3b", "H", "#3ccf8e", "W", "#5aa9ff", "S", "#e8f4ff", "I", "#ff7ad9", "#c4a3ff"], "circle-opacity": o,
        "circle-stroke-color": ["case", ["==", ["get", "k"], "T"], "#ffffff", "#07060c"], "circle-stroke-width": ["case", ["==", ["get", "k"], "T"], 1.6, 0.8] }; } }
    ],
    quakes: [
      { id: "quakes_c", type: "circle", paint: function (o) {
        return { "circle-radius": ["+", 3, ["*", 2.2, ["coalesce", ["get", "mag"], 0]]], "circle-color": "#ff7a1a", "circle-opacity": o,
          "circle-stroke-color": "#ffd2b0", "circle-stroke-width": 1 }; } }
    ]
  };
  function opProp(type) { return type === "fill" ? "fill-opacity" : type === "circle" ? "circle-opacity" : null; }
  function addVectorLayers() {
    Object.keys(VEC).forEach(function (id) {
      if (!map.getSource(id)) map.addSource(id, { type: "geojson", data: state.data[id] || { type: "FeatureCollection", features: [] }, attribution: SRC[DEF[id].src].attribution });
      VEC[id].forEach(function (v) {
        if (v.source && !map.getSource(v.source)) map.addSource(v.source, { type: "geojson", data: state.data[v.source] || { type: "FeatureCollection", features: [] } });
        var spec = { id: v.id, type: v.type, source: v.source || id, paint: v.paint(DEF[id]._op) };
        if (v.filter) spec.filter = v.filter;
        if (!map.getLayer(v.id)) map.addLayer(spec, anchor);
      });
    });
  }
  function setVectorData(id, fc) { state.data[id] = fc; var s = map.getSource(id); if (s) s.setData(fc); hook("dataHooks", id); }
  // Extension points for the invite-only lab (lab/exposure.js); empty on the public site.
  function hook(kind) { var a = [].slice.call(arguments, 1), out = ""; ((window.ATMO && window.ATMO[kind]) || []).forEach(function (fn) { try { var r = fn.apply(null, a); if (typeof r === "string") out += r; } catch (e) { if (window.console) console.warn("[Atmorisk] lab hook failed:", e.message); } }); return out; }
  function mapIds(def) {
    if (def.wind) return [];
    if (def.gridded) return [def.id + "_img", def.id + "_iso", def.id + "_isolab", def.id + "_hl"];
    return def.vector ? VEC[def.id].map(function (v) { return v.id; }) : rids(def.id);
  }

  // ---------- apply state to map ----------
  function applyOrder() {
    if (!styleReady) return;
    for (var i = order.length - 1; i >= 0; i--) {
      mapIds(DEF[order[i]]).forEach(function (mid) { if (map.getLayer(mid)) { try { map.moveLayer(mid, anchor); } catch (e) { /* ignore */ } } });
    }
  }
  function applyLayer(def) {
    if (!styleReady) return;
    if (def.wind) { applyWind(def); renderStatus(def.id); return; }
    if (def.gridded) { applyGridded(def); renderStatus(def.id); return; }
    if (def.vector) {
      var liveOnly = state.anchor && LIVE_VECTORS[def.id];
      VEC[def.id].forEach(function (v) {
        if (!map.getLayer(v.id)) return;
        map.setLayoutProperty(v.id, "visibility", def._on && !liveOnly ? "visible" : "none");
        var p = opProp(v.type); if (p) { var pv = v.paint(def._op)[p]; map.setPaintProperty(v.id, p, pv != null ? pv : def._op); }   // keep each style's own opacity rules (faint "no warning" areas)
      });
      if (/^hist_|^ca_fire$|^warn_eu$|^warn_mx$|^warn_jp$|^gdacs$|^lsr$|^nfhl$|^spc$/.test(def.id) && !liveOnly && def._on) { renderStatus(def.id); return; }   // these layers keep their own status
      state.lstat[def.id] = !def._on ? null : liveOnly ? { cls: "na", txt: "live only, hidden in the past" } : { cls: "live", txt: "live" };
    } else if (!def._on) {
      hideRaster(def); state.lstat[def.id] = null;
    } else if (state.probe[def.id] && state.probe[def.id].missing) {
      hideRaster(def); state.lstat[def.id] = { cls: "bad", txt: "not found" };
    } else {
      var t = curT(), url = state.anchor && (!def.time || def.time.kind === "none") ? null : urlFor(def, t);
      setRaster(def, url);
      var k = def.time ? def.time.kind : "none";
      state.lstat[def.id] = !url ? { cls: "na", txt: t > Date.now() + 15 * 60000 && def.group !== "model" ? "observed only, up to now" : "no data at this time" }
        : k === "none" && def.minzoom && map.getZoom() < def.minzoom ? { cls: "na", txt: "zoom in to see" }
        : k === "none" ? { cls: "live", txt: "latest" }
        : k === "forecast" && def.runLabel ? { cls: "", txt: def.runLabel({ now: Date.now() }) }
        : k === "wms" ? wmsStamp(def, t)
        : { cls: "", txt: "" };
    }
    renderStatus(def.id);
  }
  function applyAll() { CAT.layers.forEach(applyLayer); applyOrder(); renderLegend(); renderTime(); }

  // ---------- WMS probes (read each layer's real time steps from the server) ----------
  function parseDim(txt) {
    txt = (txt || "").trim(); if (!txt) return null;
    if (txt.indexOf("/") > -1 && txt.indexOf(",") < 0) {
      var p = txt.split("/"), s = Date.parse(p[0]), e = Date.parse(p[1]), step = isoDur(p[2]);
      if (isNaN(s) || isNaN(e) || !step) return null;
      return { start: s, end: e, step: step };
    }
    var list = txt.split(",").map(function (x) { return Date.parse(x.trim()); }).filter(function (x) { return !isNaN(x); });
    return list.length ? { list: list, tol: 3 * 3600000 } : null;
  }
  function isoDur(d) {
    var m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(d || ""); if (!m) return null;
    return (((+m[1] || 0) * 24 + (+m[2] || 0)) * 60 + (+m[3] || 0)) * 60000 + (+m[4] || 0) * 1000;
  }
  function probe(def) {
    var base = def.wmsBase || U.wmsBase;
    var url = base + "?service=WMS&version=1.3.0&request=GetCapabilities" + (def.wmsLayer !== "auto" ? "&layer=" + encodeURIComponent(def.wmsLayer) : "");
    return fetch(url).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); }).then(function (xml) {
      var doc = new DOMParser().parseFromString(xml, "text/xml"), res = {};
      var names = Array.prototype.slice.call(doc.getElementsByTagName("Name"));
      if (def.wmsLayer === "auto") {
        var nm = names.filter(function (n) { return n.parentNode && n.parentNode.nodeName === "Layer" && n.parentNode.getAttribute("queryable") !== null; })[0];
        res.name = nm ? nm.textContent.trim() : null; if (!res.name) res.missing = true;
      } else {
        var hit = names.filter(function (n) { return n.textContent.trim() === def.wmsLayer && n.parentNode.nodeName === "Layer"; })[0];
        if (!hit) res.missing = true;
        else {
          var dims = hit.parentNode.getElementsByTagName("Dimension");
          for (var i = 0; i < dims.length; i++) if (dims[i].getAttribute("name") === "time") res.times = parseDim(dims[i].textContent);
        }
      }
      state.probe[def.id] = res;
      if (res.missing && window.console) console.warn("[UziWx] WMS layer not listed by server:", def.wmsLayer || "(auto)", "for layer", def.id);
      // One source serves many layers: list every missing layer, not just the last one checked.
      var miss = state.missingBySrc[def.src] || (state.missingBySrc[def.src] = {});
      if (res.missing) miss[def.wmsLayer || def.id] = true; else delete miss[def.wmsLayer || def.id];
      var names = Object.keys(miss);
      setHealth(def.src, names.length ? "bad" : "ok", names.length ? "missing: " + names.join(", ") : "capabilities ok");
    }).catch(function () {
      state.probe[def.id] = { failed: true };   // browser blocked the read: fall back to latest-only
    }).then(function () { applyLayer(def); applyOrder(); renderTime(); });
  }

  // ---------- gridded model layers (our own GFS/ECMWF processing, see js/models.js) ----------
  var BLANK = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  var EMPTY = { type: "FeatureCollection", features: [] };
  state.grid = {};
  function addGriddedLayers() {
    var glyphs = !!map.getStyle().glyphs;
    CAT.layers.forEach(function (def) {
      if (!def.gridded) return;
      var id = def.id;
      map.addSource(id + "_gsrc", { type: "image", url: BLANK, coordinates: [[-170, 75], [-50, 75], [-50, 10], [-170, 10]] });
      map.addSource(id + "_gvec", { type: "geojson", data: EMPTY, attribution: SRC[def.src] ? SRC[def.src].attribution : "" });
      map.addSource(id + "_gpts", { type: "geojson", data: EMPTY });
      map.addLayer({ id: id + "_img", type: "raster", source: id + "_gsrc", layout: { visibility: "none" },
        paint: { "raster-opacity": def._op, "raster-fade-duration": 0, "raster-resampling": "linear" } }, anchor);
      map.addLayer({ id: id + "_iso", type: "line", source: id + "_gvec", layout: { visibility: "none" },
        paint: { "line-color": "#ffffff", "line-opacity": 0.75, "line-width": ["case", ["get", "major"], 1.4, 0.8] } }, anchor);
      if (glyphs) {
        map.addLayer({ id: id + "_isolab", type: "symbol", source: id + "_gvec", layout: { visibility: "none",
          "symbol-placement": "line", "text-field": ["get", "label"], "text-size": 11, "symbol-spacing": 320, "text-font": ["Noto Sans Regular"] },
          paint: { "text-color": "#ffffff", "text-halo-color": "rgba(11,23,38,0.85)", "text-halo-width": 1.4 } }, anchor);
        map.addLayer({ id: id + "_hl", type: "symbol", source: id + "_gpts", layout: { visibility: "none",
          "text-field": ["get", "label"], "text-size": 15, "text-font": ["Noto Sans Bold"], "text-line-height": 1.0, "text-allow-overlap": true },
          paint: { "text-color": ["case", ["==", ["get", "kind"], "L"], "#ff5a5f", "#4fb3e8"], "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.6 } }, anchor);
      }
      var g = state.grid[id]; if (g && g.url) { try { map.getSource(id + "_gsrc").updateImage({ url: g.url, coordinates: g.corners }); map.getSource(id + "_gvec").setData(g.vec.lines); map.getSource(id + "_gpts").setData(g.vec.points); } catch (e) { /* ignore */ } }
    });
  }
  function setGridVisible(def, on) {
    mapIds(def).forEach(function (mid) { if (map.getLayer(mid)) map.setLayoutProperty(mid, "visibility", on ? "visible" : "none"); });
  }
  function applyGridded(def) {
    var gs = state.grid[def.id] || (state.grid[def.id] = { token: 0 });
    var my = ++gs.token;
    if (!def._on) { setGridVisible(def, false); state.lstat[def.id] = null; return; }
    if (!window.WXModels) { state.lstat[def.id] = { cls: "bad", txt: "model code missing" }; return; }
    var t = curT();
    if (def.gridded.compare) { applyCompare(def, gs, my, t); return; }
    if (def.gridded.rp) { applyRP(def, gs, my, t); return; }
    if (def.gridded.climo) { applyClimo(def, gs, my, t); return; }
    if (def.gridded.pct) { applyPct(def, gs, my, t); return; }
    if (def.gridded.mesh) { applyMesh(def, gs, my, t); return; }
    WXModels.manifest(def.gridded.model).then(function (m) {
      if (my !== gs.token) return;
      setHealth(def.src, "ok", m.model.toUpperCase() + " " + m.run.slice(8) + "z run");
      if (!m.fields[def.gridded.field]) { setGridVisible(def, false); gs.fr = null; state.lstat[def.id] = { cls: "na", txt: "not in the latest run yet" }; renderStatus(def.id); renderTime(); return; }
      var fh = WXModels.hourFor(m, def.gridded.field, t);
      if (fh === null) { setGridVisible(def, false); gs.fr = null; state.lstat[def.id] = { cls: "na", txt: t < Date.parse(m.run_time) - 90 * 60000 ? "before this model run" : "no data at this time" }; renderStatus(def.id); renderTime(); return; }
      state.lstat[def.id] = { cls: "", txt: "loading +" + fh + " h" }; renderStatus(def.id);
      return WXModels.frame(m, def.gridded.field, fh).then(function (fr) {
        if (my !== gs.token || !def._on) return;
        var g = WXModels.grid(m.domain, fr.w, fr.h);
        gs.url = WXModels.render(fr, m.fields[def.gridded.field].palette); gs.corners = g.corners;
        gs.vec = WXModels.vectors(fr, m, def.gridded.field); gs.fr = fr; gs.m = m;
        map.getSource(def.id + "_gsrc").updateImage({ url: gs.url, coordinates: gs.corners });
        map.getSource(def.id + "_gvec").setData(gs.vec.lines);
        map.getSource(def.id + "_gpts").setData(gs.vec.points);
        setGridVisible(def, true);
        state.lstat[def.id] = { cls: "", txt: m.model.toUpperCase() + " " + m.run.slice(8) + "z, +" + fh + " h" };
        renderStatus(def.id); renderTime();
      });
    }).catch(function (e) {
      if (my !== gs.token) return;
      setGridVisible(def, false);
      state.lstat[def.id] = { cls: "bad", txt: "no model data yet" }; renderStatus(def.id);
      setHealth(def.src, "bad", "no model data (" + (e && e.message ? e.message : "error") + ")");
    });
  }
  // ---------- compare and trend (difference maps) ----------
  var CMP_FIELDS = { mslp: "Sea-level pressure", z500: "500 mb height", gust: "Wind gust", apcp: "Total precipitation", pwat: "Precipitable water", mucape: "Most-unstable CAPE" };
  state.cmp = (function () { try { return JSON.parse(localStorage.getItem("wx.cmp")) || null; } catch (e) { return null; } })() || { field: "mslp", mode: "models", back: 1 };
  function saveCmp() { try { localStorage.setItem("wx.cmp", JSON.stringify(state.cmp)); } catch (e) { /* private mode */ } }
  function cmpLabel() {
    var c = state.cmp;
    return c.mode === "models" ? "ECMWF minus GFS" : (c.mode === "trend_gfs" ? "GFS" : "ECMWF") + " change vs " + (c.back * 12) + " h earlier run";
  }
  function cmpNa(def, gs, txt) { setGridVisible(def, false); gs.fr = null; state.lstat[def.id] = { cls: "na", txt: txt }; renderStatus(def.id); renderTime(); }
  function applyCompare(def, gs, my, t) {
    var c = state.cmp, f = c.field, pA, pB;
    def.gridded.palette = "diff_" + f;
    def.hoverLabel = cmpLabel();
    def.legendTitle = CMP_FIELDS[f] + ": " + cmpLabel();
    if (c.mode === "models") { pA = WXModels.manifest("ecmwf"); pB = WXModels.manifest("gfs"); }
    else {
      var model = c.mode === "trend_gfs" ? "gfs" : "ecmwf";
      pA = WXModels.manifest(model);
      pB = pA.then(function (mA) {
        return WXModels.runs(model).then(function (runs) {
          var i = runs.indexOf(mA.run) - c.back;
          if (runs.indexOf(mA.run) < 0 || i < 0) { var e = new Error("needs an earlier run"); e.na = "earlier run not kept yet (fills in over the next runs)"; throw e; }
          return WXModels.manifestFor(model, runs[i]);
        }, function () { var e = new Error("no run list"); e.na = "trend starts after the next model run"; throw e; });
      });
    }
    state.lstat[def.id] = { cls: "", txt: "loading" }; renderStatus(def.id); renderLegend();
    Promise.all([pA, pB]).then(function (ms) {
      if (my !== gs.token || !def._on) return;
      var mA = ms[0], mB = ms[1];
      if (!mA.fields[f] || !mB.fields[f]) return cmpNa(def, gs, "field not in both runs yet");
      var hA = WXModels.hourFor(mA, f, t), hB = WXModels.hourFor(mB, f, t);
      if (hA === null || hB === null) return cmpNa(def, gs, "no data at this time in both");
      return Promise.all([WXModels.frame(mA, f, hA), WXModels.frame(mB, f, hB)]).then(function (fr) {
        if (my !== gs.token || !def._on) return;
        var a = fr[0], b = fr[1];
        if (a.w !== b.w || a.h !== b.h) return cmpNa(def, gs, "grids differ (resolution changed)");
        var vals = new Float32Array(a.vals.length);
        for (var i = 0; i < vals.length; i++) vals[i] = a.vals[i] - b.vals[i];
        var d = { w: a.w, h: a.h, vals: vals }, g = WXModels.grid(mA.domain, d.w, d.h);
        gs.url = WXModels.render(d, "diff_" + f); gs.corners = g.corners; gs.vec = { lines: EMPTY, points: EMPTY }; gs.fr = d;
        gs.m = { domain: mA.domain, fields: { d: { units: mA.fields[f].units, decimals: mA.fields[f].decimals } } };
        map.getSource(def.id + "_gsrc").updateImage({ url: gs.url, coordinates: gs.corners });
        map.getSource(def.id + "_gvec").setData(EMPTY); map.getSource(def.id + "_gpts").setData(EMPTY);
        setGridVisible(def, true);
        var lab = c.mode === "models" ? "EC " + mA.run.slice(8) + "z +" + hA + " h − GFS " + mB.run.slice(8) + "z +" + hB + " h"
          : mA.run.slice(6, 8) + "/" + mA.run.slice(8) + "z +" + hA + " h − " + mB.run.slice(6, 8) + "/" + mB.run.slice(8) + "z +" + hB + " h";
        state.lstat[def.id] = { cls: "", txt: lab }; renderStatus(def.id); renderTime();
      });
    }).catch(function (e) {
      if (my !== gs.token) return;
      if (e && e.na) return cmpNa(def, gs, e.na);
      setGridVisible(def, false); state.lstat[def.id] = { cls: "bad", txt: "model data missing" }; renderStatus(def.id);
    });
  }
  // ---------- history: SPC storm reports ----------
  var HB = window.WX_MODEL_BASE || "data/models/";
  state.spc = (function () { try { return JSON.parse(localStorage.getItem("wx.spc")) || null; } catch (e) { return null; } })() || { year: null, month: 0, types: { torn: true, hail: true, wind: true } };
  state.spcIndex = null; state.spcCache = {};
  var MONTHS = ["All months", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function saveHist(k) { try { localStorage.setItem("wx." + k, JSON.stringify(state[k])); } catch (e) { /* private mode */ } }
  function spcFile(kind, year) {
    var k = kind + year;
    if (!state.spcCache[k]) state.spcCache[k] = fetch(HB + "hist/spc/" + kind + "/" + year + ".json").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .catch(function (e) { delete state.spcCache[k]; throw e; });
    return state.spcCache[k];
  }
  function loadSPCHist() {
    var def = DEF.hist_spc;
    var idxP = state.spcIndex ? Promise.resolve(state.spcIndex) : fetch(HB + "hist/spc/index.json", { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    state.lstat.hist_spc = { cls: "", txt: "loading" }; renderStatus("hist_spc");
    return idxP.then(function (ix) {
      state.spcIndex = ix;
      var years = Object.keys(ix.years).map(Number).sort(function (a, b) { return b - a; });
      if (!state.spc.year || years.indexOf(state.spc.year) < 0) state.spc.year = years[0];
      var y = state.spc.year, kinds = ["torn", "hail", "wind"].filter(function (k) { return state.spc.types[k]; });
      return Promise.all(kinds.map(function (k) { return spcFile(k, y).then(function (d) { return [k, d]; }); })).then(function (all) {
        var feats = [], counts = {};
        all.forEach(function (kd) {
          var k = kd[0], d = kd[1]; counts[k] = 0;
          for (var i = 0; i < d.n; i++) {
            var t = d.t[i] * 1000, mo = new Date(t - 6 * 3600000).getUTCMonth() + 1;   // month in US Central time
            if (state.spc.month && mo !== state.spc.month) continue;
            var mag = d.mag[i], sig = (k === "torn" && mag >= 2) || (k === "hail" && mag >= 2) || (k === "wind" && mag >= 65) ? 1 : 0;
            var p = { k: k, t: t, mag: mag, sig: sig, st: d.st[i], inj: d.inj ? d.inj[i] : 0, fat: d.fat ? d.fat[i] : 0,
              where: d.where ? d.where[i] : "", note: d.note ? d.note[i] : "", prelim: d.prelim ? d.prelim[i] : 0, len: d.len ? d.len[i] : 0, wid: d.wid ? d.wid[i] : 0 };
            var long = k === "torn" && d.elat && (Math.abs(d.elat[i] - d.lat[i]) > 0.005 || Math.abs(d.elon[i] - d.lon[i]) > 0.005);
            feats.push({ type: "Feature", properties: p, geometry: long ? { type: "LineString", coordinates: [[d.lon[i], d.lat[i]], [d.elon[i], d.elat[i]]] } : { type: "Point", coordinates: [d.lon[i], d.lat[i]] } });
            counts[k]++;
          }
        });
        feats.sort(function (a, b) { return (a.properties.k === "torn") - (b.properties.k === "torn") || a.properties.mag - b.properties.mag; });   // tornadoes and strongest on top
        setVectorData("hist_spc", { type: "FeatureCollection", features: feats });
        setHealth("hist_spc", "ok", years[years.length - 1] + " to " + years[0]);
        state.lstat.hist_spc = { cls: "", txt: y + (state.spc.month ? " " + MONTHS[state.spc.month] : "") + (ix.years[y] && ix.years[y].prelim ? " (preliminary)" : "") + ": " +
          Object.keys(counts).map(function (k) { return counts[k].toLocaleString() + " " + { torn: "tornado", hail: "hail", wind: "wind" }[k]; }).join(", ") };
        renderStatus("hist_spc"); renderPanel();
      });
    }).catch(function () {
      state.lstat.hist_spc = { cls: "bad", txt: "reports not built yet (run hist-data once)" }; renderStatus("hist_spc");
      setHealth("hist_spc", "bad", "missing: run Actions > hist-data");
    });
  }
  function spcControls() {
    var ix = state.spcIndex, years = ix ? Object.keys(ix.years).map(Number).sort(function (a, b) { return b - a; }) : [state.spc.year || new Date().getFullYear()];
    return '<div class="cmpctl"><label>Year <select id="spcYear">' + years.map(function (y) { return '<option value="' + y + '"' + (y === state.spc.year ? " selected" : "") + ">" + y + (ix && ix.years[y] && ix.years[y].prelim ? " (prelim)" : "") + "</option>"; }).join("") + "</select></label>" +
      '<label>Month <select id="spcMonth">' + MONTHS.map(function (m, i) { return '<option value="' + i + '"' + (i === state.spc.month ? " selected" : "") + ">" + m + "</option>"; }).join("") + "</select></label>" +
      '<div class="seg" id="spcTypes">' + [["torn", "Tornado"], ["hail", "Hail"], ["wind", "Wind"]].map(function (t) { return '<button type="button" data-t="' + t[0] + '"' + (state.spc.types[t[0]] ? ' class="on"' : "") + ">" + t[1] + "</button>"; }).join("") + "</div></div>";
  }

  // ---------- history: hurricane tracks (HURDAT2) ----------
  var PHASE = { nino: "El Niño", nina: "La Niña", neutral: "Neutral" };
  state.hur = (function () { try { return JSON.parse(localStorage.getItem("wx.hur")) || null; } catch (e) { return null; } })() || { from: 1950, to: 2100, phase: "any", minCat: 1, basin: "atl", landfall: false, years: null };
  state.hurData = null;
  function loadHur() {
    var p = state.hurData ? Promise.resolve(state.hurData) : fetch(HB + "hist/hurdat/tracks.json").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    state.lstat.hist_hur = { cls: "", txt: "loading" }; renderStatus("hist_hur");
    return p.then(function (d) {
      state.hurData = d; var h = state.hur, feats = [];
      d.storms.forEach(function (st) {
        if (h.years ? h.years.indexOf(st.year) < 0 : (st.year < h.from || st.year > h.to)) return;
        if (h.basin !== "both" && st.basin !== h.basin) return;
        if (h.phase !== "any" && st.phase !== h.phase) return;
        if ((st.cat || 0) < h.minCat) return;
        if (h.landfall && !(st.us_landfalls || []).length) return;
        var c = st.pts.map(function (q) { return [q[0], q[1]]; });
        if (c.length < 2) return;
        feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: c }, properties: { id: st.id, name: st.name, year: st.year, cat: st.cat, maxkt: st.maxkt, minp: st.minp,
          phase: st.phase || "", roni: st.roni, strength: st.strength || "", basin: st.basin, lf: (st.us_landfalls || []).map(function (l) { return l.region + " (cat " + l.cat + ")"; }).join("; ") } });
      });
      setVectorData("hist_hur", { type: "FeatureCollection", features: feats });
      setHealth("hist_hurdat", "ok", d.storms.length.toLocaleString() + " storms");
      state.lstat.hist_hur = { cls: "", txt: feats.length.toLocaleString() + " storms shown" + (h.years ? " (" + h.years.join(", ") + ")" : "") };
      renderStatus("hist_hur");
    }).catch(function () {
      state.lstat.hist_hur = { cls: "bad", txt: "tracks not built yet (run hist-data once)" }; renderStatus("hist_hur");
      setHealth("hist_hurdat", "bad", "missing: run Actions > hist-data");
    });
  }
  function hurControls() {
    var h = state.hur, last = state.hurData ? Math.max.apply(null, state.hurData.storms.map(function (s) { return s.year; })) : new Date().getFullYear() - 1;
    function opt(v, cur, lab) { return '<option value="' + v + '"' + (String(v) === String(cur) ? " selected" : "") + ">" + lab + "</option>"; }
    return '<div class="cmpctl">' + (h.years ? '<label>Seasons <span class="pill">' + esc(h.years.join(", ")) + '</span> <button type="button" class="mini" id="hurClearYears">All years</button></label>'
      : '<label>Years <span class="yr"><input type="number" id="hurFrom" min="1851" max="' + last + '" value="' + h.from + '"> to <input type="number" id="hurTo" min="1851" max="' + last + '" value="' + Math.min(h.to, last) + '"></span></label>') +
      '<label>ENSO phase <select id="hurPhase">' + opt("any", h.phase, "Any") + opt("nino", h.phase, "El Niño seasons") + opt("neutral", h.phase, "Neutral seasons") + opt("nina", h.phase, "La Niña seasons") + "</select></label>" +
      '<label>Strength <select id="hurCat">' + opt(0, h.minCat, "All (TD+)") + opt(0.5, h.minCat, "Tropical storm+") + opt(1, h.minCat, "Hurricane+") + opt(3, h.minCat, "Major (cat 3+)") + "</select></label>" +
      '<label>Basin <select id="hurBasin">' + opt("atl", h.basin, "Atlantic") + opt("pac", h.basin, "East and Central Pacific") + opt("both", h.basin, "Both") + "</select></label>" +
      '<label class="chk"><input type="checkbox" id="hurLand"' + (h.landfall ? " checked" : "") + "> US hurricane landfalls only</label></div>";
  }
  function showHurricanes(f) {
    Object.keys(f).forEach(function (k) { state.hur[k] = f[k]; }); saveHist("hur");
    if (!DEF.hist_hur._on) setLayerOn(DEF.hist_hur, true); else loadHur();
    renderPanel();
  }

  // ---------- history: NWS surveyed tornado paths (Damage Assessment Toolkit, via worker.mjs) ----------
  // Period: "timeline" (around the archive date, or the last 30 days when live), "day" (a chosen date),
  // or a year with an optional month. Lines are the surveyed centre paths; polygons are the EF damage swaths.
  state.dat = (function () { try { return JSON.parse(localStorage.getItem("wx.dat")) || null; } catch (e) { return null; } })() || { mode: "timeline", year: new Date().getFullYear() - 1, month: 0, day: null };
  var datToken = 0;
  function utcDay(t) { return new Date(t).toISOString().slice(0, 10); }
  function datPeriod() {
    var d = state.dat, a, b, label;
    if (d.mode === "day" && d.day) { a = Date.parse(d.day) - 864e5; b = Date.parse(d.day) + 2 * 864e5; label = "around " + d.day; }
    else if (d.mode === "range") {
      a = Date.UTC(d.year, d.month ? d.month - 1 : 0, 1); b = d.month ? Date.UTC(d.year, d.month, 1) : Date.UTC(d.year + 1, 0, 1);
      label = (d.month ? MONTHS[d.month] + " " : "") + d.year;
    } else if (state.anchor) { a = state.anchor - 864e5; b = state.anchor + 2 * 864e5; label = "around " + utcDay(state.anchor); }
    else { a = Date.now() - 30 * 864e5; b = Date.now() + 864e5; label = "last 30 days"; }
    return { from: utcDay(a), to: utcDay(b), label: label };
  }
  function datPages(layer, P, my) {
    var out = [];
    function page(off) {
      return fetch("api/dat?layer=" + layer + "&from=" + P.from + "&to=" + P.to + "&offset=" + off)
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (j) {
          if (my !== datToken) return out;
          var f = j.features || []; out = out.concat(f);
          return f.length >= 2000 && off < 20000 ? page(off + 2000) : out;
        });
    }
    return page(0);
  }
  function loadDAT() {
    if (!DEF.hist_dat._on) return;
    var my = ++datToken, P = datPeriod();
    state.lstat.hist_dat = { cls: "", txt: "loading " + P.label }; renderStatus("hist_dat");
    Promise.all([datPages("lines", P, my), datPages("polys", P, my).catch(function () { return []; })]).then(function (r) {
      if (my !== datToken) return;
      var lines = r[0].filter(function (f) { return f.geometry; }), polys = r[1].filter(function (f) { return f.geometry; });
      lines.forEach(function (f) { var p = f.properties || {}; p.efscale = String(p.efscale || "EFU").toUpperCase().replace("+", ""); if (p.efnum == null) p.efnum = +(p.efscale.slice(2)) || 0; });
      polys.forEach(function (f) { var p = f.properties || {}; p.efscale = String(p.efscale || "EFU").toUpperCase().replace("+", ""); });
      setVectorData("hist_dat", { type: "FeatureCollection", features: polys.concat(lines) });
      setHealth("nws_dat", "ok", lines.length + " paths");
      var max = lines.reduce(function (m, f) { return Math.max(m, f.properties.efnum || 0); }, -1);
      state.lstat.hist_dat = { cls: lines.length ? "" : "na", txt: lines.length ? lines.length + " paths, " + P.label + (max >= 0 ? " · strongest EF" + max : "") : "no surveyed tornadoes " + P.label };
      renderStatus("hist_dat");
    }).catch(function () {
      if (my !== datToken) return;
      state.lstat.hist_dat = { cls: "bad", txt: "survey service unavailable" }; renderStatus("hist_dat"); setHealth("nws_dat", "bad", "unavailable");
    });
  }
  function saveDat() { try { localStorage.setItem("wx.dat", JSON.stringify(state.dat)); } catch (e) { /* private mode */ } }
  function datControls() {
    var d = state.dat, ys = []; for (var y = new Date().getFullYear(); y >= 2008; y--) ys.push(y);
    var v = d.mode === "range" ? String(d.year) : d.mode === "day" ? "day" : "timeline";
    return '<div class="cmpctl"><label>Period <select id="datMode"><option value="timeline"' + (v === "timeline" ? " selected" : "") + ">Follow the timeline (archive date, or last 30 days)</option>" +
      (d.mode === "day" ? '<option value="day" selected>Around ' + esc(d.day) + "</option>" : "") +
      ys.map(function (y) { return '<option value="' + y + '"' + (v === String(y) ? " selected" : "") + ">" + y + "</option>"; }).join("") + "</select></label>" +
      (d.mode === "range" ? '<label>Month <select id="datMonth">' + MONTHS.map(function (m, i) { return '<option value="' + i + '"' + (i === d.month ? " selected" : "") + ">" + m + "</option>"; }).join("") + "</select></label>" +
        '<button type="button" class="chip" id="datSpc">Show SPC reports for the same period</button>' : "") + "</div>";
  }
  document.addEventListener("change", function (e) {
    var id = e.target.id;
    if (id === "datMode") {
      var v = e.target.value;
      if (v === "timeline") state.dat.mode = "timeline"; else if (v === "day") state.dat.mode = "day"; else { state.dat.mode = "range"; state.dat.year = +v; }
      saveDat(); loadDAT(); renderPanel();
    } else if (id === "datMonth") { state.dat.month = +e.target.value; saveDat(); loadDAT(); }
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#datSpc,[data-dat-day]");
    if (!b) return;
    if (b.id === "datSpc") {
      state.spc.year = state.dat.year; state.spc.month = state.dat.month; state.spc.types = { torn: true, hail: false, wind: false }; saveHist("spc");
      if (!DEF.hist_spc._on) setLayerOn(DEF.hist_spc, true); else { loadSPCHist(); renderPanel(); }
      return;
    }
    state.dat = { mode: "day", day: b.getAttribute("data-dat-day"), year: state.dat.year, month: state.dat.month }; saveDat();
    document.querySelectorAll(".maplibregl-popup").forEach(function (p) { p.remove(); });
    if (!DEF.hist_dat._on) setLayerOn(DEF.hist_dat, true); else { loadDAT(); renderPanel(); }
  });

  // ---------- history: wildfire perimeters (NIFC WFIGS) ----------
  var WF = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/";
  state.fire = (function () { try { return JSON.parse(localStorage.getItem("wx.fire")) || null; } catch (e) { return null; } })() || { year: "current" };
  function pickP(p, keys) { for (var i = 0; i < keys.length; i++) if (p[keys[i]] != null && p[keys[i]] !== "") return p[keys[i]]; return null; }
  function loadFire() {
    // Past years come from the interagency history (finalised each spring); years it does not hold yet,
    // and the current year, come from the WFIGS perimeter archive by discovery date. Up to 3 pages of 2,000.
    loadCAFire();
    if (!DEF.hist_fire._on) return Promise.resolve();
    var y = state.fire.year, q = "&outFields=*&returnGeometry=true&outSR=4326&f=geojson&maxAllowableOffset=0.005&resultRecordCount=2000&orderByFields=OBJECTID";
    var HIST = WF + "InterAgencyFirePerimeterHistory_All_Years_View/FeatureServer/0/query?where=", ARCH = WF + "WFIGS_Interagency_Perimeters/FeatureServer/0/query?where=";
    var archWhere = "attr_FireDiscoveryDateTime >= DATE '" + y + "-01-01' AND attr_FireDiscoveryDateTime < DATE '" + (+y + 1) + "-01-01' AND poly_GISAcres >= 1000";
    var urls = y === "current" ? [WF + "WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query?where=1%3D1" + q]
      : [HIST + encodeURIComponent("FIRE_YEAR_INT = " + y + " AND GIS_ACRES >= 1000") + q, HIST + encodeURIComponent("FIRE_YEAR = '" + y + "' AND GIS_ACRES >= 1000") + q];
    if (y !== "current" && +y >= 2021) urls.push(ARCH + encodeURIComponent(archWhere) + q);
    state.lstat.hist_fire = { cls: "", txt: "loading" }; renderStatus("hist_fire");
    function pages(u, off, acc) {
      return fetch(u + "&resultOffset=" + off).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (j) {
        if (j.error || !j.features) throw new Error("query refused");
        acc = acc.concat(j.features);
        return j.features.length >= 2000 && off < 4000 ? pages(u, off + 2000, acc) : acc;
      });
    }
    function tryAt(i) {
      return pages(urls[i], 0, []).then(function (f) {
        if (!f.length && i + 1 < urls.length) return tryAt(i + 1);      // e.g. a year the history service does not hold yet
        return { features: f };
      }, function (e) { if (i + 1 < urls.length) return tryAt(i + 1); throw e; });
    }
    return tryAt(0).then(function (j) {
      var feats = j.features.filter(function (f) { return f.geometry && /Polygon/.test(f.geometry.type); }).map(function (f) {
        var p = f.properties || {};
        return { type: "Feature", geometry: f.geometry, properties: {
          name: String(pickP(p, ["poly_IncidentName", "attr_IncidentName", "INCIDENT", "IncidentName"]) || "Fire").toLowerCase().replace(/\b\w/g, function (c) { return c.toUpperCase(); }),
          acres: pickP(p, ["attr_FinalAcres", "poly_GISAcres", "attr_IncidentSize", "GIS_ACRES"]), cont: pickP(p, ["attr_PercentContained"]),
          disc: pickP(p, ["attr_FireDiscoveryDateTime", "DATE_CUR", "poly_DateCurrent"]), year: pickP(p, ["FIRE_YEAR_INT", "FIRE_YEAR"]) || "" } };
      });
      setVectorData("hist_fire", { type: "FeatureCollection", features: feats });
      setHealth("wfigs", "ok", feats.length + " perimeters");
      state.lstat.hist_fire = { cls: feats.length ? "" : "na", txt: (y === "current" ? "Current: " : y + (+y === new Date().getFullYear() ? " so far" : "") + ", over 1,000 acres: ") + feats.length + " fires" }; renderStatus("hist_fire");
    }).catch(function () { state.lstat.hist_fire = { cls: "bad", txt: "perimeter service unavailable" }; renderStatus("hist_fire"); setHealth("wfigs", "bad", "unavailable"); });
  }
  // Canada, from Esri Canada's Living Atlas copies of the CWFIS data (ArcGIS Online, open to browsers):
  // current active fires (points) with satellite perimeter estimates, or a past year's burned areas from the
  // National Burned Area Composite (1972 on, fires of 400 ha / about 1,000 acres and up).
  var ESRI_CA = "https://services.arcgis.com/wjcPoefzjpzCgffS/ArcGIS/rest/services/", caTok = 0;
  function agolPages(u, max) {
    var out = [];
    function page(off) {
      return fetch(u + "&resultOffset=" + off).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (j) {
        if (j.error || !j.features) throw new Error("query refused");
        out = out.concat(j.features);
        return (j.features.length >= 1000 || (j.properties && j.properties.exceededTransferLimit)) && off < max ? page(off + j.features.length) : out;
      });
    }
    return page(0);
  }
  function loadCAFire() {
    var def = DEF.ca_fire; if (!def || !def._on) return;
    var my = ++caTok, y = state.fire.year, q = "&outSR=4326&f=geojson&returnGeometry=true";
    state.lstat.ca_fire = { cls: "", txt: "loading" }; renderStatus("ca_fire");
    var job;
    if (y === "current") {
      job = Promise.all([
        agolPages(ESRI_CA + "activefires/FeatureServer/0/query?where=1%3D1&outFields=Agency,Fire_Name,Start_Date,Hectares__Ha_,Stage_of_Control,response_type" + q, 4000),
        agolPages(ESRI_CA + "Active_Wildfire_Perimeters_in_Canada_View/FeatureServer/0/query?where=1%3D1&outFields=AREA,Province,FIRSTDATE,LASTDATE&maxAllowableOffset=0.005" + q, 6000).catch(function () { return []; })
      ]).then(function (r) {
        var pts = r[0].filter(function (f) { return f.geometry && f.geometry.type === "Point"; }).map(function (f) {
          var p = f.properties || {};
          return { type: "Feature", geometry: f.geometry, properties: { _k: "pt", ha: +p.Hectares__Ha_ || 0, st: String(p.Stage_of_Control || "").toUpperCase(), agency: String(p.Agency || "").toUpperCase(),
            name: String(p.Fire_Name || ""), start: p.Start_Date || "", resp: String(p.response_type || "") } };
        });
        var polys = r[1].filter(function (f) { return f.geometry && /Polygon/.test(f.geometry.type); }).map(function (f) {
          var p = f.properties || {}; return { type: "Feature", geometry: f.geometry, properties: { _k: "perim", ha: +p.AREA || 0, prov: p.Province || "", first: p.FIRSTDATE, last: p.LASTDATE } };
        });
        var oc = pts.filter(function (x) { return x.properties.st === "OC"; }).length;
        return { fc: polys.concat(pts), txt: pts.length ? pts.length + " active fires" + (oc ? ", " + oc + " out of control" : "") : "no active fires reported", n: pts.length };
      });
    } else if (+y >= 1972 && +y < new Date().getFullYear()) {
      job = agolPages(ESRI_CA + "Historical_Wildfire_Perimeters_in_Canada/FeatureServer/0/query?where=" + encodeURIComponent("YEAR = " + y + " AND POLY_HA >= 400") +
        "&outFields=YEAR,POLY_HA,ADJ_HA&orderByFields=POLY_HA%20DESC&maxAllowableOffset=0.005&resultRecordCount=2000" + q, 6000).then(function (f) {
        var polys = f.filter(function (x) { return x.geometry && /Polygon/.test(x.geometry.type); }).map(function (x) {
          var p = x.properties || {}; return { type: "Feature", geometry: x.geometry, properties: { _k: "burn", ha: +(p.ADJ_HA || p.POLY_HA) || 0, year: p.YEAR } };
        });
        var tot = polys.reduce(function (a, x) { return a + x.properties.ha; }, 0);
        return { fc: polys, txt: y + ": " + polys.length + " burned areas, " + (tot >= 1e6 ? (tot / 1e6).toFixed(1) + " million" : Math.round(tot).toLocaleString()) + " ha", n: polys.length };
      });
    } else {
      setVectorData("ca_fire", EMPTY);
      state.lstat.ca_fire = { cls: "na", txt: +y >= new Date().getFullYear() ? "this year's burned areas are published next spring; pick Current fires" : "burned area records start in 1972" };
      renderStatus("ca_fire"); return;
    }
    job.then(function (r) {
      if (my !== caTok) return;
      setVectorData("ca_fire", { type: "FeatureCollection", features: r.fc });
      setHealth("cwfis", "ok", r.n + (y === "current" ? " fires" : " burned areas"));
      state.lstat.ca_fire = { cls: r.n ? "" : "na", txt: r.txt }; renderStatus("ca_fire");
    }).catch(function () { if (my === caTok) { state.lstat.ca_fire = { cls: "bad", txt: "fire service unavailable" }; renderStatus("ca_fire"); setHealth("cwfis", "bad", "unavailable"); } });
  }
  function fireControls() {
    var ys = ["current"]; for (var y = new Date().getFullYear(); y >= 2000; y--) ys.push(y);
    return '<div class="cmpctl"><label>Show <select id="fireYear">' + ys.map(function (y) { return '<option value="' + y + '"' + (String(y) === String(state.fire.year) ? " selected" : "") + ">" + (y === "current" ? "Current fires" : y === new Date().getFullYear() ? y + " so far" : y) + "</option>"; }).join("") + "</select></label></div>";
  }
  document.addEventListener("change", function (e) {
    var id = e.target.id;
    if (id === "spcYear") { state.spc.year = +e.target.value; saveHist("spc"); loadSPCHist(); }
    else if (id === "spcMonth") { state.spc.month = +e.target.value; saveHist("spc"); loadSPCHist(); }
    else if (/^hur(From|To|Phase|Cat|Basin|Land)$/.test(id)) {
      var h = state.hur;
      if (id === "hurFrom") h.from = +e.target.value || 1851; if (id === "hurTo") h.to = +e.target.value || 2100;
      if (id === "hurPhase") h.phase = e.target.value; if (id === "hurCat") h.minCat = +e.target.value;
      if (id === "hurBasin") h.basin = e.target.value; if (id === "hurLand") h.landfall = e.target.checked;
      saveHist("hur"); loadHur();
    } else if (id === "fireYear") { state.fire.year = e.target.value === "current" ? "current" : +e.target.value; saveHist("fire"); loadFire(); renderPanel(); renderLegend(); }
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#spcTypes button");
    if (b) { var t = b.getAttribute("data-t"); state.spc.types[t] = !state.spc.types[t]; saveHist("spc"); loadSPCHist(); return; }
    if (e.target.id === "hurClearYears") { state.hur.years = null; saveHist("hur"); loadHur(); renderPanel(); }
  });

  // ---------- rain vs return period (NOAA Atlas 14) ----------
  state.rp = (function () { try { return JSON.parse(localStorage.getItem("wx.rp")) || null; } catch (e) { return null; } })() || { model: "gfs" };
  function applyRP(def, gs, my, t) {
    var model = state.rp.model, name = model === "gfs" ? "GFS" : "ECMWF";
    def.hoverLabel = name + " 24 h rain";
    def.legendTitle = name + " 24 h rain as a return period (years)";
    state.lstat[def.id] = { cls: "", txt: "loading" }; renderStatus(def.id); renderLegend();
    Promise.all([WXModels.manifest(model), WXModels.climo("atlas14")]).then(function (r) {
      if (my !== gs.token || !def._on) return;
      var m = r[0], cl = r[1];
      setHealth("atlas14", "ok", cl.m.aris.length + " return periods");
      if (!m.fields.apcp) return cmpNa(def, gs, "no precipitation in this run yet");
      var h1 = WXModels.hourFor(m, "apcp", t);
      if (h1 === null || h1 === 0) return cmpNa(def, gs, h1 === 0 ? "no rain total at hour 0" : "no data at this time");
      var h0 = h1 >= 24 ? WXModels.hourFor(m, "apcp", t - 24 * 3600000) : 0;
      if (h0 === null) return cmpNa(def, gs, "no data 24 h earlier");
      return Promise.all([WXModels.frame(m, "apcp", h1), WXModels.frame(m, "apcp", h0)]).then(function (fr) {
        if (my !== gs.token || !def._on) return;
        var a = fr[0], b = fr[1], g0 = cl.grids[String(cl.m.aris[0])];
        if (a.w !== g0.w || a.h !== g0.h) return cmpNa(def, gs, "grid differs from the return-period grid");
        var rain = new Float32Array(a.vals.length);
        for (var i = 0; i < rain.length; i++) rain[i] = Math.max(0, a.vals[i] - b.vals[i]);
        var pf = cl.m.aris.map(function (k) { return cl.grids[String(k)].vals; });
        var cls = WXModels.classifyRP(rain, pf, cl.m.aris, 0.1);
        var d = { w: a.w, h: a.h, vals: cls }, g = WXModels.grid(m.domain, d.w, d.h);
        gs.url = WXModels.render(d, "rp"); gs.corners = g.corners; gs.vec = { lines: EMPTY, points: EMPTY }; gs.fr = d;
        gs.m = { domain: m.domain, fields: { rp: { units: "yr", decimals: 0 } } };
        gs.rp = { rain: rain, pf: pf, aris: cl.m.aris, partial: h1 < 24, w: d.w, h: d.h, domain: m.domain };
        map.getSource(def.id + "_gsrc").updateImage({ url: gs.url, coordinates: gs.corners });
        map.getSource(def.id + "_gvec").setData(EMPTY); map.getSource(def.id + "_gpts").setData(EMPTY);
        setGridVisible(def, true);
        state.lstat[def.id] = { cls: "", txt: name + " " + m.run.slice(8) + "z, rain " + (h1 < 24 ? "0 to " + h1 : (h1 - 24) + " to " + h1) + " h" };
        renderStatus(def.id); renderTime();
      });
    }).catch(function (e) {
      if (my !== gs.token) return;
      setGridVisible(def, false);
      state.lstat[def.id] = { cls: "bad", txt: /climo|HTTP 404/.test(String(e && e.message)) ? "return periods not built yet" : "data missing" }; renderStatus(def.id);
      setHealth("atlas14", "bad", "return-period grids missing (run climo-atlas14 once)");
    });
  }
  // ---------- forecast against climate: GFS or ECMWF gust or 24 h rain ranked among ERA5 days of the month ----------
  state.pct = (function () { try { return JSON.parse(localStorage.getItem("wx.pct")) || null; } catch (e) { return null; } })() || { model: "gfs", field: "gust" };
  var MON_L = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function pctGrids(field, month) {
    var mm = (month < 10 ? "0" : "") + month;
    return WXModels.climoManifest("era5").then(function (man) {
      var P = man.percentiles || [], keys = P.map(function (p) { return field + "_m" + mm + "_p" + p; });
      if (!keys.every(function (k) { return man.grids[k]; })) throw new Error("climo grids missing");
      return Promise.all(keys.map(function (k) { return WXModels.climoGrid("era5", k).then(function (r) { return r.g; }); })).then(function (gs) { return { P: P, g: gs, years: man.years }; });
    });
  }
  function applyPct(def, gs, my, t) {
    var c = state.pct, name = c.model === "gfs" ? "GFS" : "ECMWF", month = new Date(t).getUTCMonth() + 1;
    def.hoverLabel = name + (c.field === "gust" ? " gust" : " 24 h rain");
    def.legendTitle = name + (c.field === "gust" ? " peak gust" : " 24 h rain") + " against ERA5 days in " + MON_L[month - 1] + " (percentile)";
    state.lstat[def.id] = { cls: "", txt: "loading" }; renderStatus(def.id); renderLegend();
    Promise.all([WXModels.manifest(c.model), pctGrids(c.field === "gust" ? "gust" : "rain", month)]).then(function (r) {
      if (my !== gs.token || !def._on) return;
      var m = r[0], cl = r[1], fld = c.field === "gust" ? "gust" : "apcp";
      setHealth("era5_daily", "ok", "percentiles " + (cl.years || ""));
      if (!m.fields[fld]) return cmpNa(def, gs, "not in this run yet");
      var h1 = WXModels.hourFor(m, fld, t);
      if (h1 === null || (fld === "apcp" && h1 === 0)) return cmpNa(def, gs, "no data at this time");
      var h0 = fld === "apcp" ? (h1 >= 24 ? WXModels.hourFor(m, "apcp", t - 24 * 3600000) : 0) : null;
      if (fld === "apcp" && h0 === null) return cmpNa(def, gs, "no data 24 h earlier");
      return Promise.all([WXModels.frame(m, fld, h1), fld === "apcp" ? WXModels.frame(m, "apcp", h0) : null]).then(function (fr) {
        if (my !== gs.token || !def._on) return;
        var a = fr[0];
        if (a.w !== cl.g[0].w || a.h !== cl.g[0].h) return cmpNa(def, gs, "grid differs from the climate grid");
        var v = a.vals;
        if (fr[1]) { v = new Float32Array(a.vals.length); for (var i = 0; i < v.length; i++) v[i] = Math.max(0, a.vals[i] - fr[1].vals[i]); }
        var rank = WXModels.pctRank(v, cl.g.map(function (g) { return g.vals; }), cl.P);
        var d = { w: a.w, h: a.h, vals: rank }, g = WXModels.grid(m.domain, d.w, d.h);
        gs.url = WXModels.render(d, "pct"); gs.corners = g.corners; gs.vec = { lines: EMPTY, points: EMPTY }; gs.fr = d;
        gs.m = { domain: m.domain, fields: { pct: { units: "%", decimals: 0 } } };
        gs.ras = { vals: v, rank: rank, w: d.w, h: d.h, domain: m.domain, units: fld === "gust" ? "mph" : "in", dec: fld === "gust" ? 0 : 2, P: cl.P, g: cl.g };
        map.getSource(def.id + "_gsrc").updateImage({ url: gs.url, coordinates: gs.corners });
        map.getSource(def.id + "_gvec").setData(EMPTY); map.getSource(def.id + "_gpts").setData(EMPTY);
        setGridVisible(def, true);
        state.lstat[def.id] = { cls: "", txt: name + " " + m.run.slice(8) + "z against " + MON_L[month - 1] + ", " + (cl.years || "ERA5") };
        renderStatus(def.id); renderTime();
      });
    }).catch(function (e) {
      if (my !== gs.token) return;
      setGridVisible(def, false);
      state.lstat[def.id] = { cls: "bad", txt: /climo|404/.test(String(e && e.message)) ? "climate percentiles not built yet (Actions, climo-era5)" : "data missing" }; renderStatus(def.id);
    });
  }
  function pctControls() {
    var c = state.pct;
    return '<div class="cmpctl"><div class="seg" id="pctModel">' + [["gfs", "GFS"], ["ecmwf", "ECMWF"]].map(function (m) { return '<button type="button" data-m="' + m[0] + '"' + (m[0] === c.model ? ' class="on"' : "") + ">" + m[1] + "</button>"; }).join("") + "</div>" +
      '<div class="seg" id="pctField">' + [["gust", "Peak gust"], ["rain", "24 h rain"]].map(function (m) { return '<button type="button" data-f="' + m[0] + '"' + (m[0] === c.field ? ' class="on"' : "") + ">" + m[1] + "</button>"; }).join("") + "</div></div>";
  }
  // Hover text for rank and hail rasters
  function rasterHover(gs, lon, lat) {
    var R = gs.ras; if (!R) return null;
    var p = WXModels.grid(R.domain, R.w, R.h).toPixel(lon, lat), x = Math.round(p[0]), y = Math.round(p[1]);
    if (x < 0 || y < 0 || x >= R.w || y >= R.h) return null;
    var i = y * R.w + x, v = R.vals[i];
    if (!(v === v)) return null;
    if (!R.rank) return v >= 0.25 ? v.toFixed(2) + " in" + (v >= 2 ? " (larger than a golf ball)" : v >= 1 ? " (severe size)" : "") : null;
    var r = R.rank[i], vt = v.toFixed(R.dec) + " " + R.units;
    if (!(r === r)) return vt + " (no climate value)";
    var med = R.g[0].vals[i], top = R.g[R.g.length - 1].vals[i];
    return vt + (r >= 99.5 ? ", above the 99th percentile day (" + top.toFixed(R.dec) + ")" : r < 50 ? ", below a typical day (median " + med.toFixed(R.dec) + ")" : ", " + Math.round(r) + "th percentile");
  }
  // ---------- hail swaths: MRMS MESH (scripts/models/mesh.py) ----------
  state.mesh = (function () { try { return JSON.parse(localStorage.getItem("wx.mesh")) || null; } catch (e) { return null; } })() || { mode: "auto", day: null };
  var meshIdx = null;
  function meshIndex() { return meshIdx || (meshIdx = fetch(HB + "mesh/index.json", { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).catch(function (e) { meshIdx = null; throw e; })); }
  // Which swath: the chosen day; or, following the timeline, the 12z-to-12z day holding the selected time (live: the last 24 h).
  function meshDay(t, idx) {
    if (state.mesh.mode === "day" && state.mesh.day) return state.mesh.day;
    if (Date.now() - t < 3 * 3600000) return null;
    var d = new Date(t - 12 * 3600000), k = d.toISOString().slice(0, 10).replace(/-/g, "");
    return idx.days && idx.days[k] != null ? k : "none:" + k;
  }
  function applyMesh(def, gs, my, t) {
    state.lstat[def.id] = { cls: "", txt: "loading" }; renderStatus(def.id);
    meshIndex().then(function (idx) {
      if (my !== gs.token || !def._on) return;
      var day = meshDay(t, idx);
      if (day && day.indexOf("none:") === 0) return cmpNa(def, gs, "no swath saved for " + day.slice(5, 9) + "-" + day.slice(9, 11) + "-" + day.slice(11));
      var url = HB + "mesh/" + (day ? "days/" + day + ".png" : "latest.png?v=" + encodeURIComponent(idx.generated || ""));
      return WXModels.loadValues(url, idx.offset, idx.scale, idx.nodata).then(function (fr) {
        if (my !== gs.token || !def._on) return;
        var d = { w: fr.w, h: fr.h, vals: fr.vals }, g = WXModels.grid(idx.domain, d.w, d.h);
        gs.url = WXModels.render(d, "mesh"); gs.corners = g.corners; gs.vec = { lines: EMPTY, points: EMPTY }; gs.fr = d;
        gs.m = { domain: idx.domain, fields: { mesh: { units: "in", decimals: 2 } } };
        gs.ras = { vals: fr.vals, w: fr.w, h: fr.h, domain: idx.domain };
        state.meshNow = { day: day, url: url, idx: idx, fr: fr };
        map.getSource(def.id + "_gsrc").updateImage({ url: gs.url, coordinates: gs.corners });
        map.getSource(def.id + "_gvec").setData(EMPTY); map.getSource(def.id + "_gpts").setData(EMPTY);
        setGridVisible(def, true); setHealth("mrms_mesh", "ok", Object.keys(idx.days || {}).length + " days saved");
        var mx = day ? idx.days[day] : null;
        state.lstat[def.id] = { cls: day ? "" : "live", txt: day ? day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6) + " 12z to 12z" + (mx != null ? ", largest " + mx + " in" : "") : "last 24 hours" };
        renderStatus(def.id); renderTime();
        (window.ATMO.dataHooks || []).forEach(function (fn) { try { fn("mesh"); } catch (e) { /* lab hook */ } });
      });
    }).catch(function () {
      if (my !== gs.token) return;
      setGridVisible(def, false); state.lstat[def.id] = { cls: "bad", txt: "hail swaths not built yet (Actions, mesh)" }; renderStatus(def.id); setHealth("mrms_mesh", "bad", "not built yet");
    });
  }
  function meshControls() {
    var m = state.mesh;
    return '<div class="cmpctl"><div class="seg" id="meshMode"><button type="button" data-m="auto"' + (m.mode !== "day" ? ' class="on"' : "") + ">Follow the timeline</button>" +
      '<button type="button" data-m="day"' + (m.mode === "day" ? ' class="on"' : "") + ">Pick a day</button></div>" +
      (m.mode === "day" ? '<label>Day (12z to 12z) <input type="date" id="meshDay" class="insel" value="' + esc(m.day ? m.day.slice(0, 4) + "-" + m.day.slice(4, 6) + "-" + m.day.slice(6) : "") + '"></label>' : "") + "</div>";
  }
  // ---------- SPC outlook: day 1, 2 or 3 ----------
  state.spcDay = +(function () { try { return localStorage.getItem("wx.spcDay"); } catch (e) { return null; } })() || 1;
  function spcDayControls() {
    return '<div class="cmpctl"><div class="seg" id="spcDay">' + [1, 2, 3].map(function (d) { return '<button type="button" data-d="' + d + '"' + (d === state.spcDay ? ' class="on"' : "") + ">Day " + d + "</button>"; }).join("") + "</div></div>";
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#pctModel button, #pctField button, #meshMode button, #spcDay button"); if (!b) return;
    var box = b.parentNode.id;
    if (box === "pctModel" || box === "pctField") {
      if (box === "pctModel") state.pct.model = b.getAttribute("data-m"); else state.pct.field = b.getAttribute("data-f");
      try { localStorage.setItem("wx.pct", JSON.stringify(state.pct)); } catch (err) { /* private mode */ }
      if (!DEF.pct._on) { setLayerOn(DEF.pct, true); return; }
      applyGridded(DEF.pct); renderPanel(); renderLegend(); return;
    }
    if (box === "meshMode") {
      state.mesh.mode = b.getAttribute("data-m"); if (state.mesh.mode === "day" && !state.mesh.day) state.mesh.day = new Date(Date.now() - 36 * 3600000).toISOString().slice(0, 10).replace(/-/g, "");
      try { localStorage.setItem("wx.mesh", JSON.stringify(state.mesh)); } catch (err) { /* private mode */ }
      applyGridded(DEF.mesh); renderPanel(); return;
    }
    if (box === "spcDay") {
      state.spcDay = +b.getAttribute("data-d"); try { localStorage.setItem("wx.spcDay", state.spcDay); } catch (err) { /* private mode */ }
      loadSPC(); renderPanel();
    }
  });
  document.addEventListener("change", function (e) {
    if (e.target.id !== "meshDay" || !e.target.value) return;
    state.mesh.day = e.target.value.replace(/-/g, ""); try { localStorage.setItem("wx.mesh", JSON.stringify(state.mesh)); } catch (err) { /* private mode */ }
    applyGridded(DEF.mesh);
  });

  // ---------- IMERG precipitation normals ----------
  var MONTHN = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  state.imerg = (function () { try { return JSON.parse(localStorage.getItem("wx.imerg")) || null; } catch (e) { return null; } })() || { key: "auto" };
  function imergKey(t) { return state.imerg.key === "auto" ? MONTHN[new Date(t).getMonth()] : state.imerg.key; }
  function imergName(k) { return k === "annual" ? "annual" : new Date(2001, MONTHN.indexOf(k), 1).toLocaleString(undefined, { month: "long" }); }
  function applyClimo(def, gs, my, t) {
    var key = imergKey(t);
    if (gs.key === key && gs.fr) { setGridVisible(def, true); renderStatus(def.id); return; }   // same month: no reload while scrubbing
    def.gridded.palette = key === "annual" ? "normal_y" : "normal_m";
    def.legendTitle = "Normal precipitation, " + (key === "annual" ? "per year" : imergName(key) + " total");
    def.hoverLabel = "Normal " + (key === "annual" ? "per year" : imergName(key));
    state.lstat[def.id] = { cls: "", txt: "loading" }; renderStatus(def.id); renderLegend();
    WXModels.climoGrid(def.gridded.climo, key).then(function (r) {
      if (my !== gs.token || !def._on) return;
      var g = WXModels.grid(r.m.domain, r.g.w, r.g.h);
      gs.url = WXModels.render(r.g, def.gridded.palette); gs.corners = g.corners; gs.fr = r.g; gs.key = key; gs.vec = { lines: EMPTY, points: EMPTY };
      gs.m = { domain: r.m.domain, fields: { normal: { units: "in", decimals: 2 } } }; def.gridded.field = "normal";
      map.getSource(def.id + "_gsrc").updateImage({ url: gs.url, coordinates: gs.corners });
      map.getSource(def.id + "_gvec").setData(EMPTY); map.getSource(def.id + "_gpts").setData(EMPTY);
      setGridVisible(def, true);
      setHealth("imerg", "ok", Object.keys(r.m.grids).length + " normals");
      state.lstat[def.id] = { cls: "", txt: (key === "annual" ? "annual, " + r.m.periods.annual : imergName(key) + ", " + r.m.periods.monthly) + (state.imerg.key === "auto" ? " (auto)" : "") };
      renderStatus(def.id); renderLegend();
    }).catch(function (e) {
      if (my !== gs.token) return;
      setGridVisible(def, false); gs.fr = null; gs.key = null;
      state.lstat[def.id] = { cls: "bad", txt: /HTTP 404/.test(String(e && e.message)) ? "normals not built yet" : "data missing" }; renderStatus(def.id);
      setHealth("imerg", "bad", "normals missing (run climo-imerg once)");
    });
  }
  function imergControls() {
    var k = state.imerg.key;
    return '<div class="cmpctl"><label>Period <select id="imergKey"><option value="auto"' + (k === "auto" ? " selected" : "") + ">Auto: month of the selected time</option>" +
      MONTHN.map(function (m) { return '<option value="' + m + '"' + (m === k ? " selected" : "") + ">" + imergName(m) + "</option>"; }).join("") +
      '<option value="annual"' + (k === "annual" ? " selected" : "") + ">Annual</option></select></label></div>";
  }
  document.addEventListener("change", function (e) {
    if (e.target.id !== "imergKey") return;
    state.imerg.key = e.target.value; try { localStorage.setItem("wx.imerg", JSON.stringify(state.imerg)); } catch (err) { /* private mode */ }
    var gs = state.grid.imerg; if (gs) gs.key = null;
    if (!DEF.imerg._on) { setLayerOn(DEF.imerg, true); return; }
    applyGridded(DEF.imerg);
  });
  function rpHover(gs, lon, lat) {
    var R = gs.rp; if (!R) return null;
    var p = WXModels.grid(R.domain, R.w, R.h).toPixel(lon, lat), x = Math.round(p[0]), y = Math.round(p[1]);
    if (x < 0 || y < 0 || x >= R.w || y >= R.h) return null;
    var i = y * R.w + x, r = R.rain[i]; if (!(r === r)) return null;
    var lo = null, hi = null;
    R.aris.forEach(function (a, k) { var d = R.pf[k][i]; if (!(d === d)) return; if (r >= d) lo = [a, d]; else if (!hi) hi = [a, d]; });
    if (!lo && !hi) return r.toFixed(2) + " in (outside Atlas 14)";
    return r.toFixed(2) + " in" + (R.partial ? " (since run start)" : "") +
      (lo ? ", above " + lo[0] + "-yr (" + lo[1].toFixed(2) + " in)" : "") +
      (hi ? ", below " + hi[0] + "-yr (" + hi[1].toFixed(2) + " in)" : ", above all (100-yr+)");
  }
  function rpControls() {
    return '<div class="cmpctl"><div class="seg" id="rpModel">' + [["gfs", "GFS"], ["ecmwf", "ECMWF"]].map(function (m) {
      return '<button type="button" data-m="' + m[0] + '"' + (m[0] === state.rp.model ? ' class="on"' : "") + ">" + m[1] + "</button>"; }).join("") + "</div></div>";
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#rpModel button"); if (!b) return;
    state.rp.model = b.getAttribute("data-m"); try { localStorage.setItem("wx.rp", JSON.stringify(state.rp)); } catch (err) { /* private mode */ }
    if (!DEF.rp._on) { setLayerOn(DEF.rp, true); return; }
    applyGridded(DEF.rp); renderPanel(); renderLegend();
  });
  function cmpControls() {
    var c = state.cmp;
    return '<div class="cmpctl">' +
      '<label>Field <select id="cmpField">' + Object.keys(CMP_FIELDS).map(function (k) { return '<option value="' + k + '"' + (k === c.field ? " selected" : "") + ">" + CMP_FIELDS[k] + "</option>"; }).join("") + "</select></label>" +
      '<div class="seg" id="cmpMode">' + [["models", "ECMWF − GFS"], ["trend_gfs", "GFS trend"], ["trend_ecmwf", "ECMWF trend"]].map(function (m) {
        return '<button type="button" data-m="' + m[0] + '"' + (m[0] === c.mode ? ' class="on"' : "") + ">" + m[1] + "</button>"; }).join("") + "</div>" +
      (c.mode === "models" ? "" : '<label>Compare latest with <select id="cmpBack">' + [1, 2, 3].map(function (n) {
        return '<option value="' + n + '"' + (n === c.back ? " selected" : "") + ">run " + n * 12 + " h earlier</option>"; }).join("") + "</select></label>") +
      "</div>";
  }
  function cmpChanged() {
    saveCmp();
    if (!DEF.cmp._on) { setLayerOn(DEF.cmp, true); return; }
    applyGridded(DEF.cmp); renderPanel(); renderLegend();
  }
  document.addEventListener("change", function (e) {
    if (e.target.id === "cmpField") { state.cmp.field = e.target.value; cmpChanged(); }
    else if (e.target.id === "cmpBack") { state.cmp.back = +e.target.value; cmpChanged(); }
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#cmpMode button"); if (!b) return;
    state.cmp.mode = b.getAttribute("data-m"); cmpChanged();
  });

  // ---------- place search, saved places and quick views ----------
  // Search uses Open-Meteo's free geocoder (place names and postcodes); "lat, lon" is also accepted.
  // Saved places live in this browser only. Quick views switch the map to a ready-made set of layers.
  state.places = (function () { try { return JSON.parse(localStorage.getItem("wx.places")) || []; } catch (e) { return []; } })();
  function savePlaces() { try { localStorage.setItem("wx.places", JSON.stringify(state.places)); } catch (e) { /* private mode */ } }
  function savedIdx(lat, lon) { for (var i = 0; i < state.places.length; i++) if (Math.abs(state.places[i].lat - lat) < 0.006 && Math.abs(state.places[i].lon - lon) < 0.006) return i; return -1; }
  var PRESETS = [
    { id: "severe", name: "Severe weather today", desc: "Radar, warnings, SPC outlook, lightning", layers: ["nexrad", "nws_alerts", "spc", "lightning"], view: [-96, 38, 4.2], live: true },
    { id: "tropics", name: "Hurricane watch", desc: "Active storms, NHC outlook, model tracks, IR satellite", layers: ["nhc_storms", "nhc", "tc", "goes_e_ir"], view: [-70, 24, 3.6], live: true },
    { id: "winter", name: "Winter storm", desc: "Forecast snowfall and freezing rain, alerts, snow and ice reports", layers: ["gfs_snow", "gfs_ice", "nws_alerts", "lsr"], view: [-86, 42, 4.2], live: true },
    { id: "hail", name: "Hail today", desc: "Radar hail swaths, storm reports, SPC outlook", layers: ["mesh", "lsr", "spc"], view: [-96, 38, 4.2], live: true },
    { id: "flood", name: "Heavy rain and flooding", desc: "Forecast rain vs return period, 24 h rain, flood water seen by satellite, alerts", layers: ["rp", "mrms_p24", "sat_flood", "nws_alerts"], view: [-92, 35, 4.2], live: true },
    { id: "wind", name: "Wind and gusts", desc: "ECMWF wind animation over forecast gusts", layers: ["ec_gust", "ec_wind"], view: [-97, 42, 3.4], live: true },
    { id: "temp", name: "Heat and cold", desc: "GFS 2 m temperature and alerts", layers: ["gfs_t2m", "nws_alerts"], view: [-98, 41, 3.4], live: true },
    { id: "europe", name: "Europe today", desc: "MeteoAlarm warnings, Meteosat IR, worldwide radar", layers: ["warn_eu", "sat_mtg_ir", "rv_radar"], view: [12, 52, 3.4], live: true },
    { id: "japan", name: "Japan and West Pacific", desc: "JMA warnings, Himawari IR, cyclone tracks, disasters", layers: ["warn_jp", "sat_hima_ir", "tc", "gdacs"], view: [137, 32, 3.8], live: true },
    { id: "world", name: "World disasters now", desc: "GDACS alerts, earthquakes and cyclone tracks everywhere", layers: ["gdacs", "quakes", "tc"], view: [20, 20, 1.4], live: true },
    { id: "torhist", name: "Tornado history", desc: "SPC tracks with NWS-surveyed paths", layers: ["hist_spc", "hist_dat"], view: [-91, 36, 4.6] },
    { id: "hurhist", name: "Hurricanes and El Niño", desc: "Historic tracks, then the Climate tab", layers: ["hist_hur"], view: [-78, 28, 3.4], sheet: "climate" }];
  // Regions: jump straight to a part of the world, like the region menus on model sites.
  var REGIONS = [
    ["North America", [["na", "North America", [-170, 10, -50, 72]], ["conus", "Contiguous US", [-125, 24, -66, 50]], ["ne", "Northeast US", [-81, 38, -66, 48]],
      ["se", "Southeast US", [-92, 24, -75, 37.5]], ["gulf", "Gulf Coast", [-98, 25, -81, 32.5]], ["mw", "Midwest and Great Lakes", [-97, 36, -80, 49.5]],
      ["plains", "Great Plains", [-106, 30, -93, 49]], ["west", "Western US", [-125, 31, -102, 49]], ["canada", "Canada", [-141, 42, -52, 70]], ["mexcar", "Mexico and Caribbean", [-118, 10, -59, 32]]]],
    ["Europe", [["eu", "Europe", [-25, 34, 45, 71]], ["uk", "UK and Ireland", [-11, 49.5, 2.5, 59.5]], ["weu", "Western Europe", [-10, 36, 16, 55]],
      ["ceu", "Central and Eastern Europe", [10, 42, 40, 58]], ["med", "Mediterranean", [-6, 30, 37, 46]], ["nordic", "Nordics", [4, 54, 32, 71]]]],
    ["Asia-Pacific", [["japan", "Japan", [128, 30, 146, 46]], ["easia", "East Asia", [100, 18, 150, 50]], ["seasia", "Southeast Asia", [92, -11, 141, 23]],
      ["india", "India and South Asia", [60, 5, 98, 37]], ["aus", "Australia", [112, -44, 155, -10]], ["nz", "New Zealand", [165, -48, 179, -34]]]],
    ["Tropics", [["atl", "Atlantic basin", [-100, 5, -10, 40]], ["epac", "East Pacific", [-140, 5, -85, 32]], ["wpac", "West Pacific", [100, 0, 180, 40]],
      ["nio", "North Indian Ocean", [45, 0, 100, 30]], ["sh", "Southern Hemisphere", [30, -40, 190, 0]]]],
    ["World", [["globe", "Whole world", [-180, -60, 180, 75]]]]];
  function goRegion(id) {
    var r = null; REGIONS.forEach(function (g) { g[1].forEach(function (x) { if (x[0] === id) r = x; }); });
    if (!r) return;
    closeSearch(); sq.blur();
    map.fitBounds([[r[2][0], r[2][1]], [r[2][2], r[2][3]]], { padding: { top: 70, bottom: 150, left: 20, right: 20 }, duration: 1200, maxZoom: 9 });
    try { localStorage.setItem("wx.region", id); } catch (e) { /* private mode */ }
  }
  function regionsHTML() {
    var cur = null; try { cur = localStorage.getItem("wx.region"); } catch (e) { /* private mode */ }
    return "<p class='slabel'>Regions</p><div class='regions'>" + REGIONS.map(function (g) {
      return "<div class='rgrp'><span>" + esc(g[0]) + "</span><div>" + g[1].map(function (x) { return "<button type='button' class='chip rchip" + (x[0] === cur ? " on" : "") + "' data-region='" + x[0] + "'>" + esc(x[1]) + "</button>"; }).join("") + "</div></div>"; }).join("") + "</div>";
  }
  function applyPreset(id) {
    var pr = PRESETS.filter(function (x) { return x.id === id; })[0]; if (!pr) return;
    if (pr.live && state.anchor) goLive();
    CAT.layers.forEach(function (l) { if (l._on && pr.layers.indexOf(l.id) < 0) setLayerOn(l, false); });
    pr.layers.forEach(function (lid) { if (DEF[lid] && !DEF[lid]._on) setLayerOn(DEF[lid], true); });
    map.flyTo({ center: [pr.view[0], pr.view[1]], zoom: pr.view[2], duration: 1200 });
    closeSearch();
    if (pr.sheet) setTimeout(function () { openSheet(pr.sheet); }, 900);
  }
  // ---------- three ways in: an event now, a location, a portfolio ----------
  var DOORS = [["event", "Event now", "What is happening, and where: radar, warnings, storms, hail and reports"],
    ["point", "Check a location", "Click or search a place: forecast against climate, flood zone and its loss history"],
    ["portfolio", "Review a portfolio", "Put locations on the map: hazards, history, scenarios and comparisons"]];
  function doorsHTML() { return "<div class='doors'>" + DOORS.map(function (d) { return "<button type='button' class='door' data-door='" + d[0] + "'><b>" + esc(d[1]) + "</b><span>" + esc(d[2]) + "</span></button>"; }).join("") + "</div>"; }
  function openDoor(id) {
    closeSearch(); var dc = $("doorCard"); if (dc) dc.remove(); savePref("doors", true);
    if (id === "event") {
      if (state.anchor) goLive();
      ["nexrad", "nws_alerts", "spc", "nhc_storms", "tc", "lsr", "mesh"].forEach(function (lid) { if (DEF[lid] && !DEF[lid]._on) setLayerOn(DEF[lid], true); });
      var st = (state.tcStorms || []).filter(function (x) { return x.lon != null; })[0];
      if (st) map.flyTo({ center: [st.lon, st.lat], zoom: 5, duration: 1200 }); else map.flyTo({ center: [-96, 38], zoom: 3.9, duration: 1200 });
      var nc = $("nowCard"); if (nc && nc.classList.contains("min")) $("nowTog").click();
    } else if (id === "point") {
      $("hint").textContent = "Click any place, or search one, for its forecast against climate, flood zone and loss history"; $("hint").hidden = false;
      setTimeout(function () { sq.focus(); }, 50);
    } else if (id === "portfolio") {
      if (document.body.classList.contains("lab")) { var b = document.querySelector('.mbtn[data-pop="exposure"]'); togglePop("exposure", b || document.querySelector(".mlayers")); }
      else openSheet("lab");
    }
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-door]"); if (b) { e.preventDefault(); openDoor(b.getAttribute("data-door")); return; }
    if (e.target.closest && e.target.closest("#doorX")) { var dc = $("doorCard"); if (dc) dc.remove(); savePref("doors", true); }
  });
  // Opens by itself on the first visit only; the More menu (⋯, "Start here") and Views reopen it any time.
  function showDoors(force) {
    if ($("doorCard")) return;
    if (!force && (readPref("doors", false) || /[?&]tour=0/.test(location.search) && !/[?&]doors=1/.test(location.search))) return;
    var c = document.createElement("section"); c.className = "doorcard"; c.id = "doorCard"; c.setAttribute("aria-label", "Start here");
    c.innerHTML = "<header><b>What would you like to do?</b><button type='button' class='ghost' id='doorX' aria-label='Close'>×</button></header>" + doorsHTML() +
      "<p class='muted small'>Reopen it any time from the ⋯ menu (Start here) or Views, at the end of the search bar.</p>";
    document.querySelector(".stage").appendChild(c);
  }
  var sq = $("placeQ"), sdrop = $("searchDrop"), sTimer = null, sResults = [], sSel = -1;
  function closeSearch() { sdrop.hidden = true; sSel = -1; document.body.classList.remove("searching"); }
  function fitDrop() {
    // Keep the list inside the space between the search bar and the timeline (or the header on phones).
    var bar = $("searchBar").getBoundingClientRect(), tb = $("timebar").getBoundingClientRect(), vh = window.innerHeight;
    var below = bar.bottom < vh / 2;
    var hd = document.querySelector("header"), top = hd ? hd.getBoundingClientRect().bottom : 60;
    var room = below ? (tb.height ? tb.top : vh - 40) - bar.bottom - 16 : bar.top - top - 16;
    sdrop.style.maxHeight = Math.max(160, room) + "px";
  }
  function renderDrop(results, note) {
    sResults = results || []; sSel = -1;
    var h = "";
    if (sResults.length) h += "<div class='sgrp'>" + sResults.map(function (r, i) {
      return "<button type='button' class='sres' data-res='" + i + "'><b>" + esc(r.name) + "</b><span>" + esc(r.sub || "") + "</span></button>"; }).join("") + "</div>";
    else if (note) h += "<p class='muted spad'>" + esc(note) + "</p>";
    if (!sq.value.trim()) {
      h += "<p class='slabel'>Saved places</p>" + (state.places.length ? "<div class='sgrp'>" + state.places.map(function (p, i) {
        return "<div class='srow'><button type='button' class='sres' data-saved='" + i + "'><b>★ " + esc(p.name) + "</b><span>" + esc(p.lat.toFixed(2) + ", " + p.lon.toFixed(2)) + "</span></button><button type='button' class='sdel' data-unsave='" + i + "' aria-label='Remove " + esc(p.name) + "'>✕</button></div>"; }).join("") + "</div>"
        : "<p class='muted spad'>None yet. Open a point report and press ☆ to save a place.</p>");
      if (sdrop.dataset.mode === "regions") { sdrop.innerHTML = regionsHTML(); sdrop.hidden = false; document.body.classList.add("searching"); fitDrop(); return; }
      h += regionsHTML();
      h += "<p class='slabel'>Start here</p>" + doorsHTML();
      h += "<p class='slabel'>Quick views</p><div class='presets'>" + PRESETS.map(function (p) {
        return "<button type='button' class='preset' data-preset='" + p.id + "'><b>" + esc(p.name) + "</b><span>" + esc(p.desc) + "</span></button>"; }).join("") + "</div>";
    }
    sdrop.innerHTML = h; sdrop.hidden = false; document.body.classList.add("searching"); fitDrop();
  }
  function goPlace(r) {
    closeSearch(); sq.blur();
    map.flyTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), r.zoom || 8.5), duration: 1000 });
    openPoint(r.lat, r.lon, r.name);
  }
  function search(q) {
    var ll = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
    if (ll && Math.abs(+ll[1]) <= 90 && Math.abs(+ll[2]) <= 180) { renderDrop([{ name: (+ll[1]).toFixed(3) + ", " + (+ll[2]).toFixed(3), sub: "Coordinates", lat: +ll[1], lon: +ll[2] }]); return; }
    if (q.length < 2) { renderDrop([]); return; }
    getJSON("openmeteo_geocode", SRC.openmeteo_geocode.url + "?name=" + encodeURIComponent(q) + "&count=10&language=en&format=json", 15000).then(function (j) {
      if (sq.value.trim() !== q) return;
      var NA = { US: 1, CA: 1, MX: 1, PR: 1, BS: 1, CU: 1, BM: 1, VI: 1 };
      var res = (j.results || []).map(function (r) {
        return { name: r.name + (r.admin1 && r.country_code === "US" ? ", " + r.admin1 : ""), sub: [r.admin2, r.admin1, r.country].filter(Boolean).join(", "), lat: r.latitude, lon: r.longitude, na: NA[r.country_code] ? 0 : 1, pop: r.population || 0,
          zoom: /^PPL/.test(r.feature_code || "") ? 9 : 7 };
      }).sort(function (a, b) { return a.na - b.na || b.pop - a.pop; }).slice(0, 8);
      renderDrop(res, res.length ? "" : "No places found. Try a city, town or postcode, or type lat, lon.");
    }).catch(function () { renderDrop([], "Place search is unavailable right now. You can still type lat, lon."); });
  }
  sq.addEventListener("focus", function () { sdrop.dataset.mode = ""; if (!sq.value.trim()) renderDrop([]); else search(sq.value.trim()); });
  sq.addEventListener("input", function () { clearTimeout(sTimer); var q = sq.value.trim(); if (!q) { renderDrop([]); return; } sTimer = setTimeout(function () { search(q); }, 280); });
  sq.addEventListener("keydown", function (e) {
    var items = sdrop.querySelectorAll(".sres,.preset");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); if (!items.length) return;
      sSel = (sSel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach(function (x, i) { x.classList.toggle("sel", i === sSel); }); items[sSel].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault(); var it = items[sSel >= 0 ? sSel : 0]; if (it) it.click();
    } else if (e.key === "Escape") { closeSearch(); sq.blur(); }
  });
  document.addEventListener("click", function (e) {
    var t = e.target.closest ? e.target : null; if (!t) return;
    if (!t.closest("#searchBar") && !t.closest("#searchDrop")) { closeSearch(); }
    var rg = t.closest("[data-region],#regionBtn");
    if (rg) {
      if (rg.id === "regionBtn") { sq.value = ""; if (!sdrop.hidden && sdrop.dataset.mode === "regions") { closeSearch(); return; } sdrop.dataset.mode = "regions"; renderDrop([]); return; }
      goRegion(rg.getAttribute("data-region")); return;
    }
    var b = t.closest("[data-res],[data-saved],[data-unsave],[data-preset],#savePlace,#presetBtn");
    if (!b) return;
    if (b.id === "presetBtn") { sq.value = ""; sdrop.dataset.mode = ""; renderDrop([]); var pg = sdrop.querySelector(".presets"); if (pg) pg.scrollIntoView({ block: "nearest" }); return; }
    if (b.hasAttribute("data-res")) goPlace(sResults[+b.getAttribute("data-res")]);
    else if (b.hasAttribute("data-saved")) goPlace(state.places[+b.getAttribute("data-saved")]);
    else if (b.hasAttribute("data-unsave")) { state.places.splice(+b.getAttribute("data-unsave"), 1); savePlaces(); renderDrop([]); if (state.point) renderPoint(); }
    else if (b.hasAttribute("data-preset")) applyPreset(b.getAttribute("data-preset"));
    else if (b.id === "savePlace" && state.point) {
      var P = state.point, i = savedIdx(P.lat, P.lon);
      if (i >= 0) state.places.splice(i, 1); else { state.places.unshift({ name: P.title || (P.lat.toFixed(2) + ", " + P.lon.toFixed(2)), lat: P.lat, lon: P.lon }); state.places = state.places.slice(0, 20); }
      savePlaces(); renderPoint();
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "/" && !e.target.matches("input, textarea, select")) { e.preventDefault(); sq.focus(); }
  });

  // ---------- animated wind (js/wind.js) ----------
  // One wind layer animates at a time; if both are on, the one switched on last wins.
  var windViz = window.WXWind ? WXWind(map) : null, windTok = 0, windKey = "";
  state.windActive = null;
  function applyWind(def) {
    if (!windViz) { state.lstat[def.id] = def._on ? { cls: "bad", txt: "wind code missing" } : null; return; }
    if (!def._on) {
      state.lstat[def.id] = null;
      if (state.windActive === def.id) {
        state.windActive = null; windKey = "";
        var other = CAT.layers.filter(function (l) { return l.wind && l._on; })[0];
        if (other) applyWind(other); else windViz.clear();
      }
      return;
    }
    if (state.windActive && state.windActive !== def.id && DEF[state.windActive]._on && !def._windClaim) {
      state.lstat[def.id] = { cls: "na", txt: "paused while " + DEF[state.windActive].name + " is on" }; return;
    }
    def._windClaim = false; state.windActive = def.id;
    var my = ++windTok, t = curT();
    WXModels.manifest(def.wind.model).then(function (m) {
      if (my !== windTok) return;
      if (!m.fields.u10 || !m.fields.v10) { windViz.clear(); windKey = ""; state.lstat[def.id] = { cls: "na", txt: "not in the latest run yet" }; renderStatus(def.id); return; }
      var fh = WXModels.hourFor(m, "u10", t);
      if (fh === null) { windViz.clear(); windKey = ""; state.lstat[def.id] = { cls: "na", txt: "no data at this time" }; renderStatus(def.id); return; }
      var key = m.run + "/" + fh;
      if (key === windKey) { windViz.opacity(def._op); return; }
      state.lstat[def.id] = { cls: "", txt: "loading +" + fh + " h" }; renderStatus(def.id);
      return Promise.all([WXModels.frame(m, "u10", fh), WXModels.frame(m, "v10", fh)]).then(function (uv) {
        if (my !== windTok || !def._on) return;
        windKey = key;
        windViz.set(uv[0].vals, uv[1].vals, uv[0].w, uv[0].h, WXModels.grid(m.domain, uv[0].w, uv[0].h), def._op);
        state.lstat[def.id] = { cls: "", txt: m.run.slice(4, 6) + "/" + m.run.slice(6, 8) + " " + m.run.slice(8) + "z run, +" + fh + " h" }; renderStatus(def.id);
      });
    }).catch(function () { if (my === windTok) { windViz.clear(); windKey = ""; state.lstat[def.id] = { cls: "bad", txt: "data missing" }; renderStatus(def.id); } });
  }
  var COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

  // Hover readout for model layers
  var hov = document.createElement("div"); hov.className = "hoverval"; hov.hidden = true; $("map").parentNode.appendChild(hov);
  map.on("mousemove", function (e) {
    var bits = [];
    CAT.layers.forEach(function (def) {
      var gs = def.gridded && def._on && state.grid[def.id];
      if (!gs || !gs.fr) return;
      if (def.gridded.rp) { var rt = rpHover(gs, e.lngLat.lng, e.lngLat.lat); if (rt) bits.push(esc(def.hoverLabel) + ": <b>" + esc(rt) + "</b>"); return; }
      if (def.gridded.pct || def.gridded.mesh) { var ht = rasterHover(gs, e.lngLat.lng, e.lngLat.lat); if (ht) bits.push(esc(def.hoverLabel) + ": <b>" + esc(ht) + "</b>"); return; }
      var v = WXModels.valueAt(gs.fr, gs.m, e.lngLat.lng, e.lngLat.lat);
      if (v === null) return;
      var fm = gs.m.fields[def.gridded.field];
      bits.push(esc(def.hoverLabel || def.name) + ": <b>" + v.toFixed(fm.decimals != null ? fm.decimals : 1) + " " + esc(fm.units) + "</b>" + (def.gridded.climo ? " (" + Math.round(v * 25.4) + " mm)" : ""));
    });
    if (windViz && state.windActive && DEF[state.windActive]._on) {
      var ws = windViz.speedAt(e.lngLat.lng, e.lngLat.lat);
      if (ws) bits.push(esc(DEF[state.windActive].hoverLabel) + ": <b>" + COMPASS[Math.round(ws.from / 22.5) % 16] + " " + Math.round(ws.mph) + " mph</b>");
    }
    if (!bits.length) { hov.hidden = true; return; }
    hov.innerHTML = bits.join("<br>"); hov.hidden = false;
    hov.style.left = (e.point.x + 14) + "px"; hov.style.top = (e.point.y + 14) + "px";
  });
  map.on("mouseout", function () { hov.hidden = true; });

  // ---------- HRRR: find the newest run IEM actually serves ----------
  // IEM's docs give the archived-run syntax but no example; a wrong guess returns 503 for every tile.
  // Try the last few hourly runs with one tile each; if none answer, fall back to IEM's "latest" form.
  // IEM's archived-run HRRR tiles do not answer (404), so use the latest-run tiles directly.
  // No probe requests, no console noise. (Kept as a function so callers stay the same.)
  function probeHRRR() {
    U.hrrr = { latest: true };
    applyLayer(DEF.hrrr_refd); applyOrder(); renderTime();
  }

  // ---------- NEXRAD: the newest composite IEM has made (its time stamp), so every tile shows the same scan ----------
  function probeN0Q() {
    return fetch("https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json", { cache: "no-cache" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) {
        var v = Date.parse(j && j.meta && j.meta.valid);
        if (!(v > 0) || v === U.n0q) return;
        U.n0q = v; U.n0qBack = 0;
        if (DEF.nexrad && DEF.nexrad._on && map.isStyleLoaded()) { try { applyLayer(DEF.nexrad); applyOrder(); renderTime(); } catch (e) { /* the style is reloading; the next frame change picks it up */ } }
      })
      .catch(function () { /* keep the 10-minutes-back guess */ })
      .then(retryIEMRadar);
  }
  // While on the NOAA backup, test one IEM radar tile on each probe; when it loads, go back to IEM (it has the archive).
  function retryIEMRadar() {
    if (!U.radarAlt || Date.now() < (U.radarRetryAt || 0)) return;
    var st = U.stamp(U.n0q || U.floorTo(Date.now() - 10 * 60000, 5));
    var base = U.iemRelay ? "api/iem/c/tile.py/1.0.0/" : "https://mesonet.agron.iastate.edu/c/tile.py/1.0.0/";
    // Three tiles in different places must all load: one lucky tile is not enough while IEM is struggling.
    var tiles = ["4/3/6", "5/8/12", "6/15/24"].map(function (z) {
      return fetch(base + "ridge::USCOMP-N0Q-" + st + "/" + z + ".png", { cache: "no-cache" })
        .then(function (r) { return r.ok && /^image\//.test(r.headers.get("content-type") || ""); }, function () { return false; });
    });
    return Promise.all(tiles)
      .then(function (ok) {
        if (!U.radarAlt || ok.indexOf(false) > -1) return;
        U.radarAlt = false; U.n0qBack = 0; tileStats.nexrad = { ok: 0, bad: 0 };
        U.radarFails = (U.radarFails || 0) + 1;   // cleared once IEM radar tiles load normally again
        if (state.lstat.nexrad && state.lstat.nexrad.txt === "NOAA backup") state.lstat.nexrad = { cls: "", txt: "" };
        // All three test tiles loaded, so IEM is answering: show that now. The next radar tiles confirm it, or switch to NOAA again.
        setHealth("iem_tiles", "ok", "back on IEM (test tiles loaded)");
        setHealth("noaa_radar", "idle", "standing by");
        if (DEF.nexrad && DEF.nexrad._on && map.isStyleLoaded()) { try { resetRaster(DEF.nexrad); applyLayer(DEF.nexrad); applyOrder(); renderTime(); } catch (e) { /* next frame change picks it up */ } }
      })
      .catch(function () { /* IEM still down: stay on NOAA */ });
  }
  probeN0Q(); setInterval(function () { if (!document.hidden) probeN0Q(); }, 150000);

  // ---------- layer panel ----------
  // ---------- layer menus (dropdowns) and the "On the map" card ----------
  function legendImg(l) {
    return l.legendWms ? '<img class="lg" alt="Legend for ' + esc(l.name) + '" loading="lazy" src="' + esc(U.wmsBase +
      "?version=1.3.0&service=WMS&request=GetLegendGraphic&sld_version=1.1.0&format=image/png&layer=" + encodeURIComponent(l.wmsLayer) +
      (l.wmsStyle ? "&style=" + encodeURIComponent(l.wmsStyle) : "")) + '">' : "";
  }
  var SUB = { obs: { "Radar": /^Radar|MRMS/, "Satellite": /^Satellite/, "Other": /./ }, model: { "GFS (NOAA)": /^GFS/, "ECMWF": /^ECMWF/, "Compare and risk": /^Compare|^Rain vs/, "Tropical": /^Cyclone/, "HRRR": /^HRRR/, "Canadian": /Canadian/, "Other": /./ } };
  // Inside a model section the model name is already the heading: "GFS total precipitation" -> "Total precipitation".
  function shortName(l, inGroup) {
    var n = l.name.replace(/^(Radar|Satellite): /, "");
    if (inGroup) { n = n.replace(/^(GFS|ECMWF|Canadian( GDPS)?) /, ""); n = n.charAt(0).toUpperCase() + n.slice(1); }
    return n;
  }
  function renderPanel() {
    document.querySelectorAll(".plist[data-group]").forEach(function (box) {
      var g = box.getAttribute("data-group");
      var rows = CAT.layers.filter(function (l) { return l.group === g; });
      var html = "", used = {};
      var subs = SUB[g] ? Object.keys(SUB[g]) : [null];
      subs.forEach(function (name) {
        var part = rows.filter(function (l) { return !used[l.id] && (!name || SUB[g][name].test(l.name)); });
        if (!part.length) return;
        part.forEach(function (l) { used[l.id] = true; });
        var fold = g === "model" && part.length > 1, key = g + ":" + name;
        if (fold) {
          var nOn = part.filter(function (l) { return l._on; }).length, open = state.grpOpen[key] === true;
          html += '<details class="grp" data-key="' + esc(key) + '"' + (open ? " open" : "") + '><summary><span class="gname">' + esc(name) + '</span>' +
            '<span class="gmeta">' + part.length + " fields" + (nOn ? ' · <b>' + nOn + " on</b>" : "") + "</span></summary>";
        } else if (name && subs.length > 1) html += '<div class="sub">' + esc(name) + "</div>";
        html += part.map(function (l) {
          return '<div class="lrow' + (l._on ? " on" : "") + '" id="row-' + l.id + '" data-q="' + esc((l.name + " " + (l.note || "") + " " + (name || "") + " " + g).toLowerCase()) + '"><label class="nm" for="chk-' + l.id + '">' + esc(shortName(l, fold)) +
            (isClick(l.id) ? '<svg class="ck" role="img" aria-label="Clickable on the map"><title>Click shapes on the map for details</title><use href="#i-tap"/></svg>' : "") + '</label>' +
            '<span class="sw"><input type="checkbox" id="chk-' + l.id + '"' + (l._on ? " checked" : "") + ' aria-label="' + esc(l.name) + '"><i></i></span>' +
            (l.note || state.lstat[l.id] ? '<div class="meta"><span class="st" id="st-' + l.id + '"></span>' + (l.note ? '<span class="nt" tabindex="0" role="button" aria-expanded="false" title="Show the full description">' + esc(l.note) + "</span>" : "") + "</div>" : '<span class="st" id="st-' + l.id + '" hidden></span>') +
            (l.id === "cmp" ? cmpControls() : l.id === "rp" ? rpControls() : l.id === "pct" ? pctControls() : l.id === "mesh" ? meshControls() : l.id === "spc" ? spcDayControls() : l.id === "imerg" ? imergControls() : l.id === "hist_spc" ? spcControls() : l.id === "hist_hur" ? hurControls() : l.id === "hist_fire" ? fireControls() : l.id === "hist_dat" ? datControls() : l.id === "hist_gdacs" ? gdhControls() : l.id === "lsr" ? lsrControls() : l.id === "ca_fire" && !DEF.hist_fire._on ? fireControls() : "") +
            "</div>";
        }).join("") + (fold ? "</details>" : "");
      });
      box.innerHTML = html;
    });
    applyLayerSearch();
    document.querySelectorAll(".cnt[data-cnt]").forEach(function (c) {
      var g = c.getAttribute("data-cnt"), n = CAT.layers.filter(function (l) { return l.group === g && l._on; }).length;
      c.textContent = n ? String(n) : "";
    });
    var nAll = CAT.layers.filter(function (l) { return l._on; }).length; $("mlCnt").textContent = nAll ? String(nAll) : "";
    renderActive(); updateStatus();
    CAT.layers.forEach(function (l) { renderStatus(l.id); });
  }
  state.grpOpen = (function () { try { return JSON.parse(localStorage.getItem("wx.grpOpen") || "{}"); } catch (e) { return {}; } })();
  document.addEventListener("toggle", function (e) {
    var d = e.target; if (!d.classList || !d.classList.contains("grp")) return;
    state.grpOpen[d.getAttribute("data-key")] = d.open;
    try { localStorage.setItem("wx.grpOpen", JSON.stringify(state.grpOpen)); } catch (err) { /* private mode */ }
  }, true);
  function isClick(id) { return !!(VEC[id] && VEC[id].some(function (v) { return CLICKABLE.indexOf(v.id) >= 0; })); }
  // Find a layer: filters every menu at once; other menus with matches are offered as buttons.
  state.lq = "";
  var GNAME = { obs: "Radar & satellite", model: "Models", hazard: "Hazards", hist: "History" };
  function applyLayerSearch() {
    var terms = state.lq.trim().toLowerCase().split(/\s+/).filter(Boolean), hits = {};
    document.querySelectorAll(".plist[data-group]").forEach(function (box) {
      var g = box.getAttribute("data-group"); hits[g] = 0;
      box.querySelectorAll(".lrow").forEach(function (r) {
        var q = r.getAttribute("data-q") || "", ok = terms.every(function (t) { return q.indexOf(t) >= 0; });
        r.classList.toggle("qhide", !ok); if (ok && terms.length) hits[g]++;
      });
      box.querySelectorAll("details.grp").forEach(function (d) {
        var any = !!d.querySelector(".lrow:not(.qhide)"); d.classList.toggle("qhide", !any);
        if (terms.length && any && !d.open) { d.setAttribute("data-qopened", "1"); d.open = true; }
        if (!terms.length && d.getAttribute("data-qopened")) { d.removeAttribute("data-qopened"); d.open = state.grpOpen[d.getAttribute("data-key")] === true; }
      });
      box.querySelectorAll(".sub").forEach(function (sb) {
        var n = sb.nextElementSibling, any = false;
        while (n && !n.classList.contains("sub")) { if (n.classList.contains("lrow") && !n.classList.contains("qhide")) any = true; n = n.nextElementSibling; }
        sb.classList.toggle("qhide", !any);
      });
    });
    document.querySelectorAll(".lsearch").forEach(function (inp) {
      if (inp.value !== state.lq && document.activeElement !== inp) inp.value = state.lq;
      var here = inp.getAttribute("data-g"), out = inp.parentNode.querySelector(".lhits");
      if (!terms.length) { out.innerHTML = ""; return; }
      var other = Object.keys(hits).filter(function (g) { return g !== here && hits[g]; });
      out.innerHTML = (here && !hits[here] ? "<span class='muted'>No match in this menu. </span>" : "") +
        (other.length ? "<span class='muted'>" + (here ? "Also in" : "Found in") + "</span>" + other.map(function (g) { return "<button type='button' class='chip qgo' data-g='" + g + "'>" + esc(GNAME[g]) + " · " + hits[g] + "</button>"; }).join("")
          : here ? "" : "<span class='muted'>No layer matches.</span>");
    });
  }
  document.addEventListener("input", function (e) { if (!e.target.classList.contains("lsearch")) return; state.lq = e.target.value; applyLayerSearch(); });
  document.addEventListener("click", function (e) {
    var b = e.target.closest(".qgo"); if (!b) return;
    var g = b.getAttribute("data-g"); closePop();
    togglePop(g, document.querySelector('.mbtn[data-pop="' + g + '"]') || document.querySelector(".mlayers"));
    var inp = $("pop-" + g).querySelector(".lsearch"); if (inp) { inp.value = state.lq; inp.focus(); }
  });
  // One-line descriptions open in place.
  function toggleNote(nt) { var o = nt.classList.toggle("open"); nt.setAttribute("aria-expanded", String(o)); }
  document.addEventListener("click", function (e) { var nt = e.target.closest(".lrow .nt"); if (nt) toggleNote(nt); });
  document.addEventListener("keydown", function (e) { if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("nt")) { e.preventDefault(); toggleNote(e.target); } });
  function renderActive() {
    var on = order.map(function (id) { return DEF[id]; }).filter(function (l) { return l._on; });
    $("onmap").hidden = !on.length;
    $("onCount").textContent = on.length ? "(" + on.length + ")" : "";
    $("activeList").innerHTML = on.map(function (l, i) {
      return '<li id="act-' + l.id + '"><div class="r1"><span class="nm">' + esc(l.name) + '</span><span class="btns">' +
        '<button type="button" data-mv="up" data-id="' + l.id + '" aria-label="Move ' + esc(l.name) + ' up"' + (i === 0 ? " disabled" : "") + '><svg><use href="#i-up"/></svg></button>' +
        '<button type="button" data-mv="down" data-id="' + l.id + '" aria-label="Move ' + esc(l.name) + ' down"' + (i === on.length - 1 ? " disabled" : "") + '><svg><use href="#i-down"/></svg></button>' +
        '<button type="button" data-off="' + l.id + '" aria-label="Remove ' + esc(l.name) + '"><svg><use href="#i-x"/></svg></button></span></div>' +
        '<div class="r2"><input type="range" min="0" max="1" step="0.05" value="' + l._op + '" aria-label="Opacity for ' + esc(l.name) + '" data-op="' + l.id + '">' +
        '<span class="st" id="ast-' + l.id + '"></span></div></li>';
    }).join("");
    on.forEach(function (l) { renderStatus(l.id); });
  }
  function renderStatus(id) {
    var s = state.lstat[id];
    [$("st-" + id), $("ast-" + id)].forEach(function (el) {
      if (!el) return;
      el.className = "st" + (s && s.cls ? " " + s.cls : ""); el.textContent = s ? s.txt : ""; el.title = s ? s.txt : ""; el.hidden = !s;
    });
    var row = $("row-" + id); if (row) row.classList.toggle("dis", !!(state.probe[id] && state.probe[id].missing));
  }
  function setLayerOn(def, on) {
    def._on = on; persistLayers();
    if (def._on && def.time && (def.time.kind === "wms" || def.wmsLayer === "auto") && !state.probe[def.id]) probe(def);
    if (def._on && def.id === "hrrr_refd" && !U.hrrr) probeHRRR();
    if (def.gridded || def.timeline || def.wind) rebuildFramesKeepTime();
    if (def.id === "tc" && def._on) updateTcNow();
    if (def._on && def.id === "hist_spc") loadSPCHist();
    if (def._on && def.id === "hist_hur") loadHur();
    if (def.id === "hist_fire" || def.id === "ca_fire") loadFire();
    if (def._on && def.id === "hist_dat") loadDAT();
    if (def._on && def.id === "warn_eu") loadEU();
    if (def._on && def.id === "warn_mx") loadMX();
    if (def._on && def.id === "warn_jp") loadJMA();
    if (def._on && def.id === "gdacs") loadGDACS();
    if (def._on && def.id === "hist_gdacs") loadGDACSHist();
    if (def._on && def.id === "rv_radar") loadRainViewer();
    if (def._on && def.id === "lsr") loadLSR();
    if (def._on && def.id === "nfhl") loadNFHL();
    if (def.wind && def._on) { def._windClaim = true; windKey = ""; CAT.layers.forEach(function (l) { if (l.wind && l !== def && l._on) state.lstat[l.id] = { cls: "na", txt: "paused while " + def.name + " is on" }; }); }
    applyLayer(def); applyOrder(); renderPanel(); renderLegend(); renderTime();
  }
  document.addEventListener("change", function (e) {
    var m = /^chk-(.+)$/.exec(e.target.id || ""); if (!m || !DEF[m[1]]) return;
    setLayerOn(DEF[m[1]], e.target.checked);
  });
  $("activeList").addEventListener("input", function (e) {
    var id = e.target.getAttribute("data-op"); if (!id) return;
    var def = DEF[id]; def._op = +e.target.value; persistLayers();
    if (def.wind && windViz && state.windActive === def.id) windViz.opacity(def._op);
    if (def.vector) applyLayer(def);
    else if (def.gridded) { if (map.getLayer(id + "_img")) map.setPaintProperty(id + "_img", "raster-opacity", def._op); }
    else { var rs = state.rs[id]; if (rs) showOnly(def, rs.front); }
  });
  $("activeList").addEventListener("click", function (e) {
    var off = e.target.closest("button[data-off]");
    if (off) { setLayerOn(DEF[off.getAttribute("data-off")], false); return; }
    var b = e.target.closest("button[data-mv]"); if (!b) return;
    // Reorder among the layers that are on, across groups: the list is the drawing order, top first.
    var id = b.getAttribute("data-id"), on = order.filter(function (x) { return DEF[x]._on; }), i = on.indexOf(id);
    var j = b.getAttribute("data-mv") === "up" ? i - 1 : i + 1; if (j < 0 || j >= on.length) return;
    var a = order.indexOf(id), c = order.indexOf(on[j]); order[a] = on[j]; order[c] = id;
    persistLayers(); applyOrder(); renderActive(); renderLegend();
    var nb = document.querySelector('#act-' + id + ' button[data-mv="' + b.getAttribute("data-mv") + '"]'); if (nb && !nb.disabled) nb.focus();
  });
  $("onCollapse").addEventListener("click", function () {
    var c = $("onmap").classList.toggle("collapsed"); this.setAttribute("aria-expanded", String(!c)); savePref("onCollapsed", c);
  });
  // Collapsed by default on phones (the card would cover the map); otherwise remember the choice.
  if (readPref("onCollapsed", window.innerWidth <= 900)) { $("onmap").classList.add("collapsed"); $("onCollapse").setAttribute("aria-expanded", "false"); }

  // ---------- dropdown behaviour: one open at a time, Esc or outside click closes ----------
  var openPop = null;
  function closePop() {
    if (!openPop) return;
    $("pop-" + openPop).hidden = true;
    document.querySelectorAll('[data-pop="' + openPop + '"]').forEach(function (b) { b.setAttribute("aria-expanded", "false"); });
    openPop = null;
  }
  function togglePop(name, btn) {
    if (openPop === name) { closePop(); return; }
    closePop();
    var p = $("pop-" + name); if (!p) return;
    p.hidden = false; openPop = name; btn.setAttribute("aria-expanded", "true");
    if (window.innerWidth > 900) {
      var r = btn.getBoundingClientRect(), w = p.offsetWidth;
      var left = p.classList.contains("pop-right") ? r.right - w : r.left;
      p.style.left = Math.max(8, Math.min(left, window.innerWidth - w - 8)) + "px";
    } else p.style.left = "";
  }
  document.querySelectorAll("[data-pop]").forEach(function (b) {
    b.addEventListener("click", function (e) { e.stopPropagation(); togglePop(b.getAttribute("data-pop"), b); });
  });
  document.addEventListener("click", function (e) {
    if (openPop && !e.target.closest(".pop") && !e.target.closest("[data-pop]")) closePop();
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") { if ($("tour")) endTour(); else if (!$("sheet").hidden) closeSheet(); else closePop(); } });

  // ---------- full-screen sheets: room for features that need more than a dropdown ----------
  // ---------- Expert resources and the meteorology toolbox ----------
  function resList(items) {
    return "<ul class='reslist'>" + items.map(function (r) {
      return "<li><a href='" + esc(r[1]) + "' target='_blank' rel='noopener noreferrer'>" + esc(r[0]) + " ↗</a><span class='muted'>" + esc(r[2]) + "</span></li>"; }).join("") + "</ul>";
  }
  var TOOLBOX = [
    ["Everyday", [["WPC surface analysis and rainfall forecasts", "https://www.wpc.ncep.noaa.gov/", "Fronts, pressure, quantitative precipitation forecasts and excessive rain outlooks."],
      ["Aviation Weather Center", "https://aviationweather.gov/", "METARs, TAFs, icing, turbulence and convective SIGMETs."],
      ["Weathernerds", "https://www.weathernerds.org/", "Fast satellite, model and tropical viewers."],
      ["Windy", "https://www.windy.com/", "Interactive global model maps."],
      ["NOAA PSL map room", "https://psl.noaa.gov/map/", "Current global analyses and anomalies."],
      ["NOAA PSL plotting and analysis", "https://psl.noaa.gov/data/gridded/", "Reanalysis and climate data plotted on demand."],
      ["Climate Reanalyzer", "https://climatereanalyzer.org/", "Daily global temperature, SST and model maps."],
      ["NCEP standardized anomalies (WPC)", "https://www.wpc.ncep.noaa.gov/training/SDs/", "How unusual a forecast pattern is, in standard deviations."]]],
    ["Observations", [["Iowa Environmental Mesonet", "https://mesonet.agron.iastate.edu/", "Observations, archives and plots of almost everything, the source of this site's radar history."],
      ["Synoptic Data (MesoWest)", "https://mesowest.utah.edu/", "Tens of thousands of surface stations across North America."],
      ["New York State Mesonet", "https://nysmesonet.org/", "126 stations across New York, every 5 minutes."],
      ["Oklahoma Mesonet", "https://www.mesonet.org/", "The original statewide mesonet."],
      ["University of Wyoming soundings", "https://weather.uwyo.edu/upperair/sounding.shtml", "Upper-air soundings worldwide, current and archived."],
      ["University of Wyoming upper-air maps", "https://weather.uwyo.edu/upperair/uamap.shtml", "Constant pressure maps and archive."],
      ["SPC sounding archive", "https://www.spc.noaa.gov/exper/soundings/", "Analysed soundings with severe parameters."],
      ["SPC sounding climatology", "https://www.spc.noaa.gov/exper/soundingclimo/", "How a sounding value compares with the station's record."],
      ["SPC surface and upper-air maps", "https://www.spc.noaa.gov/obswx/maps/", "Hand-analysis style maps and archive."],
      ["SPC mesoanalysis archive", "https://www.spc.noaa.gov/exper/ma_archive/", "Past mesoanalysis fields for case studies."],
      ["NCAR MMM case image archive", "https://www2.mmm.ucar.edu/imagearchive/", "Past radar, satellite and analyses by date."]]],
    ["Radar and satellite", [["College of DuPage satellite and radar", "https://weather.cod.edu/satrad/", "High-resolution GOES and NEXRAD loops."],
      ["CIRA Slider", "https://slider.cira.colostate.edu/", "Full-resolution GOES and Himawari imagery with long animations."],
      ["SSEC RealEarth", "https://realearth.ssec.wisc.edu/", "Satellite, radar and derived products, worldwide."],
      ["CIMSS GOES imagery", "https://cimss.ssec.wisc.edu/goes/goesdata.html", "GOES products and real-time imagery from Wisconsin."],
      ["CIMSS MIMIC total precipitable water", "https://tropic.ssec.wisc.edu/real-time/mtpw2/", "Animated global moisture, good for spotting atmospheric rivers."],
      ["NCEI radar archive viewer", "https://www.ncei.noaa.gov/maps/radar/", "Single-site NEXRAD data for any past date."],
      ["University of Washington satellite loops", "https://www.atmos.washington.edu/~ovens/loops/", "Pacific and North America loops."]]],
    ["Models", [["Rapid Refresh and HRRR", "https://rapidrefresh.noaa.gov/", "NOAA's hourly-updating models."],
      ["NSSL Warn-on-Forecast (WoFS)", "https://cbwofs.nssl.noaa.gov/", "Experimental 0 to 6 hour storm-scale forecasts on active severe days."],
      ["SPC HREF ensemble viewer", "https://www.spc.noaa.gov/exper/href/", "High-resolution ensemble guidance."],
      ["SPC SREF plumes", "https://www.spc.noaa.gov/exper/sref/", "Short-range ensemble plumes for any station."],
      ["GEFS plume viewer", "https://www.emc.ncep.noaa.gov/users/meg/gefs_plumes/", "All GEFS members for a station."],
      ["Tropical Tidbits models", "https://www.tropicaltidbits.com/analysis/models/", "GFS, ECMWF, Canadian and more."],
      ["Pivotal Weather", "https://www.pivotalweather.com/", "Model maps for GFS, ECMWF, NAM, HRRR and more."],
      ["PolarWx model maps", "https://polarwx.com/models/", "Clean model maps and analyses."],
      ["CW3E atmospheric river forecasts", "https://cw3e.ucsd.edu/iwv-and-ivt-forecasts/", "Water vapour transport forecasts for West Coast flooding."],
      ["MOS forecasts (NOAA MDL)", "https://vlab.noaa.gov/web/mdl/gfs-mos", "Statistical point forecasts from the GFS and NAM."],
      ["NOAA NOMADS", "https://nomads.ncep.noaa.gov/", "Raw NCEP model output."]]],
    ["Tropical", [["National Hurricane Center", "https://www.nhc.noaa.gov/", "Advisories, outlooks and post-storm reports."],
      ["NOAA AOML hurricane model viewer", "https://storm.aoml.noaa.gov/viewer/", "HAFS and other hurricane models for every active storm."],
      ["Google Weather Lab cyclones", "https://deepmind.google.com/science/weatherlab", "Experimental AI cyclone ensembles."],
      ["CIRA tropical cyclone products", "https://rammb-data.cira.colostate.edu/tc_realtime/", "Satellite intensity estimates and wind analyses for every storm."],
      ["CIMSS tropical cyclones", "https://tropic.ssec.wisc.edu/", "Satellite-derived tropical products and shear."],
      ["Brian Tang's tropical cyclone guidance (UAlbany)", "https://www.atmos.albany.edu/facstaff/tang/tcguidance/", "Track and intensity guidance with environmental diagnostics."],
      ["Live hurricane reconnaissance", "https://tropicalatlantic.com/recon/", "Hurricane Hunter flight data as it comes in."],
      ["Radar loops of landfalling hurricanes (Brian McNoldy)", "https://bmcnoldy.earth.miami.edu/tropics/radar/", "Archive of landfall radar loops."],
      ["CPC MJO monitoring", "https://www.cpc.ncep.noaa.gov/products/precip/CWlink/MJO/mjo.shtml", "MJO phase and forecasts, a driver of tropical activity weeks ahead."],
      ["Kyle MacRitchie's MJO and tropical waves", "https://www.kylemacritchie.com/", "MJO and wave tracking."],
      ["CPC ocean monitoring briefing", "https://www.cpc.ncep.noaa.gov/products/GODAS/ocean_briefing.shtml", "Monthly ocean state and ENSO."],
      ["CPC Relative Oceanic Niño Index (RONI)", "https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso/roni/", "The index CPC now uses to track El Niño and La Niña."]]],
    ["Severe and lightning", [["Storm Prediction Center", "https://www.spc.noaa.gov/", "Outlooks, watches and mesoscale discussions."],
      ["SPC mesoanalysis", "https://www.spc.noaa.gov/exper/mesoanalysis/", "Hourly severe weather ingredients."],
      ["SPC severe weather climatology", "https://www.spc.noaa.gov/climo/online/rda/", "Local tornado, hail and wind frequencies by day of year."],
      ["LightningMaps.org", "https://www.lightningmaps.org/", "Live lightning worldwide from the Blitzortung network."],
      ["World Wide Lightning Location Network", "https://wwlln.org/", "Global lightning network from the University of Washington."]]],
    ["Reading", [["CIMSS satellite blog", "https://cimss.ssec.wisc.edu/satellite-blog/", "Case studies of notable weather from the satellite view."],
      ["Brian McNoldy's Tropical Atlantic Update", "https://bmcnoldy.blogspot.com/", "Clear, regular commentary on the Atlantic tropics."]]]];
  function toolboxHTML(tab, q) {
    q = (q || "").trim().toLowerCase();
    if (!q) return resList(TOOLBOX[tab][1]);
    var out = TOOLBOX.map(function (t) {
      var hit = t[1].filter(function (r) { return (r[0] + " " + r[2] + " " + t[0]).toLowerCase().indexOf(q) > -1; });
      return hit.length ? "<h3>" + esc(t[0]) + "</h3>" + resList(hit) : "";
    }).join("");
    return out || "<p class='muted'>No links match.</p>";
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-tbx]"); if (!b) return;
    document.querySelectorAll("[data-tbx]").forEach(function (x) { x.classList.toggle("on", x === b); });
    var q = $("tbxQ"); if (q) q.value = "";
    $("tbxBody").innerHTML = toolboxHTML(+b.getAttribute("data-tbx"), "");
  });
  document.addEventListener("input", function (e) {
    if (!e.target || e.target.id !== "tbxQ") return;
    var on = document.querySelector("[data-tbx].on"), q = e.target.value;
    document.querySelector(".tbxtabs").classList.toggle("dim", !!q.trim());
    $("tbxBody").innerHTML = toolboxHTML(on ? +on.getAttribute("data-tbx") : 0, q);
  });
  var SHEETS = {
    guide: function () {
      function sec(t, items) { return "<h3>" + t + "</h3><ul class='guide'>" + items.map(function (i) { return "<li>" + i + "</li>"; }).join("") + "</ul>"; }
      return '<h1 id="sheetTitle">How to use Atmorisk by UziWX</h1><p class="lede">One map, one timeline. Turn layers on from the menus, move through time at the bottom, and click anywhere for a point report.</p><p><button type="button" class="chip" data-tour-start>Take the 1-minute tour</button></p>' +
        '<div class="cards two"><div class="card"><h4>1. Pick layers or a view</h4><p>Tick layers in Radar &amp; satellite, Models, Hazards or History, or press <b>Views</b> in the search bar for a ready-made set (severe day, hurricane, winter storm, flood and more).</p></div>' +
        '<div class="card"><h4>2. Move in time</h4><p>Drag the timeline, press play, or use the arrow keys. The clock button jumps to any past date.</p></div>' +
        '<div class="card"><h4>3. Click the map</h4><p>A point report opens: forecast ranked against 30 years of climate, station records and extremes.</p></div>' +
        '<div class="card"><h4>4. Share the view</h4><p>The address bar always holds the current view. More &gt; Copy link to this view sends it to someone else.</p></div></div>' +
        sec("Right now", [
          "The <b>Right now</b> card (top left) sums up what is happening: tropical systems, US and Canada warnings, the SPC outlook, the last day's storm reports, big earthquakes, worldwide disaster alerts and large wildfires. Click a line to fly there with the right layers on. Fold it to a small pill with the arrow."]) +
        sec("Keyboard shortcuts", [
          "<b>Space</b> play or pause · <b>←</b> <b>→</b> step one frame (with Shift, six) · <b>N</b> back to now · <b>D</b> go to a past date",
          "<b>L</b> layers · <b>/</b> search a place · <b>?</b> this guide · <b>Esc</b> close any menu or panel"]) +
        sec("Search, saved places and views", [
          "Type a city, town or postcode in the search bar at the top (or press <b>/</b>). Coordinates such as <i>29.95, -90.07</i> work too. Picking a result flies there and opens its point report.",
          "Press ☆ next to a point report's name to save the place. Saved places appear when you click the empty search box; they are kept in this browser only.",
          "<b>Views</b> switches the map to a ready-made set of layers and zoom for a situation. It turns other layers off, so it is also a quick way to clear the map.",
          "<b>Regions</b> jumps to a part of the world (US regions, Canada, Europe, Japan, East Asia, Australia, the tropical basins) without changing your layers, like the region menus on model sites."]) +
        sec("Outside North America", [
          "<b>Europe warnings</b> colour each country by its highest MeteoAlarm level today; click a country for its warnings. <b>Japan warnings</b> show JMA advisories, warnings and emergency warnings by municipality, with names translated.",
          "<b>Global disasters</b> (GDACS) mark earthquakes, cyclones, floods, volcanoes, droughts and wildfires everywhere with an impact alert level; History has the same for any year since 2008.",
          "<b>Worldwide radar</b> (RainViewer, past 2 hours) and <b>Himawari</b> and <b>Meteosat</b> infrared satellite cover Asia-Pacific, Europe and Africa. Cyclone forecast tracks now cover every basin.",
          "Point reports work everywhere for the forecast, model comparison and 30-year climate; station records and NWS links are US only. Model map layers still cover North America only."]) +
        sec("Layers and the map panel", [
          "<b>On the map</b> (top right) lists every layer that is on, with an opacity slider, up and down arrows to change which sits on top, and ✕ to remove it. The legend for the top layer stays visible below it even when the card is folded; the others fold under <i>more legends</i>.",
          "Every menu has a <b>Find a layer</b> box. Type hail, fire, GFS or snow and it filters every menu at once; menus with other matches show as buttons. Descriptions show one line; click one to read it all. The hand icon marks layers you can click on the map.",
          "On a phone, the <b>Layers</b> button at the top opens every menu in one place.",
          "Each layer shows a short status under its name: <i>live</i>, the time shown, <i>no data at this time</i>, or a problem.",
          "The map button (top right) changes the base map and switches between flat and globe. °F / °C changes units everywhere."]) +
        sec("Timeline and archive", [
          "The bar at the bottom drives every timed layer together: radar, satellite, models and cyclone tracks. Ticks show hours and days; the marker shows now.",
          "<b>Now</b> returns to live. Turning on a model layer stretches the timeline out to 7 days.",
          "The small <b>1×</b> button sets loop speed (half to 4 times) and what the loop covers: the whole timeline, the past only, or the next 24 hours. Upcoming model frames load ahead so loops stay smooth.",
          "The <b>▾</b> button at the right end shrinks the timeline to a small pill (play, time and Now) so it covers less of the map; <b>▴</b> brings it back. The setting is remembered.",
          "The <b>clock button</b> opens the archive: choose a date and time back to 1995 (or a famous event) and the timeline becomes 12 hours either side. The bar turns gold while you are in the past. Live-only layers such as alerts hide there."]) +
        sec("Point report", [
          "Click anywhere without a shape under the cursor. You get the 7-day forecast, each day ranked against 1991 to 2020 (red unusually warm, blue unusually cold).",
          "<b>Station records</b> (US): the nearest long-record station's record high and low for the date, record rain and snow, normals, and links to xmACIS and NOWData. In archive mode it also shows what was observed that day.",
          "<b>30-year extremes</b>: annual maximum gusts and 1-day rainfall with 10, 50 and 100-year levels.",
          "Close it with ✕ at its top right. On a phone the timeline hides while it is open."]) +
        sec("Models", [
          "GFS and ECMWF fields (pressure, 500 hPa height, 2 m and 850 mb temperature, gusts, rain, precipitable water, CAPE) processed here from NOAA and ECMWF open data. Hover for values.",
          "<b>Wind animation</b> shows the 10 m wind as moving streaks; brighter means stronger, and hover gives direction and speed. It follows the timeline. One model animates at a time.",
          "The point report's <b>GFS vs ECMWF</b> chart compares both models hour by hour for temperature, rain and gusts. Where the lines split, the forecast is less certain.",
          "<b>Compare and trend</b> shows the difference between the two models, or between runs. <b>Rain vs return period</b> shows how rare forecast rain is against NOAA Atlas 14."]) +
        sec("Hazards and tropics", [
          "Click warnings, outlooks, quakes and storms for a plain-language explanation and a link to the issuing agency.",
          "<b>Storm reports (live and by day)</b>: tornado, hail and wind reports from NWS offices as they come in. It shows the last 24 hours, follows the timeline into the past (the 12z-to-12z day of the selected time), or any day you pick back to 2005.",
          "<b>Active storms</b> (bottom of the Hazards menu) lists NHC advisories and every system in the model runs worldwide, with buttons to fly to each one.",
          "Cyclone forecast tracks grow as you move the timeline; NHC active storms link to the cone, advisory and discussion."]) +
        sec("History", [
          "<b>Storm reports (SPC)</b>: tornado tracks, hail and wind for any year and month since 1950.",
          "<b>Surveyed tornado paths (NWS)</b>: paths surveyed on the ground, with damage swaths shaded by EF rating. Set the period to follow the timeline, or pick a year and month; <i>Show SPC reports for the same period</i> overlays both for comparison.",
          "Try this: click a tornado track, press <i>Surveyed paths that day</i>, then <i>Radar at this time</i> to see the storm, the reported track and the surveyed damage together.",
          "<b>Hurricane tracks</b> since 1851, filtered by years, strength, basin, landfall and El Niño/La Niña phase. <b>Wildfire perimeters</b> by year. <b>Precipitation normals</b> from NASA IMERG, by month or annual."]) +
        sec("Losses", [
          "Weather and climate disasters and what they cost in the <b>United States</b> (every NOAA billion-dollar disaster since 1980), <b>Canada</b>, <b>Europe</b> and <b>Japan</b>. Filter by years, peril or name, click a bar to list a year, and open an event for every figure on it.",
          "Each figure shows its <b>publisher</b> (a government agency or the insurance industry's statistical body), what it covers (for example Florida only, or NFIP flood policies only) and when it was published. Economic and insured losses are different measures and are never added together.",
          "Losses also appear where they belong: on hurricane track popups in History, in the point report (billion-dollar hurricanes that passed within 150 km, NWS damage and flood claims for the county), on the Climate tab by El Niño and La Niña phase, and in the lab's exposure report against your portfolio."]) +
        sec("Climate tab", [
          "El Niño and La Niña status and probabilities, how the forecast has changed, analog years with their hurricane seasons, and US landfall return periods by phase. Click a year in the chart to map that season's hurricanes."]) +
        sec("Exposure overlay (invite-only lab)", [
          "The lab (Exposure > Open the lab) adds the exposure overlay. Sign in with the email address you were invited with; you get a one-time code by email.",
          "Drop a Parquet, CSV, Excel (.xlsx) or zipped point shapefile on the map, or make a synthetic global sample of 25,000 to 10 million locations. Common OED-style columns (LocNumber, LocName, Latitude, Longitude, ConstructionCode, OccupancyCode, NumberOfStoreys, YearBuilt, BuildingTIV, ContentsTIV, BITIV, CountryCode) are matched by themselves; otherwise pick them once and the choice is remembered for files with the same columns. The file is read in your browser and never uploaded.",
          "For large portfolios use Parquet: it is read in pieces, so 10 million locations load in about 15 seconds and names and addresses are fetched from the file only when you open a location. scripts/exposure/to_parquet.py converts CSV or Excel; Actions > sample-portfolio makes a synthetic Parquet file to test with.",
          "Zoomed out, locations roll up into hexagons coloured by TIV; zoom in for each location, sized by TIV and coloured by TIV, construction, occupancy or year built. Hover for the building, contents and BI split.",
          "<b>Under hazards now</b> lists the TIV under each live US and Canada alert, SPC outlook category, storm reports and current fire perimeters. Click a row to fly there.",
          "<b>Exposure report</b> (button in the Exposure panel): the portfolio by construction, occupancy, country, year built and stories; TIV under every current warning, outlook, alert, earthquake, disaster alert, forecast cyclone track, storm report and fire; and historical hits from the history layers that are loaded (hurricane tracks by storm, storm reports by type and by day, fire perimeters, surveyed tornado paths, GDACS events). Click a row for the largest locations. Download a summary CSV, every location hit (current or historical) as CSV, the report as an HTML file, or print it to PDF.",
          "The synthetic sample is placed on land around 117 cities, mostly inside built-up areas (Natural Earth outlines, about 1 km cells), so no location falls in the sea, a bay or a lake.",
          "Click any warning, outlook area, fire perimeter, damage swath, storm report, earthquake or track on the map: its popup shows how many of your locations and how much TIV are inside it (or within the distance you set for point events).",
          "Public test data: Actions > nsi-exposure builds an OED-style file for any state or county from the US Army Corps of Engineers National Structure Inventory. Its values are modelled estimates with no BI."]) +
        sec("Scenarios in the lab: how to use", [
          "A scenario is a \u201cwhat if\u201d test: take the area an event hit, or an area you draw, count your locations and TIV inside it, then slide it somewhere else and count again. For example: what if Ian had come ashore at Tampa instead of Fort Myers?",
          "<b>1. Pick a footprint.</b> In the Exposure panel, under Scenarios: choose a past event from the list: hurricanes (Andrew 1992 to Milton 2024, real HURDAT2 tracks), Sandy's observed storm surge (New Jersey and New York), tornadoes (Joplin 2011 to Greenfield 2024, the NWS surveyed path counted within half its surveyed width) or wildfires (Camp 2018 to Palisades and Eaton 2025, the NIFC final perimeter); or click any event on the map (a warning, a fire perimeter, a tornado path, a hurricane track in History) and choose <b>Use as a scenario</b> in its popup; or press <b>Draw a shape</b>, click the map at each corner of an area (at least three), then double-click or press Finish.",
          "<b>2. Read the first box.</b> <i>Real footprint</i> (or <i>Where you drew it</i>) is the locations and TIV inside the footprint as it is. Tracks and points count within the distance shown; change it in the card.",
          "<b>3. Move it.</b> Drag the north and south, and east and west, sliders up to 500 km. The second box recounts at the new place and the line under it gives the change, such as +$2.1B (+40%). The dashed outline is the original, the red one the moved footprint.",
          "<b>4. Keep the ones that matter.</b> <b>Add to the report</b> saves that position as a row in the exposure report and its summary CSV; <b>Locations (CSV)</b> downloads every location inside it. Saved scenarios are listed in the panel; click one to open it again. <b>Reset</b> puts the footprint back.",
          "<b>Rough loss.</b> The card multiplies the TIV inside by a damage ratio (set by footprint: 3% for a hurricane track, 25% for a tornado path, 40% for a wildfire, 15% for surge; change it) and adjusts by construction. It is a quick sizing, not a catastrophe model, and the report keeps it next to each scenario.",
          "<b>5. Build a library.</b> <b>Save to my library</b> keeps the footprint, at its current position, in this browser. Load another portfolio later and press <b>Run all and add to the report</b> to count every saved scenario against it in one go. <b>Download library</b> saves the list as a file you can load in another browser.",
          "The counts are exposure inside the footprint, not a loss estimate. Moving keeps the footprint's size and shape but not the conditions that made it (a hurricane moved inland would weaken, a surge area moved off the coast would not flood)."]) +
        sec("Start here", [
          "<b>Event now</b> turns on radar, warnings, the SPC outlook, active storms and their model tracks, hail swaths and storm reports, and flies to the action. <b>Check a location</b>: search or click any place for the point report. <b>Review a portfolio</b> opens the exposure overlay in the lab. All three are in Views (end of the search bar) and in the ⋯ menu under Start here; the card itself opens on the first visit."]) +
        sec("Hail, snow and ice", [
          "<b>Hail swaths (MRMS MESH)</b>, in Hazards: the largest hail the radar network estimates over 24 hours. Follow the timeline (live: the last 24 hours; in the past: that day, 12z to 12z) or pick a day. Red is 2 inches and up. It is an estimate of hail aloft: pair it with storm reports.",
          "<b>Snowfall and freezing rain</b>, in Models: GFS and ECMWF totals from the start of the run. Snow uses a 10:1 ratio; freezing rain is liquid, an upper bound on ice on wires and trees. Storm reports now include snow and ice reports from NWS spotters and CoCoRaHS and cooperative observers."]) +
        sec("Loss history and storm analogs", [
          "The point report's loss section now has the county's FEMA disaster declarations, NFIP policies in force and take-up, a rough NFIP loss per policy, and its worst years (NWS damage, NFIP paid and declarations side by side).",
          "Click a model track of a live storm: <b>This track against history</b> lists the closest past billion-dollar storms and what they cost. In the lab, <b>Run as a scenario</b> puts that storm's track over your portfolio."]) +
        sec("Comparing two portfolios (lab)", [
          "Under <b>Compare with portfolio B</b> in the Exposure panel, load a second file (last year's book against this year's, say), or press <b>Make a synthetic pair</b>: A becomes the synthetic sample and B is the same book a year on, with locations lost, values changed and new business written, following the story you pick (a renewal year, a growth push into Florida and the Gulf, an expansion in Japan, or pulling back).",
          "The panel shows the totals and what moved: locations kept (with how their values changed), lost and new. A synthetic pair is matched by LocNumber; two files are matched by position, within about 10 m. <b>Map A</b>, <b>Map B</b> and <b>Change</b> switch the map: Change shades each hexagon by TIV in B minus TIV in A, orange where it grew and blue where it shrank.",
          "<b>Open the comparison report</b> sets A against B for totals, the largest new, lost and changed locations, country, occupancy, construction, year built, today's hazards, the history layers, your scenarios and past billion-dollar hurricanes. Everything is also in the comparison CSV. Both files stay in this browser."]) +
        sec("Forecast chances and climate ranks (lab)", [
          "<b>Forecast, next 7 days</b> in the Exposure panel now adds two things to the GFS and ECMWF peak gust and wettest 24 hours at each location.",
          "<b>Against climate</b>: each value ranked among ERA5 days in the same calendar month, 1995 to 2024 (Copernicus). A peak gust at the 99th percentile is windier than 99 days in 100 there in that month, a better guide to damage than a fixed threshold, since 50 mph means more in Atlanta than in Wyoming.",
          "<b>GEFS ensemble chances</b>: the share of the 31 GEFS members that bring a 40, 58 or 74 mph gust, or 2, 4 or 8 inches of rain in 24 hours, within 7 days. Locations are grouped as likely (half the members or more) or possible (10 to 50%). Both can colour the map, and both are in the forecast CSV."]) +
        sec("Feed health and limits", [
          "If a layer you have on cannot load, an amber pill appears at the top right (for example <i>1 layer not loading</i>). Feed health, with every data source and whether it answered, is always in the ⋯ menu. In the lab, <b>Data self-check</b> in the Exposure panel also asks the site's own data (loss record, flood claims, hurricane tracks, model runs, ensemble chances, climate percentiles, ENSO) and the flood and tornado relays whether they answer and how fresh they are.",
          "Some sources are free and rate-limited, so a busy day can slow the 30-year extremes. Nothing here is an official forecast: follow your national weather service for decisions."]);
    },
    about: function () {
      return '<h1 id="sheetTitle">About Atmorisk by UziWX</h1><p class="lede">A passion project that brings a meteorologist\'s knowledge and experience together with AI to build a one-of-a-kind site: weather and climate data set against exposure data, with tools that run from historical insight, to live tracking and warnings, to forecast trends.</p>' +
        '<div class="cards"><div class="card"><h4>Climate context</h4><p>Click any point: the forecast is ranked against 1991 to 2020 ERA5 climatology, with return levels for gusts and rainfall.</p></div>' +
        '<div class="card"><h4>Hazard and time</h4><p>One timeline drives radar, satellite and model layers, from 3 hours ago to 7 days ahead.</p></div>' +
        '<div class="card"><h4>Built in the open</h4><p>Public data only, every source credited, and a live health check on every feed.</p></div></div>' +
        '<h3>Not an official forecast</h3><p class="muted">For decisions that matter, follow your national weather service. This is a personal, non-commercial project.</p>';
    },
    history: function () {
      return '<h1 id="sheetTitle">History explorer</h1><p class="lede">Coming in v0.4. Pick a place or draw an area and a date range, and see what has hit it.</p>' +
        '<div class="cards"><div class="card"><h4>Severe convective</h4><p>Every SPC tornado track, hail and wind report since 1950, filterable by magnitude.</p></div>' +
        '<div class="card"><h4>Tropical</h4><p>Hurricane tracks from IBTrACS/HURDAT2: every storm within a chosen distance since 1950.</p></div>' +
        '<div class="card"><h4>Wildfire</h4><p>Interagency fire perimeters.</p></div><div class="card"><h4>Radar archive</h4><p>Any 5-minute NEXRAD mosaic, years back, on the same timeline.</p></div></div>';
    },
    exposure: function () {
      return '<h1 id="sheetTitle">Exposure overlay <span class="tag">invite-only lab</span></h1><p class="lede">Drop in a location file and see live, forecast and historical hazards against it. Your file never leaves your browser. The overlay is in the Atmorisk lab, open by invitation while it is tested: <a href="/lab/">open the lab</a>.</p>' +
        '<div class="cards"><div class="card"><h4>Any format</h4><p>CSV, Excel or shapefile; common column names recognised (OED-style); TIV split into building, contents and BI on hover.</p></div>' +
        '<div class="card"><h4>Any size</h4><p>Up to about 1 million locations directly, 10 million and more via Parquet, rolled into hexagons when zoomed out.</p></div>' +
        '<div class="card"><h4>Live and forecast</h4><p>TIV inside warnings, outlooks and the NHC cone; 7-day GFS and ECMWF peak gust and wettest 24 h at every location, with Atlas 14 return periods.</p></div>' +
        '<div class="card"><h4>History</h4><p>Every tornado, hail report and hurricane passage near each location.</p></div>' +
        '<div class="card"><h4>Data quality</h4><p>Locations in the sea, in the wrong country, with swapped or rounded coordinates, stacked on one point, or with odd values, flagged as the file loads.</p></div>' +
        '<div class="card"><h4>FEMA flood zones</h4><p>Each US location placed in its FEMA flood zone (V, AE, A, shaded and unshaded X and more), with locations and TIV per zone in the report and a CSV.</p></div>' +
        '<div class="card"><h4>Scenarios and hotspots</h4><p>Move any past event or a drawn shape over the portfolio, and find the largest TIV inside any 1, 5 or 25 km circle.</p></div></div>';
    },
    climate: function () {
      return '<h1 id="sheetTitle">Climate: El Niño and La Niña</h1><div id="climateBody"><p class="muted">Loading CPC data…</p></div>';
    },
    resources: function () {
      var g = [
        ["Official forecasts and warnings", [["NOAA National Weather Service", "https://www.weather.gov/", "Local forecasts, warnings and forecast discussions for every US office."],
          ["Storm Prediction Center (SPC)", "https://www.spc.noaa.gov/", "Convective outlooks, mesoscale discussions, watches and storm reports."],
          ["Weather Prediction Center (WPC)", "https://www.wpc.ncep.noaa.gov/", "Surface analyses, excessive rainfall outlooks, winter weather and day 3 to 7 forecasts."],
          ["National Hurricane Center (NHC)", "https://www.nhc.noaa.gov/", "Advisories, outlooks, cones and post-storm reports."],
          ["Climate Prediction Center (CPC)", "https://www.cpc.ncep.noaa.gov/", "ENSO discussions, RONI, 6 to 10 day, monthly and seasonal outlooks."],
          ["Environment and Climate Change Canada", "https://weather.gc.ca/", "Canadian forecasts and alerts."]]],
        ["Hurricane season", [["NOAA AOML hurricane model viewer", "https://storm.aoml.noaa.gov/viewer/", "HAFS and other hurricane model runs, tracks and intensity, for every active storm."],
          ["Google Weather Lab cyclones", "https://deepmind.google.com/science/weatherlab", "Experimental AI tropical cyclone track and intensity ensembles."],
          ["Tropical Tidbits", "https://www.tropicaltidbits.com/", "Model maps, ensembles and tropical analysis."],
          ["PolarWx tropical (Tomer Burg)", "https://polarwx.com/tropical/", "Tropical cyclone tracks, intensity guidance and model analysis."],
          ["ECMWF charts", "https://charts.ecmwf.int/", "Official ECMWF charts, including tropical cyclone strike probabilities."]]],
        ["Severe convective storms", [["SPC mesoanalysis", "https://www.spc.noaa.gov/exper/mesoanalysis/", "Hourly instability, shear and composite parameters on severe days."],
          ["SPC HREF ensemble viewer", "https://www.spc.noaa.gov/exper/href/", "High-resolution ensemble guidance for severe storms and heavy rain over the next 2 days."],
          ["SPC severe weather climatology", "https://www.spc.noaa.gov/climo/online/rda/", "How often tornadoes, hail and damaging wind occur near each forecast office, by day of year."]]],
        ["Climate, history and claims context", [["xmACIS station climate (NOAA RCCs)", "https://xmacis.rcc-acis.org/", "Station records, normals and daily data for any US site."],
          ["NCEI Storm Events database", "https://www.ncdc.noaa.gov/stormevents/", "Every NWS storm report with damage estimates, back to 1950."],
          ["NCEI radar archive viewer", "https://www.ncei.noaa.gov/maps/radar/", "Single-site NEXRAD data for any past date, useful for verifying a date of loss."],
          ["IMERG precipitation climatology (NASA GPM)", "https://gpm.nasa.gov/data/imerg/precipitation-climatology", "Satellite-based monthly and annual precipitation normals."],
          ["ENSO Tracker", "https://www.ensotracker.com/", "Weekly Niño-region readings and RONI, with year comparisons."]]]];
      return '<h1 id="sheetTitle">Expert resources</h1><p class="lede">Pages worth having open next to Atmorisk when a storm, a claim or a season is on the table. Some of them are data sources here too.</p>' +
        "<button type='button' class='toolcard' data-sheet='toolbox'><b>Meteorology toolbox</b><span>More than 50 forecasting and research links by topic, with a search box: observations, radar and satellite, models, tropical, severe weather, climate.</span></button>" +
        g.map(function (sec) { return "<h3>" + esc(sec[0]) + "</h3>" + resList(sec[1]); }).join("");
    },
    toolbox: function () {
      var tabs = TOOLBOX.map(function (t, i) { return "<button type='button' data-tbx='" + i + "'" + (i === 0 ? " class='on'" : "") + ">" + esc(t[0]) + "</button>"; }).join("");
      return '<h1 id="sheetTitle">Meteorology toolbox</h1><p class="lede">Forecasting and research pages by topic, for when you want to go deeper than the map.</p>' +
        "<div class='tbxbar'><input type='search' id='tbxQ' class='insel' placeholder='Search all links (for example: sounding, MJO, lightning)' aria-label='Search the toolbox'>" +
        "<div class='seg tbxtabs' role='tablist'>" + tabs + "</div></div><div id='tbxBody'>" + toolboxHTML(0, "") + "</div>" +
        "<p class='muted small'>Outside sites, not part of Atmorisk. <a href='#' data-sheet='resources'>Back to expert resources</a></p>";
    },
    credits: function () {
      var rows = window.WX_SOURCES.sources.filter(function (s) { return s.phase === 1; }).map(function (s) {
        return "<li><b>" + esc(s.name) + "</b>: " + esc(s.attribution) + ' <span class="muted">(' + esc(s.license) + ")</span></li>";
      }).join("");
      return '<h1 id="sheetTitle">Data sources and credits</h1><p class="lede">Every layer comes from public data. Thank you to the agencies and projects that publish it.</p><ul>' + rows + "</ul>";
    }
  };
  SHEETS.lab = function () {
    return "<h1 id='sheetTitle'>Portfolio tools</h1><p class='lede'>The exposure overlay lives in the invite-only lab: put a location file on the map and see it against live hazards, forecasts, flood zones, history and past losses, with scenarios, comparisons and a one-page report. Files stay in your browser and are never uploaded.</p>" +
      "<p><a class='presetbtn' href='/lab/'>Go to the lab</a></p><p class='muted small'>Access is by invitation. Testing uses synthetic portfolios only.</p>";
  };
  // ---------- Climate tab: ENSO status, forecasts and how they changed, history, analogs, hurricanes ----------
  var ENSO_COL = { nino: "#ff6b5b", nina: "#4fb3e8", neutral: "#8f86a6" };
  var SEAS = ["DJF", "JFM", "FMA", "MAM", "AMJ", "MJJ", "JJA", "JAS", "ASO", "SON", "OND", "NDJ"];
  function jget(path, noCache) { return fetch(HB + path, noCache ? { cache: "no-cache" } : undefined).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }); }
  function sgn(v, d) { return v == null ? "–" : (v > 0 ? "+" : "") + v.toFixed(d == null ? 1 : d); }
  function phaseTxt(v) { var p = v >= 0.5 ? "nino" : v <= -0.5 ? "nina" : "neutral", a = Math.abs(v); return (p === "neutral" ? "" : (a >= 2 ? "very strong " : a >= 1.5 ? "strong " : a >= 1 ? "moderate " : "weak ")) + PHASE[p]; }
  // Analog years: same calendar month value within reach and a similar 3-month change, closest first.
  function analogs(monthly, n) {
    if (!monthly || !monthly.length) return [];
    var by = {}; monthly.forEach(function (r) { (by[r[0]] = by[r[0]] || {})[r[1]] = r[2]; });
    var last = monthly[monthly.length - 1], y = last[0], m = last[1], v = last[2], pm = m > 3 ? by[y][m - 3] : (by[y - 1] || {})[m + 9];
    var out = [];
    Object.keys(by).forEach(function (yy) {
      yy = +yy; if (yy === y) return;
      var a = by[yy][m], b = m > 3 ? by[yy][m - 3] : (by[yy - 1] || {})[m + 9];
      if (a == null || b == null || pm == null) return;
      out.push({ year: yy, d: Math.abs(a - v) + 0.6 * Math.abs((a - b) - (v - pm)), v: a });
    });
    return out.sort(function (p, q) { return p.d - q.d; }).slice(0, n || 5);
  }
  function renderClimate() {
    var box = $("climateBody"); if (!box) return;
    Promise.all([jget("enso/latest.json", true), jget("hist/hurdat/landfalls.json").catch(function () { return null; })]).then(function (r) {
      var e = r[0], lf = r[1], html = "", C = window.WXCharts;
      setHealth("enso", "ok", e.probs && e.probs.issued ? "issue " + e.probs.issued : "ok");
      // status cards
      var roniYears = Object.keys(e.roni || {}).map(Number).sort(), lastY = roniYears[roniYears.length - 1], lastS = null, lastV = null;
      SEAS.forEach(function (s2) { if (e.roni[lastY] && e.roni[lastY][s2] != null) { lastS = s2; lastV = e.roni[lastY][s2]; } });
      var mo = (e.monthly || [])[e.monthly.length - 1], wk = (e.weekly || [])[e.weekly.length - 1];
      html += "<p class='lede'><b>" + esc(e.status || "ENSO status") + ".</b> " + esc(e.synopsis || "") + "</p>";
      html += "<div class='cards'>" +
        "<div class='card'><h4>RONI, " + esc(lastS) + " " + esc(lastY) + "</h4><p class='big'>" + sgn(lastV) + " °C</p><p class='muted'>" + esc(phaseTxt(lastV || 0)) + ". The official index: Niño 3.4 relative to the whole tropics.</p></div>" +
        (mo ? "<div class='card'><h4>Relative Niño 3.4, " + esc(MONTHS[mo[1]]) + " " + esc(mo[0]) + "</h4><p class='big'>" + sgn(mo[2]) + " °C</p><p class='muted'>Monthly value behind the RONI.</p></div>" : "") +
        (wk ? "<div class='card'><h4>Niño 3.4, week of " + esc(new Date(wk[0]).toLocaleDateString(undefined, { month: "short", day: "numeric" })) + "</h4><p class='big'>" + sgn(wk[1]) + " °C</p><p class='muted'>Weekly OISST, conventional anomaly (not relative).</p></div>" : "") + "</div>";
      // probabilities
      if (e.probs && e.probs.rows && e.probs.rows.length) {
        html += "<h3>Official probabilities <span class='muted'>(CPC, issued " + esc(e.probs.issued || "") + ")</span></h3>" +
          C.stacked(e.probs.rows.map(function (x) { return { label: x.season, parts: [{ v: x.nina, color: ENSO_COL.nina, name: "La Niña" }, { v: x.neutral, color: ENSO_COL.neutral, name: "Neutral" }, { v: x.nino, color: ENSO_COL.nino, name: "El Niño" }] }; }), { label: "ENSO probabilities by season" }) +
          "<p class='keyrow'><i style='background:" + ENSO_COL.nina + "'></i>La Niña <i style='background:" + ENSO_COL.neutral + "'></i>Neutral <i style='background:" + ENSO_COL.nino + "'></i>El Niño</p>";
      }
      html += "<div id='enChange'></div>";
      if (e.strengths && e.strengths.rows && e.strengths.rows.length && e.strengths.rows[0].p.length === 9) {
        // CPC's nine RONI bins, coldest to warmest (cpc.ncep.noaa.gov/products/analysis_monitoring/enso/roni/strengths/)
        var SB = [["Very strong", "≤ −2.0", "nina"], ["Strong", "−2.0 to −1.5", "nina"], ["Moderate", "−1.5 to −1.0", "nina"], ["Weak", "−1.0 to −0.5", "nina"], ["Neutral", "−0.5 to +0.5", "neu"],
          ["Weak", "+0.5 to +1.0", "nino"], ["Moderate", "+1.0 to +1.5", "nino"], ["Strong", "+1.5 to +2.0", "nino"], ["Very strong", "≥ +2.0", "nino"]];
        html += "<h3>Strength probabilities <span class='muted'>(CPC)</span></h3><p class='muted small'>Chance that the 3-month Relative Oceanic Niño Index (RONI) lands in each range, in °C. The darkest cell in each row is the most likely.</p>" +
          "<div class='tablewrap'><table class='tbl strtbl'><thead><tr><th rowspan='2'>Season</th><th colspan='4' class='g nina'>La Niña</th><th class='g neu'>Neutral</th><th colspan='4' class='g nino'>El Niño</th><th rowspan='2'>El Niño<br>overall</th></tr><tr>" +
          SB.map(function (b) { return "<th class='" + b[2] + "'>" + b[0] + "<br><span class='muted'>" + b[1] + "</span></th>"; }).join("") + "</tr></thead><tbody>" +
          e.strengths.rows.map(function (x) {
            var mx = Math.max.apply(null, x.p), nino = x.p.slice(5).reduce(function (a, v) { return a + v; }, 0);
            return "<tr><td><b>" + esc(x.season) + "</b></td>" + x.p.map(function (v, i) { var a = v / 100; return "<td class='" + (v === mx ? "top " : "") + SB[i][2] + "' style='--a:" + (0.08 + a * 0.75).toFixed(2) + "'>" + (v ? esc(v) + "%" : "<span class='muted'>0</span>") + "</td>"; }).join("") +
              "<td><b>" + nino + "%</b></td></tr>";
          }).join("") + "</tbody></table></div>";
      }
      // RONI history
      var seasonSel = state.roniSeason || "ASO", vals = [];
      roniYears.forEach(function (y) { var v = e.roni[y][seasonSel]; vals.push({ x: String(y), v: v == null ? null : v, key: y, color: v == null ? "#444" : v >= 0.5 ? ENSO_COL.nino : v <= -0.5 ? ENSO_COL.nina : ENSO_COL.neutral, title: y + " " + seasonSel + ": " + sgn(v, 2) + " °C, " + (v == null ? "" : phaseTxt(v)) }); });
      html += "<h3>RONI since 1950 <select id='roniSeason' class='insel'>" + SEAS.map(function (s2) { return "<option" + (s2 === seasonSel ? " selected" : "") + ">" + s2 + "</option>"; }).join("") + "</select></h3>" +
        C.columns(vals, { clickable: true, ticks: ["1950", "1970", "1990", "2010", String(lastY)], label: "RONI by year" }) +
        "<p class='muted'>Click a year to map that season's hurricanes. Dashed lines: ±0.5 °C thresholds. Aug to Oct is the hurricane-season value used for the phase of each track.</p>";
      // analogs
      var an = analogs(e.monthly, 5);
      if (an.length) {
        var by = {}; e.monthly.forEach(function (x) { (by[x[0]] = by[x[0]] || {})[x[1]] = x[2]; });
        var ser = an.map(function (a, i) { return { name: String(a.year), color: ["#c4a3ff", "#8fd3ff", "#3ccf8e", "#ffd34d", "#ff9f80"][i], width: 1.3, points: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (m2) { return [m2, (by[a.year] || {})[m2]]; }) }; });
        ser.push({ name: String(mo[0]), color: "#ffffff", width: 3, points: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (m2) { return [m2, (by[mo[0]] || {})[m2]]; }) });
        html += "<h3>Closest past years <span class='muted'>(monthly relative Niño 3.4)</span></h3>" +
          C.lines(ser, { xMin: 1, xMax: 12, xTicks: [[1, "Jan"], [4, "Apr"], [7, "Jul"], [10, "Oct"], [12, "Dec"]], yTicks: [-2, -1, 0, 1, 2, 3], bands: [-0.5, 0.5], yFmt: function (g) { return (g > 0 ? "+" : "") + g; }, legendRight: true, label: "Analog years" }) +
          "<p>Most like " + esc(mo[0]) + " so far: <b>" + an.map(function (a) { return a.year; }).join(", ") + "</b> (same value in " + esc(MONTHS[mo[1]]) + " and a similar 3-month trend). " +
          "<button type='button' class='chip' id='enAnalogTracks'>Map the following seasons' hurricanes</button></p>";
        state.enAnalogs = an.map(function (a) { return a.year + 1; });
      }
      // hurricanes and ENSO
      if (lf && lf.regions) {
        var regs = Object.keys(lf.regions), phs = ["nino", "neutral", "nina", "all"];
        html += "<h3>US hurricane landfalls by ENSO phase <span class='muted'>(" + esc(lf.first) + " to " + esc(lf.last) + ")</span></h3>" +
          "<p class='muted'>Return period in years: on average, one season in N brings at least one hurricane landfall (major in brackets) to that stretch of coast. Phase from Aug to Oct RONI.</p>" +
          "<div class='tablewrap'><table class='tbl'><tr><th>Coast</th>" + phs.map(function (p2) { return "<th>" + (p2 === "all" ? "All seasons" : PHASE[p2]) + "</th>"; }).join("") + "</tr>" +
          regs.map(function (rg) { return "<tr><td>" + esc(rg) + "</td>" + phs.map(function (p2) { var c = lf.regions[rg][p2]; return "<td>" + (c.rp_hurricane ? "1 in " + c.rp_hurricane : "none") + " <span class='muted'>(" + (c.rp_major ? c.rp_major : "–") + ")</span></td>"; }).join("") + "</tr>"; }).join("") +
          "<tr class='muted'><td>Seasons</td>" + phs.map(function (p2) { return "<td>" + lf.regions[regs[0]][p2].years + "</td>"; }).join("") + "</tr></table></div>" +
          "<p class='btnrow'><button type='button' class='chip' data-hur='nino'>Map El Niño seasons</button><button type='button' class='chip' data-hur='neutral'>Map neutral seasons</button><button type='button' class='chip' data-hur='nina'>Map La Niña seasons</button></p>";
      }
      if (window.WXLoss) html += "<div id='climLoss'>" + WXLoss.ensoHTML(e) + "</div>";
      html += "<h3>What it means for the coming season</h3><p>Strong El Niño winters usually bring a wetter, stormier southern US and California and a milder, drier northern tier and Canada. CPC's seasonal outlooks already include this signal.</p>" +
        "<p class='btnrow'><button type='button' class='chip' data-layer='cpc_sea_t'>Show seasonal temperature outlook</button><button type='button' class='chip' data-layer='cpc_sea_p'>Show seasonal precipitation outlook</button></p>" +
        "<h3>Sources</h3><p class='plinks'>" + [["https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso_advisory/ensodisc.shtml", "CPC ENSO diagnostic discussion"], ["https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso/roni/", "CPC RONI table"],
          ["https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso/roni/probabilities", "CPC probabilities and archive"], ["https://www.ensotracker.com/", "ENSO Tracker"], ["https://climatereanalyzer.org/clim/sst_daily/", "Climate Reanalyzer daily SST"]]
          .map(function (l) { return link(l[0], l[1]); }).join("") + "</p><p class='muted'>Updated " + esc(new Date(e.generated).toLocaleString()) + ".</p>";
      box.innerHTML = html;
      if (window.WXLoss && !WXLoss.ensoHTML(e)) WXLoss.load().then(function () { var c = $("climLoss"); if (c) c.innerHTML = WXLoss.ensoHTML(e); });
      // how the forecast changed (archived issues)
      var iss = (e.issues || []).slice(-12);
      if (iss.length < 2) {
        var first = iss[0] ? new Date(+iss[0].slice(0, 4), +iss[0].slice(5, 7) - 1, 1).toLocaleString(undefined, { month: "long", year: "numeric" }) : null;
        $("enChange").innerHTML = "<h3>How the forecast has changed</h3><p class='muted'>This chart compares each month's CPC forecast with the months before it. " +
          (first ? "The first one was saved in " + esc(first) + "; the chart appears after CPC's next monthly update (the second Thursday of each month)." : "It appears once two monthly forecasts have been saved.") + "</p>";
        return;
      }
      Promise.all(iss.map(function (k) { return jget("enso/issues/" + k + ".json").catch(function () { return null; }); })).then(function (all) {
        // Season codes repeat every year (a February issue's DJF is last winter, December's is next winter),
        // so each row is keyed by its season and year: the first row's middle month is the issue month.
        var seasons = {}, ser = [], latestKeys = [];
        var m0 = +iss[0].slice(0, 4) * 12 + +iss[0].slice(5, 7) - 1, mi = iss.map(function (k) { return +k.slice(0, 4) * 12 + +k.slice(5, 7) - 1 - m0; });
        var mname = function (n) { var a = m0 + n; return new Date(Math.floor(a / 12), a % 12, 1).toLocaleString(undefined, { month: "short" }) + " " + String(Math.floor(a / 12)).slice(2); };
        var gaps = []; for (var g = 1; g < mi.length; g++) if (mi[g] - mi[g - 1] > 1) gaps.push(mi[g] - mi[g - 1] - 1 === 1 ? mname(mi[g - 1] + 1) : mname(mi[g - 1] + 1) + " to " + mname(mi[g] - 1));
        all.forEach(function (d, i) {
          if (!d) return;
          var y = +iss[i].slice(0, 4), m = +iss[i].slice(5, 7), start = y * 12 + m - 1 - 1;
          d.rows.forEach(function (x) {
            var c = SEAS.indexOf(x.season); if (c < 0) return;
            var abs = Math.floor(start / 12) * 12 + c; while (abs < start) abs += 12;      // middle month of this season, on or after the month before the issue
            var yr = Math.floor(abs / 12), k = x.season + " " + (x.season === "DJF" || x.season === "NDJ" ? (x.season === "NDJ" ? String(yr).slice(2) + "/" + String(yr + 1).slice(2) : String(yr - 1).slice(2) + "/" + String(yr).slice(2)) : String(yr));
            (seasons[k] = seasons[k] || { abs: abs, pts: [], by: {} }).pts.push([mi[i], x.nino]); seasons[k].by[i] = x;
            if (i === all.length - 1) latestKeys.push(k);
          });
        });
        var pal = ["#ffb38a", "#ff6b5b", "#c4a3ff", "#8fd3ff", "#3ccf8e", "#ffd34d"], k2 = 0;
        var pickKeys = (latestKeys.length ? latestKeys : Object.keys(seasons)).filter(function (sn) { return seasons[sn] && seasons[sn].pts.length >= 2; })
          .sort(function (a, b) { return seasons[a].abs - seasons[b].abs; }).slice(0, 6);
        pickKeys.forEach(function (sn) { ser.push({ name: sn, color: pal[k2++ % pal.length], width: 1.8, points: seasons[sn].pts, allDots: true }); });
        var lo = 100; ser.forEach(function (sv) { sv.points.forEach(function (pt) { lo = Math.min(lo, pt[1]); }); });
        var yLo = lo >= 60 ? Math.floor((lo - 5) / 10) * 10 : 0, used = all.map(function (d, i) { return d ? i : -1; }).filter(function (i) { return i >= 0; });
        var tbl = "<div class='tablewrap'><table class='tbl enchg'><thead><tr><th>Target season</th>" + used.map(function (i) { return "<th>" + esc(mname(mi[i])) + "<br><span class='muted'>forecast</span></th>"; }).join("") + "</tr></thead><tbody>" +
          pickKeys.map(function (sn, j) { return "<tr><td><i class='ldot' style='background:" + pal[j % pal.length] + "'></i>" + esc(sn) + "</td>" + used.map(function (i) { var x = seasons[sn].by[i]; return "<td>" + (x ? x.nino + "%" : "<span class='muted'>–</span>") + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>";
        $("enChange").innerHTML = "<h3>How the forecast has changed <span class='muted'>(chance of El Niño, by target season)</span></h3>" +
          (ser.length ? C.lines(ser, { xMin: 0, xMax: mi[mi.length - 1], yMin: yLo, yMax: 100, yTicks: yLo ? [yLo, Math.round((yLo + 100) / 2), 100] : [0, 50, 100], yFmt: function (g) { return g + "%"; },
            xTicks: used.map(function (i) { return [mi[i], mname(mi[i])]; }), padRight: 26, label: "Forecast change" }) +
            "<div class='lkey'>" + ser.map(function (sv) { return "<span><i style='background:" + sv.color + "'></i>" + esc(sv.name) + "</span>"; }).join("") + "</div>" + tbl : "<p class='muted'>Not enough overlap between the saved forecasts yet.</p>") +
          "<p class='muted small'>Each line is one target season; each point is the chance of El Niño CPC gave it in that month's forecast." + (yLo ? " The scale starts at " + yLo + "% so small changes show." : "") +
          (gaps.length ? " No forecast was saved for " + esc(gaps.join(", ")) + " (the archive starts with the first run of Actions &gt; enso and its backfill), so the lines jump across " + (gaps.length > 1 ? "those months" : "that gap") + "." : "") + "</p>";
      });
    }).catch(function () {
      box.innerHTML = "<p class='muted'>ENSO data is not built yet. Run Actions &gt; enso once (and hist-data for the hurricane statistics).</p>";
      setHealth("enso", "bad", "missing: run Actions > enso");
    });
  }
  document.addEventListener("change", function (e) { if (e.target.id === "roniSeason") { state.roniSeason = e.target.value; renderClimate(); } });
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (t.closest && t.closest("#climateBody rect.hit")) { var y = +t.getAttribute("data-key"); closeSheet(); showHurricanes({ years: [y], phase: "any", basin: state.hur.basin, minCat: 0 }); return; }
    if (t.id === "enAnalogTracks") { closeSheet(); showHurricanes({ years: state.enAnalogs, phase: "any", minCat: 0.5 }); return; }
    var hb = t.closest && t.closest("[data-hur]");
    if (hb) { closeSheet(); showHurricanes({ years: null, from: 1950, to: 2100, phase: hb.getAttribute("data-hur"), minCat: 1, landfall: true }); return; }
    var lb = t.closest && t.closest("#climateBody [data-layer]");
    if (lb) { var d = DEF[lb.getAttribute("data-layer")]; if (d && !d._on) setLayerOn(d, true); closeSheet(); }
  });

  var lastFocus = null;
  function openSheet(name) {
    if (!SHEETS[name]) return;
    closePop(); lastFocus = document.activeElement;
    $("sheetBody").innerHTML = SHEETS[name]();
    if (name === "climate") renderClimate();
    if (SHEETS[name].after) SHEETS[name].after();
    $("sheet").hidden = false; $("sheetClose").focus();
    if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
  }
  function closeSheet() {
    $("sheet").hidden = true;
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    if (lastFocus) lastFocus.focus();
  }
  document.addEventListener("click", function (e) { var b = e.target.closest("[data-sheet]"); if (b) { if (b.tagName === "A") e.preventDefault(); openSheet(b.getAttribute("data-sheet")); } });
  $("sheetClose").addEventListener("click", closeSheet);
  $("sheet").addEventListener("click", function (e) { if (e.target === this) closeSheet(); });
  window.addEventListener("hashchange", function () { var h = location.hash.slice(1); if (SHEETS[h]) openSheet(h); });
  if (SHEETS[location.hash.slice(1)]) setTimeout(function () { openSheet(location.hash.slice(1)); }, 0);

  // base map + globe
  $("baseSeg").innerHTML = CAT.bases.map(function (b) { return '<button type="button" data-base="' + b.id + '"' + (b.id === state.base ? ' class="on"' : "") + ">" + esc(b.name) + "</button>"; }).join("");
  $("baseSeg").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-base]"); if (!b) return;
    state.base = b.getAttribute("data-base"); savePref("base", state.base);
    Array.prototype.forEach.call(this.children, function (x) { x.classList.toggle("on", x === b); });
    setBase(state.base);
  });
  $("globeTog").checked = state.globe;
  $("globeTog").addEventListener("change", function () {
    state.globe = this.checked; savePref("globe", state.globe);
    try { map.setProjection({ type: state.globe ? "globe" : "mercator" }); } catch (e) { /* ignore */ }
  });

  document.addEventListener("click", function (e) {
    if (!e.target.closest || !e.target.closest("#lgMin")) return;
    var small = !$("legend").classList.contains("lgmin"); savePref("lgMin", small); renderLegend();
  });
  function renderLegend() {
    var parts = [];
    function add(id, h) { parts.push({ id: id, h: h }); }
    CAT.layers.forEach(function (l) {
      if (!l.gridded || !l._on || !window.WXModels) return;
      var pal = WXModels.PALETTES[l.gridded.palette || "pressure"];
      if (pal.step) {
        var bins = pal.stops, every = bins.length > 14 ? 3 : 2;
        var cells = bins.map(function (s, i) {
          var txt = s[0] < -1e8 ? "" : String(s[0]).replace(/^0\./, ".");
          return "<span class='lgbin' title='" + (s[0] < -1e8 ? "below " + bins[1][0] : "from " + s[0]) + "'><i style='" + (s[4] === 0 ? "background:transparent;box-shadow:inset 0 0 0 1px var(--line)" : "background:rgba(" + s[1] + "," + s[2] + "," + s[3] + "," + Math.max(s[4], 150) / 255 + ")") + "'></i>" +
            "<em>" + (i % every === 0 || i === bins.length - 1 ? txt : "") + "</em></span>";
        }).join("");
        add(l.id, "<b>" + esc(l.legendTitle || l.name) + "</b><div class='lgsteps'>" + cells + "</div>");
        return;
      }
      var stops = pal, lo = stops[0][0], hi = stops[stops.length - 1][0];
      var grad = stops.map(function (s) { return "rgba(" + s[1] + "," + s[2] + "," + s[3] + "," + Math.max(s[4], 120) / 255 + ") " + ((s[0] - lo) / (hi - lo) * 100).toFixed(0) + "%"; }).join(",");
      add(l.id, "<b>" + esc(l.legendTitle || l.name) + "</b><div style='height:10px;border-radius:3px;background:linear-gradient(90deg," + grad + ")'></div>" +
        "<div style='display:flex;justify-content:space-between'><span>" + lo + "</span><span>" + Math.round((lo + hi) / 2) + "</span><span>" + hi + "</span></div>");
    });
    if ((DEF.nexrad._on || DEF.hrrr_refd._on)) add(DEF.nexrad._on ? "nexrad" : "hrrr_refd", "<b>Reflectivity (dBZ)</b>" + [["#04e9e7", "5–20"], ["#01c501", "20–35"], ["#fdf802", "35–45"], ["#fd9500", "45–55"], ["#fd0000", "55–65"], ["#f800fd", "65+"]]
      .map(function (c) { return "<div><i style='background:" + c[0] + "'></i>" + c[1] + "</div>"; }).join(""));
    if (DEF.nfhl && DEF.nfhl._on) add("nfhl", "<b>FEMA flood zones</b>" + [1, 2, 3, 4, 7, 8, 9, 10, 11].map(function (k) { var c = WXFlood.CATS[k]; return "<div><i style='background:" + c[3] + "'></i>" + esc(c[1] + (c[4] ? " (1%)" : k === 8 ? " (0.2%)" : "")) + "</div>"; }).join("") +
      (map.getZoom() < DEF.nfhl.minzoom ? "<div class='muted'>Zoom in to see the zones</div>" : ""));
    if (DEF.hist_spc._on) add("hist_spc", "<b>Storm reports</b><div class='lgsteps'>" +
      [["EF0", "#8fd3ff"], ["1", "#4ade80"], ["2", "#facc15"], ["3", "#fb923c"], ["4", "#ef4444"], ["5", "#e879f9"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") +
      "</div><div><i style='background:#3ccf8e;border-radius:50%'></i>Hail (size)</div><div><i style='background:#5aa9ff;border-radius:50%'></i>Wind (speed)</div><div class='muted'>White ring: significant (EF2+, 2 in+ hail, 65 kt+)</div>");
    if (state.windActive && DEF[state.windActive]._on) add(state.windActive, "<b>" + esc(DEF[state.windActive].legendTitle) + "</b><div class='lgsteps'>" +
      [["0", "rgba(210,196,255,0.55)"], ["8", "rgba(196,163,255,0.75)"], ["16", "rgba(180,92,255,0.9)"], ["28", "rgba(230,190,255,0.95)"], ["45+", "#fff"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    if (DEF.ca_fire._on && state.fire.year === "current") add("ca_fire", "<b>Canada fires, stage of control</b><div class='lgsteps'>" + [["Out of control", "#ff3b30"], ["Being held", "#ff9f0a"], ["Under control", "#ffd60a"], ["Other", "#8e8e93"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    if (DEF.warn_eu._on) add("warn_eu", "<b>Europe warnings (highest level)</b><div class='lgsteps'>" + [["None", "#3fb56a"], ["Aware", "#ffe04a"], ["Prepared", "#ff9a1f"], ["Act", "#e8212b"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    if (DEF.warn_jp._on) add("warn_jp", "<b>Japan (JMA)</b><div class='lgsteps'>" + [["Advisory", "#f2e700"], ["Warning", "#ff2a1a"], ["Emergency", "#b026ff"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    if (DEF.gdacs._on || DEF.hist_gdacs._on) add(DEF.gdacs._on ? "gdacs" : "hist_gdacs", "<b>GDACS alert level</b><div class='lgsteps'>" + [["Green", "#3ddc84"], ["Orange", "#ff9d2e"], ["Red", "#ff4d4d"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div><p class='muted' style='margin:2px 0 0;font-size:11px'>EQ earthquake · TC cyclone · FL flood · VO volcano · DR drought · WF wildfire</p>");
    if (DEF.hist_dat._on) add("hist_dat", "<b>Surveyed tornado damage</b><div class='lgsteps'>" +
      [["EF0", "#00ffc5"], ["1", "#55ff00"], ["2", "#ffff00"], ["3", "#e69800"], ["4", "#e60000"], ["5", "#a80084"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    if (DEF.hist_hur._on) add("hist_hur", "<b>Hurricane tracks (peak)</b><div class='lgsteps'>" + [["TD", "#5ebaff"], ["TS", "#00faf4"], ["1", "#ffffcc"], ["2", "#ffe775"], ["3", "#ffc140"], ["4", "#ff8f20"], ["5", "#ff6060"]]
      .map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    if (DEF.tc._on) add("tc", "<b>Cyclone tracks</b>" +
      "<div><i style='background:#ffffff'></i>ECMWF deterministic</div><div><i style='background:#b45cff;opacity:.6'></i>ECMWF ensemble members</div>" +
      "<div><i style='background:#4fb3e8'></i>GFS</div><div class='muted'>Dashed: developing low, not yet named</div>" +
      "<div class='lgsteps'>" + [["TD", "#5ebaff"], ["TS", "#00faf4"], ["1", "#ffffcc"], ["2", "#ffe775"], ["3", "#ffc140"], ["4", "#ff8f20"], ["5", "#ff6060"]]
        .map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    if (DEF.spc._on) add("spc", "<b>SPC day 1 risk</b>" + Object.keys(SPC_COLORS).map(function (k) { return "<div><i style='background:" + SPC_COLORS[k] + "'></i>" + k + "</div>"; }).join(""));
    if (DEF.lsr._on) add("lsr", "<b>Storm reports</b><div><i style='background:#ff3b3b;border-radius:50%;box-shadow:0 0 0 1.5px #fff'></i>Tornado</div><div><i style='background:#3ccf8e;border-radius:50%'></i>Hail (bigger dot, bigger stones)</div><div><i style='background:#5aa9ff;border-radius:50%'></i>Thunderstorm wind (bigger, faster)</div>" + "<div><i style='background:#e8f4ff;border-radius:50%'></i>Snow (bigger, deeper)</div><div><i style='background:#ff7ad9;border-radius:50%'></i>Freezing rain and ice</div>" + (state.lsr.all ? "<div><i style='background:#c4a3ff;border-radius:50%'></i>Rain, flood and other</div>" : ""));
    if (DEF.quakes._on) add("quakes", "<b>Earthquakes, 24 h</b><div class='lgsteps'>" + [3, 4, 5, 6, 7].map(function (m) { var r = 3 + 2.2 * m; return "<span class='lgbin' style='align-items:center'><i style='width:" + r + "px;height:" + r + "px;border-radius:50%;background:#ff7a1a'></i><em>M" + m + "</em></span>"; }).join("") + "</div>");
    if (DEF.nws_alerts._on && state.alerts.US.length) {
      var ev = {}; state.alerts.US.forEach(function (a) { ev[a.ev] = ev[a.ev] || { n: 0, col: a.col, rank: a.rank }; ev[a.ev].n++; });
      add("nws_alerts", "<b>US alerts on the map now</b>" + Object.keys(ev).sort(function (a, b) { return ev[a].rank - ev[b].rank || ev[b].n - ev[a].n; }).slice(0, 8)
        .map(function (k) { return "<div><i style='background:" + esc(ev[k].col) + "'></i>" + esc(k) + " <span class='muted'>" + ev[k].n + "</span></div>"; }).join(""));
    }
    if (DEF.nhc_storms._on) add("nhc_storms", "<b>NHC storms</b><div class='lgsteps'>" + [["TD", "#5ebaff"], ["TS", "#00faf4"], ["Hurricane", "#ff6060"]].map(function (c) { return "<span class='lgbin'><i style='background:" + c[1] + "'></i><em>" + c[0] + "</em></span>"; }).join("") + "</div>");
    CAT.layers.forEach(function (l) { if (l._on && l.legendWms) add(l.id, "<b>" + esc(shortName(l)) + "</b>" + legendImg(l)); });
    var el = $("legend");
    if (!parts.length) { el.hidden = true; el.innerHTML = ""; return; }
    var rank = function (id) { var i = order.indexOf(id); return i < 0 ? 999 : i; };
    parts.sort(function (a, b) { return rank(a.id) - rank(b.id); });
    var wasOpen = !!el.querySelector("details.lgmore[open]"), small = readPref("lgMin", window.innerWidth <= 900);
    el.innerHTML = "<div class='lghead'><b>Legend</b><button type='button' class='ghost' id='lgMin' aria-expanded='" + !small + "' aria-label='" + (small ? "Show the legend" : "Minimize the legend") + "' title='" + (small ? "Show the legend" : "Minimize the legend") + "'><svg><use href='#i-down'/></svg></button></div>" +
      "<div class='lgbody'><div class='lgtop'>" + parts[0].h + "</div>" + (parts.length > 1 ? "<details class='lgmore'" + (wasOpen ? " open" : "") + "><summary>" + (parts.length - 1) + " more legend" + (parts.length > 2 ? "s" : "") + "</summary>" +
      parts.slice(1).map(function (x) { return "<div class='lgpart'>" + x.h + "</div>"; }).join("") + "</details>" : "") + "</div>";
    el.classList.toggle("lgmin", small);
    el.hidden = false;
  }

  // ---------- timeline ----------
  function renderTime() {
    var t = curT(), now = state.anchor || Date.now(), d = new Date(t);
    var rel = Math.round((t - now) / 60000);
    var relTxt = state.idx === state.nowIdx ? (state.anchor ? "Archive" : "Now") : rel < 0 ? "−" + (rel <= -60 ? (Math.abs(rel) / 60).toFixed(1).replace(".0", "") + " h" : Math.abs(rel) + " min") : "+" + (state.anchor && rel < 60 ? rel + " min" : (rel / 60).toFixed(state.anchor ? 1 : 0).replace(".0", "") + " h");
    $("tLabel").textContent = relTxt + " · " + d.toLocaleString(undefined, state.anchor ? { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
    var na = CAT.layers.filter(function (l) { return l._on && state.lstat[l.id] && state.lstat[l.id].cls === "na"; }).length;
    $("tSub").textContent = d.toISOString().slice(11, 16) + " UTC" + (na ? " · " + na + " layer" + (na > 1 ? "s" : "") + " without data at this time" : "");
    $("tSlider").value = state.idx;
  }
  function setIdx(i) { state.idx = Math.max(0, Math.min(state.frames.length - 1, i)); CAT.layers.forEach(function (l) { if (!l.vector) applyLayer(l); }); if (DEF.tc._on) updateTcNow(); renderTime(); }
  $("tSlider").addEventListener("input", function () { setIdx(+this.value); });
  $("nowBtn").addEventListener("click", function () { stop(); goLive(); });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#shareBtn"); if (!b) return;
    clearTimeout(linkTimer);
    var done = function (ok) { var t = b.textContent; b.textContent = ok ? "Link copied" : "Copy the address bar to share"; setTimeout(function () { b.textContent = t; }, 1800); };
    updateLink(); setTimeout(function () {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(location.href).then(function () { done(true); }, function () { done(false); });
      else done(false);
    }, 450);
  });
  function goLive() {
    state.anchor = null; buildFrames(); state.idx = state.nowIdx; applyAll(); setIdx(state.nowIdx); renderArchiveBox(); updateLink();
    if (DEF.lsr._on && state.lsr.mode !== "day") loadLSR();
    if (DEF.hist_dat._on && state.dat.mode === "timeline") loadDAT();
  }
  // Jump the whole map to a past moment (radar, MRMS and satellite archives follow; live-only layers hide).
  function goArchive(t, turnOnRadar) {
    stop();
    if (!(t < Date.now() - 20 * 60000)) { goLive(); return; }
    state.anchor = t; buildFrames(); state.idx = state.nowIdx;
    if (turnOnRadar && DEF.nexrad && !DEF.nexrad._on) setLayerOn(DEF.nexrad, true);
    applyAll(); setIdx(state.nowIdx); renderArchiveBox(); updateLink();
    if (DEF.hist_dat._on && state.dat.mode === "timeline") loadDAT();
    if (DEF.lsr._on && state.lsr.mode !== "day") loadLSR();
  }
  var EVENTS = [["2011-05-22T22:41Z", "Joplin tornado, 2011"], ["2012-10-29T23:30Z", "Sandy landfall, 2012"], ["2013-05-20T20:00Z", "Moore tornado, 2013"],
    ["2017-08-26T03:00Z", "Harvey landfall, 2017"], ["2020-08-10T18:00Z", "Iowa derecho, 2020"], ["2021-08-29T16:55Z", "Ida landfall, 2021"],
    ["2021-12-11T03:30Z", "Mayfield tornado, 2021"], ["2022-09-28T19:05Z", "Ian landfall, 2022"], ["2024-10-10T00:30Z", "Milton landfall, 2024"]];
  function renderArchiveBox() {
    var b = $("archBox"); if (!b) return;
    var v = state.anchor ? new Date(state.anchor - new Date(state.anchor).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
    b.innerHTML = '<label for="archDate">Go to a past date and time (your local time)</label><div class="arow"><input type="datetime-local" id="archDate" min="1995-01-01T00:00" value="' + v + '"><button type="button" class="chip" id="archGo">Go</button></div>' +
      '<p class="muted">The timeline becomes 12 hours either side of that moment. NEXRAD radar goes back to 1995; other layers say in the panel when they have nothing for that time, and live-only layers (alerts, outlooks, storms) hide. Point reports show station records and what was observed that day.</p>' +
      '<p class="muted">Jump to an event:</p><div class="evlist">' + EVENTS.map(function (e) { return '<button type="button" class="chip" data-ev="' + e[0] + '">' + esc(e[1]) + "</button>"; }).join("") + "</div>" +
      (state.anchor ? '<p><button type="button" class="chip" id="archLive">Back to live</button></p>' : "");
  }
  document.addEventListener("click", function (e) {
    var t = e.target.closest ? e.target.closest("button") || e.target : e.target;
    if (t.id === "archBtn") { var b = $("archBox"); b.hidden = !b.hidden; if (!b.hidden) renderArchiveBox(); return; }
    if (t.id === "archGo") { var v = $("archDate").value; if (v) { goArchive(new Date(v).getTime(), true); $("archBox").hidden = true; } return; }
    if (t.id === "archLive") { goLive(); $("archBox").hidden = true; return; }
    var ev = t.closest && t.closest("[data-ev]");
    if (ev) { goArchive(Date.parse(ev.getAttribute("data-ev")), true); $("archBox").hidden = true; }
    var rb = t.closest && t.closest("[data-radar-at]");
    if (rb) { goArchive(+rb.getAttribute("data-radar-at"), true); document.querySelectorAll(".maplibregl-popup").forEach(function (p) { p.remove(); }); }
  });
  function stop() { if (state.playing) { clearInterval(state.playing); state.playing = null; } $("playBtn").textContent = "▶"; $("playBtn").setAttribute("aria-label", "Play animation"); }
  // Loop speed (frames per second x) and range; the next two model frames are fetched ahead so the loop stays smooth.
  var SPEEDS = [0.5, 1, 2, 4];
  state.loop = (function () { try { return JSON.parse(localStorage.getItem("wx.loop")) || null; } catch (e) { return null; } })() || { speed: 1, range: "all" };
  function loopBounds() {
    var n = state.frames.length - 1, now = state.frames[state.nowIdx];
    if (state.loop.range === "past") return [0, state.nowIdx];
    if (state.loop.range === "24h") { var e = state.nowIdx; while (e < n && state.frames[e + 1] <= now + 24 * 3600000) e++; return [state.nowIdx, e]; }
    return [0, n];
  }
  function prefetch(i) {
    for (var k = 1; k <= 2; k++) {
      var t = state.frames[i + k]; if (t == null) return;
      CAT.layers.forEach(function (l) {
        if (!l._on || !(l.gridded && l.gridded.model || l.wind)) return;
        var model = l.wind ? l.wind.model : l.gridded.model, fields = l.wind ? ["u10", "v10"] : [l.gridded.field];
        WXModels.manifest(model).then(function (m) {
          fields.forEach(function (f) { if (!m.fields[f]) return; var fh = WXModels.hourFor(m, f, t); if (fh !== null) WXModels.frame(m, f, fh).catch(function () {}); });
        }).catch(function () {});
      });
    }
  }
  function tick() {
    var b = loopBounds(), next = state.idx >= b[1] || state.idx < b[0] ? b[0] : state.idx + 1;
    setIdx(next); prefetch(next);
  }
  function startPlay() {
    if (state.playing) clearInterval(state.playing);
    $("playBtn").textContent = "❚❚"; $("playBtn").setAttribute("aria-label", "Pause animation");
    state.playing = setInterval(tick, Math.round(900 / state.loop.speed));
  }
  $("playBtn").addEventListener("click", function () { if (state.playing) { stop(); return; } prefetch(state.idx); startPlay(); });
  // Compact timeline: collapses to play, time and Now; remembered in this browser.
  function setMini(on) {
    document.body.classList.toggle("tb-mini", on);
    var b = $("tbMin"); b.setAttribute("aria-pressed", on); b.title = on ? "Full timeline" : "Compact timeline"; b.setAttribute("aria-label", on ? "Show the full timeline" : "Make the timeline compact");
    try { localStorage.setItem("wx.tbmini", on ? "1" : "0"); } catch (e) { /* private mode */ }
    if (on) { $("archBox").hidden = true; $("loopBox").hidden = true; }
  }
  $("tbMin").addEventListener("click", function () { setMini(!document.body.classList.contains("tb-mini")); });
  try { if (localStorage.getItem("wx.tbmini") === "1") setMini(true); } catch (e) { /* private mode */ }
  window.addEventListener("resize", function () { if (!sdrop.hidden) fitDrop(); });
  function renderLoopCtl() {
    var b = $("loopBtn"); if (!b) return;
    b.textContent = state.loop.speed + "×" + (state.loop.range === "past" ? " · past" : state.loop.range === "24h" ? " · 24 h" : "");
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("#loopBtn,[data-loop]"); if (!b) return;
    if (b.id === "loopBtn") { var box = $("loopBox"); box.hidden = !box.hidden; if (!box.hidden) renderLoopBox(); return; }
    var v = b.getAttribute("data-loop");
    if (v[0] === "s") state.loop.speed = +v.slice(1); else state.loop.range = v.slice(1);
    try { localStorage.setItem("wx.loop", JSON.stringify(state.loop)); } catch (err) { /* private mode */ }
    renderLoopBox(); renderLoopCtl(); if (state.playing) startPlay();
  });
  function renderLoopBox() {
    $("loopBox").innerHTML = '<p class="muted">Loop speed</p><div class="seg">' + SPEEDS.map(function (v) { return '<button type="button" data-loop="s' + v + '"' + (v === state.loop.speed ? ' class="on"' : "") + ">" + v + "×</button>"; }).join("") + "</div>" +
        '<p class="muted">Loop over</p><div class="seg">' + [["all", "Whole timeline"], ["past", "Past only"], ["24h", "Next 24 h"]].map(function (r) { return '<button type="button" data-loop="r' + r[0] + '"' + (r[0] === state.loop.range ? ' class="on"' : "") + ">" + r[1] + "</button>"; }).join("") + "</div>";
  }
  renderLoopCtl();
  // Keyboard: ← → step (Shift for 6), Space play, N now, D past date, L layers, ? guide, / search (set up with the search bar).
  document.addEventListener("keydown", function (e) {
    if (e.target.matches("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey || !$("sheet").hidden || $("tour")) return;
    var k = e.key;
    if (k === "ArrowRight") setIdx(state.idx + (e.shiftKey ? 6 : 1));
    else if (k === "ArrowLeft") setIdx(state.idx - (e.shiftKey ? 6 : 1));
    else if (k === " " && !e.target.closest("button, a, .nt")) { e.preventDefault(); $("playBtn").click(); }
    else if (k === "n" || k === "N") { stop(); goLive(); }
    else if (k === "d" || k === "D") $("archBtn").click();
    else if (k === "l" || k === "L") { var ph = window.innerWidth <= 900; togglePop(ph ? "layers" : "obs", ph ? document.querySelector(".mlayers") : document.querySelector('.mbtn[data-pop="obs"]')); }
    else if (k === "?") openSheet("guide");
  });
  // follow live time when parked on Now
  setInterval(function () {
    if (document.hidden || state.playing || state.idx !== state.nowIdx) return;
    buildFrames(); setIdx(state.nowIdx);
  }, 300000);

  // ---------- vector feeds ----------
  function loadNWS() {
    // Straight from api.weather.gov; if a browser extension, network or brief NWS outage blocks that, through our Worker.
    return getJSON("nws_alerts", SRC.nws_alerts.url).catch(function () { return getJSON("nws_alerts", "api/nws-alerts"); }).then(function (j) {
      var feats = (j.features || []).filter(function (f) { return f.properties && f.properties.status === "Actual"; });
      feats.forEach(function (f) { f.properties._col = nwsColor(f.properties); });
      // The alert feed gives shapes only to storm-based alerts (tornado, severe thunderstorm, flash flood and some
      // flood warnings). Zone-based ones (winter, wind, cold, heat, most watches and advisories) arrive without a
      // shape, so their zone outlines come from NOAA's watches/warnings map service and are joined back by message ID.
      var poly = feats.filter(function (f) { return f.geometry; });
      setVectorData("nws_alerts", { type: "FeatureCollection", features: sortAlerts(poly) });
      zoneShapes(feats).then(function (extra) {
        if (!extra.length) return;
        setVectorData("nws_alerts", { type: "FeatureCollection", features: sortAlerts(poly.concat(extra)) });
        setHealth("nws_mapservices", "ok", extra.length + " zone alert shapes" + (zoneVia ? " via the site's relay" : ""));
      }).catch(function () { setHealth("nws_mapservices", "bad", "zone shapes unavailable: only storm-based polygons shown"); });
      state.alerts.US = feats.map(function (f) {
        return { ctry: "US", ev: f.properties.event, col: f.properties._col, rank: SEV_RANK[f.properties.severity] !== undefined ? SEV_RANK[f.properties.severity] : 4, geom: !!f.geometry };
      });
      setHealth("nws_alerts", "ok", feats.length + " alerts");
      renderAlerts(); renderStats();
    }).catch(function () { renderAlerts(); });
  }
  var SIG_SEV = { W: "Severe", A: "Moderate", Y: "Minor", S: "Minor" };
  function capKey(id) { return String(id || "").replace(/^https?:\/\/api\.weather\.gov\/alerts\//, "").replace(/^urn:oid:/, "").trim(); }
  // Least severe first, so warnings draw on top and a click finds them first.
  function sortAlerts(list) {
    return list.slice().sort(function (a, b) {
      var ra = SEV_RANK[a.properties.severity], rb = SEV_RANK[b.properties.severity];
      return (rb == null ? 4 : rb) - (ra == null ? 4 : ra) || (/Warning$/.test(a.properties.event) ? 1 : 0) - (/Warning$/.test(b.properties.event) ? 1 : 0);
    });
  }
  var zoneVia = false;
  function zoneShapes(feats) {
    var noGeom = feats.filter(function (f) { return !f.geometry; }); if (!noGeom.length) return Promise.resolve([]);
    var byId = {}, polyIds = {};
    feats.forEach(function (f) { var k = capKey(f.properties.id || f.id); if (!k) return; if (f.geometry) polyIds[k] = 1; else byId[k] = f; });
    var base = SRC.nws_mapservices.url + "/eventdriven/rest/services/WWA/watch_warn_adv/MapServer/1/query?where=1%3D1&outFields=prod_type,cap_id,sig,ends,expiration,url,wfo" +
      "&returnGeometry=true&outSR=4326&maxAllowableOffset=0.01&geometryPrecision=3&resultRecordCount=1000&f=geojson";
    var all = [], viaRelay = false, relayGot = false;
    // 1000 shapes a page with a 25-second limit; a page that fails is tried once through the site's Worker.
    // If a later page still fails, the pages already in hand are kept rather than dropping every zone.
    function get(u) {
      var ctl = window.AbortController ? new AbortController() : null, tm = ctl && setTimeout(function () { ctl.abort(); }, 25000);
      return fetch(u, ctl ? { signal: ctl.signal } : {}).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (j) { if (!j || !Array.isArray(j.features)) throw new Error(j && j.error ? j.error.message || "service error" : "no features"); return j; })
        .finally(function () { if (tm) clearTimeout(tm); });
    }
    function page(off) {
      var direct = viaRelay ? Promise.reject(new Error("relay")) : get(base + "&resultOffset=" + off);
      return direct.catch(function () { viaRelay = true; return get("api/nws-zones?off=" + off).then(function (j) { relayGot = true; return j; }); }).then(function (j) {
        var f = j.features; all = all.concat(f);
        return (f.length >= 1000 || j.exceededTransferLimit) && off < 9000 ? page(off + 1000) : all;
      }, function (err) { if (all.length) return all; throw err; });
    }
    return page(0).then(function (shapes) {
      zoneVia = relayGot; var out = [];
      shapes.forEach(function (g) {
        var p = g.properties || {}, k = capKey(p.cap_id); if (!g.geometry || polyIds[k]) return;   // storm-based: the feed already has it
        var a = byId[k];
        out.push({ type: "Feature", geometry: g.geometry, properties: a ? a.properties : {
          event: p.prod_type, severity: SIG_SEV[p.sig] || "Unknown", ends: p.ends || p.expiration, senderName: p.wfo ? "NWS " + p.wfo : "", _url: p.url,
          _col: nwsColor({ event: p.prod_type, severity: SIG_SEV[p.sig] }) } });
      });
      return out;
    });
  }
  function loadECCC() {
    return getJSON("eccc_alerts", SRC.eccc_alerts.url).then(function (j) {
      var feats = j.features || [];
      if (feats[0] && window.console) console.info("[UziWx] ECCC alert property keys:", Object.keys(feats[0].properties || {}));
      // Keep only clean polygon features with the few properties the map needs. ECCC items carry
      // nested properties and occasional empty geometries, which can make MapLibre reject the whole layer.
      var clean = [];
      feats.forEach(function (f) {
        var n = ecccNorm(f.properties || {}); f.properties = f.properties || {}; f.properties._col = n.col; f.properties._name = n.name;
        var g = f.geometry;
        if (!g || !/^(Multi)?Polygon$/.test(g.type) || !Array.isArray(g.coordinates) || !g.coordinates.length) return;
        clean.push({ type: "Feature", geometry: g, properties: { _col: n.col, _name: n.name, area: String(n.area || ""), expires: String(n.expires || ""), _text: String(n.text || "").slice(0, 4000) } });
      });
      if (clean.length < feats.length && window.console) console.info("[UziWx] ECCC alerts: drew " + clean.length + " of " + feats.length + " features (others had no polygon).");
      setVectorData("eccc_alerts", { type: "FeatureCollection", features: clean });
      state.alerts.CA = feats.map(function (f) { var n = ecccNorm(f.properties); return { ctry: "CA", ev: n.name, col: n.col, rank: n.rank, geom: !!f.geometry }; });
      setHealth("eccc_alerts", "ok", feats.length + " areas");
      renderAlerts(); renderStats();
    }).catch(function () { renderAlerts(); });
  }
  // ---------- worldwide: Europe (MeteoAlarm), Japan (JMA), disasters (GDACS), radar (RainViewer) ----------
  var euShapes = null;
  // Mexico: SMN alerts by state (scripts/global/smn.py), with each alert's own polygons when it has them.
  var mxShapes = null;
  function loadMX() {
    if (!DEF.warn_mx._on) return Promise.resolve();
    var shapes = mxShapes || (mxShapes = fetch("data/geo/mexico-states.geojson").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).catch(function (e) { mxShapes = null; throw e; }));
    return Promise.all([shapes, fetch(SRC.smn.url + "?t=" + Math.floor(Date.now() / 300000)).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })]).then(function (r) {
      var S = r[1].states || {}, feats = [];
      r[0].features.forEach(function (f) { var c = f.properties.code; feats.push({ type: "Feature", geometry: f.geometry, properties: { code: c, name: f.properties.name, _lvl: S[c] || 0 } }); });
      (r[1].alerts || []).forEach(function (a, k) { (a.polygons || []).forEach(function (ring) { feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { code: "poly", name: a.event, _lvl: a.level, _a: k } }); }); });
      state.mxData = r[1];
      setVectorData("warn_mx", { type: "FeatureCollection", features: feats });
      var n = (r[1].alerts || []).length;
      setHealth("smn", "ok", n + " alerts");
      state.lstat.warn_mx = { cls: "", txt: (n ? n + " alert" + (n > 1 ? "s" : "") + ", " + Object.keys(S).length + " states" : "no alerts in force") + ", updated " + new Date(r[1].generated).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) };
      renderStatus("warn_mx");
    }).catch(function (e) {
      state.lstat.warn_mx = { cls: "bad", txt: /404/.test(String(e && e.message)) ? "not built yet (run global-warnings)" : "unavailable" }; renderStatus("warn_mx"); setHealth("smn", "bad", "unavailable");
    });
  }
  function loadEU() {
    if (!DEF.warn_eu._on) return Promise.resolve();
    var shapes = euShapes || (euShapes = fetch("data/geo/europe-countries.geojson").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .catch(function (e) { euShapes = null; throw e; }));
    return Promise.all([shapes, fetch(SRC.meteoalarm.url + "?t=" + Math.floor(Date.now() / 300000)).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })])
      .then(function (r) {
        var C = r[1].countries || {}, feats = [];
        r[0].features.forEach(function (f) {
          var c = C[f.properties.iso]; if (!c) return;
          feats.push({ type: "Feature", geometry: f.geometry, properties: { iso: f.properties.iso, name: f.properties.name, _lvl: c.max, n: c.n } });
        });
        state.euData = r[1];
        setVectorData("warn_eu", { type: "FeatureCollection", features: feats });
        var red = feats.filter(function (f) { return f.properties._lvl >= 4; }).length, ora = feats.filter(function (f) { return f.properties._lvl === 3; }).length;
        setHealth("meteoalarm", "ok", feats.length + " countries");
        state.lstat.warn_eu = { cls: "", txt: (red ? red + " red, " : "") + (ora ? ora + " orange, " : "") + "updated " + new Date(r[1].generated).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) };
        renderStatus("warn_eu");
      }).catch(function (e) {
        state.lstat.warn_eu = { cls: "bad", txt: /404/.test(String(e && e.message)) ? "not built yet (run global-warnings)" : "unavailable" }; renderStatus("warn_eu");
        setHealth("meteoalarm", "bad", "unavailable");
      });
  }
  var JMA_KINDS = ["rain", "wind", "snow", "waves", "tsunami"];
  var JA_EN = [["特別警報", " emergency warning"], ["警報", " warning"], ["注意報", " advisory"], ["大津波", "Major tsunami"], ["津波", "Tsunami"], ["大雨", "Heavy rain"],
    ["洪水", "Flood"], ["暴風雪", "Snowstorm"], ["暴風", "Storm"], ["強風", "Gale"], ["風雪", "Wind and snow"], ["大雪", "Heavy snow"], ["波浪", "High waves"],
    ["高潮", "Storm surge"], ["雷", "Thunderstorm"], ["濃霧", "Dense fog"], ["乾燥", "Dry air"], ["なだれ", "Avalanche"], ["着氷", "Icing"], ["着雪", "Snow accretion"],
    ["融雪", "Snowmelt"], ["霜", "Frost"], ["低温", "Low temperature"], ["、", ", "], ["・", ", "], ["，", ", "], [",", ", "]];
  function jaToEn(t) { var o = String(t || ""); JA_EN.forEach(function (p) { o = o.split(p[0]).join(p[1]); }); return o.replace(/\s+,/g, ",").replace(/ +/g, " ").replace(/^, |, $/g, "").trim(); }
  function jmaLevel(p) {
    // The highest product named wins: emergency warning > warning > advisory ("大雨警報,洪水注意報" is a warning).
    var nm = String(p.name || "");
    if (/特別警報|大津波/.test(nm)) return 3;
    if (/警報/.test(nm.split("注意報").join(""))) return 2;
    if (/注意報/.test(nm)) return 1;
    var t = +p.type; return t >= 1 && t <= 3 ? t : 1;
  }
  function loadJMA() {
    if (!DEF.warn_jp._on) return Promise.resolve();
    return Promise.all(JMA_KINDS.map(function (k) {
      return fetch("api/jma?kind=" + k).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (j) { return (j.features || []).map(function (f) { f.properties = f.properties || {}; f.properties._kind = k; return f; }); })
        .catch(function () { return null; });
    })).then(function (parts) {
      var ok = parts.filter(Boolean); if (!ok.length) throw new Error("all failed");
      var feats = [];
      ok.forEach(function (fs) { fs.forEach(function (f) {
        var p = f.properties; if (!f.geometry || !p.name || /解除|なし/.test(String(p.name))) return;
        feats.push({ type: "Feature", geometry: f.geometry, properties: { _kind: p._kind, _lvl: jmaLevel(p), ja: String(p.name), en: jaToEn(p.name), region: String(p.regionname || ""), since: p.open_time || null } });
      }); });
      feats.sort(function (a, b) { return a.properties._lvl - b.properties._lvl; });
      setVectorData("warn_jp", { type: "FeatureCollection", features: feats });
      var w = feats.filter(function (f) { return f.properties._lvl >= 2; }).length;
      setHealth("jma", "ok", feats.length + " areas");
      state.lstat.warn_jp = { cls: feats.length ? "" : "na", txt: feats.length ? (w ? w + " warning area" + (w > 1 ? "s" : "") + ", " : "") + (feats.length - w) + " advisory area" + (feats.length - w === 1 ? "" : "s") : "no warnings in force" }; renderStatus("warn_jp");
    }).catch(function () { state.lstat.warn_jp = { cls: "bad", txt: "unavailable" }; renderStatus("warn_jp"); setHealth("jma", "bad", "unavailable"); });
  }
  function gdacsPages(from, to, max) {
    var out = [];
    function page(n) {
      return fetch("api/gdacs?from=" + from + "&to=" + to + "&page=" + n).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (j) { var f = j.features || []; out = out.concat(f); return f.length >= 100 && n < max ? page(n + 1) : out; });
    }
    return page(1);
  }
  function gdacsClean(feats) {
    var seen = {};
    return feats.filter(function (f) {
      if (!f.geometry || f.geometry.type !== "Point") return false;
      var p = f.properties || {}, k = p.eventtype + p.eventid; if (seen[k]) return false; seen[k] = 1;
      f.properties = { eventtype: p.eventtype, eventid: p.eventid, alertlevel: p.alertlevel, name: p.name || p.eventname, country: p.country, from: p.fromdate, to: p.todate,
        sev: p.severitydata && p.severitydata.severitytext, report: p.url && p.url.report, current: p.iscurrent };
      return true;
    });
  }
  function loadGDACS() {
    if (!DEF.gdacs._on) return Promise.resolve();
    return gdacsPages(isoDay(new Date(Date.now() - 14 * 864e5)), isoDay(new Date(Date.now() + 864e5)), 5).then(function (f) {
      var c = gdacsClean(f); setVectorData("gdacs", { type: "FeatureCollection", features: c }); setHealth("gdacs", "ok", c.length + " events"); state.gdNow = c; nowSoon();
      var red = c.filter(function (x) { return x.properties.alertlevel === "Red"; }).length;
      state.lstat.gdacs = { cls: "", txt: c.length + " events" + (red ? ", " + red + " red" : "") }; renderStatus("gdacs");
    }).catch(function () { state.lstat.gdacs = { cls: "bad", txt: "unavailable" }; renderStatus("gdacs"); setHealth("gdacs", "bad", "unavailable"); });
  }
  state.gdh = (function () { try { return JSON.parse(localStorage.getItem("wx.gdh")) || null; } catch (e) { return null; } })() || { year: new Date().getFullYear() - 1, min: "Orange" };
  var gdhTok = 0;
  function loadGDACSHist() {
    if (!DEF.hist_gdacs._on) return;
    var my = ++gdhTok, y = state.gdh.year;
    state.lstat.hist_gdacs = { cls: "", txt: "loading " + y }; renderStatus("hist_gdacs");
    gdacsPages(y + "-01-01", (y + 1) + "-01-01", 20).then(function (f) {
      if (my !== gdhTok) return;
      var c = gdacsClean(f).filter(function (x) { return state.gdh.min === "Green" || x.properties.alertlevel === "Red" || (state.gdh.min === "Orange" && x.properties.alertlevel === "Orange"); });
      setVectorData("hist_gdacs", { type: "FeatureCollection", features: c });
      state.lstat.hist_gdacs = { cls: c.length ? "" : "na", txt: c.length + " events in " + y }; renderStatus("hist_gdacs");
    }).catch(function () { if (my === gdhTok) { state.lstat.hist_gdacs = { cls: "bad", txt: "unavailable" }; renderStatus("hist_gdacs"); } });
  }
  function gdhControls() {
    var ys = []; for (var y = new Date().getFullYear(); y >= 2008; y--) ys.push(y);
    return '<div class="cmpctl"><label>Year <select id="gdhYear">' + ys.map(function (y) { return '<option' + (y === state.gdh.year ? " selected" : "") + ">" + y + "</option>"; }).join("") + "</select></label>" +
      '<label>Show <select id="gdhMin">' + [["Red", "Red alerts only"], ["Orange", "Orange and red"], ["Green", "All alerts"]].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === state.gdh.min ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + "</select></label></div>";
  }
  document.addEventListener("change", function (e) {
    if (e.target.id === "gdhYear") state.gdh.year = +e.target.value; else if (e.target.id === "gdhMin") state.gdh.min = e.target.value; else return;
    try { localStorage.setItem("wx.gdh", JSON.stringify(state.gdh)); } catch (err) { /* private mode */ }
    loadGDACSHist();
  });
  function loadRainViewer() {
    return getJSON("rainviewer", SRC.rainviewer.url, 20000).then(function (j) {
      U.rv = { host: j.host || "https://tilecache.rainviewer.com", frames: (j.radar && j.radar.past || []).concat(j.radar && j.radar.nowcast || []) };
      setHealth("rainviewer", "ok", U.rv.frames.length + " frames");
      if (DEF.rv_radar._on) applyLayer(DEF.rv_radar);
    }).catch(function () {});
  }
  function loadSPC() {
    var day = state.spcDay || 1;
    return getJSON("spc_day1", SRC.spc_day1.url.replace("day1otlk", "day" + day + "otlk")).then(function (j) {
      (j.features || []).forEach(function (f) { var p = f.properties || (f.properties = {}); p._col = p.fill || SPC_COLORS[p.LABEL] || "#888"; p._day = day; });
      setVectorData("spc", j); setHealth("spc_day1", "ok", "day " + day + ": " + (j.features || []).length + " areas"); nowSoon();
      state.lstat.spc = { cls: "", txt: "Day " + day + (j.features && j.features[0] && j.features[0].properties.VALID ? ", valid " + String(j.features[0].properties.VALID).slice(4, 8).replace(/(\d\d)(\d\d)/, "$1/$2") : "") }; renderStatus("spc");
    }).catch(function () { /* CORS may block: health panel shows it */ });
  }
  function loadTC() {
    return getJSON("models_tc", SRC.models_tc.url + "?t=" + Math.floor(Date.now() / 600000)).then(function (j) {
      setVectorData("tc", j); state.tcTracks = (j.features || []).filter(function (f) { return f.geometry.type === "Point"; });
      state.tcStorms = (j.properties && j.properties.nhc) || [];
      setVectorData("nhc_storms", { type: "FeatureCollection", features: state.tcStorms.filter(function (x) { return x.lon != null && x.lat != null; }).map(function (x) {
        return { type: "Feature", geometry: { type: "Point", coordinates: [x.lon, x.lat] }, properties: x }; }) });
      var st = (j.properties && j.properties.storms) || []; state.tcSystems = st;
      setHealth("models_tc", "ok", (st.length ? st.length + " model systems" : "no model systems") + ", " + state.tcStorms.length + " NHC storms");
      DEF.tc.note = st.length ? "Now: " + st.map(function (s) { return s.model + " " + s.storm + (s.name ? " " + s.name : "") + (s.genesis ? " (developing)" : ""); }).join(", ") + ". " + DEF.tc.note.replace(/^Now: [^.]*\. /, "")
        : DEF.tc.note.replace(/^Now: [^.]*\. /, "");
      updateTcNow(); nowSoon();
    }).catch(function () {});
  }
  // Ring at each deterministic track's position for the selected time (linear between track points).
  function updateTcNow() {
    var pts = state.tcTracks || [], t = curT(), groups = {}, out = [];
    pts.forEach(function (f) { var p = f.properties, k = p.model + p.storm; (groups[k] = groups[k] || []).push(f); });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k].sort(function (a, b) { return a.properties.lead_h - b.properties.lead_h; });
      for (var i = 0; i < g.length - 1; i++) {
        var a = g[i], b = g[i + 1], ta = Date.parse(a.properties.t), tb = Date.parse(b.properties.t);
        if (t >= ta && t <= tb) {
          var f = tb > ta ? (t - ta) / (tb - ta) : 0, ca = a.geometry.coordinates, cb = b.geometry.coordinates;
          out.push({ type: "Feature", properties: a.properties, geometry: { type: "Point", coordinates: [ca[0] + f * (cb[0] - ca[0]), ca[1] + f * (cb[1] - ca[1])] } });
          break;
        }
      }
    });
    setVectorData("tc_now", { type: "FeatureCollection", features: out });
    // Tracks grow with time: each line is cut at the selected time (the rest stays as a faint dotted guide).
    var all = (state.data.tc && state.data.tc.features) || [], trim = [];
    all.forEach(function (f) {
      var p = f.properties;
      if (f.geometry.type === "Point") { if (p.t_ms == null || p.t_ms <= t + 60000) trim.push(f); return; }
      var lead = typeof p.lead === "string" ? JSON.parse(p.lead) : p.lead, c = f.geometry.coordinates;
      if (!lead || lead.length !== c.length || p.t0 == null) { trim.push(f); return; }      // older files: draw whole
      var cut = [];
      for (var i = 0; i < c.length; i++) {
        var ti = p.t0 + lead[i] * 3600000;
        if (ti <= t) { cut.push(c[i]); continue; }
        if (i > 0) { var tp = p.t0 + lead[i - 1] * 3600000, fr = (t - tp) / (ti - tp); cut.push([c[i - 1][0] + fr * (c[i][0] - c[i - 1][0]), c[i - 1][1] + fr * (c[i][1] - c[i - 1][1])]); }
        break;
      }
      if (cut.length >= 2) trim.push({ type: "Feature", properties: p, geometry: { type: "LineString", coordinates: cut } });
    });
    setVectorData("tc_trim", { type: "FeatureCollection", features: trim });
  }
  function loadQuakes() {
    return getJSON("usgs_quakes", SRC.usgs_quakes.url).then(function (j) {
      setVectorData("quakes", j); setHealth("usgs_quakes", "ok", (j.features || []).length + " events"); nowSoon();
    }).catch(function () {});
  }

  // ---------- alerts list + stats ----------
  function renderAlerts() {
    var rows = [].concat(state.ctry !== "CA" ? state.alerts.US : [], state.ctry !== "US" ? state.alerts.CA : []), agg = {};
    rows.forEach(function (a) {
      var k = a.ctry + "|" + a.ev;
      if (!agg[k]) agg[k] = { ctry: a.ctry, ev: a.ev, col: a.col, rank: a.rank, n: 0 };
      agg[k].n++;
    });
    var list = Object.keys(agg).map(function (k) { return agg[k]; }).sort(function (a, b) { return a.rank - b.rank || b.n - a.n; });
    var h = state.health;
    if (!list.length) {
      var failed = (h.nws_alerts && h.nws_alerts.status === "bad") || (h.eccc_alerts && h.eccc_alerts.status === "bad");
      $("alertList").innerHTML = '<li class="muted">' + (failed ? "An alert feed failed. See Feed health." : "No active alerts.") + "</li>";
      return;
    }
    $("alertList").innerHTML = list.map(function (a) {
      return '<li data-ev="' + esc(a.ctry + "|" + a.ev) + '"><span class="sw2" style="background:' + esc(a.col) + '"></span><span>' + esc(a.ev) +
        ' <span class="c">' + esc(a.ctry) + '</span></span><span class="n">' + a.n + "</span></li>";
    }).join("");
  }
  $("alertList").addEventListener("click", function (e) {
    var li = e.target.closest("li[data-ev]"); if (!li) return;
    var parts = li.getAttribute("data-ev").split("|"), ctry = parts[0], ev = parts.slice(1).join("|");
    var fc = state.data[ctry === "US" ? "nws_alerts" : "eccc_alerts"]; if (!fc) return;
    var b = null;
    fc.features.forEach(function (f) {
      var name = ctry === "US" ? f.properties.event : f.properties._name; if (name !== ev || !f.geometry) return;
      eachCoord(f.geometry.coordinates, function (c) {
        if (!b) b = [c[0], c[1], c[0], c[1]];
        b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]);
      });
    });
    if (b) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, maxZoom: 8 });
  });
  function eachCoord(c, fn) { if (typeof c[0] === "number") fn(c); else c.forEach(function (x) { eachCoord(x, fn); }); }
  document.querySelectorAll(".seg button[data-ctry]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll(".seg button[data-ctry]").forEach(function (b) { b.classList.remove("on"); });
      btn.classList.add("on"); state.ctry = btn.getAttribute("data-ctry"); renderAlerts();
    });
  });
  function renderStats() {
    var us = state.alerts.US;
    var warn = us.filter(function (a) { return /Warning$/.test(a.ev); }).length;
    var tor = us.filter(function (a) { return a.ev === "Tornado Warning"; }).length;
    var watch = us.filter(function (a) { return /Watch$/.test(a.ev); }).length;
    var stats = [["US warnings", warn, warn > 0], ["Tornado warnings", tor, tor > 0], ["US watches", watch, false], ["Canada alerts", state.alerts.CA.length, false]];
    $("topstats").innerHTML = stats.map(function (s) { return '<div class="stat' + (s[2] ? " hot" : "") + '"><b>' + s[1] + "</b><span>" + esc(s[0]) + "</span></div>"; }).join("");
    var badge = $("alertCount"); badge.textContent = warn > 99 ? "99+" : String(warn); badge.title = warn + " active warnings"; badge.classList.toggle("zero", !warn);
    $("alertsBtn").title = warn + " US warnings, " + watch + " watches, " + state.alerts.CA.length + " Canada alerts";
    if (DEF.nws_alerts._on) renderLegend();
    nowSoon();
  }

  // ---------- clicks: popups on hazards, otherwise point report ----------
  var CLICKABLE = ["mx_f", "lsr_c", "gd_c", "gdh_c", "jp_f", "jp_t", "eu_f", "nhc_storms_c", "dat_l", "dat_f", "spc_pts", "spc_torn", "tc_pts", "hur_l", "fire_f", "ca_fire_pts", "ca_fire_f", "nws_alerts_fill", "eccc_alerts_fill", "spc_fill", "quakes_c", "tc_det", "tc_ghost", "loss_ev_c", "loss_ev_l", "nfhl_f"];
  map.on("click", function (e) {
    $("hint").hidden = true;
    if (window.ATMO && window.ATMO.clickGuard && window.ATMO.clickGuard(e)) return;   // the lab handled it
    var ids = CLICKABLE.filter(function (id) { return map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none"; });
    var f = ids.length ? map.queryRenderedFeatures(e.point, { layers: ids }) : [];
    if (f.length && f[0].layer.id === "dat_f") {
      // A click on a damage swath shows its surveyed path: the line it belongs to, or the nearest one.
      var near = map.queryRenderedFeatures([[e.point.x - 12, e.point.y - 12], [e.point.x + 12, e.point.y + 12]], { layers: ["dat_l"] });
      var g = String(f[0].properties.path_guid || "").replace(/[{}]/g, "").toLowerCase(), own = null;
      if (g) (state.data.hist_dat.features || []).some(function (x) { if (String(x.properties.globalid || "").replace(/[{}]/g, "").toLowerCase() === g) { own = x; return true; } });
      if (own) f = [{ layer: { id: "dat_l" }, properties: own.properties }]; else if (near.length) f = near;
    }
    // Points beat lines, lines beat areas: a storm report inside a warning opens the report.
    var rankT = function (x) { var t = x.layer.type || (map.getLayer(x.layer.id) || {}).type; return t === "circle" || t === "symbol" ? 0 : t === "line" ? 1 : 2; };
    if (f.length > 1) f = f.map(function (x, i) { return { x: x, i: i }; }).sort(function (a, b) { return rankT(a.x) - rankT(b.x) || a.i - b.i; }).map(function (o) { return o.x; });
    if (f.length && /^(nws|eccc)_alerts_fill$/.test(f[0].layer.id)) {
      var seen = {}, lid = f[0].layer.id;
      f[0]._others = f.filter(function (x) { return x.layer.id === lid; }).map(function (x) { return x.properties; }).filter(function (p) {
        var k = (p.event || p._name) + "|" + (p.ends || p.expires || ""); if (seen[k]) return false; seen[k] = 1; return true; }).slice(1);
    }
    if (f.length) { popupFor(f[0], e.lngLat); return; }
    openPoint(e.lngLat.lat, e.lngLat.lng);
  });
  CLICKABLE.forEach(function (id) {
    map.on("mouseenter", id, function () { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", id, function () { map.getCanvas().style.cursor = ""; });
  });
  // Popup text: what it is, the key details, and a link to the issuing agency's own page.
  var SPC_MEANING = { TSTM: "General thunderstorms: no severe storms expected.", MRGL: "Marginal (1 of 5): isolated severe storms possible.",
    SLGT: "Slight (2 of 5): scattered severe storms possible.", ENH: "Enhanced (3 of 5): numerous severe storms possible.",
    MDT: "Moderate (4 of 5): widespread severe storms likely.", HIGH: "High (5 of 5): widespread, long-lived or intense severe storms expected." };
  var NHC_CLASS = { TD: "Tropical depression", TS: "Tropical storm", HU: "Hurricane", STD: "Subtropical depression", STS: "Subtropical storm",
    PTC: "Potential tropical cyclone", PC: "Post-tropical cyclone", TY: "Typhoon" };
  function more(text, n) {
    text = String(text || "").trim(); if (!text) return "";
    if (text.length <= n) return "<p class='ptext'>" + esc(text) + "</p>";
    return "<details class='pmore'><summary>" + esc(text.slice(0, n).replace(/\s+\S*$/, "")) + "… <span>more</span></summary><p class='ptext'>" + esc(text) + "</p></details>";
  }
  function link(url, label) { return url ? "<a class='plink' href='" + esc(url) + "' target='_blank' rel='noopener noreferrer'>" + esc(label) + " ↗</a>" : ""; }
  function alsoHere(list) {
    if (!list || !list.length) return "";
    return "<p class='muted' style='margin-top:10px'>Also in effect here:</p><ul class='wlist'>" + list.slice(0, 8).map(function (q) {
      var end = q.ends || q.expires;
      return "<li><i style='background:" + esc(q._col || "#9db0c6") + "'></i>" + esc(q.event || q._name) + (end ? " <span class='muted'>until " + esc(new Date(end).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })) + "</span>" : "") + "</li>";
    }).join("") + "</ul>";
  }
  function popupFor(f, ll) {
    var p = f.properties || {}, h, links = [];
    var lat = ll.lat.toFixed(4), lon = ll.lng.toFixed(4);
    if (f.layer.id === "nws_alerts_fill") {
      var end = p.ends || p.expires;
      h = "<h3>" + esc(p.event) + "</h3><p class='muted'>" + esc(p.senderName || "") + (end ? " · until " + esc(new Date(end).toLocaleString()) : "") + "</p>" +
        "<p>" + esc(p.headline || "") + "</p>" + more(p.description, 260) + (p.instruction ? "<p><b>What to do:</b></p>" + more(p.instruction, 200) : "") +
        "<p class='muted'>" + esc(p.areaDesc || "") + "</p>" + alsoHere(f._others);
      if (p._url) links.push(link(p._url, "Alert text, NWS"));
      links.push(link("https://forecast.weather.gov/MapClick.php?lat=" + lat + "&lon=" + lon, "Forecast and full alert text, weather.gov"));
    } else if (f.layer.id === "eccc_alerts_fill") {
      h = "<h3>" + esc(p._name) + "</h3><p class='muted'>" + esc(p.area) + (p.expires ? " · expires " + esc(new Date(p.expires).toLocaleString()) : "") + "</p>" + more(p._text, 300) + alsoHere(f._others);
      links.push(link("https://weather.gc.ca/warnings/index_e.html", "All alerts, weather.gc.ca"));
    } else if (f.layer.id === "spc_fill") {
      h = "<h3>SPC day 1: " + esc(p.LABEL2 || p.LABEL || "") + "</h3><p>" + esc(SPC_MEANING[p.LABEL] || "") + "</p><p class='muted'>Valid " + esc(p.VALID || "") + " to " + esc(p.EXPIRE || "") + "</p>";
      links.push(link("https://www.spc.noaa.gov/products/outlook/day1otlk.html", "Day 1 outlook and discussion, SPC"));
    } else if (f.layer.id === "spc_pts" || f.layer.id === "spc_torn") {
      var tt = new Date(p.t), dayUTC = new Date(p.t - 12 * 3600000), dd = dayUTC.toISOString().slice(2, 10).replace(/-/g, "");
      var what = p.k === "torn" ? "Tornado" + (p.mag >= 0 ? ", EF" + p.mag : "") : p.k === "hail" ? "Hail, " + fmt(p.mag, 2) + " in" : "Wind" + (p.mag > 0 ? ", " + Math.round(p.mag) + " kt" : "");
      h = "<h3>" + esc(what) + (String(p.prelim) === "1" ? " <span class='tag'>preliminary</span>" : "") + "</h3><p class='muted'>" + esc(tt.toLocaleString()) + (p.where ? " · " + esc(p.where) : p.st ? " · " + esc(p.st) : "") + "</p>" +
        (p.k === "torn" && p.len > 0 ? "<p>Path " + esc(fmt(p.len, 1)) + " mi long, " + esc(Math.round(p.wid)) + " yd wide</p>" : "") +
        (p.inj > 0 || p.fat > 0 ? "<p>" + esc(p.inj) + " injured, " + esc(p.fat) + " killed</p>" : "") + more(p.note, 200);
      if (p.t > Date.parse("1995-01-01")) h += "<p><button type='button' class='chip' data-radar-at='" + Math.round(p.t) + "'>Radar at this time</button>" +
        (p.k === "torn" && p.t > Date.parse("2008-01-01") ? " <button type='button' class='chip' data-dat-day='" + utcDay(p.t) + "'>Surveyed paths that day</button>" : "") + "</p>";
      links.push(link(+dayUTC.getUTCFullYear() >= 2004 ? "https://www.spc.noaa.gov/climo/reports/" + dd + "_rpts.html" : "https://www.ncdc.noaa.gov/stormevents/", +dayUTC.getUTCFullYear() >= 2004 ? "All reports that day, SPC" : "NCEI Storm Events database"));
    } else if (f.layer.id === "hur_l") {
      var catTxt = p.cat >= 1 ? "Category " + p.cat : p.cat === 0.5 ? "Tropical storm" : "Tropical depression";
      h = "<h3>" + esc(p.name + " " + p.year) + "</h3><p>Peak " + esc(catTxt) + (p.maxkt ? ", " + esc(p.maxkt) + " kt" : "") + (p.minp ? ", " + esc(p.minp) + " hPa" : "") + "</p>" +
        (p.phase ? "<p class='muted'>" + esc((p.strength ? p.strength + " " : "") + (PHASE[p.phase] || p.phase)) + " season (Aug to Oct RONI " + esc(p.roni > 0 ? "+" : "") + esc(p.roni) + ")</p>" : "") +
        (p.lf ? "<p>US landfall: " + esc(p.lf) + "</p>" : "") + (window.WXLoss ? WXLoss.trackPopupHTML(p) : "");
      links.push(link("https://www.nhc.noaa.gov/data/tcr/index.php?season=" + p.year + "&basin=" + (p.basin === "atl" ? "atl" : "epac"), "NHC tropical cyclone reports, " + p.year));
    } else if (f.layer.id === "nfhl_f" && window.WXFlood) {
      h = "<h3>FEMA flood zone</h3><p>" + WXFlood.zoneHTML(p.c, p.z, p.sub) + "</p>" + (p.sub && p.c !== 2 ? "<p class='muted small'>FEMA subtype: " + esc(String(p.sub).toLowerCase()) + "</p>" : "") +
        "<p class='muted small'>FEMA National Flood Hazard Layer, effective map. <a href='" + WXFlood.mscLink(ll.lng, ll.lat) + "' target='_blank' rel='noopener noreferrer'>Official map page (FEMA Map Service Center) ↗</a></p>";
    } else if (/^loss_ev_/.test(f.layer.id) && window.WXLoss) {
      h = WXLoss.mapPopupHTML(p);
    } else if (f.layer.id === "eu_f") {
      var EC = state.euData && state.euData.countries && state.euData.countries[p.iso], LV = ["", "No warning", "Be aware", "Be prepared", "Take action"], LC = ["", "#3fb56a", "#ffe04a", "#ff9a1f", "#e8212b"];
      h = "<h3>" + esc(p.name) + " <span class='tag'>MeteoAlarm</span></h3>";
      if (!EC || !EC.n) h += "<p>No warnings in force.</p>";
      else {
        h += "<p class='muted'>" + esc(EC.n) + " warning" + (EC.n > 1 ? "s" : "") + " in force or coming, highest: " + esc(LV[EC.max]) + "</p><ul class='wlist'>" + EC.warnings.slice(0, 8).map(function (w) {
          return "<li><i style='background:" + LC[w.level] + "'></i><b>" + esc(w.type || w.event) + "</b> " + esc(LV[w.level].toLowerCase()) +
            "<br><span class='muted'>" + esc(w.onset ? new Date(w.onset).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "") + (w.expires ? " to " + esc(new Date(w.expires).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })) : "") +
            " · " + esc(w.n_areas + " area" + (w.n_areas > 1 ? "s" : "") + ": " + w.areas.slice(0, 3).join(", ") + (w.n_areas > 3 ? "…" : "")) + "</span></li>"; }).join("") + "</ul>";
        if (EC.n > 8) h += "<p class='muted'>…and " + (EC.n - 8) + " more.</p>";
      }
      links.push(link("https://meteoalarm.org/en/live/", "Region detail, MeteoAlarm"));
    } else if (f.layer.id === "mx_f") {
      var MX = state.mxData || { alerts: [] }, LVm = ["", "Minor", "Moderate", "Severe", "Extreme"], LCm = ["", "#7fc7ff", "#ffe04a", "#ff9a1f", "#e8212b"];
      var list = MX.alerts.filter(function (a, k) { return p.code === "poly" ? k === p._a : a.states.indexOf(p.code) > -1; });
      h = "<h3>" + esc(p.code === "poly" ? "Alert area" : p.name) + " <span class='tag'>SMN</span></h3>";
      if (!list.length) h += "<p>No SMN alerts in force for this state.</p>";
      else h += "<ul class='wlist'>" + list.slice(0, 8).map(function (a) {
        return "<li><i style='background:" + LCm[a.level] + "'></i><b>" + esc(a.event) + "</b> " + esc(LVm[a.level].toLowerCase()) + "<br><span class='muted'>" +
          esc(a.onset ? new Date(a.onset).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "") + (a.expires ? " to " + esc(new Date(a.expires).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })) : "") + "</span>" +
          (a.headline ? "<br>" + esc(a.headline) : "") + "</li>"; }).join("") + "</ul><p class='muted small'>As issued by SMN, in Spanish.</p>";
      links.push(link("https://smn.conagua.gob.mx/es/", "Servicio Meteorológico Nacional"));
    } else if (f.layer.id === "jp_f" || f.layer.id === "jp_t") {
      var here = map.queryRenderedFeatures(map.project(ll), { layers: ["jp_f", "jp_t"] }), JL = ["", "Advisory", "Warning", "Emergency warning"], JC = ["", "#f2e700", "#ff2a1a", "#b026ff"];
      var uniq = {}; here.forEach(function (x) { uniq[x.properties.ja] = x.properties; });
      h = "<h3>" + esc(p.region || "Japan") + " <span class='tag'>JMA</span></h3><ul class='wlist'>" + Object.keys(uniq).map(function (k) { var q = uniq[k];
        return "<li><i style='background:" + JC[q._lvl] + "'></i><b>" + esc(q.en) + "</b><br><span class='muted'>" + esc(q.ja) + (q.since ? " · since " + esc(new Date(q.since).toLocaleString()) : "") + "</span></li>"; }).join("") + "</ul>" +
        "<p class='note'>Names translated from the Japanese; JMA's own wording is shown under each.</p>";
      links.push(link("https://www.jma.go.jp/bosai/map.html#contents=warning&lang=en", "JMA warning map (English)"));
    } else if (f.layer.id === "gd_c" || f.layer.id === "gdh_c") {
      var GT = { EQ: "Earthquake", TC: "Tropical cyclone", FL: "Flood", VO: "Volcano", DR: "Drought", WF: "Wildfire" };
      h = "<h3>" + esc(p.name || GT[p.eventtype] || "Event") + " <span class='tag' style='background:" + (p.alertlevel === "Red" ? "#ff4d4d" : p.alertlevel === "Orange" ? "#ff9d2e" : "#3ddc84") + ";color:#170628'>" + esc(p.alertlevel || "") + "</span></h3>" +
        "<p class='muted'>" + esc(GT[p.eventtype] || p.eventtype) + (p.country ? " · " + esc(p.country) : "") + "</p>" +
        "<p>" + esc(p.from ? new Date(p.from).toLocaleDateString() : "") + (p.to && p.to !== p.from ? " to " + esc(new Date(p.to).toLocaleDateString()) : "") + "</p>" +
        (p.sev ? "<p>" + esc(p.sev) + "</p>" : "") +
        "<p class='note'>GDACS alert levels estimate likely humanitarian impact from the event's size and the people exposed: red means international help may be needed.</p>";
      links.push(link(p.report || ("https://www.gdacs.org/report.aspx?eventid=" + encodeURIComponent(p.eventid) + "&eventtype=" + encodeURIComponent(p.eventtype)), "Event report, GDACS"));
    } else if (f.layer.id === "dat_l" || f.layer.id === "dat_f") {
      var st = p.starttime || p.stormdate, en = p.endtime;
      h = "<h3>Tornado, " + esc(p.efscale || "EFU") + " <span class='tag'>NWS survey</span></h3><p class='muted'>" + esc(st ? new Date(st).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "") +
        (en && st && en > st ? " to " + esc(new Date(en).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })) : "") + (p.wfo ? " · NWS " + esc(String(p.wfo).toUpperCase()) : "") + "</p>";
      if (f.layer.id === "dat_f") h += "<p>Damage swath rated " + esc(p.efscale) + ". Click the path line for the full survey.</p>";
      else h += (p.length > 0 ? "<p>Path " + esc(fmt(p.length, 1)) + " mi long" + (p.width > 0 ? ", up to " + esc(Math.round(p.width)) + " yd wide" : "") + (p.maxwind > 0 ? ", peak wind about " + esc(p.maxwind) + " mph" : "") + "</p>" : "") +
        (p.injuries > 0 || p.fatalities > 0 ? "<p>" + esc(p.injuries || 0) + " injured, " + esc(p.fatalities || 0) + " killed</p>" : "") + more(p.comments, 260);
      if (st && st > Date.parse("1995-01-01")) h += "<p><button type='button' class='chip' data-radar-at='" + Math.round(st) + "'>Radar at this time</button></p>";
      h += "<p class='note'>Preliminary survey data; official figures are in NCEI Storm Data.</p>";
      links.push(link("https://apps.dat.noaa.gov/stormdamage/damageviewer/", "NWS Damage Viewer"));
    } else if (f.layer.id === "ca_fire_f") {
      var ha = +p.ha || 0, area = ha ? esc(Math.round(ha).toLocaleString()) + " ha (" + esc(Math.round(ha * 2.471).toLocaleString()) + " acres)" : "";
      if (p._k === "burn") h = "<h3>Burned area, " + esc(p.year) + "</h3><p>" + area + "</p><p class='note'>National Burned Area Composite: mapped from satellite imagery and agency records after the season.</p>";
      else h = "<h3>Fire perimeter estimate" + (p.prov ? " <span class='tag'>" + esc(p.prov) + "</span>" : "") + "</h3><p>" + area + "</p>" +
        (p.first ? "<p class='muted'>Hotspots from " + esc(new Date(p.first).toLocaleDateString()) + (p.last ? " to " + esc(new Date(p.last).toLocaleDateString()) : "") + "</p>" : "") +
        "<p class='note'>Estimated from satellite hotspots, so edges are approximate.</p>";
      links.push(link("https://cwfis.cfs.nrcan.gc.ca/interactive-map", "Canadian fire map, CWFIS"));
    } else if (f.layer.id === "ca_fire_pts") {
      var STG = { OC: "Out of control", BH: "Being held", UC: "Under control", EX: "Out", MON: "Monitored", MOD: "Modified response" };
      h = "<h3>" + esc(p.name ? "Fire " + p.name : "Wildfire") + (p.agency ? " <span class='tag'>" + esc(p.agency) + "</span>" : "") + "</h3>" +
        "<p>" + (p.ha ? esc(Math.round(p.ha).toLocaleString()) + " ha (" + esc(Math.round(p.ha * 2.471).toLocaleString()) + " acres)" : "Size not reported") + (p.st ? " · " + esc(STG[p.st] || p.st) : "") + "</p>" + (p.resp ? "<p class='muted'>Response: " + esc(({ FUL: "full suppression", MOD: "modified", MON: "monitored" })[p.resp.toUpperCase()] || p.resp) + "</p>" : "") +
        (p.start ? "<p class='muted'>Started " + esc(new Date(isNaN(+p.start) ? p.start : +p.start).toLocaleDateString()) + "</p>" : "");
      links.push(link("https://cwfis.cfs.nrcan.gc.ca/interactive-map", "Canadian fire map, CWFIS"));
    } else if (f.layer.id === "fire_f") {
      h = "<h3>" + esc(p.name) + "</h3><p>" + (p.acres ? esc(Math.round(p.acres).toLocaleString()) + " acres" : "") + (p.cont != null ? ", " + esc(p.cont) + "% contained" : "") + "</p>" +
        (p.disc ? "<p class='muted'>" + (isNaN(+p.disc) ? esc(p.disc) : "Discovered " + esc(new Date(+p.disc).toLocaleDateString())) + "</p>" : p.year ? "<p class='muted'>" + esc(p.year) + "</p>" : "");
      links.push(link("https://inciweb.wildfire.gov/", "Incident information, InciWeb"));
    } else if (f.layer.id === "lsr_c") {
      var tw = String(p.tt || "Report").toLowerCase().replace(/\btstm\b/, "thunderstorm").replace(/\bwnd\b/, "wind").replace(/\bgst\b/, "gust").replace(/\bdmg\b/, "damage");
      h = "<h3>" + esc(tw.charAt(0).toUpperCase() + tw.slice(1)) + (p.mag ? ", " + esc(p.mag) + " " + esc(String(p.unit || "").toLowerCase()) : "") + "</h3><p>" +
        esc([p.city, p.county ? p.county + " County" : "", p.st].filter(Boolean).join(", ")) + "<br>" + esc(p.t ? new Date(p.t).toLocaleString() : "") + "</p>" +
        (p.src ? "<p class='muted'>Reported by " + esc(String(p.src).toLowerCase()) + (p.wfo ? " · NWS " + esc(p.wfo) : "") + ". Preliminary.</p>" : "") + more(p.rmk, 180);
      links.push(link("https://mesonet.agron.iastate.edu/lsr/", "Storm report viewer, Iowa Environmental Mesonet"));
      if (p.t) links.push(link("https://www.spc.noaa.gov/exper/archive/event.php?date=" + new Date(Date.parse(p.t) - 12 * 3600000).toISOString().slice(0, 10).replace(/-/g, ""), "SPC events page for the day"));
    } else if (f.layer.id === "nhc_storms_c") {
      h = "<h3>" + esc((NHC_CLASS[p.classification] || p.classification || "") + " " + (p.name || "")) + "</h3>" +
        "<p>" + (p.intensity ? esc(p.intensity) + " kt" : "") + (p.pressure ? ", " + esc(p.pressure) + " hPa" : "") +
        (p.movementDir != null ? "<br>Moving " + esc(p.movementDir) + "° at " + esc(p.movementSpeed) + " kt" : "") + "</p>" +
        "<p class='muted'>Updated " + esc(p.lastUpdate ? new Date(p.lastUpdate).toLocaleString() : "") + "</p>";
      links.push(link(p.graphics, "Storm page: cone, warnings, wind"), link(p.advisory, "Public advisory"), link(p.discussion, "Forecast discussion"));
    } else if (/^tc_(pts|det|ghost)$/.test(f.layer.id)) {
      var gen = String(p.genesis) === "true";
      var nm = p.model + " " + p.storm + (p.name ? " " + p.name : "") + (gen ? " (developing low)" : "");
      h = "<h3>" + esc(nm) + "</h3><p class='muted'>Run " + esc(p.init || "") + (p.kind === "ens" ? ", ensemble member " + esc(p.member) : "") + "</p>" +
        (p.t ? "<p>" + esc(new Date(p.t).toLocaleString()) + " (+" + esc(p.lead_h) + " h)<br>" + (p.wind_kt != null ? esc(p.wind_kt) + " kt, " + esc(p.cat) : "") + (p.mslp_hpa != null ? ", " + esc(p.mslp_hpa) + " hPa" : "") + "</p>"
          : (p.maxwind_kt != null ? "<p>Peak " + esc(p.maxwind_kt) + " kt</p>" : "")) +
        "<p class='muted'>" + (gen ? "A low the model develops before any warning centre has named it: a signal, not a forecast of an official storm."
          : "Model guidance, not an official forecast. NHC's forecast is the cone on the NHC layer.") + "</p>";
      if (window.WXLoss && !gen) {
        var trk = (state.tcTracks || []).filter(function (q) { var r = q.properties; return r.model === p.model && r.storm === p.storm && r.kind !== "ens"; })
          .sort(function (x, y) { return x.properties.lead_h - y.properties.lead_h; }).map(function (q) { return q.geometry.coordinates; });
        var aid = "an" + Math.random().toString(36).slice(2, 8);
        h += "<div class='lpopsec'><b>This track against history</b><div id='" + aid + "'><p class='muted small'>Finding the closest past storms…</p></div></div>";
        WXLoss.analogs(trk).then(function (list) { var el = document.getElementById(aid); if (el) el.innerHTML = WXLoss.analogHTML(list); }).catch(function () { var el = document.getElementById(aid); if (el) el.innerHTML = "<p class='muted small'>Loss record not available.</p>"; });
      }
      var st = (state.tcStorms || []).filter(function (s) { return s.id && s.id.slice(2, 4) === String(p.storm).slice(0, 2) && "LEC".indexOf(String(p.storm).slice(-1)) > -1 && s.id.slice(0, 2) === ({ L: "al", E: "ep", C: "cp" })[String(p.storm).slice(-1)]; })[0];
      links.push(st ? link(st.graphics, "NHC storm page") : link("https://www.nhc.noaa.gov/gtwo.php", "NHC tropical weather outlook"));
    } else {
      h = "<h3>M" + esc(fmt(p.mag, 1)) + "</h3><p>" + esc(p.place) + "</p><p class='muted'>" + esc(new Date(p.time).toLocaleString()) + (p.tsunami ? " · tsunami flag set" : "") + "</p>";
      links.push(link(p.url, "Event page, USGS"));
    }
    h += hook("popupHooks", f, ll);
    h += "<p class='plinks'>" + links.filter(Boolean).join("") + "</p>";
    h += '<p><button type="button" class="chip" id="popPoint">Point report here</button></p>';
    var pop = new maplibregl.Popup({ maxWidth: "340px" }).setLngLat(ll).setHTML(h).addTo(map);
    var b = pop.getElement().querySelector("#popPoint");
    if (b) b.addEventListener("click", function () { pop.remove(); openPoint(ll.lat, ll.lng); });
  }

  // ---------- point report (unchanged logic from v0.1) ----------
  var pin = null;
  $("closePoint").addEventListener("click", function () { $("point").hidden = true; document.body.classList.remove("pt-open"); if (pin) { pin.remove(); pin = null; } updateLink(); });
  function openPoint(lat, lon, label) {
    lat = Math.round(lat * 100) / 100; lon = Math.round(((lon + 540) % 360 - 180) * 100) / 100;
    $("hint").hidden = true;
    if (pin) pin.remove();
    var el = document.createElement("div");
    el.style.cssText = "width:14px;height:14px;border-radius:50%;background:#b45cff;border:2px solid #fff;box-shadow:0 0 0 2px rgba(0,0,0,.3)";
    pin = new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
    state.point = { lat: lat, lon: lon, fc: null, nws: null, climo: null, err: {}, chart: "gust", label: label || (savedIdx(lat, lon) >= 0 ? state.places[savedIdx(lat, lon)].name : null) };
    $("point").hidden = false; document.body.classList.add("pt-open"); renderPoint(); updateLink();
    if (window.innerWidth <= 900) {
      $("point").classList.remove("full"); $("ptGrab").setAttribute("aria-expanded", "false");
      map.easeTo({ center: [lon, lat], offset: [0, -map.getContainer().clientHeight * 0.26], duration: 450 });
    }
    var P = state.point;
    getJSON("openmeteo_forecast", SRC.openmeteo_forecast.url + "?latitude=" + lat + "&longitude=" + lon +
      "&current=temperature_2m,wind_speed_10m,wind_gusts_10m,precipitation&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max&timezone=auto&forecast_days=7")
      .then(function (j) { if (state.point === P) { P.fc = j; renderPoint(); } })
      .catch(function () { if (state.point === P) { P.err.fc = true; renderPoint(); } });
    loadModelCompare(P);
    getJSON("nws_points", SRC.nws_points.url.replace("{lat}", lat).replace("{lon}", lon)).then(function (j) {
      var pr = j.properties || {}, rl = pr.relativeLocation && pr.relativeLocation.properties;
      P.nws = { city: pick(rl, ["city"]), st: pick(rl, ["state"]), office: pr.cwa, periods: null, county: String(pr.county || "").split("/").pop(), zone: String(pr.forecastZone || "").split("/").pop() };
      if (P.loss && !P.loss.stc) P.loss = null;   // look again now the county is known
      renderPoint();
      return pr.forecast ? fetchRetry(pr.forecast, 3) : null;
    }).then(function (f) {
      if (f && state.point === P && P.nws) { P.nws.periods = (f.properties && f.properties.periods || []).slice(0, 4); renderPoint(); }
    }).catch(function () { if (state.point === P) { P.err.nws = true; setHealth("nws_points", "ok", "no NWS forecast at last point"); renderPoint(); } });
    loadClimo(P);
    loadACIS(P);
    var ek = "ext." + lat.toFixed(1) + "," + lon.toFixed(1), ext = cacheGet(ek);
    if (ext) { P.ext = ext; renderPoint(); }
  }

  // ---------- GFS vs ECMWF at the point (Open-Meteo, hourly, 7 days) ----------
  function loadModelCompare(P) {
    getJSON("openmeteo_forecast", SRC.openmeteo_forecast.url + "?latitude=" + P.lat + "&longitude=" + P.lon +
      "&hourly=temperature_2m,precipitation,wind_gusts_10m&models=gfs_seamless,ecmwf_ifs025&timezone=auto&forecast_days=7")
      .then(function (j) { if (state.point === P) { P.mc = j; renderPoint(); } })
      .catch(function () { if (state.point === P) { P.err.mc = true; renderPoint(); } });
  }
  state.mcVar = "t";
  function modelCompareHTML(P, imp) {
    var h = "<h3>GFS vs ECMWF, hour by hour</h3>";
    if (P.err.mc) return h + "<p class='err'>Model comparison did not load.</p>";
    if (!P.mc || !P.mc.hourly) return h + "<p class='loading'>Loading both models…</p>";
    var H = P.mc.hourly, v = state.mcVar, u = C.U.label(imp);
    var spec = { t: ["temperature_2m", "Temperature", function (x) { return imp ? x * 1.8 + 32 : x; }, u.t],
      p: ["precipitation", "Rain, running total", null, u.p], g: ["wind_gusts_10m", "Gusts", function (x) { return imp ? x / 1.609 : x; }, imp ? "mph" : "km/h"] }[v];
    function series(model, color, name) {
      var arr = H[spec[0] + "_" + model]; if (!arr) return null;
      var run = 0, pts = arr.map(function (x, i) {
        if (x == null) return [i, null];
        if (v === "p") { run += imp ? x / 25.4 : x; return [i, run]; }
        return [i, spec[2](x)];
      });
      return { name: name, color: color, width: 2, points: pts };
    }
    var ss = [series("gfs_seamless", "#5ebaff", "GFS"), series("ecmwf_ifs025", "#d9a6ff", "ECMWF")].filter(Boolean);
    var ticks = []; (H.time || []).forEach(function (t, i) { if (/T00:00$/.test(t)) ticks.push([i, new Date(t).toLocaleDateString(undefined, { weekday: "short" })]); });
    var tabs = [["t", "Temperature"], ["p", "Rain"], ["g", "Gusts"]].map(function (x) { return "<button type='button' class='chip" + (x[0] === v ? " on" : "") + "' data-mc='" + x[0] + "'>" + x[1] + "</button>"; }).join(" ");
    h += "<div class='mctabs'>" + tabs + "</div>";
    if (!ss.length) return h + "<p class='muted'>Neither model covers this point.</p>";
    var all = []; ss.forEach(function (s) { s.points.forEach(function (p) { if (p[1] != null) all.push(p[1]); }); });
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
    if (v !== "t") lo = 0;
    h += WXCharts.lines(ss, { height: 190, legendRight: true, xTicks: ticks, yMin: lo, yMax: hi + (hi - lo) * 0.05 + (v === "p" ? 0.01 : 0), yFmt: function (g) { return v === "p" ? (imp ? g.toFixed(2) : g.toFixed(0)) : Math.round(g); },
      yTicks: [lo, (lo + hi) / 2, hi].map(function (g) { return Math.round(g * (v === "p" ? 100 : 1)) / (v === "p" ? 100 : 1); }), label: spec[1] + " (" + spec[3] + ")" });
    var tot = ss.map(function (s) { var last = s.points.filter(function (p) { return p[1] != null; }).pop(); return last ? s.name + " " + (imp ? last[1].toFixed(2) : last[1].toFixed(0)) + " " + spec[3] : ""; }).filter(Boolean);
    h += "<p class='note'>" + (v === "p" ? "7-day totals: " + esc(tot.join(", ")) + ". " : "") + "Where the lines split, the forecast is less certain. Data: Open-Meteo (NOAA GFS, ECMWF IFS).</p>";
    return h;
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-mc]"); if (!b) return;
    state.mcVar = b.getAttribute("data-mc"); renderPoint();
  });

  // ---------- ACIS station records (the data behind xmACIS and NOWData) ----------
  // Relayed by worker.mjs at /api/acis/ (same origin, edge-cached 6 h). US stations only.
  function acisGet(svc, params) {
    return getJSON("acis", SRC.acis.url + svc + "?params=" + encodeURIComponent(JSON.stringify(params)), 30000)
      .then(function (j) { if (j && j.error) throw new Error(j.error); return j; });
  }
  function kmBetween(a, b, c, d) {
    var r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return Math.sqrt(x * x + y * y) * 6371;
  }
  function pickStation(list, lat, lon) {
    var recent = Date.now() - 400 * 864e5, out = [];
    (list || []).forEach(function (s) {
      var vr = s.valid_daterange || [], mx = vr[0] || [], mn = vr[1] || [];
      if (!s.ll || mx.length < 2 || mn.length < 2 || !s.sids || !s.sids.length) return;
      var start = Math.max(Date.parse(mx[0]), Date.parse(mn[0])), end = Math.min(Date.parse(mx[1]), Date.parse(mn[1]));
      if (!(end > recent)) return;
      var yrs = (end - start) / 3.156e10, km = kmBetween(lat, lon, s.ll[1], s.ll[0]);
      out.push({ s: s, yrs: yrs, km: km, score: km - Math.min(yrs, 100) * 0.6 - (yrs >= 30 ? 25 : 0) });
    });
    out.sort(function (a, b) { return a.score - b.score; });
    return out[0] || null;
  }
  function acisPair(x) {   // first [value, "YYYY-MM-DD"] pair in a nested smry reply
    if (!Array.isArray(x)) return null;
    if (x.length >= 2 && typeof x[1] === "string" && /^\d{4}-\d{2}-\d{2}/.test(x[1]) && !Array.isArray(x[0])) return [x[0], x[1]];
    for (var i = 0; i < x.length; i++) { var p = acisPair(x[i]); if (p) return p; }
    return null;
  }
  function acisNum(v) { if (v === "T") return 0.001; var n = parseFloat(v); return isFinite(n) ? n : null; }
  function loadACIS(P) {
    var when = new Date(state.anchor || Date.now()), md = String(when.getMonth() + 1).padStart(2, "0") + "-" + String(when.getDate()).padStart(2, "0");
    P.acis = { md: md, day: isoDay(when), past: !!state.anchor };
    function meta(d) {
      return acisGet("StnMeta", { bbox: [P.lon - d, P.lat - d * 0.75, P.lon + d, P.lat + d * 0.75].map(function (v) { return v.toFixed(2); }).join(","),
        elems: "maxt,mint", meta: "name,sids,ll,state,valid_daterange" });
    }
    meta(0.5).then(function (j) { return pickStation(j.meta, P.lat, P.lon) || meta(1.5).then(function (k) { return pickStation(k.meta, P.lat, P.lon); }); })
      .then(function (st) {
        if (state.point !== P) return;
        if (!st) { P.acis.none = true; renderPoint(); return; }
        P.acis.st = { name: st.s.name, state: st.s.state, km: st.km, yrs: st.yrs, sid: st.s.sids[0] }; renderPoint();
        var g = ["year", md, md], rec = function (name, reduce) { return { name: name, interval: "dly", duration: "dly", smry: { reduce: reduce, add: "date" }, smry_only: 1, groupby: g }; };
        var recs = acisGet("StnData", { sid: P.acis.st.sid, sdate: "por", edate: "por", meta: "name", elems: [rec("maxt", "max"), rec("maxt", "min"), rec("mint", "min"), rec("mint", "max"), rec("pcpn", "max"), rec("snow", "max")] });
        var day = acisGet("StnData", { sid: P.acis.st.sid, sdate: P.acis.day, edate: P.acis.day,
          elems: [{ name: "maxt", normal: "1" }, { name: "mint", normal: "1" }, { name: "pcpn", normal: "1" }, "maxt", "mint", "pcpn", "snow"] });
        return Promise.all([recs, day.catch(function () { return null; })]).then(function (r) {
          if (state.point !== P) return;
          var sm = r[0].smry || [];
          P.acis.rec = ["hiMax", "loMax", "loMin", "hiMin", "pcpn", "snow"].reduce(function (o, k, i) { o[k] = acisPair(sm[i]); return o; }, {});
          var row = r[1] && r[1].data && r[1].data[0];
          if (row) P.acis.day = { nMax: acisNum(row[1]), nMin: acisNum(row[2]), nP: acisNum(row[3]), max: acisNum(row[4]), min: acisNum(row[5]), p: row[6], sn: row[7] };
          else P.acis.day = null;
          renderPoint();
        });
      })
      .catch(function () { if (state.point === P) { P.err.acis = true; renderPoint(); } });
  }
  function acisHTML(P, imp) {
    var A = P.acis; if (!A) return "";
    var title = "<h3>Station records for " + esc(new Date(2001, +A.md.slice(0, 2) - 1, +A.md.slice(3)).toLocaleDateString(undefined, { month: "long", day: "numeric" })) + "</h3>";
    if (P.err.acis) return title + "<p class='err'>Station records (ACIS) did not load. See Feed health.</p>";
    if (A.none) return title + "<p class='muted'>No long-running ACIS station within about 150 km. Station records cover the US and its territories.</p>";
    if (!A.st) return title + "<p class='loading'>Finding the nearest long-record station…</p>";
    var u = C.U.label(imp);
    function T(v) { var n = acisNum(v); return n === null ? "M" : fmt(imp ? n : (n - 32) * 5 / 9) + "°"; }
    function Pq(v) { if (v === "T") return "trace"; var n = acisNum(v); return n === null ? "M" : (imp ? n.toFixed(2) : fmt(n * 25.4, n * 25.4 < 10 ? 1 : 0)) + " " + u.p; }
    function S(v) { if (v === "T") return "trace"; var n = acisNum(v); return n === null ? "M" : (imp ? n.toFixed(1) + " in" : fmt(n * 2.54, 0) + " cm"); }
    function cell(pair, f) { return pair ? "<b>" + f(pair[0]) + "</b> <span class='muted'>" + esc(pair[1].slice(0, 4)) + "</span>" : "<span class='muted'>…</span>"; }
    var h = title + "<p class='pt-sub'>" + esc(A.st.name + (A.st.state ? ", " + A.st.state : "")) + " · " + esc(fmt(imp ? A.st.km / 1.609 : A.st.km)) + (imp ? " mi" : " km") + " away · " + esc(fmt(A.st.yrs)) + " years of record</p>";
    if (!A.rec) return h + "<p class='loading'>Loading records…</p>";
    var R = A.rec, D = A.day;
    h += "<table class='rec'><tr><th></th><th>Record</th><th>Opposite record</th>" + (D ? "<th>Normal</th>" : "") + "</tr>" +
      "<tr><td>High</td><td>" + cell(R.hiMax, T) + "</td><td>" + cell(R.loMax, T) + " <span class='muted'>coldest</span></td>" + (D ? "<td>" + T(D.nMax) + "</td>" : "") + "</tr>" +
      "<tr><td>Low</td><td>" + cell(R.loMin, T) + "</td><td>" + cell(R.hiMin, T) + " <span class='muted'>warmest</span></td>" + (D ? "<td>" + T(D.nMin) + "</td>" : "") + "</tr>" +
      "<tr><td>Precip</td><td>" + cell(R.pcpn, Pq) + "</td><td></td>" + (D ? "<td>" + Pq(D.nP) + "</td>" : "") + "</tr>" +
      "<tr><td>Snow</td><td>" + cell(R.snow, S) + "</td><td></td>" + (D ? "<td></td>" : "") + "</tr></table>";
    if (D && A.past && (D.max !== null || D.min !== null)) h += "<p>Observed on " + esc(A.day) + ": high <b>" + T(D.max) + "</b>, low <b>" + T(D.min) + "</b>, precip <b>" + Pq(D.p) + "</b>" + (D.sn && D.sn !== "M" ? ", snow <b>" + S(D.sn) + "</b>" : "") + ".</p>";
    h += "<p class='note'>Daily records over the station's full period of record (year shown is the first time it happened); normals 1991–2020. Data: NOAA Regional Climate Centers, ACIS." +
      (A.past ? " Shown for the archive date on the timeline." : "") + "</p>";
    h += "<p class='plinks'>" + link("https://xmacis.rcc-acis.org/", "xmACIS (pick this station for full tables)") +
      (P.nws && P.nws.office ? link("https://www.weather.gov/wrh/climate?wfo=" + String(P.nws.office).toLowerCase(), "NWS NOWData, " + P.nws.office) : "") + "</p>";
    return h;
  }

  // ---------- ERA5 climatology, sized to Open-Meteo's free limits ----------
  // Open-Meteo counts every 2 weeks of data per location as one call (600 a minute, 10,000 a day).
  // A full 1991 to 2020 pull is about 780 calls, so the 7-day percentiles use one 23-day window
  // per year instead (about 50 calls). The annual-maximum chart needs whole years and loads only
  // on request. Results are cached in this browser for 30 days.
  var CLIMO_VARS = "temperature_2m_max,precipitation_sum,wind_gusts_10m_max";
  function cacheGet(k) {
    try { var v = JSON.parse(localStorage.getItem("uziwx.c." + k)); return v && Date.now() - v.at < 30 * 864e5 ? v.d : null; } catch (e) { return null; }
  }
  function cachePut(k, d) {
    try { localStorage.setItem("uziwx.c." + k, JSON.stringify({ at: Date.now(), d: d })); }
    catch (e) { try { Object.keys(localStorage).filter(function (x) { return x.indexOf("uziwx.c.") === 0; }).forEach(function (x) { localStorage.removeItem(x); }); } catch (e2) { /* ignore */ } }
  }
  function isoDay(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function runBatched(jobs, size) {
    var out = new Array(jobs.length), i = 0;
    function worker() { if (i >= jobs.length) return Promise.resolve(); var k = i++; return jobs[k]().then(function (r) { out[k] = r; return worker(); }); }
    var ws = []; for (var w = 0; w < size; w++) ws.push(worker());
    return Promise.all(ws).then(function () { return out; });
  }
  // Shared 30-year series from the Worker (stored once per 0.1° cell for everyone, see worker.mjs).
  // Gives the percentile windows for any date and the 30-year extremes in one go. If the Worker's daily
  // budget for new places is used up, the page falls back to small direct requests from this browser.
  var era5Mem = {};
  function sharedERA5(P) {
    var k = P.lat.toFixed(1) + "," + P.lon.toFixed(1);
    if (!era5Mem[k]) era5Mem[k] = fetch("api/era5?lat=" + P.lat.toFixed(1) + "&lon=" + P.lon.toFixed(1))
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) { if (!j.daily || !j.daily.time) throw new Error("bad reply"); return j.daily; })
      .catch(function (e) { delete era5Mem[k]; throw e; });
    return era5Mem[k];
  }
  function extremesFrom(d) {
    var g = C.annualMax(d.time, d.wind_gusts_10m_max), r = C.annualMax(d.time, d.precipitation_sum), yrs = Object.keys(g).sort();
    return { yrs: yrs, gust: yrs.map(function (y) { return g[y]; }), rain: yrs.map(function (y) { return r[y]; }) };
  }
  function loadClimo(P) {
    if (!P.ext) P.extLoading = true;
    sharedERA5(P).then(function (d) {
      P.extLoading = false;
      setHealth("openmeteo_archive", "ok", "30 years, shared cache");
      if (state.point !== P) return;
      P.climo = d; P.ext = extremesFrom(d); P.extShared = true; renderPoint();
    }).catch(function () { P.extLoading = false; if (state.point === P) { renderPoint(); loadClimoDirect(P); } });
  }
  function loadClimoDirect(P) {
    var today = new Date(), md = (today.getMonth() + 1) + "-" + today.getDate();
    var key = "win." + P.lat.toFixed(1) + "," + P.lon.toFixed(1) + "." + md;
    var hit = state.climoCache[key] || cacheGet(key);
    if (hit) { P.climo = hit; renderPoint(); return; }
    var jobs = [];
    for (var y = 1991; y <= 2020; y++) (function (y) {
      var a = new Date(y, today.getMonth(), today.getDate() - 8), b = new Date(y, today.getMonth(), today.getDate() + 14);
      jobs.push(function () {
        return getJSON("openmeteo_archive", SRC.openmeteo_archive.url + "?latitude=" + P.lat + "&longitude=" + P.lon +
          "&start_date=" + isoDay(a) + "&end_date=" + isoDay(b) + "&daily=" + CLIMO_VARS + "&timezone=auto", 30000).then(function (j) { return j.daily; });
      });
    })(y);
    runBatched(jobs, 4).then(function (parts) {
      var m = { time: [], temperature_2m_max: [], precipitation_sum: [], wind_gusts_10m_max: [] };
      parts.forEach(function (d) { Object.keys(m).forEach(function (k) { m[k] = m[k].concat(d[k] || []); }); });
      state.climoCache[key] = m; cachePut(key, m);
      setHealth("openmeteo_archive", "ok", "30 windows loaded");
      if (state.point === P) { P.climo = m; renderPoint(); }
    }).catch(function (e) {
      if (state.point === P) { P.err.climo = e && e.status === 429 ? "limit" : true; renderPoint(); }
    });
  }
  function loadExtremes(P) {
    P.extLoading = true; renderPoint();
    sharedERA5(P).then(function (d) {
      P.extLoading = false; if (state.point !== P) return;
      P.climo = P.climo || d; P.ext = extremesFrom(d); renderPoint();
    }).catch(function () { loadExtremesDirect(P); });
  }
  function loadExtremesDirect(P) {
    getJSON("openmeteo_archive", SRC.openmeteo_archive.url + "?latitude=" + P.lat + "&longitude=" + P.lon +
      "&start_date=1991-01-01&end_date=2020-12-31&daily=precipitation_sum,wind_gusts_10m_max&timezone=auto", 60000)
      .then(function (j) {
        var d = j.daily, g = C.annualMax(d.time, d.wind_gusts_10m_max), r = C.annualMax(d.time, d.precipitation_sum), yrs = Object.keys(g).sort();
        var ext = { yrs: yrs, gust: yrs.map(function (y) { return g[y]; }), rain: yrs.map(function (y) { return r[y]; }) };
        cachePut("ext." + P.lat.toFixed(1) + "," + P.lon.toFixed(1), ext);
        P.ext = ext; P.extLoading = false; if (state.point === P) renderPoint();
      })
      .catch(function (e) { P.extLoading = false; P.err.ext = e && e.status === 429 ? "limit" : true; if (state.point === P) renderPoint(); });
  }
  function pctColor(p) {
    if (p === null) return "#3a5370";
    if (p >= 95) return "#ff4d4d"; if (p >= 80) return "#ff9a4d"; if (p <= 5) return "#4d7bff"; if (p <= 20) return "#7fb3ff";
    return "#9db0c6";
  }
  function ordinal(n) { n = Math.round(n); var s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
  function renderPoint() {
    var P = state.point; if (!P) return;
    var imp = state.imp, u = C.U.label(imp), h = "";
    var title = P.label || (P.nws && P.nws.city ? P.nws.city + ", " + P.nws.st : (P.fc && P.fc.timezone ? P.fc.timezone.replace(/_/g, " ").split("/").pop() + " area" : "Selected point"));
    P.title = title;
    var saved = savedIdx(P.lat, P.lon) >= 0;
    h += '<h2 class="pt-h">' + esc(title) + ' <button type="button" class="star' + (saved ? " on" : "") + '" id="savePlace" aria-pressed="' + saved + '" title="' + (saved ? "Remove from saved places" : "Save this place") + '">' + (saved ? "★" : "☆") + "</button></h2>";
    h += '<p class="pt-sub">' + esc(P.lat.toFixed(2) + "°, " + P.lon.toFixed(2) + "°") + (P.nws && P.nws.office ? " · NWS " + esc(P.nws.office) : "") +
      (P.fc ? " · grid elev " + esc(fmt(imp ? P.fc.elevation * 3.281 : P.fc.elevation)) + (imp ? " ft" : " m") : "") + "</p>";
    if (P.fc) {
      var cur = P.fc.current || {}, d = P.fc.daily;
      h += '<div class="now"><div class="t">' + fmt(C.U.temp(cur.temperature_2m, imp)) + u.t + '</div><div class="d">Wind ' + fmt(C.U.wind(cur.wind_speed_10m, imp)) + " " + u.w +
        ", gusts " + fmt(C.U.wind(cur.wind_gusts_10m, imp)) + " " + u.w + "<br>Open-Meteo, now</div></div>";
      var pcts = d.time.map(function (t, i) { return P.climo ? C.pctRank(C.windowValues(P.climo.time, P.climo.temperature_2m_max, t, 7), d.temperature_2m_max[i]) : null; });
      h += "<h3>Next 7 days vs 1991–2020 climate</h3><div class='days'>" + d.time.map(function (t, i) {
        var dn = new Date(t + "T12:00:00").toLocaleDateString(undefined, { weekday: "short" }), p = pcts[i];
        return '<div class="day"><div class="dn">' + esc(dn) + '</div><div class="hi">' + fmt(C.U.temp(d.temperature_2m_max[i], imp)) + '°</div><div class="muted">' +
          fmt(C.U.temp(d.temperature_2m_min[i], imp)) + '°</div><span class="pc" style="background:' + pctColor(p) + '" title="Max temp percentile for this time of year">' + (p === null ? "…" : Math.round(p)) + "</span></div>";
      }).join("") + "</div>";
      h += '<p class="note">Chip = percentile of the forecast high among all ERA5 daily highs within ±7 days of that date, 1991–2020. Red is unusually warm, blue unusually cold.</p>';
      if (P.climo) {
        var best = null;
        d.time.forEach(function (t, i) {
          var gw = C.windowValues(P.climo.time, P.climo.wind_gusts_10m_max, t, 7), pw = C.windowValues(P.climo.time, P.climo.precipitation_sum, t, 7);
          var gx = d.wind_gusts_10m_max[i], px = d.precipitation_sum[i];
          var gEx = gw.length ? gw.filter(function (v) { return v >= gx; }).length / gw.length : 1;
          var pEx = px > 1 && pw.length ? pw.filter(function (v) { return v >= px; }).length / pw.length : 1;
          var tp = pcts[i], tEx = tp === null ? 1 : Math.min(tp, 100 - tp) / 100;
          [["gust", gEx, gx], ["rain", pEx, px], ["temp", tEx, d.temperature_2m_max[i]]].forEach(function (c) { if (!best || c[1] < best.ex) best = { kind: c[0], ex: c[1], v: c[2], t: t, tp: tp }; });
        });
        if (best && best.ex < 0.1) {
          var when = new Date(best.t + "T12:00:00").toLocaleDateString(undefined, { weekday: "long" });
          var txt = best.kind === "gust" ? "Gusts to " + fmt(C.U.wind(best.v, imp)) + " " + u.w + " on " + when + ": only " + fmt(best.ex * 100, 1) + "% of days this time of year reach that."
            : best.kind === "rain" ? fmt(C.U.precip(best.v, imp), imp ? 2 : 0) + " " + u.p + " of precipitation on " + when + ": only " + fmt(best.ex * 100, 1) + "% of days this time of year are that wet."
            : best.tp <= 0.5 ? "The high on " + when + " would be colder than every day within a week of that date, 1991–2020."
            : best.tp >= 99.5 ? "The high on " + when + " would be warmer than every day within a week of that date, 1991–2020."
            : "The high on " + when + " ranks at the " + ordinal(best.tp) + " percentile for the date.";
          h += "<h3>Biggest signal this week</h3><p>" + esc(txt) + "</p>";
        } else if (best) h += "<h3>Biggest signal this week</h3><p class='muted'>Nothing outside the 10% tails. A seasonally ordinary week.</p>";
      }
    } else if (P.err.fc) h += "<p class='err'>Forecast feed failed. See Feed health.</p>";
    else h += "<p class='loading'>Loading forecast…</p>";
    if (P.nws && P.nws.periods) h += "<h3>NWS forecast</h3><div class='nws'>" + P.nws.periods.map(function (p) { return "<p><b>" + esc(p.name) + ":</b> " + esc(p.detailedForecast || p.shortForecast) + "</p>"; }).join("") + "</div>";
    h += modelCompareHTML(P, imp);
    h += acisHTML(P, imp);
    if (P.ext) {
      var isG = P.chart === "gust";
      var yrs = P.ext.yrs, vals = isG ? P.ext.gust : P.ext.rain, g = C.gumbel(vals);
      var cv = function (v) { return isG ? C.U.wind(v, imp) : C.U.precip(v, imp); }, un = isG ? u.w : u.p, dp = isG ? 0 : (imp ? 1 : 0);
      h += "<h3>Annual maximum " + (isG ? "wind gust" : "1-day precipitation") + ", 1991–2020</h3>";
      h += '<div class="seg" role="group" aria-label="Extreme type"><button type="button" data-chart="gust" class="' + (isG ? "on" : "") + '">Wind gust</button><button type="button" data-chart="rain" class="' + (!isG ? "on" : "") + '">1-day precip</button></div>';
      h += '<svg class="chart" id="amChart" data-v="' + esc(JSON.stringify(vals.map(cv))) + '" data-y="' + esc(JSON.stringify(yrs)) + '" data-l="' + esc(g ? cv(g.level(10)) : "") + '"></svg>';
      if (g) {
        h += '<div class="rp">' + [10, 50, 100].map(function (T) { return "<div><b>" + fmt(cv(g.level(T)), dp) + "</b><span>" + T + "-yr " + esc(un) + "</span></div>"; }).join("") + "</div>";
        h += '<p class="note">Gumbel fit (method of moments) to 30 annual maxima from ERA5 at about 31 km resolution. ERA5 smooths convective gusts and local downpours, so treat these as a regional baseline, not a site design value. Dashed line is the 10-year level.</p>';
      }
    } else if (P.extLoading) h += "<h3>30-year extremes</h3><p class='loading'>Loading 30 years of ERA5 daily data…</p>";
    else {
      h += "<h3>30-year extremes</h3>" + (P.err.ext ? "<p class='err'>" + (P.err.ext === "limit" ? "Open-Meteo's free limit is reached for now. Try again in a minute, or tomorrow if the daily limit is used up." : "ERA5 archive request failed. See Feed health.") + "</p>" : "") +
        '<p class="note">Annual maximum gust and 1-day precipitation, 1991–2020, with 10, 50 and 100-year levels. The shared copy for this place is not ready (new places are added a few a day), so this pulls 30 years straight from your browser, about 780 of your 10,000 free Open-Meteo calls a day. Results are kept in this browser for 30 days.</p>' +
        '<button type="button" class="chip" id="extBtn">Load 30-year extremes</button>';
    }
    if (!P.climo && P.err.climo) h += "<p class='err'>" + (P.err.climo === "limit" ? "Open-Meteo's free limit is reached, so climate percentiles are unavailable for now. Try again in a minute." : "Climatology feed failed (ERA5 archive). See Feed health.") + "</p>";
    else if (!P.climo && P.fc) h += "<p class='loading'>Loading 30 years of climate for this date…</p>";
    if (window.WXFlood) h += WXFlood.pointHTML(P, function () { if (state.point === P) renderPoint(); });
    if (window.WXLoss && (P.nws || P.err.nws)) h += WXLoss.pointHTML(P, function () { if (state.point === P) renderPoint(); });
    // Outside pages for this exact spot (live lightning, NWS forecast, nearest-office discussion)
    var la = P.lat.toFixed(3), lo = P.lon.toFixed(3);
    h += "<h3>More on this place</h3><p class='plinks'>" +
      link("https://www.lightningmaps.org/#m=oss;t=3;s=0;o=0;b=;ts=0;y=" + la + ";x=" + lo + ";z=8;d=2;dl=2;dc=0;", "Live lightning here, LightningMaps.org") +
      (P.nws ? link("https://forecast.weather.gov/MapClick.php?lat=" + la + "&lon=" + lo, "NWS forecast for this point") : "") +
      (P.nws && P.nws.office ? link("https://forecast.weather.gov/product.php?site=" + encodeURIComponent(P.nws.office) + "&issuedby=" + encodeURIComponent(P.nws.office) + "&product=AFD&format=txt", "Forecast discussion, NWS " + P.nws.office) : "") +
      (P.nws ? link("https://www.spc.noaa.gov/exper/mesoanalysis/new/viewsector.php?sector=19", "Severe weather ingredients now, SPC mesoanalysis") : "") +
      (P.lon < -100 && P.lat > 25 && P.lat < 62 ? link("https://cw3e.ucsd.edu/iwv-and-ivt-forecasts/", "Atmospheric river forecasts, CW3E") : "") + "</p>";
    h += '<p class="note" style="margin-top:16px">Sources: Open-Meteo.com (forecast and ERA5, CC BY 4.0)' + (P.nws ? ", NOAA/NWS" : "") + (P.acis && P.acis.st ? ", NOAA RCC ACIS" : "") + ".</p>";
    $("pointBody").innerHTML = h; drawChart();
  }
  $("pointBody").addEventListener("click", function (e) {
    if (e.target.id === "extBtn" && state.point) { loadExtremes(state.point); return; }
    var b = e.target.closest("button[data-chart]"); if (!b || !state.point) return;
    state.point.chart = b.getAttribute("data-chart"); renderPoint();
  });
  function drawChart() {
    var svg = $("amChart"); if (!svg) return;
    var vals = JSON.parse(svg.getAttribute("data-v")), yrs = JSON.parse(svg.getAttribute("data-y")), lvl = parseFloat(svg.getAttribute("data-l"));
    var W = svg.clientWidth || 340, H = 150, pad = { l: 30, r: 6, t: 8, b: 18 };
    var max = Math.max.apply(null, vals.concat(isNaN(lvl) ? [] : [lvl])) * 1.08 || 1, bw = (W - pad.l - pad.r) / vals.length;
    var y = function (v) { return pad.t + (H - pad.t - pad.b) * (1 - v / max); }, top = Math.max.apply(null, vals);
    var s = vals.map(function (v, i) {
      return '<rect x="' + (pad.l + i * bw + 1).toFixed(1) + '" y="' + y(v).toFixed(1) + '" width="' + Math.max(bw - 2, 1).toFixed(1) + '" height="' + (H - pad.b - y(v)).toFixed(1) +
        '" fill="' + (v === top ? "#b45cff" : "#7d6aa6") + '"><title>' + esc(yrs[i] + ": " + (+v).toFixed(1)) + "</title></rect>";
    }).join("");
    if (!isNaN(lvl)) s += '<line x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + y(lvl) + '" y2="' + y(lvl) + '" stroke="#e8eef6" stroke-dasharray="4 4" stroke-width="1"/>';
    s += '<text x="0" y="' + (y(max / 1.08) + 4) + '" fill="#9db0c6" font-size="11">' + Math.round(max / 1.08) + '</text><text x="0" y="' + (H - pad.b) + '" fill="#9db0c6" font-size="11">0</text>';
    s += '<text x="' + pad.l + '" y="' + (H - 3) + '" fill="#9db0c6" font-size="11">' + esc(yrs[0]) + '</text><text x="' + (W - pad.r) + '" y="' + (H - 3) + '" fill="#9db0c6" font-size="11" text-anchor="end">' + esc(yrs[yrs.length - 1]) + "</text>";
    svg.setAttribute("viewBox", "0 0 " + W + " " + H); svg.innerHTML = s;
  }
  var ro = new ResizeObserver(function () { drawChart(); }); ro.observe($("point"));


  // ---------- live storm reports (NWS local storm reports via IEM) ----------
  var LSR = SRC.iem_lsr.url, lsrTok = 0;
  state.lsr = readPref("lsr", { mode: "live", day: "", all: false });
  function lsrKind(p) {
    var t = String(p.type || "").toUpperCase(), tt = String(p.typetext || "").toUpperCase();
    if (t === "T" || /^TORNADO/.test(tt)) return "T";
    if (t === "H" || /^HAIL/.test(tt)) return "H";
    if (t === "G" || t === "D" || t === "M" || /^(MARINE )?TSTM WND/.test(tt)) return "W";
    if (/^(HEAVY )?SNOW|^BLIZZARD|^LAKE EFFECT|^SNOW SQUALL/.test(tt) || t === "S") return "S";
    if (/^FREEZING (RAIN|DRIZZLE)|^ICE STORM|^SLEET|^GLAZE/.test(tt) || t === "5" || t === "R") return "I";
    return null;
  }
  function isoMinZ(t) { return new Date(t).toISOString().slice(0, 16) + "Z"; }
  // Live: the last 24 hours. In the archive: the 12z-to-12z day holding the selected time. Or a chosen day.
  function lsrRange() {
    var d = state.lsr.mode === "day" && state.lsr.day ? Date.parse(state.lsr.day + "T12:00:00Z") : null;
    if (d == null && state.anchor) { d = Date.UTC(new Date(state.anchor - 12 * 3600000).getUTCFullYear(), new Date(state.anchor - 12 * 3600000).getUTCMonth(), new Date(state.anchor - 12 * 3600000).getUTCDate(), 12); }
    return d == null ? null : [d, d + 864e5];
  }
  function loadLSR() {
    if (!DEF.lsr._on) return Promise.resolve();
    var r = lsrRange(), tok = ++lsrTok;
    state.lstat.lsr = { cls: "", txt: "loading…" }; renderStatus("lsr");
    // IEM direct, then IEM through the site's relay, then SPC's own reports (tornado, wind and hail only) through the Worker.
    var qs = r ? "?sts=" + isoMinZ(r[0]) + "&ets=" + isoMinZ(r[1]) : "?hours=24", via = "";
    return getJSON("iem_lsr", LSR + qs)
      .catch(function () { via = "relay"; return getJSON("iem_lsr", "api/iem-lsr" + qs); })
      .catch(function () { via = "spc"; return getJSON("spc_reports", "api/spc-reports?day=" + (r ? new Date(r[0]).toISOString().slice(0, 10) : "live")); })
      .then(function (j) {
      if (tok !== lsrTok) return;
      var c = { T: 0, H: 0, W: 0, S: 0, I: 0, O: 0 }, out = [];
      (j.features || []).forEach(function (f) {
        var p = f.properties || {}, k = lsrKind(p); if (!f.geometry) return;
        if (!k) { if (!state.lsr.all) return; k = "O"; }
        c[k]++; var mag = parseFloat(p.magnitude);
        out.push({ type: "Feature", geometry: f.geometry, properties: { k: k, mag: isFinite(mag) ? mag : 0, unit: p.unit || "", tt: p.typetext || p.type, city: p.city, county: p.county,
          st: p.state || p.st, t: p.valid, src: p.source, rmk: p.remark, wfo: p.wfo } });
      });
      out.sort(function (a, b) { return "OSIWHT".indexOf(a.properties.k) - "OSIWHT".indexOf(b.properties.k); });   // tornadoes on top
      setVectorData("lsr", { type: "FeatureCollection", features: out });
      var when = r ? new Date(r[0]).toISOString().slice(0, 10) + ", 12z to 12z" : "Last 24 h";
      state.lstat.lsr = { cls: out.length ? "live" : "na", txt: when + ": " + c.T + " tornado, " + c.H + " hail, " + c.W + " wind" + (c.S ? ", " + c.S + " snow" : "") + (c.I ? ", " + c.I + " ice" : "") + (state.lsr.all ? ", " + c.O + " other" : "") };
      if (via === "spc") {
        state.lstat.lsr.txt += " (SPC backup: tornado, hail and wind only)";
        setHealth("iem_lsr", "bad", "offline, using SPC reports"); setHealth("spc_reports", "ok", out.length + " reports");
      } else setHealth("iem_lsr", "ok", out.length + " reports" + (via ? " via the site's relay" : ""));
      renderStatus("lsr");
    }).catch(function () { if (tok === lsrTok) { state.lstat.lsr = { cls: "bad", txt: "storm reports did not load" }; renderStatus("lsr"); } });
  }
  function lsrControls() {
    var day = state.lsr.day || isoDay(new Date(Date.now() - 864e5));
    return '<div class="cmpctl"><div class="seg"><button type="button" data-lsr="live"' + (state.lsr.mode !== "day" ? ' class="on"' : "") + '>Follow the timeline</button>' +
      '<button type="button" data-lsr="day"' + (state.lsr.mode === "day" ? ' class="on"' : "") + ">Pick a day</button></div>" +
      (state.lsr.mode === "day" ? '<label>Day (12z to 12z) <input type="date" id="lsrDay" class="insel" min="2005-01-01" max="' + isoDay(new Date()) + '" value="' + esc(day) + '"></label>' : "") +
      '<label class="chk"><input type="checkbox" id="lsrAll"' + (state.lsr.all ? " checked" : "") + "> Also heavy rain, flood and other reports</label></div>";
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button[data-lsr]"); if (!b) return;
    state.lsr.mode = b.getAttribute("data-lsr"); if (state.lsr.mode === "day" && !state.lsr.day) state.lsr.day = isoDay(new Date(Date.now() - 864e5));
    savePref("lsr", state.lsr); renderPanel(); loadLSR();
  });
  document.addEventListener("change", function (e) {
    if (e.target.id === "lsrDay" && e.target.value) { state.lsr.day = e.target.value; savePref("lsr", state.lsr); loadLSR(); }
    else if (e.target.id === "lsrAll") { state.lsr.all = e.target.checked; savePref("lsr", state.lsr); loadLSR(); renderLegend(); }
  });

  // ---------- Right now: what is happening, one click to fly there with the right layers ----------
  var SPC_RANK = ["TSTM", "MRGL", "SLGT", "ENH", "MDT", "HIGH"];
  var SPC_WORD = { MRGL: "marginal risk", SLGT: "slight risk", ENH: "enhanced risk", MDT: "moderate risk", HIGH: "high risk" };
  var nowT = null;
  function nowSoon() { clearTimeout(nowT); nowT = setTimeout(renderNow, 250); }
  function bboxOf(feats) {
    var b = null;
    feats.forEach(function (f) { if (f.geometry) eachCoord(f.geometry.coordinates, function (c) {
      if (!b) b = [c[0], c[1], c[0], c[1]];
      b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); }); });
    return b;
  }
  function flyBox(b, maxZ) { if (b) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 70, maxZoom: maxZ || 7, duration: 900 }); }
  function turnOn(ids) { ids.forEach(function (id) { if (DEF[id] && !DEF[id]._on) setLayerOn(DEF[id], true); }); }
  function topEvents(list, n) {
    var c = {}; list.forEach(function (a) { if (/Warning$/.test(a.ev)) c[a.ev] = (c[a.ev] || 0) + 1; });
    return Object.keys(c).sort(function (a, b) { return c[b] - c[a]; }).slice(0, n || 2).map(function (k) { return k.replace(/ Warning$/, "") + " " + c[k]; }).join(", ");
  }
  function renderNow() {
    var rows = [];
    var nhc = state.tcStorms || [], sys = tcGroups();
    if (nhc.length) rows.push({ col: "#ff6060", t: nhc.length + " active tropical system" + (nhc.length > 1 ? "s" : ""), s: nhc.slice(0, 3).map(function (x) { return (NHC_CLASS[x.classification] || x.classification || "") + " " + (x.name || ""); }).join(", "), go: function () { openSheet("storms"); } });
    else if (sys.length) rows.push({ col: "#5ebaff", t: sys.length + " tropical system" + (sys.length > 1 ? "s" : "") + " in the models", s: "No NHC advisories. " + sys.slice(0, 3).map(function (x) { return x.storm + (x.name ? " " + x.name : ""); }).join(", "), go: function () { openSheet("storms"); } });
    var us = state.alerts.US, warn = us.filter(function (a) { return /Warning$/.test(a.ev); }).length, tor = us.filter(function (a) { return a.ev === "Tornado Warning"; }).length;
    if (warn || state.alerts.CA.length) rows.push({ col: tor ? "#ff0000" : "#ffa500", t: warn + " US warning" + (warn === 1 ? "" : "s") + (tor ? ", " + tor + " tornado" : ""),
      s: [topEvents(us), state.alerts.CA.length ? state.alerts.CA.length + " Canada alerts" : ""].filter(Boolean).join(" · "),
      go: function () { turnOn(["nws_alerts", "eccc_alerts"]); togglePop("alerts", $("alertsBtn")); } });
    var spcF = (state.data.spc && state.data.spc.features) || [], top = -1, topF = [];
    spcF.forEach(function (f) { var i = SPC_RANK.indexOf((f.properties || {}).LABEL); if (i > top) { top = i; topF = [f]; } else if (i === top) topF.push(f); });
    if (top >= 1) rows.push({ col: SPC_COLORS[SPC_RANK[top]], t: "SPC day 1: " + SPC_WORD[SPC_RANK[top]], s: "Severe thunderstorms possible today", go: function () { turnOn(["spc"]); flyBox(bboxOf(topF), 6); } });
    var L = state.lsrNow;
    if (L && L.n) rows.push({ col: L.T ? "#ff3b3b" : "#3ccf8e", t: L.n + " storm report" + (L.n > 1 ? "s" : "") + ", last 24 h", s: [L.T && L.T + " tornado", L.H && L.H + " hail", L.W && L.W + " wind"].filter(Boolean).join(" · "),
      go: function () { state.lsr.mode = "live"; savePref("lsr", state.lsr); turnOn(["lsr"]); flyBox(L.box, 6); } });
    var q = ((state.data.quakes && state.data.quakes.features) || []).slice().sort(function (a, b) { return (b.properties.mag || 0) - (a.properties.mag || 0); })[0];
    if (q && q.properties.mag >= 5) rows.push({ col: "#ff7a1a", t: "M" + q.properties.mag.toFixed(1) + " earthquake", s: q.properties.place || "", go: function () { turnOn(["quakes"]); map.flyTo({ center: q.geometry.coordinates.slice(0, 2), zoom: 5 }); } });
    var gd = (state.gdNow || []).filter(function (f) { return f.properties.alertlevel === "Red" || f.properties.alertlevel === "Orange"; });
    if (gd.length) rows.push({ col: gd.some(function (f) { return f.properties.alertlevel === "Red"; }) ? "#ff4d4d" : "#ff9d2e", t: gd.length + " orange or red disaster alert" + (gd.length > 1 ? "s" : "") + " worldwide",
      s: gd.slice(0, 2).map(function (f) { return f.properties.name || f.properties.eventtype; }).join(" · "), go: function () { turnOn(["gdacs"]); flyBox(bboxOf(gd), 4); } });
    var F = state.fireNow || {};
    if (F.us || F.ca) rows.push({ col: "#ff5a1f", t: "Large wildfires", s: [F.us ? F.us + " US over 1,000 acres" : "", F.ca ? F.ca + " Canada out of control" : ""].filter(Boolean).join(" · "),
      go: function () { state.fire.year = "current"; saveHist("fire"); turnOn(["hist_fire", "ca_fire"]); loadFire(); renderPanel(); map.fitBounds([[-140, 25], [-55, 64]], { duration: 900 }); } });
    state.nowRows = rows;
    $("nowCount").textContent = rows.length ? String(rows.length) : "";
    var loading = !rows.length && !(state.health.nws_alerts && state.health.nws_alerts.status !== "wait");
    $("nowList").innerHTML = rows.length ? rows.map(function (r, i) {
      return "<li><button type='button' data-now='" + i + "'><i style='background:" + esc(r.col) + "'></i><span><b>" + esc(r.t) + "</b><em>" + esc(r.s || "") + "</em></span><svg><use href='#i-down'/></svg></button></li>";
    }).join("") : "<li class='muted'>" + (loading ? "Checking live feeds…" : "Quiet: no major storms, warnings or alerts in the feeds right now.") + "</li>";
    $("nowTime").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  $("nowList").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-now]"); if (!b) return;
    var r = state.nowRows[+b.getAttribute("data-now")]; if (r) { if (state.anchor) goLive(); r.go(); }
    if (window.innerWidth <= 900) setNowOpen(false);
  });
  function setNowOpen(o) { $("nowCard").classList.toggle("collapsed", !o); $("nowTog").setAttribute("aria-expanded", String(o)); savePref("nowOpen", o); }
  $("nowTog").addEventListener("click", function () { setNowOpen($("nowCard").classList.contains("collapsed")); });
  $("nowMin").addEventListener("click", function () { setNowOpen(false); });
  setNowOpen(readPref("nowOpen", window.innerWidth > 900));
  // Counts for the card that no layer loads by itself.
  function loadNowExtras() {
    var j = function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
    fetch(LSR + "?hours=24").then(j).then(function (d) {
      var c = { n: 0, T: 0, H: 0, W: 0 }, keep = [];
      (d.features || []).forEach(function (f) { var k = lsrKind(f.properties || {}); if (!k || !f.geometry) return; c.n++; c[k]++; keep.push(f); });
      c.box = bboxOf(keep); state.lsrNow = c; nowSoon();
    }).catch(function () {});
    var cnt = function (u, key) { fetch(u + "&returnCountOnly=true&f=json").then(j).then(function (d) { (state.fireNow = state.fireNow || {})[key] = d.count || 0; nowSoon(); }).catch(function () {}); };
    cnt(WF + "WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query?where=" + encodeURIComponent("poly_GISAcres >= 1000"), "us");
    cnt(ESRI_CA + "activefires/FeatureServer/0/query?where=" + encodeURIComponent("Stage_of_Control = 'OC'"), "ca");
    if (!DEF.gdacs._on) gdacsPages(isoDay(new Date(Date.now() - 14 * 864e5)), isoDay(new Date(Date.now() + 864e5)), 2).then(function (f) { state.gdNow = gdacsClean(f); nowSoon(); }).catch(function () {});
  }

  // ---------- active storms ----------
  function tcGroups() {
    var g = {};
    (state.tcSystems || []).forEach(function (x) {
      var k = x.storm; if (!k) return;
      var o = g[k] = g[k] || { storm: x.storm, name: x.name, genesis: true, models: [] };
      if (o.models.indexOf(x.model) < 0) o.models.push(x.model);
      if (x.name && !o.name) o.name = x.name;
      if (String(x.genesis) !== "true") o.genesis = false;
    });
    (state.tcTracks || []).forEach(function (f) {
      var p = f.properties, o = g[p.storm]; if (!o || (p.kind && p.kind !== "det")) return;
      var w = +p.wind_kt; if (isFinite(w) && (o.peak == null || w > o.peak)) o.peak = w;
      var lh = +p.lead_h; if (o.pos == null || lh < o.lead) { o.pos = f.geometry.coordinates; o.lead = lh; }
    });
    return Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return (b.peak || 0) - (a.peak || 0); });
  }
  function ktTxt(v) { return v == null || v === "" ? "" : v + " kt (" + Math.round(v * 1.15078) + " mph)"; }
  SHEETS.storms = function () {
    var nhc = state.tcStorms || [], sys = state.stormSys = tcGroups(), mon = new Date().getMonth();
    var col = { HU: "#ff6060", TS: "#00faf4", STS: "#00faf4", TD: "#5ebaff", STD: "#5ebaff" };
    var h = '<h1 id="sheetTitle">Active storms</h1><p class="lede">Systems the National Hurricane Center is advising on, and every system in the latest GFS and ECMWF runs worldwide, including lows not yet named.</p>';
    h += "<h3>NHC advisories (Atlantic, East and Central Pacific)</h3>" + (nhc.length ? "<div class='cards'>" + nhc.map(function (x, i) {
      return "<div class='card storm'><h4><i style='background:" + (col[x.classification] || "#ccc") + "'></i>" + esc((NHC_CLASS[x.classification] || x.classification || "") + " " + (x.name || "")) + "</h4><p>" +
        esc(ktTxt(x.intensity)) + (x.pressure ? ", " + esc(x.pressure) + " hPa" : "") + (x.movementDir != null ? "<br>Moving " + esc(COMPASS[Math.round(x.movementDir / 22.5) % 16]) + " at " + esc(x.movementSpeed) + " kt" : "") + "</p>" +
        "<div class='btnrow'><button type='button' class='chip' data-storm-nhc='" + i + "'>Show on map</button>" + (x.graphics ? "<a class='chip' href='" + esc(x.graphics) + "' target='_blank' rel='noopener noreferrer'>NHC page ↗</a>" : "") + "</div></div>";
    }).join("") + "</div>" : "<p class='muted'>No active NHC systems" + (mon < 5 || mon > 10 ? ". The Atlantic season runs June to November." : ".") + "</p>");
    h += "<h3>Systems in the model runs, worldwide</h3>" + (sys.length ? "<div class='tablewrap'><table class='tbl'><tr><th>System</th><th>Models</th><th>Peak forecast wind</th><th></th></tr>" + sys.map(function (x, i) {
      return "<tr><td>" + esc(x.storm + (x.name ? " " + x.name : "")) + (x.genesis ? " <span class='tag'>developing</span>" : "") + "</td><td>" + esc(x.models.join(", ")) + "</td><td>" + esc(x.peak != null ? ktTxt(x.peak) : "–") + "</td><td>" +
        (x.pos ? "<button type='button' class='chip' data-storm-sys='" + i + "'>Tracks on map</button>" : "") + "</td></tr>";
    }).join("") + "</table></div><p class='muted small'>Developing means a low the model grows before any warning centre has named it: a signal, not an official storm.</p>" : "<p class='muted'>No systems in the latest model runs.</p>");
    h += "<h3>Official warning centres</h3><ul class='reslist'>" + [["National Hurricane Center", "https://www.nhc.noaa.gov/", "Atlantic and East Pacific"], ["Joint Typhoon Warning Center", "https://www.metoc.navy.mil/jtwc/jtwc.html", "West Pacific, Indian Ocean, Southern Hemisphere"],
      ["Japan Meteorological Agency", "https://www.jma.go.jp/bosai/map.html#contents=typhoon&lang=en", "West Pacific typhoons"], ["Bureau of Meteorology", "https://www.bom.gov.au/cyclone/", "Australian region"],
      ["IMD RSMC New Delhi", "https://rsmcnewdelhi.imd.gov.in/", "North Indian Ocean"], ["PolarWx tropical", "https://polarwx.com/tropical/", "Tracks, intensity guidance and model analysis"]]
      .map(function (r) { return "<li><a href='" + r[1] + "' target='_blank' rel='noopener noreferrer'>" + esc(r[0]) + " ↗</a><span class='muted'>" + esc(r[2]) + "</span></li>"; }).join("") + "</ul>";
    return h;
  };
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-storm-nhc],[data-storm-sys]"); if (!b) return;
    closeSheet(); if (state.anchor) goLive();
    if (b.hasAttribute("data-storm-nhc")) { var x = state.tcStorms[+b.getAttribute("data-storm-nhc")]; turnOn(["nhc_storms", "nhc", "tc"]); map.flyTo({ center: [x.lon, x.lat], zoom: 5 }); }
    else { var y = state.stormSys[+b.getAttribute("data-storm-sys")]; turnOn(["tc"]); map.flyTo({ center: y.pos.slice(0, 2), zoom: 4.2 }); }
  });

  // ---------- header fit: never hide a menu off the edge ----------
  // When the menus do not fit, step down: tighter spacing, then icons only for the sheet buttons (Climate,
  // Losses, Exposure, Guide), then icons only for every menu. Each button keeps its name as a tooltip.
  (function () {
    var top = document.querySelector("header.top"), nav = $("menus"); if (!top || !nav) return;
    nav.querySelectorAll(".mbtn").forEach(function (b) {
      [].slice.call(b.childNodes).forEach(function (n) { if (n.nodeType === 3 && n.textContent.trim()) { var sp = document.createElement("span"); sp.className = "lbl"; sp.textContent = n.textContent; b.replaceChild(sp, n); } });
      var l = b.querySelector(".lbl"); if (l) { b.title = l.textContent.trim(); b.setAttribute("aria-label", l.textContent.trim()); }
    });
    var LEVELS = ["", "fit1", "fit2", "fit3"], busy = false;
    function over() { return nav.scrollWidth > nav.clientWidth + 1; }
    function fit() {
      if (busy) return; busy = true;
      LEVELS.forEach(function (c) { if (c) top.classList.remove(c); });
      for (var i = 1; i < LEVELS.length && over(); i++) top.classList.add(LEVELS[i]);
      busy = false;
    }
    window.addEventListener("resize", function () { clearTimeout(fit.t); fit.t = setTimeout(fit, 80); });
    if (window.MutationObserver) new MutationObserver(function () { clearTimeout(fit.t); fit.t = setTimeout(fit, 30); }).observe(top, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
    fit(); setTimeout(fit, 800);
  })();

  // ---------- first-visit tour ----------
  var TOUR = [
    { el: function () { return $("nowCard"); }, t: "Right now", d: "What is happening at a glance: storms, warnings, outlooks, storm reports and large fires. Click a line to fly there with the right layers on." },
    { el: function () { return window.innerWidth <= 900 ? document.querySelector(".mlayers") : $("menus"); }, t: "Layers", d: "Radar, satellite, models, hazards and history live here. Each menu has a search box: try hail, fire or GFS. Shortcut: L." },
    { el: function () { return $("timebar"); }, t: "Timeline", d: "Drag, press play or use the arrow keys. The clock button jumps to any date back to 1995; Now returns to live. Space plays and pauses." },
    { el: function () { return $("searchBar"); }, t: "Click the map or search", d: "Click anywhere, or search a place, for a point report: the forecast ranked against 30 years of climate, station records and extremes." },
    { el: function () { return window.innerWidth <= 900 ? document.querySelector(".mlayers") : document.querySelector('.mbtn[data-pop="exposure"]'); }, t: "Exposure overlay", d: "In the invite-only lab: drop in a location file and see live, forecast and past hazards against it. The file stays in your browser." }
  ];
  function endTour(done) { var t = $("tour"); if (t) t.remove(); savePref("toured", true); setTimeout(showDoors, 300); }
  function startTour(i) {
    var old = $("tour"); if (old) old.remove();
    closePop(); if (!$("sheet").hidden) closeSheet();
    if (i >= TOUR.length) return endTour();
    var el = TOUR[i].el();
    if (!el || el.hidden || !el.getClientRects().length) return startTour(i + 1);
    var r = el.getBoundingClientRect(), pad = 6, box = document.createElement("div");
    box.className = "tour"; box.id = "tour";
    box.innerHTML = "<div class='tring' style='left:" + (r.left - pad) + "px;top:" + (r.top - pad) + "px;width:" + (r.width + 2 * pad) + "px;height:" + (r.height + 2 * pad) + "px'></div>" +
      "<div class='tbub' role='dialog' aria-modal='true' aria-labelledby='tourT'><small>" + (i + 1) + " of " + TOUR.length + "</small><h3 id='tourT'>" + esc(TOUR[i].t) + "</h3><p>" + esc(TOUR[i].d) + "</p>" +
      "<div class='btnrow'><button type='button' class='chip' data-tour='skip'>Skip tour</button>" + (i ? "<button type='button' class='chip' data-tour='back'>Back</button>" : "") +
      "<button type='button' class='presetbtn' data-tour='next'>" + (i + 1 < TOUR.length ? "Next" : "Done") + "</button></div></div>";
    document.body.appendChild(box);
    var b = box.querySelector(".tbub"), bw = Math.min(320, window.innerWidth - 24);
    b.style.width = bw + "px";
    var below = r.bottom + 16 + b.offsetHeight < window.innerHeight - 8;
    b.style.top = (below ? r.bottom + 16 : Math.max(12, r.top - 16 - b.offsetHeight)) + "px";
    b.style.left = Math.max(12, Math.min(r.left + r.width / 2 - bw / 2, window.innerWidth - bw - 12)) + "px";
    state.tourI = i; b.querySelector("[data-tour=next]").focus();
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-tour]");
    if (b) { var a = b.getAttribute("data-tour"); if (a === "skip") endTour(); else startTour(state.tourI + (a === "next" ? 1 : -1)); return; }
    if (e.target.closest("#doorsBtn")) { e.stopPropagation(); closePop(); setTimeout(function () { showDoors(true); }, 60); }
    if (e.target.closest("#tourBtn, [data-tour-start]")) { e.stopPropagation(); closePop(); setTimeout(function () { startTour(0); }, 60); }
  });

  // ---------- small things: Feed health from the menu, the short footer, the phone point sheet ----------
  $("mapsetBtn").addEventListener("click", function (e) { e.stopPropagation(); togglePop("mapset", document.querySelector('[data-pop="more"]')); });
  $("healthBtn").addEventListener("click", function (e) { e.stopPropagation(); togglePop("status", document.querySelector('[data-pop="more"]')); });
  $("footMore").addEventListener("click", function () { var o = $("foot").classList.toggle("open"); this.setAttribute("aria-expanded", String(o)); });
  $("ptGrab").addEventListener("click", function () { var f = $("point").classList.toggle("full"); this.setAttribute("aria-expanded", String(f)); this.setAttribute("aria-label", f ? "Shrink the point report" : "Expand the point report"); });

  window.ATMO = window.ATMO || {};
  ["popupHooks", "dataHooks", "styleHooks"].forEach(function (k) { window.ATMO[k] = window.ATMO[k] || []; });
  Object.assign(window.ATMO, { map: map, state: state, DEF: DEF, CAT: CAT, SRC: SRC, esc: esc, fmt: fmt, setLayerOn: setLayerOn, turnOn: turnOn, renderLegend: renderLegend,
    openSheet: openSheet, closeSheet: closeSheet, togglePop: togglePop, closePop: closePop, SHEETS: SHEETS, flyBox: flyBox, bboxOf: bboxOf, eachCoord: eachCoord, readPref: readPref, savePref: savePref, clickable: CLICKABLE });

  // ---------- units + mobile menu ----------
  function renderUnitBtn() { $("unitBtn").textContent = state.imp ? "°F" : "°C"; $("unitBtn").title = state.imp ? "Units: °F, mph, inches (click for metric)" : "Units: °C, km/h, mm (click for imperial)"; }
  $("unitBtn").addEventListener("click", function () { state.imp = !state.imp; savePref("imp", state.imp); renderUnitBtn(); renderPoint(); });

  // ---------- boot ----------
  buildFrames(); state.idx = state.nowIdx;   // anyGridOn() already reflects saved layer choices
  renderUnitBtn(); renderHealth(); renderStats(); renderPanel(); renderTime();
  CAT.layers.forEach(function (l) { if (l._on && l.time && (l.time.kind === "wms" || l.wmsLayer === "auto")) probe(l); });
  if (DEF.hrrr_refd._on) probeHRRR();
  schedule("nws_alerts", loadNWS);
  schedule("eccc_alerts", loadECCC);
  schedule("spc_day1", loadSPC);
  schedule("usgs_quakes", loadQuakes);
  schedule("models_tc", loadTC);
  schedule("meteoalarm", loadEU);
  schedule("smn", loadMX);
  schedule("jma", loadJMA);
  schedule("gdacs", loadGDACS);
  schedule("rainviewer", function () { if (DEF.rv_radar._on) return loadRainViewer(); });
  schedule("iem_lsr", function () { if (DEF.lsr._on && state.lsr.mode !== "day" && !state.anchor) return loadLSR(); });
  loadNowExtras(); setInterval(function () { if (!document.hidden) loadNowExtras(); }, 600000);
  renderNow();
  setTimeout(function () { if (!readPref("toured", false) && !/[?&]tour=0/.test(location.search) && $("sheet").hidden && !LINK.p && !LINK.at) startTour(0); }, 1400);
  setTimeout(function () { if ((readPref("toured", false) || /[?&]doors=1/.test(location.search)) && $("sheet").hidden && !LINK.p && !LINK.at) showDoors(); }, 1600);
})();
