/* Atmorisk lab: exposure overlay. Loaded only on /lab/ (behind Cloudflare Access) on top of js/app.js.
   Files are read in this browser by lab/exposure-worker.js; nothing is uploaded or stored on a server. */
(function () {
  "use strict";
  var A = window.ATMO; if (!A || !A.map) return;
  var map = A.map, esc = A.esc, state = A.state;
  var $ = function (id) { return document.getElementById(id); };
  var X = { scenarios: [], hotKm: 5, loaded: false, summary: null, hex: null, mode: "", colour: A.readPref("x.colour", "tiv"), km: A.readPref("x.km", 15), show: true, popN: 0, mapping: null, headers: null };

  // ---------- worker RPC ----------
  var W = new Worker("/lab/exposure-worker.js", { type: "module" }), reqN = 0, waits = {};
  W.onmessage = function (e) {
    var m = e.data;
    if (m.type === "progress") { msg((m.what || "Working") + "… " + m.pct + "%"); return; }
    var w = waits[m.req]; if (!w) return; delete waits[m.req]; if (m.type === "error") w[1](new Error(m.message)); else w[0](m);
  };
  function ask(msg, transfer) { return new Promise(function (ok, no) { msg.req = ++reqN; waits[msg.req] = [ok, no]; W.postMessage(msg, transfer || []); }); }

  // ---------- formatting ----------
  function money(v) {
    if (!(v > 0)) return "$0";
    var u = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
    for (var i = 0; i < u.length; i++) if (v >= u[i][0]) { var x = v / u[i][0]; return "$" + (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)) + u[i][1]; }
    return "$" + Math.round(v);
  }
  function int(n) { return Number(n || 0).toLocaleString(); }
  function pct(a, b) { return b > 0 ? Math.round(100 * a / b) + "%" : "–"; }
  function splitBar(s) {
    var t = s.bldg + s.cont + s.bi;
    if (!(t > 0)) return "";
    return "<div class='xbar' title='Building " + money(s.bldg) + " · Contents " + money(s.cont) + " · BI " + money(s.bi) + "'><i style='width:" + (100 * s.bldg / t) + "%;background:#b45cff'></i><i style='width:" + (100 * s.cont / t) + "%;background:#4fb3e8'></i><i style='width:" + (100 * s.bi / t) + "%;background:#3ccf8e'></i></div>" +
      "<div class='xkey'><span><i style='background:#b45cff'></i>Building " + money(s.bldg) + "</span><span><i style='background:#4fb3e8'></i>Contents " + money(s.cont) + "</span><span><i style='background:#3ccf8e'></i>BI " + money(s.bi) + "</span></div>";
  }

  // ---------- panel ----------
  var FIELDS = [["lat", "Latitude", 1], ["lon", "Longitude", 1], ["id", "Location ID"], ["name", "Location name"], ["acc", "Account"], ["addr", "Address"], ["city", "City"], ["st", "State or province"], ["zip", "Postal code"], ["ctry", "Country"],
    ["cons", "Construction"], ["occ", "Occupancy"], ["stories", "Stories"], ["year", "Year built"], ["bldg", "Building TIV"], ["cont", "Contents TIV"], ["bi", "BI TIV"], ["tiv", "Total TIV (if no split)"]];
  var pop = $("pop-exposure");
  pop.innerHTML = '<div class="phead"><button type="button" class="pback" data-pop="layers">‹ All layers</button><h2>Exposure overlay <span class="tag">lab</span></h2>' +
    '<p>Drop a location file on the map or choose one below. It is read in this browser and never uploaded.</p></div>' +
    '<div id="xDrop" class="xdrop"><b>Parquet, CSV, Excel (.xlsx) or zipped point shapefile</b><span class="muted">Latitude and longitude needed; OED-style column names are recognised. Parquet is best for large files: it is read in pieces, so 10 million locations load in seconds.</span>' +
    '<div class="btnrow"><button type="button" class="presetbtn" id="xPick">Choose a file</button></div>' +
    '<input type="file" id="xFile" hidden accept=".parquet,.csv,.tsv,.txt,.xlsx,.zip"></div>' +
    '<div class="xsample"><b>Or try a synthetic global portfolio</b><span class="muted">Made-up locations around about 120 cities worldwide, with names, addresses, construction, occupancy, stories, year built and values.</span>' +
    '<div class="btnrow"><select id="xSize" class="insel"><option value="25000">25,000 locations</option><option value="1000000" selected>1 million</option><option value="5000000">5 million</option><option value="10000000">10 million</option></select>' +
    '<button type="button" class="chip" id="xSample">Make the sample</button></div><span class="muted small" id="xSizeNote"></span></div><div id="xMsg" class="muted small"></div><div id="xMap" hidden></div><div id="xSum" hidden></div>';
  pop.querySelector(".pback").addEventListener("click", function (e) { e.stopPropagation(); A.togglePop("layers", document.querySelector(".mlayers")); });
  $("xPick").addEventListener("click", function () { $("xFile").click(); });
  $("xFile").addEventListener("change", function () { if (this.files[0]) openFile(this.files[0]); this.value = ""; });
  $("xSample").addEventListener("click", function () { openSample(+$("xSize").value); });
  function sizeNote() { var n = +$("xSize").value; $("xSizeNote").textContent = n >= 5000000 ? "Needs about " + (n >= 10000000 ? "0.5" : "0.25") + " GB of memory and takes " + (n >= 10000000 ? "about 10" : "about 5") + " seconds; best on a computer. On a phone use 1 million or fewer." : n >= 1000000 ? "About a second to make." : ""; }
  $("xSize").addEventListener("change", sizeNote); sizeNote();
  var brand = document.querySelector(".brand"); if (brand) brand.setAttribute("href", "/lab/");
  function msg(t, bad) { $("xMsg").innerHTML = t ? "<span" + (bad ? " class='err'" : "") + ">" + esc(t) + "</span>" : ""; }

  // Drag and drop anywhere on the page.
  var dropCover = document.createElement("div"); dropCover.className = "xdropcover"; dropCover.hidden = true;
  dropCover.innerHTML = "<div><b>Drop the location file</b><span>Read in this browser only</span></div>"; document.body.appendChild(dropCover);
  var dragN = 0;
  document.addEventListener("dragenter", function (e) { if (e.dataTransfer && [].indexOf.call(e.dataTransfer.types || [], "Files") >= 0) { dragN++; dropCover.hidden = false; } });
  document.addEventListener("dragleave", function () { if (--dragN <= 0) { dragN = 0; dropCover.hidden = true; } });
  document.addEventListener("dragover", function (e) { if (!dropCover.hidden) e.preventDefault(); });
  document.addEventListener("drop", function (e) { if (dropCover.hidden) return; e.preventDefault(); dragN = 0; dropCover.hidden = true; var f = e.dataTransfer.files[0]; if (f) openFile(f); });

  function openPanel() { if ($("pop-exposure").hidden) A.togglePop("exposure", document.querySelector('.mbtn[data-pop="exposure"]') || document.querySelector(".mlayers")); }
  function sig(h) { var s = h.join("|"), x = 0; for (var i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0; return "x.map." + (x >>> 0).toString(36); }

  function openFile(file) {
    var pq = /\.parquet$/i.test(file.name);
    if (!pq && file.size > 600 * 1048576) { msg("That file is over 600 MB. Save it as Parquet (scripts/exposure/to_parquet.py does this) and it will load in pieces.", true); return; }
    if (!pq && file.size > 150 * 1048576) msg("Large " + file.name.split(".").pop().toUpperCase() + " file: this may take a while. Parquet loads much faster.");
    openPanel(); if (pq || file.size <= 150 * 1048576) msg("Reading " + file.name + "…");
    return openSource(file, file.name);
  }
  function openSource(file, name, autoMap) {
    return ask({ type: "open", file: file, name: name }).then(function (r) {
      X.headers = r.headers; X.sample = r.sample; X.file = name; X.rows = r.rows || null;
      var saved = A.readPref(sig(r.headers), null), mapping = autoMap || saved || r.mapping;
      var ready = mapping.lat != null && mapping.lon != null && (mapping.bldg != null || mapping.cont != null || mapping.bi != null || mapping.tiv != null);
      if (ready && (saved || autoMap || Object.keys(r.mapping).length >= 4)) return loadWith(mapping);
      showMapping(mapping);
    }).catch(function (e) { msg("Could not read " + name + ": " + e.message, true); });
  }
  function showMapping(m) {
    var h = X.headers, opts = function (k) { return "<option value=''>(none)</option>" + h.map(function (x, i) { return "<option value='" + i + "'" + (m[k] === i ? " selected" : "") + ">" + esc(x) + "</option>"; }).join(""); };
    $("xMap").innerHTML = "<h3>Match the columns</h3><p class='muted small'>" + esc(X.file) + (X.rows ? " (" + int(X.rows) + " rows)" : "") + ": pick which column holds each value. Latitude and longitude are needed; the rest are optional. Saved for files with these same columns.</p>" +
      "<div class='xmapf'>" + FIELDS.map(function (f) {
        var ex = m[f[0]] != null && X.sample[0] ? X.sample[0][m[f[0]]] : "";
        return "<label><span>" + esc(f[1]) + (f[2] ? " *" : "") + "</span><select data-k='" + f[0] + "'>" + opts(f[0]) + "</select><em class='muted' data-ex='" + f[0] + "'>" + esc(ex == null ? "" : String(ex).slice(0, 24)) + "</em></label>";
      }).join("") + "</div><div class='btnrow'><button type='button' class='presetbtn' id='xGo'>Load locations</button><button type='button' class='chip' id='xCancel'>Cancel</button></div>";
    $("xMap").hidden = false; $("xSum").hidden = true; $("xDrop").hidden = true; document.querySelector(".xsample").hidden = true; msg("");
    $("xMap").querySelectorAll("select").forEach(function (sel) { sel.addEventListener("change", function () { var k = sel.getAttribute("data-k"), v = sel.value; $("xMap").querySelector("[data-ex='" + k + "']").textContent = v !== "" && X.sample[0] ? String(X.sample[0][+v] || "").slice(0, 24) : ""; }); });
    $("xGo").addEventListener("click", function () {
      var mm = {}; $("xMap").querySelectorAll("select").forEach(function (sel) { if (sel.value !== "") mm[sel.getAttribute("data-k")] = +sel.value; });
      if (mm.lat == null || mm.lon == null) { msg("Pick the latitude and longitude columns.", true); return; }
      A.savePref(sig(X.headers), mm); loadWith(mm);
    });
    $("xCancel").addEventListener("click", function () { $("xMap").hidden = true; if (X.loaded) $("xSum").hidden = false; else { $("xDrop").hidden = false; document.querySelector(".xsample").hidden = false; } });
  }
  function loadWith(mapping) {
    X.mapping = mapping; msg("Loading locations…"); $("xMap").hidden = true;
    return ask({ type: "load", mapping: mapping }).then(loaded).catch(function (e) { msg("Could not load: " + e.message, true); });
  }
  function loaded(r) {
      X.loaded = true; X.summary = r.summary; X.hex = r.hex; recCache = {}; msg(""); resetExtras();
      ensureLayers(); X.mode = ""; refreshView(true); renderSummary(); updateGroups();
      var b = r.summary.box; if (b[0] <= b[2]) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60, maxZoom: 9, duration: 800 });
  }

  // ---------- summary and controls ----------
  function renderSummary() {
    var s = X.summary;
    $("xSum").innerHTML = "<div class='xfile'><b title='" + esc(s.file) + "'>" + esc(s.file) + "</b>" + (s.kind === "sample" ? "" : "<button type='button' class='chip' id='xCols'>Columns</button>") + "<button type='button' class='chip' id='xClear'>Clear</button></div>" +
      "<button type='button' class='wide xreportbtn' id='xReport'>Open the exposure report</button>" +
      "<div class='statgrid xstats'><div class='stat'><b>" + int(s.n) + "</b><span>locations</span></div><div class='stat'><b>" + money(s.tiv) + "</b><span>total TIV</span></div><div class='stat'><b>" + money(s.n ? s.tiv / s.n : 0) + "</b><span>average</span></div></div>" +
      "<p class='muted small'>Loaded in " + (s.seconds < 1 ? "under a second" : s.seconds.toFixed(1) + " s") + (s.kind === "parquet" ? " from Parquet; names and addresses are read from the file when you open a location" : "") + ".</p>" +
      (s.skipped ? "<p class='muted small'>" + int(s.skipped) + " rows skipped (no usable latitude and longitude).</p>" : "") +
      (s.splitKnown ? splitBar(s) : "<p class='muted small'>No building, contents and BI split in this file: totals only.</p>") +
      "<div class='xtwo'><div><h4>Construction</h4>" + topList(s.cons, s.tiv) + "</div><div><h4>Occupancy</h4>" + topList(s.occ, s.tiv) + "</div></div>" +
      (s.ctry.length > 1 || (s.ctry[0] && s.ctry[0][0] !== "Unknown") ? "<div class='xtwo'><div><h4>Country</h4>" + topList(s.ctry, s.tiv) + "</div><div><h4>Largest locations</h4><ul class='xlist'>" + s.top.map(function (t) { return "<li><span title='" + esc(t.name || t.id) + "'>" + esc(t.name || t.id) + "</span><b>" + money(t.tiv) + "</b><em>" + esc([t.city, t.ctry].filter(function (x) { return x && x !== "Unknown"; }).join(", ")) + "</em></li>"; }).join("") + "</ul></div></div>" : "") +
      "<div class='cmpctl'><label>Colour by <select id='xColour' class='insel'>" + [["tiv", "TIV"], ["cons", "Construction"], ["occ", "Occupancy"], ["year", "Year built"]].concat(X.fz ? [["fz", "FEMA flood zone"]] : []).concat(X.fc ? [["fg", "Forecast peak gust"], ["fr", "Forecast wettest 24 h"]] : []).concat(s.quality && s.quality.n ? [["q", "Data quality issues"]] : []).map(function (o) { return "<option value='" + o[0] + "'" + (X.colour === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + "</select></label>" +
      "<label>Around point events (storm reports, quakes, fires) <select id='xKm' class='insel'>" + [5, 15, 25, 50, 100].map(function (k) { return "<option value='" + k + "'" + (+X.km === k ? " selected" : "") + ">" + k + " km</option>"; }).join("") + "</select></label>" +
      "<label class='chk'><input type='checkbox' id='xShow'" + (X.show ? " checked" : "") + "> Show locations on the map</label></div>" +
      "<details class='xsec' open><summary>Under hazards now</summary><div id='xDash'><p class='muted small'>Checking live warnings, outlooks and reports…</p></div>" +
      "<p class='muted small'>Click any warning, outlook area, fire, swath or report on the map to see the locations and TIV inside it.</p></details>" +
      "<details class='xsec' id='xQsec'" + (s.quality && s.quality.n ? " open" : "") + "><summary>Data quality" + (s.quality && s.quality.n ? " <span class='xbadge'>" + int(s.quality.n) + "</span>" : "") + "</summary><div id='xQ'>" + qualityHTML(s.quality) + "</div></details>" +
      "<details class='xsec' id='xFsec'><summary>Forecast, next 7 days</summary><div id='xF'><p class='muted small'>Peak gust and the wettest 24 hours at every location in North America, from our latest GFS and ECMWF runs, with the rain ranked as a NOAA Atlas 14 return period where it applies (US).</p><button type='button' class='chip' id='xFgo'>Check the GFS and ECMWF forecasts</button></div></details>" +
      "<details class='xsec' id='xHsec'><summary>Accumulation hotspots</summary><div id='xH'><p class='muted small'>The largest TIV inside any circle of the chosen radius, the way concentration is checked for fire-following, terrorism or a single large event.</p>" +
      "<div class='btnrow'><select class='insel' id='xHkm'>" + [1, 5, 25].map(function (k) { return "<option value='" + k + "'" + (+X.hotKm === k ? " selected" : "") + ">" + k + " km radius</option>"; }).join("") + "</select><button type='button' class='chip' id='xHgo'>Find the top 10</button></div><div id='xHlist'></div></div></details>" +
      "<details class='xsec' id='xZsec'" + (X.fz ? " open" : "") + "><summary>FEMA flood zones (US)" + (X.fz ? " <span class='xbadge'>" + Math.round(X.fz.checked / Math.max(1, X.fz.us) * 100) + "%</span>" : "") + "</summary><div id='xZ'>" + floodPanelHTML() + "</div></details>" +
      "<details class='xsec' id='xSsec'><summary>Scenarios" + (X.scenarios.length ? " <span class='xbadge'>" + X.scenarios.length + "</span>" : "") + "</summary><div id='xS'>" + scenariosHTML() + "</div></details>";
    $("xSum").hidden = false; $("xDrop").hidden = true; document.querySelector(".xsample").hidden = true;
    if ($("xCols")) $("xCols").addEventListener("click", function () { showMapping(X.mapping || {}); });
    $("xClear").addEventListener("click", clearAll);
    $("xReport").addEventListener("click", function () { openReport(); });
    $("xColour").addEventListener("change", function () { X.colour = this.value; A.savePref("x.colour", X.colour); paint(); renderLegend(); });
    $("xKm").addEventListener("change", function () { X.km = +this.value; A.savePref("x.km", X.km); updateGroups(); });
    $("xShow").addEventListener("change", function () { X.show = this.checked; X.mode = ""; refreshView(true); });
    $("xFgo").addEventListener("click", function () { runForecast(); });
    $("xHgo").addEventListener("click", function () { runHotspots(+$("xHkm").value); });
    if (X.fc) renderForecastPanel();
    if (X.hot) renderHotList();
    renderLegend();
  }
  function topList(list, tot) { return "<ul class='xlist'>" + list.map(function (r) { return "<li><span>" + esc(r[0]) + "</span><b>" + money(r[1]) + "</b><em>" + pct(r[1], tot) + "</em></li>"; }).join("") + "</ul>"; }
  // Forecast, hotspots and scenarios belong to one portfolio: a new file or a clear starts them again.
  function resetExtras() {
    X.fc = null; X.hot = null; X.scenarios = []; SC = null; card.hidden = true;
    if (/^(fg|fr|q|fz)$/.test(X.colour)) X.colour = "tiv";
    X.fz = null; FZRUN.stop = true;
    ["x_hot_f", "x_hot_l", "x_hot_t", "x_scn_f", "x_scn_l", "x_scn_c"].forEach(function (id) { if (map.getLayer(id)) map.removeLayer(id); });
    ["x_hot", "x_hotp", "x_scn"].forEach(function (id) { if (map.getSource(id)) map.removeSource(id); });
  }
  function clearAll() {
    ask({ type: "clear" }); X.loaded = false; X.summary = null; X.hex = null; resetExtras();
    ["x_pts_c", "x_hex_f", "x_hex_l"].forEach(function (id) { if (map.getLayer(id)) map.removeLayer(id); });
    ["x_pts", "x_hex"].forEach(function (id) { if (map.getSource(id)) map.removeSource(id); });
    $("xSum").hidden = true; $("xDrop").hidden = false; document.querySelector(".xsample").hidden = false; legend.hidden = true; msg("");
  }

  // ---------- map layers ----------
  var PAL = ["#b45cff", "#4fb3e8", "#3ccf8e", "#ffd34d", "#ff7a1a", "#ff5a5f", "#e879f9", "#8fd3ff"];
  function catIndexColours(list, top) {
    var expr = ["match", ["get", list === "cons" ? "c" : "o"]], names = X.summary[list === "cons" ? "consList" : "occList"];
    top.forEach(function (t, k) { var i = names.indexOf(t[0]); if (i >= 0) expr.push(i, PAL[k % PAL.length]); });
    expr.push("#8a7fa6"); return expr.length > 3 ? expr : "#8a7fa6";
  }
  function pointColour() {
    if (X.colour === "cons") return catIndexColours("cons", X.summary.cons);
    if (X.colour === "occ") return catIndexColours("occ", X.summary.occ);
    if (X.colour === "year") return ["step", ["get", "y"], "#8a7fa6", 1800, "#ff5a5f", 1950, "#ffd34d", 1980, "#4fb3e8", 2000, "#3ccf8e"];
    if (X.colour === "fg") return ["step", ["coalesce", ["get", "fg"], -1], "#3a3550", 0, "#6b6385", 40, "#ffd34d", 58, "#ff8a1a", 74, "#ff3b3b"];
    if (X.colour === "fr") return ["step", ["coalesce", ["get", "fr"], -1], "#3a3550", 0, "#6b6385", 2, "#7fc7ff", 4, "#2f7bff", 8, "#c44dff"];
    if (X.colour === "q") return ["case", ["==", ["coalesce", ["get", "q"], 0], 0], "#4a4560", "#ff3b3b"];
    if (X.colour === "fz") return ["match", ["coalesce", ["get", "fz"], 0]].concat(FZ_COL.reduce(function (a, c, k) { return k ? a.concat([k, c[0]]) : a; }, [])).concat(["#26232f"]);
    return ["interpolate", ["linear"], ["get", "r"], 0, "#c4a3ff", 0.15, "#b45cff", 0.4, "#ff7ab8", 1, "#fff2a8"];
  }
  function ensureLayers() {
    if (!X.loaded || !map.isStyleLoaded()) return;
    var E = { type: "FeatureCollection", features: [] };
    if (!map.getSource("x_hex")) map.addSource("x_hex", { type: "geojson", data: E });
    if (!map.getSource("x_pts")) map.addSource("x_pts", { type: "geojson", data: E });
    if (!map.getLayer("x_hex_f")) map.addLayer({ id: "x_hex_f", type: "fill", source: "x_hex", paint: { "fill-color": ["interpolate", ["linear"], ["get", "lt"], 4, "#2a1a4a", 6, "#6b2fb3", 7, "#b45cff", 8, "#ff7ab8", 9, "#fff2a8"], "fill-opacity": 0.62 } });
    if (!map.getLayer("x_hex_l")) map.addLayer({ id: "x_hex_l", type: "line", source: "x_hex", paint: { "line-color": "rgba(241,237,255,0.35)", "line-width": 0.6 } });
    if (!map.getLayer("x_pts_c")) map.addLayer({ id: "x_pts_c", type: "circle", source: "x_pts", paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, ["+", 1.5, ["*", 6, ["get", "r"]]], 10, ["+", 3, ["*", 14, ["get", "r"]]]],
      "circle-color": pointColour(), "circle-opacity": 0.85, "circle-stroke-color": "#07060c", "circle-stroke-width": 0.6 } });
  }
  function paint() { if (map.getLayer("x_pts_c")) map.setPaintProperty("x_pts_c", "circle-color", pointColour()); }
  function wantMode() {
    if (!X.loaded || !X.show) return "off";
    var z = map.getZoom(), small = X.summary.n <= 30000;
    if (z >= (small ? 5 : 7.5)) return "pts";
    return z < 3.5 ? "big" : z < 5.5 ? "mid" : "small";
  }
  var viewT = null;
  function refreshView(force) {
    if (!X.loaded) return;
    ensureLayers();
    var m = wantMode();
    if (m !== X.mode || force) {
      X.mode = m;
      map.getSource("x_hex").setData(m === "big" || m === "mid" || m === "small" ? X.hex[m] : { type: "FeatureCollection", features: [] });
      if (m !== "pts") map.getSource("x_pts").setData({ type: "FeatureCollection", features: [] });
    }
    if (m === "pts") {
      clearTimeout(viewT);
      viewT = setTimeout(function () {
        var b = map.getBounds(), pad = 0.2, w = b.getEast() - b.getWest(), h = b.getNorth() - b.getSouth();
        ask({ type: "view", box: [b.getWest() - w * pad, b.getSouth() - h * pad, b.getEast() + w * pad, b.getNorth() + h * pad], limit: 40000 }).then(function (r) {
          if (!r.data || X.mode !== "pts") return;
          map.getSource("x_pts").setData(r.data.fc);
          X.viewNote = r.data.total > r.data.shown ? "Showing the " + int(r.data.shown) + " largest of " + int(r.data.total) + " locations in view: zoom in for all." : "";
          renderLegend();
        });
      }, 120);
    } else { X.viewNote = ""; renderLegend(); }
  }
  map.on("moveend", function () { refreshView(false); });
  A.styleHooks.push(function () { if (X.loaded) { X.mode = ""; ensureLayers(); refreshView(true); } });

  // ---------- legend ----------
  var legend = document.createElement("div"); legend.className = "xlegend"; legend.hidden = true; document.querySelector(".stage").appendChild(legend);
  function renderLegend() {
    if (!X.loaded || !X.show) { legend.hidden = true; return; }
    var s = X.summary, h = "<b>Exposure</b> <span class='muted'>" + int(s.n) + " locations</span>";
    if (X.mode !== "pts") h += "<div class='xramp'></div><div class='xrampk'><span>$10K</span><span>$1M</span><span>$100M</span><span>$1B+</span></div><div class='muted'>TIV per hexagon. Zoom in for each location.</div>";
    else if (X.colour === "tiv") h += "<div class='xramp pt'></div><div class='xrampk'><span>smaller</span><span>larger TIV</span></div>";
    else if (X.colour === "fg") h += [["#ff3b3b", "74 mph or more"], ["#ff8a1a", "58 to 73 mph"], ["#ffd34d", "40 to 57 mph"], ["#6b6385", "under 40 mph"], ["#3a3550", "outside the model area"]].map(function (c) { return "<div><i style='background:" + c[0] + "'></i>" + c[1] + "</div>"; }).join("") + "<div class='muted'>" + esc((X.fcModel || "gfs").toUpperCase()) + " peak gust, next 7 days</div>";
    else if (X.colour === "fr") h += [["#c44dff", "8 in or more"], ["#2f7bff", "4 to 8 in"], ["#7fc7ff", "2 to 4 in"], ["#6b6385", "under 2 in"], ["#3a3550", "outside the model area"]].map(function (c) { return "<div><i style='background:" + c[0] + "'></i>" + c[1] + "</div>"; }).join("") + "<div class='muted'>" + esc((X.fcModel || "gfs").toUpperCase()) + " wettest 24 h, next 7 days</div>";
    else if (X.colour === "fz") h += FZ_COL.slice(1).filter(function (c, k) { return !X.fz || X.fz.rows[k].n; }).map(function (c) { return "<div><i style='background:" + c[0] + "'></i>" + esc(c[1]) + "</div>"; }).join("") + "<div><i style='background:#26232f'></i>not checked or outside the US</div>";
    else if (X.colour === "q") h += "<div><i style='background:#ff3b3b'></i>has a data-quality issue</div><div><i style='background:#4a4560'></i>no issue found</div>";
    else if (X.colour === "year") h += [["#ff5a5f", "before 1950"], ["#ffd34d", "1950 to 1979"], ["#4fb3e8", "1980 to 1999"], ["#3ccf8e", "2000 on"], ["#8a7fa6", "unknown"]].map(function (c) { return "<div><i style='background:" + c[0] + "'></i>" + c[1] + "</div>"; }).join("");
    else { var top = X.colour === "cons" ? s.cons : s.occ; h += top.map(function (t, k) { return "<div><i style='background:" + PAL[k % PAL.length] + "'></i>" + esc(t[0]) + "</div>"; }).join("") + "<div><i style='background:#8a7fa6'></i>other</div>"; }
    if (X.viewNote) h += "<div class='muted'>" + esc(X.viewNote) + "</div>";
    legend.innerHTML = h; legend.hidden = false;
  }

  // ---------- hover and click on exposure ----------
  var tip = document.createElement("div"); tip.className = "hoverval xtip"; tip.hidden = true; document.querySelector(".stage").appendChild(tip);
  var hoverI = -1, recCache = {};
  function recHTML(r) {
    var place = [r.addr, r.city, r.st, r.zip, r.ctry && r.ctry !== "Unknown" ? r.ctry : ""].filter(Boolean);
    return "<b>" + esc(r.name || r.id || "Location") + "</b>" + (r.name ? " <span class='muted'>" + esc(r.id) + "</span>" : "") + (r.acc ? "<br><span class='muted'>" + esc(r.acc) + "</span>" : "") +
      (place.length ? "<br>" + esc(place.join(", ")) : "") +
      "<br>TIV " + money(r.tiv) + (r.bldg + r.cont + r.bi > 0 ? " <span class='muted'>(B " + money(r.bldg) + " · C " + money(r.cont) + " · BI " + money(r.bi) + ")</span>" : "") +
      "<br>" + esc(r.cons) + " · " + esc(r.occ) + (r.stories ? " · " + r.stories + " stor" + (r.stories > 1 ? "ies" : "y") : "") + (r.year ? " · built " + r.year : "");
  }
  function getRec(i) { return recCache[i] ? Promise.resolve(recCache[i]) : ask({ type: "rec", i: i }).then(function (r) { return (recCache[i] = r.data); }); }
  map.on("mousemove", function (e) {
    if (!X.loaded) return;
    var f = map.getLayer("x_pts_c") ? map.queryRenderedFeatures(e.point, { layers: ["x_pts_c", "x_hex_f"] }) : [];
    if (!f.length) { tip.hidden = true; hoverI = -1; return; }
    var p = f[0].properties; tip.style.left = (e.point.x + 14) + "px"; tip.style.top = (e.point.y + 14) + "px";
    if (f[0].layer.id === "x_hex_f") { tip.innerHTML = "<b>" + int(p.n) + " locations</b><br>TIV " + money(p.tiv) + (p.bldg + p.cont + p.bi > 0 ? "<br><span class='muted'>B " + money(p.bldg) + " · C " + money(p.cont) + " · BI " + money(p.bi) + "</span>" : "") + "<br><span class='muted'>Click to zoom in</span>"; tip.hidden = false; return; }
    if (p.i === hoverI) { tip.hidden = false; return; }
    hoverI = p.i; getRec(p.i).then(function (r) { if (hoverI === p.i && r) { tip.innerHTML = recHTML(r); tip.hidden = false; } });
  });
  map.on("mouseleave", "x_pts_c", function () { tip.hidden = true; hoverI = -1; });
  A.clickGuard = function (e) {
    if (DRAW) { addCorner(e); return true; }
    if (!X.loaded || !map.getLayer("x_pts_c")) return false;
    var f = map.queryRenderedFeatures([[e.point.x - 3, e.point.y - 3], [e.point.x + 3, e.point.y + 3]], { layers: ["x_pts_c"] });
    if (f.length) {
      var hz = (A.clickable || []).filter(function (id) { return map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none"; });
      var hazard = hz.length && map.queryRenderedFeatures(e.point, { layers: hz }).length > 0;
      if (!hazard || e.originalEvent && e.originalEvent.shiftKey) {
        getRec(f[0].properties.i).then(function (r) { new maplibregl.Popup({ maxWidth: "320px" }).setLngLat([r.lon, r.lat]).setHTML("<div class='xrec'>" + recHTML(r) + "</div>").addTo(map); });
        return true;
      }
      return false;   // a hazard is here too: its popup will list this location among the ones inside
    }
    var hx = map.queryRenderedFeatures(e.point, { layers: ["x_hex_f"] });
    if (hx.length) { map.easeTo({ center: e.lngLat, zoom: Math.min(map.getZoom() + 2.5, 9) }); return true; }
    return false;
  };

  // ---------- what's inside this hazard (popups) ----------
  function pip(ring, x, y) { var a = false; for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) { var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) a = !a; } return a; }
  function contains(g, x, y) {
    if (!g) return false;
    var polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    return polys.some(function (p) { if (!pip(p[0], x, y)) return false; for (var h = 1; h < p.length; h++) if (pip(p[h], x, y)) return false; return true; });
  }
  function featsAt(src, ll) { return ((state.data[src] && state.data[src].features) || []).filter(function (f) { return contains(f.geometry, ll.lng, ll.lat); }); }
  // Which hazard shape a clicked feature stands for, in full (tiles clip shapes, so use the loaded data).
  function hazardOf(f, ll) {
    var id = f.layer.id, p = f.properties || {}, km = +X.km;
    var all = function (src) { return (state.data[src] && state.data[src].features) || []; };
    if (id === "nws_alerts_fill") {
      var g = all("nws_alerts").filter(function (x) { var q = x.properties; return p.id ? q.id === p.id : q.event === p.event && String(q.ends || q.expires) === String(p.ends || p.expires); });
      return { geoms: g.map(function (x) { return x.geometry; }), what: "inside this " + (p.event || "alert") };
    }
    if (id === "eccc_alerts_fill") return { geoms: featsAt("eccc_alerts", ll).filter(function (x) { return x.properties._name === p._name; }).map(function (x) { return x.geometry; }), what: "inside this alert" };
    if (id === "spc_fill") return { geoms: all("spc").filter(function (x) { return x.properties.LABEL === p.LABEL; }).map(function (x) { return x.geometry; }), what: "in the SPC " + (p.LABEL2 || p.LABEL) + " area (and higher)" };
    var polySrc = { fire_f: "hist_fire", ca_fire_f: "ca_fire", dat_f: "hist_dat", eu_f: "warn_eu", jp_f: "warn_jp" }[id];
    if (polySrc) return { geoms: featsAt(polySrc, ll).slice(0, 1).map(function (x) { return x.geometry; }), what: id === "dat_f" ? "inside this damage swath" : id === "eu_f" ? "in this country" : id === "jp_f" ? "in this municipality" : "inside this fire perimeter" };
    if (/^(lsr_c|spc_pts|quakes_c|gd_c|gdh_c|ca_fire_pts|nhc_storms_c)$/.test(id) && f.geometry && f.geometry.type === "Point") return { geoms: [f.geometry], km: km, what: "within " + km + " km" };
    if (id === "spc_torn" || id === "dat_l") return { geoms: [f.geometry], km: 1.5, what: "within 1.5 km of this tornado track" };
    if (id === "hur_l") return { geoms: [f.geometry], km: 100, what: "within 100 km of this track" };
    return null;
  }
  A.popupHooks.push(function (f, ll) {
    if (!X.loaded) return "";
    var hz = hazardOf(f, ll); if (!hz || !hz.geoms.length) return "";
    var n = ++X.popN, idn = "xpop" + n;
    X.popHz = X.popHz || {}; var what = hz.what.replace(/^inside this |^in this |^within [\d.]+ km of this |^in the /, "").replace(/^\w/, function (c) { return c.toUpperCase(); }), pn = f.properties && (f.properties.name || f.properties.event) || "";
    X.popHz[n] = { name: what + (pn && pn !== what ? ": " + pn + (f.properties.year ? " " + f.properties.year : "") : ""), geoms: hz.geoms, km: hz.km || 0 };
    ask({ type: "inside", geoms: hz.geoms, km: hz.km || 0 }).then(function (r) {
      var el = $(idn); if (!el) return;
      var s = r.data;
      el.innerHTML = "<b>Your exposure " + esc(hz.what) + "</b>" + (s.n ? "<br>" + int(s.n) + " location" + (s.n > 1 ? "s" : "") + " · " + money(s.tiv) + " TIV <span class='muted'>(" + pct(s.tiv, X.summary.tiv) + " of the portfolio)</span>" +
        (X.summary.splitKnown ? splitBar(s) : "") +
        (s.cons.length ? "<div class='muted small'>Construction: " + s.cons.slice(0, 3).map(function (c) { return esc(c[0]) + " " + money(c[1]); }).join(" · ") + "</div>" : "") +
        (s.occ.length ? "<div class='muted small'>Occupancy: " + s.occ.slice(0, 3).map(function (c) { return esc(c[0]) + " " + money(c[1]); }).join(" · ") + "</div>" : "") +
        "<div class='muted small'>Largest: " + s.top.slice(0, 3).map(function (t) { return esc(t.name || t.id) + " " + money(t.tiv); }).join(" · ") + "</div>" : "<br><span class='muted'>None of your locations.</span>") +
        "<div><a href='#' class='xuse' data-xscn='" + n + "'>Use as a scenario: move it over the portfolio ›</a></div>";
    });
    return "<div class='xpop' id='" + idn + "'><b>Your exposure " + esc(hz.what) + "</b><br><span class='muted'>Counting…</span></div>";
  });

  // ---------- live dashboard: TIV under hazards now ----------
  var groupT = null;
  function updateGroups() { clearTimeout(groupT); groupT = setTimeout(runGroups, 600); }
  function runGroups() {
    if (!X.loaded || !$("xDash")) return;
    var groups = [], by = function (src, keyFn, labelFn, filt, color, layer) {
      var g = {};
      ((state.data[src] && state.data[src].features) || []).forEach(function (f) { if (!f.geometry || (filt && !filt(f.properties))) return; var k = keyFn(f.properties); (g[k] = g[k] || { geoms: [], col: f.properties._col || color }).geoms.push(f.geometry); });
      Object.keys(g).forEach(function (k) { groups.push({ key: src + ":" + k, label: labelFn(k), geoms: g[k].geoms, col: g[k].col, layer: layer }); });
    };
    by("nws_alerts", function (p) { return p.event; }, function (k) { return k; }, function (p) { return /Warning|Watch|Advisory|Statement/.test(p.event || ""); }, "#ffa500", "nws_alerts");
    by("eccc_alerts", function (p) { return p._name; }, function (k) { return k + " (Canada)"; }, null, "#ff8a1a", "eccc_alerts");
    by("spc", function (p) { return p.LABEL; }, function (k) { return "SPC day 1: " + ({ TSTM: "general thunder", MRGL: "marginal", SLGT: "slight", ENH: "enhanced", MDT: "moderate", HIGH: "high" }[k] || k) + " or higher"; }, function (p) { return p.LABEL !== "TSTM"; }, "#f6f67f", "spc");
    if (state.data.lsr && state.data.lsr.features.length) groups.push({ key: "lsr", label: "Storm reports shown (within " + X.km + " km)", geoms: state.data.lsr.features.map(function (f) { return f.geometry; }), km: +X.km, col: "#3ccf8e", layer: "lsr" });
    if (state.fire && state.fire.year === "current" && state.data.hist_fire && state.data.hist_fire.features.length) groups.push({ key: "fire", label: "Current US fire perimeters", geoms: state.data.hist_fire.features.map(function (f) { return f.geometry; }), col: "#ff5a1f", layer: "hist_fire" });
    if (state.fire && state.fire.year === "current" && state.data.ca_fire) { var ca = state.data.ca_fire.features.filter(function (f) { return f.properties._k === "perim"; }); if (ca.length) groups.push({ key: "cafire", label: "Current Canada fire perimeters", geoms: ca.map(function (f) { return f.geometry; }), col: "#ff7a1a", layer: "ca_fire" }); }
    X.groups = groups;
    if (!groups.length) { $("xDash").innerHTML = "<p class='muted small'>No live warnings or outlooks loaded right now.</p>"; return; }
    ask({ type: "groups", groups: groups.map(function (g) { return { key: g.key, label: g.label, geoms: g.geoms, km: g.km }; }) }).then(function (r) {
      var rows = r.data.filter(function (x) { return x.n > 0; }).sort(function (a, b) { return b.tiv - a.tiv; });
      var col = {}; groups.forEach(function (g) { col[g.key] = g; });
      $("xDash").innerHTML = rows.length ? "<ul class='xdash'>" + rows.slice(0, 14).map(function (x) {
        return "<li><button type='button' data-xg='" + esc(x.key) + "'><i style='background:" + esc(col[x.key].col || "#888") + "'></i><span>" + esc(x.label) + "</span><b>" + money(x.tiv) + "</b><em>" + int(x.n) + " loc · " + pct(x.tiv, X.summary.tiv) + "</em></button></li>";
      }).join("") + "</ul>" : "<p class='muted small'>None of your locations is under a current warning, advisory, outlook area or loaded report.</p>";
    });
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button[data-xg]"); if (!b) return;
    var g = (X.groups || []).filter(function (x) { return x.key === b.getAttribute("data-xg"); })[0]; if (!g) return;
    if (g.layer) A.turnOn([g.layer]);
    A.flyBox(A.bboxOf(g.geoms.map(function (x) { return { geometry: x }; })), 8);
  });
  A.dataHooks.push(function (id) { if (X.loaded && /^(nws_alerts|eccc_alerts|spc|lsr|hist_fire|ca_fire)$/.test(id)) updateGroups(); });



  // ---------- data quality ----------
  function qualityHTML(q) {
    if (!q) return "<p class='muted small'>Not checked.</p>";
    if (q.error) return "<p class='muted small'>The quality check could not run: " + esc(q.error) + "</p>";
    var sk = q.skipped ? "<p class='muted small'>" + int(q.skipped) + " rows had no usable latitude and longitude and were left out.</p>" : "";
    if (!q.n) return "<p class='xok'>No issues found: every location is on land, in the country its row names, with sensible values.</p>" + sk;
    return "<p class='muted small'>" + int(q.n) + " location" + (q.n > 1 ? "s" : "") + " (" + money(q.tiv) + ", " + pct(q.tiv, X.summary.tiv) + " of TIV) " + (q.n > 1 ? "have" : "has") + " at least one issue. Checked against Natural Earth coastlines, lakes and borders at about 5 km.</p>" +
      "<ul class='xqlist'>" + q.flags.map(function (f) { return "<li><span>" + esc(f.label) + "</span><b>" + int(f.n) + "</b><em>" + money(f.tiv) + "</em></li>"; }).join("") + "</ul>" + sk +
      "<div class='btnrow'><button type='button' class='chip' id='xQshow'>Show them on the map</button><button type='button' class='chip' id='xQdl'>Download the flagged rows (CSV)</button></div>";
  }
  document.addEventListener("click", function (e) {
    if (e.target.id === "xQshow") { X.colour = "q"; A.savePref("x.colour", X.colour); if ($("xColour")) $("xColour").value = "q"; paint(); renderLegend(); A.closePop(); var b = X.summary.box; map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60, maxZoom: 9 }); }
    else if (e.target.id === "xQdl") { var bt = e.target; bt.textContent = "Preparing…"; ask({ type: "qualityCsv", mask: 255 }).then(function (r) { save(r.blob, slug() + "-data-quality.csv"); bt.textContent = int(r.rows) + " rows saved"; }); }
  });

  // ---------- forecast at each location ----------
  X.fcModel = A.readPref("x.fcModel", "gfs");
  function loadFrames(m, field, hours) {
    var out = {}, i = 0;
    var next = function () { if (i >= hours.length) return Promise.resolve(); var h = hours[i++]; return WXModels.frame(m, field, h).then(function (f) { out[h] = f; }, function () {}).then(next); };
    return Promise.all([next(), next(), next(), next()]).then(function () { return out; });
  }
  function fcModel(model, note) {
    return WXModels.manifest(model).then(function (m) {
      var fg = m.fields.gust, fa = m.fields.apcp;
      if (!fg && !fa) throw new Error("no gust or rain fields in the " + model.toUpperCase() + " run");
      var gh = fg ? fg.hours.filter(function (h) { return h > 0 && h <= 168; }) : [], ah = fa ? fa.hours.filter(function (h) { return h <= 168; }) : [];
      note(model.toUpperCase() + ": loading " + (gh.length + ah.length) + " frames…");
      return Promise.all([loadFrames(m, "gust", gh), loadFrames(m, "apcp", ah), fa ? WXModels.climo("atlas14").catch(function () { return null; }) : null]).then(function (r) {
        var G = r[0], R = r[1], cl = r[2], any = G[gh[0]] || R[ah[ah.length - 1]]; if (!any) throw new Error("frames did not load");
        var w = any.w, h = any.h, n = w * h, gust = new Float32Array(n).fill(NaN), gustHr = new Int16Array(n), rain = new Float32Array(n).fill(NaN), rainHr = new Int16Array(n), k;
        gh.forEach(function (hr) { var f = G[hr]; if (!f || f.w !== w) return; for (k = 0; k < n; k++) { var v = f.vals[k]; if (v === v && !(gust[k] >= v)) { gust[k] = v; gustHr[k] = hr; } } });
        ah.forEach(function (hr) { var a = R[hr], b = hr >= 24 ? R[hr - 24] : hr === 24 ? null : undefined; if (!a || a.w !== w || hr < 24 || (hr > 24 && !b)) return;
          for (k = 0; k < n; k++) { var v = a.vals[k] - (b ? b.vals[k] : 0); if (v === v && !(rain[k] >= v)) { rain[k] = Math.max(0, v); rainHr[k] = hr; } } });
        if (!ah.length) rain.fill(NaN);
        var rp = null;
        if (cl && cl.m && cl.m.aris) { var g0 = cl.grids[String(cl.m.aris[0])]; if (g0 && g0.w === w && g0.h === h) { rp = WXModels.classifyRP(rain, cl.m.aris.map(function (a) { return cl.grids[String(a)].vals; }), cl.m.aris, 0.1); for (k = 0; k < n; k++) if (rp[k] !== rp[k]) rp[k] = 0; } }
        return { model: model, run: m.run, runTime: m.run_time, domain: m.domain, w: w, h: h, gust: gust, gustHr: gustHr, rain: rain, rainHr: rainHr, rp: rp, hasRain: !!ah.length };
      });
    });
  }
  function runForecast() {
    var el = $("xF"); if (!el || !window.WXModels) return;
    var note = function (t) { var p = el.querySelector(".xfnote") || el.appendChild(Object.assign(document.createElement("p"), { className: "muted small xfnote" })); p.textContent = t; };
    var btn = $("xFgo"); if (btn) { btn.disabled = true; btn.textContent = "Checking…"; }
    var got = [], errs = [];
    var one = function (mdl) { return fcModel(mdl, note).then(function (g) { got.push(g); }, function (e) { errs.push(mdl.toUpperCase() + ": " + e.message); }); };
    one("gfs").then(function () { return one("ecmwf"); }).then(function () {
      if (!got.length) { note("No forecast could be loaded. " + errs.join(" · ")); if (btn) { btn.disabled = false; btn.textContent = "Try again"; } return; }
      return ask({ type: "forecast", grids: got }).then(function () { return ask({ type: "forecastRows" }); }).then(function (r) {
        msg(""); X.fc = r.data; X.fc.errs = errs; X.fc.hasRain = got.some(function (g) { return g.hasRain; });
        if (!X.fc.meta[X.fcModel]) X.fcModel = Object.keys(X.fc.meta)[0];
        return ask({ type: "viewModel", model: X.fcModel });
      }).then(function () { renderSummary(); var d = $("xFsec"); if (d) d.open = true; X.mode = ""; refreshView(true); if ($("xrep")) { runReport.full = true; runReport(); } });
    });
  }
  function fcRowsHTML(rows, compact) {
    var tot = X.summary.tiv, by = {};
    rows.forEach(function (r) { (by[r.model] = by[r.model] || []).push(r); });
    return Object.keys(by).map(function (m) {
      var meta = X.fc.meta[m], list = by[m];
      return "<h4 class='xrsec'>" + esc(m.toUpperCase()) + " <span class='muted'>run " + esc(String(meta.run).slice(0, 8)) + " " + esc(String(meta.run).slice(8)) + "z · " + int(meta.inDom) + " locations in the model area</span></h4>" +
        "<table class='tbl xrt'><thead><tr><th>Forecast</th><th>Locations</th><th>TIV</th><th title='This TIV as a percentage of the whole portfolio&#39;s TIV'>% of portfolio TIV</th>" + (compact ? "" : "<th>Building · Contents · BI</th>") + "</tr></thead><tbody>" +
        list.map(function (r) {
          return "<tr class='xrrow'><td>" + esc(r.label) + "</td><td>" + int(r.n) + "</td><td><b>" + money(r.tiv) + "</b></td><td>" + pct(r.tiv, tot) + "</td>" + (compact ? "" : "<td class='muted'>" + money(r.bldg) + " · " + money(r.cont) + " · " + money(r.bi) + "</td>") + "</tr>" +
            "<tr class='xrdet' hidden><td colspan='" + (compact ? 4 : 5) + "'>" + (r.n ? "Largest: " + r.top.map(function (t) { return "<a href='#' data-fly='" + t.lon + "," + t.lat + "'>" + esc(t.name || t.id) + "</a> " + money(t.tiv) + " (" + Math.round(t.gust) + " mph, " + (t.rain === t.rain ? t.rain.toFixed(1) + " in" : "no rain data") + ")"; }).join(" · ") : "None.") + "</td></tr>";
        }).join("") + "</tbody></table>" + (meta.hasRp ? "" : "<p class='muted small'>No Atlas 14 return periods for this run" + (X.fc.hasRain ? " (they cover the US only, on the GFS grid)" : " (no rain in this run)") + ".</p>");
    }).join("");
  }
  function renderForecastPanel() {
    var el = $("xF"); if (!el || !X.fc) return;
    var rows = X.fc.rows.filter(function (r) { return r.n > 0; });
    el.innerHTML = (rows.length ? fcRowsHTML(rows, true) : "<p class='xok'>No location reaches 40 mph gusts or 2 in of rain in 24 hours in the next 7 days.</p>") +
      (X.fc.errs.length ? "<p class='muted small'>" + esc(X.fc.errs.join(" · ")) + "</p>" : "") +
      "<div class='btnrow'>" + Object.keys(X.fc.meta).map(function (m) { return "<button type='button' class='chip" + (X.fcModel === m ? " on" : "") + "' data-fcm='" + m + "'>Map " + m.toUpperCase() + "</button>"; }).join("") +
      "<button type='button' class='chip' id='xFcol'>Colour by peak gust</button><button type='button' class='chip' id='xFdl'>Download (CSV)</button><button type='button' class='chip' id='xFgo'>Refresh</button></div>";
    $("xFgo").addEventListener("click", function () { runForecast(); });
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-fcm]");
    if (b) { X.fcModel = b.getAttribute("data-fcm"); A.savePref("x.fcModel", X.fcModel); ask({ type: "viewModel", model: X.fcModel }).then(function () { X.mode = ""; refreshView(true); renderForecastPanel(); renderLegend(); }); return; }
    if (e.target.id === "xFcol") { X.colour = "fg"; A.savePref("x.colour", X.colour); if ($("xColour")) $("xColour").value = "fg"; paint(); renderLegend(); return; }
    if (e.target.id === "xFdl") { var bt = e.target; bt.textContent = "Preparing…"; ask({ type: "forecastCsv" }).then(function (r) { save(r.blob, slug() + "-forecast-7-days.csv"); bt.textContent = int(r.rows) + " rows saved"; }); }
  });


  // ---------- FEMA flood zones (US): zone shapes per 0.02-degree square, via the Worker ----------
  var FZ_COL = [null, ["#0b3d91", "V, VE: coastal high hazard"], ["#d6304b", "Regulatory floodway (in AE)"], ["#2f7bff", "AE: 1%, base flood elevation set"], ["#5aa9ff", "A: 1%, no base flood elevation"],
    ["#7fc7ff", "AO: 1%, shallow sheet flow"], ["#9fd8ff", "AH: 1%, shallow ponding"], ["#64d2c8", "AR, A99: 1%, levee being restored or built"], ["#ffb020", "Shaded X (old B): 0.2% annual chance"],
    ["#ffd34d", "X behind a levee"], ["#6b6385", "Unshaded X (old C): minimal hazard"], ["#a99cc4", "D: undetermined"], ["#4fb3e8", "Open water"], ["#3a3550", "Not mapped by FEMA"]];
  if (window.WXFlood) FZ_COL = FZ_COL.map(function (c, k) { return c && [WXFlood.CATS[k][3], c[1]]; });   // same colours as the map layer
  var FZRUN = { busy: false, stop: false };
  function floodPanelHTML() {
    var why = "<p class='muted small'>Looks up FEMA's effective flood zone (National Flood Hazard Layer) for each US location, largest TIV first. The site asks FEMA, through its own Worker, for the zone shapes in each 2 km square that holds locations: only the square's grid numbers are sent, never a location's coordinates, names or values.</p>";
    if (FZRUN.busy) return why + "<p id='xZprog' class='muted small'>" + esc(FZRUN.note || "Starting…") + "</p><button type='button' class='chip' id='xZstop'>Stop</button>";
    var sel = "<select class='insel' id='xZn'>" + [[400, "400 squares (about 1 to 2 minutes)"], [2000, "2,000 squares (about 5 to 10 minutes)"], [1e9, "every square (can take an hour or more)"]].map(function (o) { return "<option value='" + o[0] + "'" + (FZRUN.n === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + "</select>";
    if (!X.fz) return why + "<div class='btnrow'>" + sel + "<button type='button' class='chip' id='xZgo'>Check flood zones</button></div>" + (FZRUN.err ? "<p class='muted small'>" + esc(FZRUN.err) + "</p>" : "");
    var z = X.fz, sf = z.rows.filter(function (r) { return r.sfha; }).reduce(function (a, r) { return [a[0] + r.n, a[1] + r.tiv]; }, [0, 0]);
    return "<p class='muted small'>" + int(z.checked) + " of " + int(z.us) + " US locations checked (" + int(z.done) + " of " + int(z.tiles) + " squares, largest TIV first).</p>" +
      "<p><b>" + int(sf[0]) + " locations, " + money(sf[1]) + "</b> in the Special Flood Hazard Area (A and V zones, 1% annual chance), " + pct(sf[1], z.tivChecked) + " of the TIV checked.</p>" +
      "<ul class='xqlist'>" + z.rows.filter(function (r) { return r.n; }).map(function (r) { return "<li><span><i class='ldot' style='background:" + FZ_COL[r.cat][0] + "'></i>" + esc(FZ_COL[r.cat][1]) + "</span><b>" + int(r.n) + "</b><em>" + money(r.tiv) + "</em></li>"; }).join("") + "</ul>" +
      "<div class='btnrow'>" + (z.done < z.tiles ? sel + "<button type='button' class='chip' id='xZmore'>Check more</button>" : "") + "<button type='button' class='chip' id='xZcol'>Colour by flood zone</button><button type='button' class='chip' id='xZdl'>Locations with zones (CSV)</button></div>" +
      (FZRUN.err ? "<p class='muted small'>" + esc(FZRUN.err) + "</p>" : "");
  }
  function floodReportHTML() {
    if (!X.fz) return "<p class='muted'>Not checked yet. <button type='button' class='chip' id='xrZgo'>Check flood zones</button></p>";
    var z = X.fz, rows = z.rows.filter(function (r) { return r.n; }), sf = rows.filter(function (r) { return r.sfha; });
    var sum = function (a, k) { return a.reduce(function (s2, r) { return s2 + r[k]; }, 0); };
    return "<p class='muted small'>FEMA's effective flood zones for " + int(z.checked) + " of " + int(z.us) + " US locations (" + pct(z.tivChecked, z.tivUS) + " of US TIV), largest TIV first. Locations outside the US are not covered by FEMA.</p>" +
      "<table class='tbl xrt'><thead><tr><th>Flood zone</th><th>Locations</th><th>TIV</th><th title='This TIV as a percentage of the TIV of all locations checked against FEMA&#39;s maps'>% of checked TIV</th><th>Building · Contents · BI</th></tr></thead><tbody>" +
      "<tr class='xrrow'><td><b>Special Flood Hazard Area (all A and V zones)</b></td><td><b>" + int(sum(sf, "n")) + "</b></td><td><b>" + money(sum(sf, "tiv")) + "</b></td><td>" + pct(sum(sf, "tiv"), z.tivChecked) + "</td><td class='muted'>" + money(sum(sf, "bldg")) + " · " + money(sum(sf, "cont")) + " · " + money(sum(sf, "bi")) + "</td></tr><tr class='xrdet' hidden><td colspan='5'></td></tr>" +
      rows.map(function (r) {
        return "<tr class='xrrow'><td><i class='ldot' style='background:" + FZ_COL[r.cat][0] + "'></i>" + esc(r.label) + "</td><td>" + int(r.n) + "</td><td>" + money(r.tiv) + "</td><td>" + pct(r.tiv, z.tivChecked) + "</td><td class='muted'>" + money(r.bldg) + " · " + money(r.cont) + " · " + money(r.bi) + "</td></tr>" +
          "<tr class='xrdet' hidden><td colspan='5'>Largest: " + r.top.map(function (t) { return "<a href='#' data-fly='" + t.lon + "," + t.lat + "'>" + esc(t.name || t.id) + "</a> " + money(t.tiv); }).join(" · ") + "</td></tr>";
      }).join("") + "</tbody></table><div class='btnrow'>" + (z.done < z.tiles ? "<button type='button' class='chip' id='xrZgo'>Check the next 400 squares</button>" : "") + "<button type='button' class='chip' id='xZdl'>Locations with flood zones (CSV)</button></div>" +
      "<p class='muted small'>Source: FEMA National Flood Hazard Layer, effective maps only. A location is placed by its coordinates, so geocoding error near a zone boundary matters; FEMA's maps are not a flood risk score and leave out areas with no digital map (shown as not mapped).</p>";
  }
  function renderFlood() { var z = $("xZ"); if (z) z.innerHTML = floodPanelHTML(); var sm = $("xZsec"); if (sm && X.fz) sm.open = true; if ($("xrep")) { runReport.full = true; runReport(); } }
  function esriToPolys(j) {
    return (j.features || []).filter(function (f) { return f.geometry && f.geometry.rings && f.geometry.rings.length; }).map(function (f) {
      var a = f.attributes || {}; return { zone: a.FLD_ZONE || a.fld_zone, sub: a.ZONE_SUBTY || a.zone_subty, rings: f.geometry.rings };
    });
  }
  function fetchSquare(t) {
    var polys = [], o = 0;
    var page = function () {
      return fetch("/api/nfhl?x=" + t.x + "&y=" + t.y + "&o=" + o).then(function (r) { if (!r.ok) throw new Error("FEMA flood map service did not answer (" + r.status + ")"); return r.json(); }).then(function (j) {
        if (j.error) throw new Error("FEMA flood map service: " + (j.error.message || j.error));
        polys = polys.concat(esriToPolys(j));
        if ((j.exceededTransferLimit || (j.features || []).length === 1000) && o < 20000) { o += 1000; return page(); }
        return { x: t.x, y: t.y, polys: polys };
      });
    };
    return page();
  }
  function runFlood(maxSquares) {
    if (FZRUN.busy) return;
    FZRUN = { busy: true, stop: false, note: "Finding the squares that hold US locations…", err: "", n: FZRUN.n };
    renderFlood();
    ask({ type: "floodTiles" }).then(function (r) {
      var d = r.data, todo = d.todo.slice(0, maxSquares), done = 0, bad = 0, batch = [], i = 0;
      if (!d.us) { FZRUN.busy = false; FZRUN.err = "No locations in the United States or its territories, so there is nothing for FEMA's maps to check."; renderFlood(); return; }
      var note = function () { FZRUN.note = "Checked " + done + " of " + todo.length + " squares" + (bad ? ", " + bad + " failed" : "") + "…"; var p = $("xZprog"); if (p) p.textContent = FZRUN.note; };
      var flush = function () { if (!batch.length) return Promise.resolve(); var b = batch; batch = []; return ask({ type: "floodAssign", tiles: b }); };
      var worker = function () {
        if (FZRUN.stop || i >= todo.length) return Promise.resolve();
        var t = todo[i++];
        return fetchSquare(t).then(function (sq) { batch.push(sq); done++; }, function (e) { bad++; FZRUN.err = e.message; }).then(function () { note(); return batch.length >= 25 ? flush() : null; }).then(worker);
      };
      return Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]).then(flush).then(function () { return ask({ type: "floodRows" }); }).then(function (r2) {
        var z = r2.data; FZRUN.busy = false;
        if (z && z.checked) X.fz = z;
        if (bad && !(z && z.checked)) FZRUN.err = "No squares could be checked: " + FZRUN.err;
        else if (bad) FZRUN.err = bad + " squares could not be checked (" + FZRUN.err + "); run the check again later to fill them in.";
        renderSummary(); X.mode = ""; refreshView(true); renderFlood();
      });
    }).catch(function (e) { FZRUN.busy = false; FZRUN.err = e.message; renderFlood(); });
  }
  document.addEventListener("click", function (e) {
    var id = e.target.id;
    if (id === "xZgo" || id === "xZmore") { var nsel = $("xZn"); FZRUN.n = nsel ? +nsel.value : 400; runFlood(FZRUN.n); }
    else if (id === "xZstop") { FZRUN.stop = true; }
    else if (id === "xZcol") { X.colour = "fz"; A.savePref("x.colour", X.colour); if ($("xColour")) $("xColour").value = "fz"; paint(); renderLegend(); }
    else if (id === "xZdl") { var bt = e.target; bt.textContent = "Preparing…"; ask({ type: "floodCsv" }).then(function (r) { save(r.blob, slug() + "-fema-flood-zones.csv"); bt.textContent = int(r.rows) + " rows saved"; }); }
  });

  // ---------- accumulation hotspots ----------
  function circlePoly(lon, lat, km) { var ring = []; for (var a = 0; a <= 64; a++) { var t = a / 64 * 2 * Math.PI; ring.push([lon + km / (111.195 * Math.cos(lat * Math.PI / 180)) * Math.cos(t), lat + km / 111.195 * Math.sin(t)]); } return { type: "Polygon", coordinates: [ring] }; }
  function hotLayers() {
    if (!X.hot || !map.isStyleLoaded()) return;
    var fc = { type: "FeatureCollection", features: X.hot.list.map(function (h, k) { return { type: "Feature", geometry: circlePoly(h.lon, h.lat, X.hot.km), properties: { rank: String(k + 1) } }; }) },
      pts = { type: "FeatureCollection", features: X.hot.list.map(function (h, k) { return { type: "Feature", geometry: { type: "Point", coordinates: [h.lon, h.lat] }, properties: { rank: String(k + 1), label: "#" + (k + 1) + " " + money(h.tiv) } }; }) };
    if (!map.getSource("x_hot")) map.addSource("x_hot", { type: "geojson", data: fc }); else map.getSource("x_hot").setData(fc);
    if (!map.getSource("x_hotp")) map.addSource("x_hotp", { type: "geojson", data: pts }); else map.getSource("x_hotp").setData(pts);
    if (!map.getLayer("x_hot_f")) map.addLayer({ id: "x_hot_f", type: "fill", source: "x_hot", paint: { "fill-color": "#ffd34d", "fill-opacity": 0.12 } });
    if (!map.getLayer("x_hot_l")) map.addLayer({ id: "x_hot_l", type: "line", source: "x_hot", paint: { "line-color": "#ffd34d", "line-width": 2 } });
    if (!map.getLayer("x_hot_t")) map.addLayer({ id: "x_hot_t", type: "symbol", source: "x_hotp", layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 12, "text-offset": [0, -1.4], "text-allow-overlap": true }, paint: { "text-color": "#ffd34d", "text-halo-color": "#07060c", "text-halo-width": 1.5 } });
  }
  A.styleHooks.push(function () { hotLayers(); scnLayers(); });
  function runHotspots(km) {
    X.hotKm = km; var el = $("xHlist"); if (el) el.innerHTML = "<p class='muted small'>Searching…</p>";
    ask({ type: "hotspots", km: km, top: 10 }).then(function (r) { msg(""); X.hot = { km: km, list: r.data }; hotLayers(); renderHotList(); if ($("xrep")) { runReport.full = true; runReport(); } });
  }
  function hotTable(compact) {
    var tot = X.summary.tiv;
    return "<table class='tbl xrt'><thead><tr><th>#</th><th>Near</th><th>Locations</th><th>TIV</th><th title='This TIV as a percentage of the whole portfolio&#39;s TIV'>% of portfolio TIV</th>" + (compact ? "" : "<th>Largest</th>") + "</tr></thead><tbody>" + X.hot.list.map(function (h, k) {
      var near = h.top[0] ? [h.top[0].city, h.top[0].ctry].filter(function (x) { return x && x !== "Unknown"; }).join(", ") : "";
      return "<tr><td>" + (k + 1) + "</td><td><a href='#' data-fly='" + h.lon + "," + h.lat + "'>" + esc(near || (h.lat.toFixed(3) + ", " + h.lon.toFixed(3))) + "</a></td><td>" + int(h.n) + "</td><td><b>" + money(h.tiv) + "</b></td><td>" + pct(h.tiv, tot) + "</td>" +
        (compact ? "" : "<td class='muted'>" + h.top.map(function (t) { return esc(t.name || t.id) + " " + money(t.tiv); }).join(" · ") + "</td>") + "</tr>";
    }).join("") + "</tbody></table>";
  }
  function renderHotList() {
    var el = $("xHlist"); if (!el || !X.hot) return;
    el.innerHTML = "<p class='muted small'>Circles of " + X.hot.km + " km radius, not overlapping, largest first.</p>" + hotTable(true) +
      "<div class='btnrow'><button type='button' class='chip' id='xHdl'>Download (CSV)</button><button type='button' class='chip' id='xHclr'>Clear the circles</button></div>";
  }
  document.addEventListener("click", function (e) {
    if (e.target.id === "xHclr") { X.hot = null; ["x_hot_f", "x_hot_l", "x_hot_t"].forEach(function (id) { if (map.getLayer(id)) map.removeLayer(id); }); $("xHlist").innerHTML = ""; return; }
    if (e.target.id === "xHdl") {
      var q = function (v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
      var lines = ["Rank,RadiusKm,CentreLatitude,CentreLongitude,Locations,TIV,BuildingTIV,ContentsTIV,BITIV,ShareOfPortfolio,LargestLocations"];
      X.hot.list.forEach(function (h, k) { lines.push([k + 1, X.hot.km, h.lat.toFixed(5), h.lon.toFixed(5), h.n, Math.round(h.tiv), Math.round(h.bldg), Math.round(h.cont), Math.round(h.bi), (h.tiv / X.summary.tiv).toFixed(6), h.top.map(function (t) { return (t.name || t.id) + " (" + Math.round(t.tiv) + ")"; }).join("; ")].map(q).join(",")); });
      save(new Blob([lines.join("\n") + "\n"], { type: "text/csv" }), slug() + "-hotspots-" + X.hot.km + "km.csv");
    }
  });

  // ---------- scenarios: a past event or a drawn shape, moved anywhere ----------
  var SC = null;   // the scenario being edited: { name, geoms, km, dx, dy, base, moved }
  function scenariosHTML() {
    return "<p class='muted small'>A \u201cwhat if\u201d test: take the area an event hit, or an area you draw, count your locations and TIV inside it, then slide it somewhere else and count again. It answers questions like \u201cwhat if Ian had come ashore at Tampa instead of Fort Myers?\u201d</p>" +
      "<details class='xhow'><summary>How to use it</summary><ol>" +
      "<li><b>Pick a footprint</b>, one of three ways: choose a past hurricane below; or click any event on the map (a warning, a fire perimeter, a tornado path, a hurricane track in History) and choose <b>Use as a scenario</b> in its popup; or press <b>Draw a shape</b> and click the map at each corner of an area (at least three), then double-click or press Finish.</li>" +
      "<li><b>Read the first box.</b> It counts the locations and TIV inside the footprint where it really was (or where you drew it). For a track or points, it counts within the distance shown, which you can change.</li>" +
      "<li><b>Move it.</b> Drag the sliders up to 500 km north, south, east or west. The second box recounts at the new position, and the line under it shows the change, for example +$2.1B (+40%).</li>" +
      "<li><b>Keep the ones that matter.</b> <b>Add to the report</b> saves that position as a row in the exposure report and its summary CSV; <b>Locations (CSV)</b> downloads every location inside it. Saved scenarios are listed below; click one to open it again.</li>" +
      "</ol><p class='muted small'>The counts are exposure inside the footprint, not a loss estimate: the same area can do very different damage elsewhere. Moving keeps the footprint's size and shape; it does not change its strength.</p></details>" +
      "<div class='btnrow'><select class='insel' id='xSpre' aria-label='Past hurricane'><option value=''>Start from a past hurricane…</option>" + PRESETS.map(function (p2, k) { return "<option value='" + k + "'>" + esc(p2[0]) + "</option>"; }).join("") + "</select>" +
      "<button type='button' class='chip' id='xSdraw'>Draw a shape</button></div><p class='muted small' id='xSpreMsg'></p>" +
      (X.scenarios.length ? "<table class='tbl xrt'><thead><tr><th>Scenario</th><th>Locations</th><th>TIV</th></tr></thead><tbody>" + X.scenarios.map(function (c, k) { return "<tr><td><a href='#' data-scn='" + k + "'>" + esc(c.name) + "</a></td><td>" + int(c.moved.n) + "</td><td><b>" + money(c.moved.tiv) + "</b></td></tr>"; }).join("") + "</tbody></table>" : "");
  }
  // Ready-made footprints: real tracks from HURDAT2 (the History data), counted within the hurricane-track distance.
  var PRESETS = [["Andrew, 1992 (Miami-Dade)", "ANDREW", 1992], ["Hugo, 1989 (Charleston)", "HUGO", 1989], ["Katrina, 2005 (Louisiana, Mississippi)", "KATRINA", 2005], ["Ike, 2008 (Galveston)", "IKE", 2008],
    ["Sandy, 2012 (New Jersey, New York)", "SANDY", 2012], ["Harvey, 2017 (Houston)", "HARVEY", 2017], ["Irma, 2017 (Florida)", "IRMA", 2017], ["Michael, 2018 (Florida Panhandle)", "MICHAEL", 2018],
    ["Ida, 2021 (Louisiana, the Northeast)", "IDA", 2021], ["Ian, 2022 (Fort Myers)", "IAN", 2022], ["Helene, 2024 (Big Bend, Appalachians)", "HELENE", 2024], ["Milton, 2024 (Siesta Key, Tampa Bay)", "MILTON", 2024]];
  function startPreset(k) {
    var p2 = PRESETS[k], el = $("xSpreMsg"), W = window.WXLoss; if (!p2) return;
    if (!W) { if (el) el.textContent = "The hurricane tracks are not loaded on this page."; return; }
    if (el) el.textContent = "Loading the track…";
    W.tracks().then(function (d) {
      var st2 = W.stormOf({ name: p2[1], year: p2[2] }, d);
      if (!st2 || st2.pts.length < 2) { if (el) el.textContent = "No track for " + p2[0] + " in the history data."; return; }
      if (el) el.textContent = "";
      startScenario("Hurricane " + p2[0].split(",")[0] + " " + p2[2], [{ type: "LineString", coordinates: st2.pts.map(function (q) { return [q[0], q[1]]; }) }], +X.hurKm || 100, "event");
    }).catch(function (e) { if (el) el.textContent = e.message; });
  }
  function scnDesc(c) { return c.dx || c.dy ? "moved " + (c.dy ? Math.abs(c.dy) + " km " + (c.dy > 0 ? "north" : "south") : "") + (c.dx && c.dy ? " and " : "") + (c.dx ? Math.abs(c.dx) + " km " + (c.dx > 0 ? "east" : "west") : "") : (c.kind === "drawn" ? "where drawn" : c.kind === "saved" ? "as saved" : "real footprint"); }
  var card = document.createElement("div"); card.className = "xscard"; card.hidden = true; document.querySelector(".stage").appendChild(card);
  function scnLayers() {
    if (!SC || !map.isStyleLoaded()) return;
    var fc = function (gs, kind) { return { type: "FeatureCollection", features: gs.map(function (g) { return { type: "Feature", geometry: g, properties: { k: kind } }; }) }; };
    var data = { type: "FeatureCollection", features: fc(SC.geoms, "base").features.concat(fc(SC.shifted || SC.geoms, "moved").features) };
    if (!map.getSource("x_scn")) map.addSource("x_scn", { type: "geojson", data: data }); else map.getSource("x_scn").setData(data);
    var poly = ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]];
    if (!map.getLayer("x_scn_f")) map.addLayer({ id: "x_scn_f", type: "fill", source: "x_scn", filter: ["all", poly, ["==", ["get", "k"], "moved"]], paint: { "fill-color": "#ff5a5f", "fill-opacity": 0.18 } });
    if (!map.getLayer("x_scn_l")) map.addLayer({ id: "x_scn_l", type: "line", source: "x_scn", paint: { "line-color": ["case", ["==", ["get", "k"], "moved"], "#ff5a5f", "#c4a3ff"], "line-width": ["case", ["==", ["get", "k"], "moved"], 2.5, 1.5], "line-dasharray": ["case", ["==", ["get", "k"], "moved"], ["literal", [1, 0]], ["literal", [2, 2]]] } });
    if (!map.getLayer("x_scn_c")) map.addLayer({ id: "x_scn_c", type: "circle", source: "x_scn", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 4, "circle-color": ["case", ["==", ["get", "k"], "moved"], "#ff5a5f", "#c4a3ff"] } });
  }
  function scnClearMap() { ["x_scn_f", "x_scn_l", "x_scn_c"].forEach(function (id) { if (map.getLayer(id)) map.removeLayer(id); }); if (map.getSource("x_scn")) map.removeSource("x_scn"); }
  // kind: "event" (a real footprint), "drawn" (a shape drawn on the map) or "saved" (a saved, already-moved scenario)
  function startScenario(name, geoms, km, kind) {
    SC = { name: name, geoms: geoms, km: km || 0, kind: kind || "event", dx: 0, dy: 0, shifted: null, base: null, moved: null };
    document.querySelectorAll(".maplibregl-popup").forEach(function (p) { p.remove(); });
    A.closePop(); renderCard(); runScenario(true);
    A.flyBox(A.bboxOf(geoms.map(function (g) { return { geometry: g }; })), 9);
  }
  function runScenario(first) {
    if (!SC) return;
    var c = SC;
    ask({ type: "shift", geoms: c.geoms, dx: c.dx, dy: c.dy }).then(function (r) {
      c.shifted = r.data; scnLayers();
      return Promise.all([first || !c.base ? ask({ type: "inside", geoms: c.geoms, km: c.km }) : Promise.resolve({ data: c.base }), ask({ type: "inside", geoms: c.shifted, km: c.km })]);
    }).then(function (rs) { msg(""); if (SC !== c) return; c.base = rs[0].data; c.moved = rs[1].data; renderCard(); });
  }
  function renderCard() {
    if (!SC) { card.hidden = true; return; }
    var c = SC, b = c.base, m = c.moved, d = b && m ? m.tiv - b.tiv : 0;
    card.innerHTML = "<header><b>Scenario</b><span class='muted'>" + esc(c.name) + "</span><button type='button' class='ghost' id='xScX' aria-label='Close the scenario'>×</button></header>" +
      "<p class='muted small'>Your exposure inside this footprint" + (c.km ? " (within " + c.km + " km of the " + (/Line/.test((c.geoms[0] || {}).type) ? "track" : "points") + ")" : "") + ", where it is and after you move it with the sliders below.</p>" +
      "<div class='xsgrid'><div><span class='muted'>" + ({ event: "Real footprint", drawn: "Where you drew it", saved: "Saved position" })[c.kind || "event"] + "</span><b>" + (b ? money(b.tiv) : "…") + "</b><em>" + (b ? int(b.n) + " locations" : "") + "</em></div>" +
      "<div><span class='muted'>" + esc(c.dx || c.dy ? scnDesc(c).replace(/^moved/, "Moved") : "Moved (use the sliders)") + "</span><b>" + (m ? money(m.tiv) : "…") + "</b><em>" + (m ? int(m.n) + " locations" : "") + "</em></div></div>" +
      (b && m && (c.dx || c.dy) ? "<p class='xsdiff " + (d >= 0 ? "up" : "down") + "'>" + (d >= 0 ? "+" : "−") + money(Math.abs(d)) + " TIV (" + (b.tiv ? (d >= 0 ? "+" : "−") + Math.round(Math.abs(d) / b.tiv * 100) + "%" : "from zero") + ")</p>" : "") +
      "<div class='xsmove'><label>North and south <input type='range' id='xSdy' min='-500' max='500' step='5' value='" + c.dy + "'><output>" + (c.dy > 0 ? c.dy + " km N" : c.dy < 0 ? -c.dy + " km S" : "0") + "</output></label>" +
      "<label>East and west <input type='range' id='xSdx' min='-500' max='500' step='5' value='" + c.dx + "'><output>" + (c.dx > 0 ? c.dx + " km E" : c.dx < 0 ? -c.dx + " km W" : "0") + "</output></label>" +
      (c.km ? "<label>Distance <select class='insel' id='xSkm'>" + [1, 1.5, 5, 15, 25, 50, 100, 150, 200].map(function (k) { return "<option" + (c.km === k ? " selected" : "") + ">" + k + "</option>"; }).join("") + "</select> km</label>" : "") + "</div>" +
      (b && m && !b.n && !m.n ? "<p class='muted small'>No locations inside this shape" + (c.km ? " or within " + c.km + " km" : "") + ". Move it with the sliders, or draw it over your locations.</p>" : "") +
      (m && m.top.length ? "<p class='muted small'>Largest hit: " + m.top.slice(0, 3).map(function (t) { return esc(t.name || t.id) + " " + money(t.tiv); }).join(" · ") + "</p>" : "") +
      "<div class='btnrow'><button type='button' class='chip' id='xS0'>Reset</button><button type='button' class='presetbtn' id='xSsave'>Add to the report</button><button type='button' class='chip' id='xSdl'>Locations (CSV)</button></div>";
    card.hidden = false;
  }
  var scnT = null;
  card.addEventListener("input", function (e) {
    if (!SC) return;
    if (e.target.id === "xSdy") SC.dy = +e.target.value; else if (e.target.id === "xSdx") SC.dx = +e.target.value; else return;
    e.target.nextElementSibling.textContent = e.target.id === "xSdy" ? (SC.dy > 0 ? SC.dy + " km N" : SC.dy < 0 ? -SC.dy + " km S" : "0") : (SC.dx > 0 ? SC.dx + " km E" : SC.dx < 0 ? -SC.dx + " km W" : "0");
    clearTimeout(scnT); scnT = setTimeout(function () { runScenario(false); }, 120);
  });
  card.addEventListener("change", function (e) { if (e.target.id === "xSkm" && SC) { SC.km = +e.target.value; SC.base = null; runScenario(true); } });
  card.addEventListener("click", function (e) {
    var id = e.target.id;
    if (id === "xScX") { SC = null; card.hidden = true; scnClearMap(); }
    else if (id === "xS0") { SC.dx = SC.dy = 0; runScenario(false); }
    else if (id === "xSsave" && SC && SC.moved) { X.scenarios.push({ name: SC.name + ", " + scnDesc(SC), geoms: SC.shifted, km: SC.km, moved: SC.moved, base: SC.base, dx: SC.dx, dy: SC.dy }); e.target.textContent = "Added"; if ($("xS")) $("xS").innerHTML = scenariosHTML(); if ($("xrep")) { runReport.full = true; runReport(); } }
    else if (id === "xSdl" && SC) { var bt = e.target; bt.textContent = "Preparing…";
      ask({ type: "export", cap: 1000000, groups: [{ key: "scn", geoms: SC.shifted || SC.geoms, km: SC.km, section: "Scenario", hazard: SC.name, event: scnDesc(SC) }] }).then(function (r) { save(r.blob, slug() + "-scenario.csv"); bt.textContent = int(r.rows) + " rows saved"; }); }
  });
  document.addEventListener("click", function (e) {
    var u = e.target.closest && e.target.closest("[data-xscn]"); if (u) { e.preventDefault(); var hz = X.popHz[+u.getAttribute("data-xscn")]; if (hz) startScenario(hz.name, hz.geoms, hz.km, "event"); return; }
    var s2 = e.target.closest && e.target.closest("a[data-scn]"); if (s2) { e.preventDefault(); var c = X.scenarios[+s2.getAttribute("data-scn")]; startScenario(c.name, c.geoms, c.km, "saved"); return; }
    if (e.target.id === "xSdraw") startDraw();
  });
  document.addEventListener("change", function (e) {
    if (e.target.id === "xSpre" && e.target.value !== "") { startPreset(+e.target.value); e.target.value = ""; }
  });
  // Drawing: click to add corners, double-click (or Finish) to close the shape; Esc cancels.
  var DRAW = null;
  // Drawing: click to add corners (a click within a few pixels of the last corner is ignored, so a double-click
  // adds nothing extra), double-click or Finish to close the shape, Undo removes the last corner, Esc cancels.
  function startDraw() {
    A.closePop(); DRAW = []; DRAW.note = ""; map.doubleClickZoom.disable(); map.getCanvas().style.cursor = "crosshair";
    drawCard(); card.hidden = false;
  }
  function drawCard() {
    var n = DRAW ? DRAW.length : 0;
    card.innerHTML = "<header><b>Draw a shape</b><span class='muted'>" + n + " corner" + (n === 1 ? "" : "s") + "</span><button type='button' class='ghost' id='xDx' aria-label='Cancel drawing'>×</button></header>" +
      "<p class='muted small'>Click the map at each corner of the area, at least three. Then double-click, or press Finish, to close it. Undo removes the last corner; Esc cancels.</p>" +
      (DRAW && DRAW.note ? "<p class='xsdiff up'>" + esc(DRAW.note) + "</p>" : "") +
      "<div class='btnrow'><button type='button' class='presetbtn' id='xDok'" + (n < 3 ? " disabled" : "") + ">Finish</button><button type='button' class='chip' id='xDundo'" + (n ? "" : " disabled") + ">Undo</button></div>";
  }
  function addCorner(e) {
    var last = DRAW[DRAW.length - 1];
    if (last) { var lp = map.project(last); if (Math.hypot(lp.x - e.point.x, lp.y - e.point.y) < 6) return; }
    DRAW.push([e.lngLat.lng, e.lngLat.lat]); DRAW.note = ""; drawShow(); drawCard();
  }
  function drawData() {
    var c = DRAW.slice(), f = c.map(function (p) { return { type: "Feature", geometry: { type: "Point", coordinates: p }, properties: {} }; });
    if (c.length >= 3) f.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [c.concat([c[0]])] }, properties: {} });
    else if (c.length === 2) f.push({ type: "Feature", geometry: { type: "LineString", coordinates: c }, properties: {} });
    return { type: "FeatureCollection", features: f };
  }
  function drawShow() {
    if (!map.getSource("x_draw")) {
      map.addSource("x_draw", { type: "geojson", data: drawData() });
      map.addLayer({ id: "x_draw_f", type: "fill", source: "x_draw", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#ffd34d", "fill-opacity": 0.12 } });
      map.addLayer({ id: "x_draw_l", type: "line", source: "x_draw", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": "#ffd34d", "line-width": 2, "line-dasharray": [2, 1] } });
      map.addLayer({ id: "x_draw_p", type: "circle", source: "x_draw", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 5, "circle-color": "#ffd34d", "circle-stroke-color": "#07060c", "circle-stroke-width": 1.5 } });
    } else map.getSource("x_draw").setData(drawData());
  }
  function ringArea(r) { var a = 0; for (var i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); }
  function endDraw(keep) {
    if (keep && DRAW && (DRAW.length < 3 || ringArea(DRAW) < 1e-10)) { DRAW.note = DRAW.length < 3 ? "Add at least three corners first (you have " + DRAW.length + ")." : "Those corners make a shape with no area; spread them out."; drawCard(); return; }
    var pts = DRAW; DRAW = null; map.getCanvas().style.cursor = ""; setTimeout(function () { map.doubleClickZoom.enable(); }, 300);
    ["x_draw_p", "x_draw_l", "x_draw_f"].forEach(function (id) { if (map.getLayer(id)) map.removeLayer(id); }); if (map.getSource("x_draw")) map.removeSource("x_draw");
    if (keep && pts && pts.length >= 3) { X.drawN = (X.drawN || 0) + 1; startScenario("Drawn shape " + X.drawN, [{ type: "Polygon", coordinates: [pts.concat([pts[0]])] }], 0, "drawn"); } else card.hidden = !SC;
    if (!keep && SC) renderCard();
  }
  card.addEventListener("click", function (e) { if (e.target.id === "xDok") endDraw(true); else if (e.target.id === "xDx") endDraw(false); else if (e.target.id === "xDundo" && DRAW) { DRAW.pop(); drawShow(); drawCard(); } });
  map.on("dblclick", function (e) { if (DRAW) { e.preventDefault(); endDraw(true); } });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && DRAW) endDraw(false); });

  // ---------- exposure report: portfolio, current hazards and history; view, print or download ----------
  X.hurKm = A.readPref("x.hurKm", 100);
  var LVL_EU = ["", "", "Yellow: be aware", "Orange: be prepared", "Red: take action"], LVL_JP = ["", "Advisory", "Warning", "Emergency warning"];
  var SPC_N = { MRGL: "Marginal risk or higher", SLGT: "Slight risk or higher", ENH: "Enhanced risk or higher", MDT: "Moderate risk or higher", HIGH: "High risk" };
  var DEF = A.DEF;
  function feats(id) { return (state.data[id] && state.data[id].features) || []; }
  function isLoaded(id) { return !!(DEF[id] && DEF[id]._on && state.data[id] && state.data[id].features); }
  function byKey(out, id, keyFn, labelFn, section, filt, km, col) {
    var g = {};
    feats(id).forEach(function (f) { if (!f.geometry || (filt && !filt(f.properties || {}))) return; var k = keyFn(f.properties || {}); if (k == null || k === "") return; (g[k] = g[k] || { geoms: [], col: (f.properties || {})._col || col }).geoms.push(f.geometry); });
    Object.keys(g).forEach(function (k) { out.push({ key: id + ":" + k, section: section, hazard: labelFn(k), geoms: g[k].geoms, km: km || 0, col: g[k].col }); });
  }
  function dayOf(t) { return new Date(+t - 12 * 3600e3).toISOString().slice(0, 10); }
  function currentGroups() {
    var G = [], miss = [], km = +X.km;
    byKey(G, "nws_alerts", function (p) { return p.event; }, function (k) { return k; }, "US alerts (NWS)", function (p) { return /Warning|Watch|Advisory|Statement/.test(p.event || ""); });
    byKey(G, "eccc_alerts", function (p) { return p._name; }, function (k) { return k; }, "Canada alerts (ECCC)");
    byKey(G, "spc", function (p) { return p.LABEL; }, function (k) { return SPC_N[k] || k; }, "SPC day 1 convective outlook", function (p) { return p.LABEL !== "TSTM"; });
    if (isLoaded("warn_eu")) byKey(G, "warn_eu", function (p) { return p._lvl; }, function (k) { return LVL_EU[k] || "Level " + k; }, "Europe warnings (MeteoAlarm)", function (p) { return p._lvl >= 2; }, 0, "#ff9a1f"); else miss.push(["warn_eu", "Europe warnings (MeteoAlarm)"]);
    if (isLoaded("warn_jp")) byKey(G, "warn_jp", function (p) { return p._lvl; }, function (k) { return LVL_JP[k] || "Level " + k; }, "Japan warnings (JMA)", function (p) { return p._lvl >= 1; }, 0, "#ff2a1a"); else miss.push(["warn_jp", "Japan warnings (JMA)"]);
    var gd = isLoaded("gdacs") ? feats("gdacs") : (X.gdNow || state.gdNow || []);
    if (gd.length) gd.forEach(function (f, i) { var p = f.properties || {}; G.push({ key: "gdacs:" + i, section: "Disaster alerts worldwide (GDACS)", hazard: (p.alertlevel || "") + " alert", event: p.name || p.eventtype, geoms: [f.geometry], km: 100, col: { Red: "#ff4d4d", Orange: "#ff9d2e" }[p.alertlevel] || "#3ddc84" }); });
    else miss.push(["gdacs", "Disaster alerts worldwide (GDACS)"]);
    feats("quakes").forEach(function (f, i) { var p = f.properties || {}; if (p.mag >= 5) G.push({ key: "quake:" + i, section: "Earthquakes, last 24 h (USGS)", hazard: "M" + p.mag.toFixed(1) + " earthquake", event: p.place, geoms: [f.geometry], km: 50, col: "#ff7a1a" }); });
    var tc = {}; feats("tc").forEach(function (f) { var p = f.properties || {}; if (f.geometry && f.geometry.type === "LineString" && p.kind === "det") { var k = p.storm + (p.name ? " " + p.name : ""); (tc[k] = tc[k] || []).push(f.geometry); } });
    Object.keys(tc).forEach(function (k) { G.push({ key: "tc:" + k, section: "Tropical cyclones (model forecast tracks)", hazard: "Within " + X.hurKm + " km of the forecast tracks", event: k, geoms: tc[k], km: +X.hurKm, col: "#ff6060" }); });
    if (isLoaded("lsr")) byKey(G, "lsr", function (p) { return p.k; }, function (k) { return { T: "Tornado reports", H: "Hail reports", W: "Thunderstorm wind reports", O: "Other reports" }[k] + " (within " + km + " km)"; }, "Storm reports (NWS, shown period)", null, km, "#3ccf8e");
    else miss.push(["lsr", "Storm reports, last 24 hours (NWS)"]);
    if (state.fire && state.fire.year === "current" && isLoaded("hist_fire")) feats("hist_fire").forEach(function (f, i) { G.push({ key: "fire:" + i, section: "Wildfires burning now", hazard: "Inside the perimeter", event: (f.properties || {}).name || "US fire", geoms: [f.geometry], col: "#ff5a1f" }); });
    else miss.push(["hist_fire", "US wildfire perimeters, current"]);
    if (state.fire && state.fire.year === "current" && isLoaded("ca_fire")) { var pp = feats("ca_fire").filter(function (f) { return (f.properties || {})._k === "perim"; }); if (pp.length) G.push({ key: "cafire", section: "Wildfires burning now", hazard: "Inside a Canadian perimeter estimate", event: "Canada", geoms: pp.map(function (f) { return f.geometry; }), col: "#ff7a1a" }); }
    return { groups: G, missing: miss };
  }
  function historyGroups() {
    var G = [], miss = [], km = +X.km;
    if (isLoaded("hist_spc")) {
      var spc = feats("hist_spc"), tor = [], hail1 = [], hail2 = [], wind = [], days = {};
      spc.forEach(function (f) { var p = f.properties || {}; if (p.k === "torn") tor.push(f.geometry); else if (p.k === "hail") { if (p.mag >= 1) hail1.push(f.geometry); if (p.mag >= 2) hail2.push(f.geometry); } else if (p.k === "wind" && p.mag >= 65) wind.push(f.geometry); if (p.t) { var d = dayOf(p.t); (days[d] = days[d] || []).push(f); } });
      var S = "Storm reports (SPC), " + (state.lstat.hist_spc && state.lstat.hist_spc.txt ? state.lstat.hist_spc.txt.split(":")[0] : "loaded period");
      if (tor.length) G.push({ key: "spc:t", section: S, hazard: "Within 1.5 km of a tornado track", geoms: tor, km: 1.5, col: "#ef4444" });
      if (hail1.length) G.push({ key: "spc:h1", section: S, hazard: "Within " + km + " km of 1 in+ hail", geoms: hail1, km: km, col: "#3ccf8e" });
      if (hail2.length) G.push({ key: "spc:h2", section: S, hazard: "Within " + km + " km of 2 in+ hail", geoms: hail2, km: km, col: "#16a34a" });
      if (wind.length) G.push({ key: "spc:w", section: S, hazard: "Within " + km + " km of 65 kt+ wind", geoms: wind, km: km, col: "#5aa9ff" });
      Object.keys(days).forEach(function (d) { var fs = days[d]; if (fs.length < 5) return; G.push({ key: "spcd:" + d, section: S + ": by day", hazard: "Reports on " + d + " (within " + km + " km; tornado tracks 1.5 km)", event: d, geoms: fs.map(function (f) { return f.geometry; }), km: km, col: "#a3a3ff" }); });
    } else miss.push(["hist_spc", "Storm reports since 1950 (SPC): uses the year and month set in History"]);
    if (isLoaded("hist_hur")) feats("hist_hur").forEach(function (f, i) { var p = f.properties || {}; G.push({ key: "hur:" + (p.id || i), section: "Hurricane tracks (HURDAT2, History filters)", hazard: "Within " + X.hurKm + " km of the track", event: (p.name || "Unnamed") + " " + p.year + (p.cat >= 1 ? " (peak Cat " + p.cat + ")" : ""), geoms: [f.geometry], km: +X.hurKm, col: "#ffc140" }); });
    else miss.push(["hist_hur", "Hurricane tracks since 1851 (HURDAT2): uses the filters set in History"]);
    if (isLoaded("hist_fire") && state.fire.year !== "current") feats("hist_fire").forEach(function (f, i) { var p = f.properties || {}; G.push({ key: "hfire:" + i, section: "US wildfire perimeters, " + state.fire.year, hazard: "Inside the perimeter", event: p.name || "Fire", geoms: [f.geometry], col: "#ff5a1f" }); });
    else if (!isLoaded("hist_fire")) miss.push(["hist_fire", "US wildfire perimeters by year: uses the year set in History"]);
    if (isLoaded("ca_fire") && state.fire.year !== "current") { var b = feats("ca_fire").filter(function (f) { return (f.properties || {})._k === "burn"; }); if (b.length) G.push({ key: "caburn", section: "Canada burned areas, " + state.fire.year, hazard: "Inside a burned area", event: "Canada", geoms: b.map(function (f) { return f.geometry; }), col: "#ff7a1a" }); }
    if (isLoaded("hist_dat")) { var dl = feats("hist_dat").filter(function (f) { return /Line/.test(f.geometry && f.geometry.type); }), dp = feats("hist_dat").filter(function (f) { return /Polygon/.test(f.geometry && f.geometry.type); });
      if (dl.length) G.push({ key: "dat:l", section: "Surveyed tornado paths (NWS)", hazard: "Within 1.5 km of a surveyed path", geoms: dl.map(function (f) { return f.geometry; }), km: 1.5, col: "#e60000" });
      if (dp.length) G.push({ key: "dat:p", section: "Surveyed tornado paths (NWS)", hazard: "Inside a damage swath", geoms: dp.map(function (f) { return f.geometry; }), col: "#a80084" }); }
    else miss.push(["hist_dat", "Surveyed tornado paths (NWS): uses the period set in History"]);
    if (isLoaded("hist_gdacs")) feats("hist_gdacs").forEach(function (f, i) { var p = f.properties || {}; G.push({ key: "gdh:" + i, section: "Disasters by year (GDACS)", hazard: (p.alertlevel || "") + " " + ({ EQ: "earthquake", TC: "cyclone", FL: "flood", VO: "volcano", DR: "drought", WF: "wildfire" }[p.eventtype] || "event") + " (within 100 km)", event: p.name, geoms: [f.geometry], km: 100, col: "#ff9d2e" }); });
    else miss.push(["hist_gdacs", "Disasters by year worldwide (GDACS): uses the year set in History"]);
    return { groups: G, missing: miss };
  }
  var REP = { cur: null, hist: null, busy: false };
  function tableHTML(sec, rows, groups, which) {
    var tot = X.summary.tiv, gk = {}; groups.forEach(function (g) { gk[g.key] = g; });
    var bySec = {}; rows.forEach(function (r) { if (r.n > 0) (bySec[gk[r.key].section] = bySec[gk[r.key].section] || []).push(r); });
    var names = Object.keys(bySec).sort(function (a, b) { var s = function (x) { return bySec[x].reduce(function (m, r) { return Math.max(m, r.tiv); }, 0); }; return s(b) - s(a); });
    if (!names.length) return "<p class='muted'>None of your locations falls inside any " + (which === "cur" ? "current warning, outlook, alert or loaded report" : "loaded historical event") + ".</p>";
    return names.map(function (nm) {
      var list = bySec[nm].sort(function (a, b) { return b.tiv - a.tiv; }), many = list.length > 15;
      return "<h4 class='xrsec'>" + esc(nm) + "</h4><table class='tbl xrt'><thead><tr><th>Hazard</th><th>Locations</th><th>TIV</th><th title='This TIV as a percentage of the whole portfolio&#39;s TIV'>% of portfolio TIV</th><th>Building · Contents · BI</th></tr></thead><tbody>" +
        list.map(function (r, k) {
          var g = gk[r.key];
          return "<tr class='xrrow" + (many && k >= 15 ? " xrmore" : "") + "' data-k='" + esc(r.key) + "'><td><i style='background:" + esc(g.col || "#8a7fa6") + "'></i>" + esc(g.event ? g.event + ": " : "") + esc(g.hazard) + "</td><td>" + int(r.n) + "</td><td><b>" + money(r.tiv) + "</b></td><td>" + pct(r.tiv, tot) + "</td><td class='muted'>" + money(r.bldg) + " · " + money(r.cont) + " · " + money(r.bi) + "</td></tr>" +
            "<tr class='xrdet" + (many && k >= 15 ? " xrmore" : "") + "' hidden><td colspan='5'>" + (r.cons.length ? "Construction: " + r.cons.map(function (c) { return esc(c[0]) + " " + money(c[1]); }).join(" · ") + "<br>" : "") + (r.occ.length ? "Occupancy: " + r.occ.map(function (c) { return esc(c[0]) + " " + money(c[1]); }).join(" · ") + "<br>" : "") +
            "Largest: " + r.top.map(function (t) { return "<a href='#' data-fly='" + t.lon + "," + t.lat + "'>" + esc(t.name || t.id) + "</a> " + money(t.tiv); }).join(" · ") + "</td></tr>";
        }).join("") + "</tbody></table>" + (many ? "<button type='button' class='chip xrall'>Show all " + list.length + "</button>" : "");
    }).join("");
  }
  function missingHTML(miss) {
    if (!miss.length) return "";
    return "<div class='xrmiss'><b>Not loaded yet</b> <span class='muted'>Turn these on to include them (they use the settings in their menus):</span><ul>" + miss.map(function (m) { return "<li>" + esc(m[1]) + " <button type='button' class='chip' data-xload='" + m[0] + "'>Load</button></li>"; }).join("") + "</ul></div>";
  }
  function bandList(list, tot) { return "<ul class='xlist'>" + list.map(function (r) { return "<li><span>" + esc(r[0]) + "</span><b>" + money(r[1]) + "</b><em>" + pct(r[1], tot) + "</em></li>"; }).join("") + "</ul>"; }
  A.SHEETS.xreport = function () {
    var s = X.summary;
    return "<div class='xreport' id='xrep'><h1 id='sheetTitle'>Exposure report</h1><p class='lede'>" + esc(s.file) + " · generated " + esc(new Date().toLocaleString()) + "</p>" +
      "<div class='btnrow xrtools'><button type='button' class='presetbtn' data-xdl='summary'>Download summary (CSV)</button><button type='button' class='chip' data-xdl='cur'>Locations under current hazards (CSV)</button>" +
      "<button type='button' class='chip' data-xdl='hist'>Locations hit historically (CSV)</button>" + (X.fc ? "<button type='button' class='chip' data-xdl='fc'>Forecast at each location (CSV)</button>" : "") + "<button type='button' class='chip' data-xdl='html'>Save report (HTML)</button><button type='button' class='chip' data-xdl='print'>Print or save as PDF</button></div>" +
      "<div class='cmpctl xrset'><label>Point events (storm reports, hail, wind, fires) <select class='insel' id='xrKm'>" + [5, 15, 25, 50, 100].map(function (k) { return "<option" + (+X.km === k ? " selected" : "") + ">" + k + "</option>"; }).join("") + "</select> km</label>" +
      "<label>Hurricane and cyclone tracks <select class='insel' id='xrHur'>" + [50, 100, 150, 200].map(function (k) { return "<option" + (+X.hurKm === k ? " selected" : "") + ">" + k + "</option>"; }).join("") + "</select> km</label></div>" +
      "<h2>Portfolio</h2><div class='statgrid xstats'><div class='stat'><b>" + int(s.n) + "</b><span>locations</span></div><div class='stat'><b>" + money(s.tiv) + "</b><span>total TIV</span></div><div class='stat'><b>" + money(s.n ? s.tiv / s.n : 0) + "</b><span>average</span></div></div>" +
      (s.splitKnown ? splitBar(s) : "") +
      "<div class='xgrid'>" + [["Construction", s.cons], ["Occupancy", s.occ], s.ctry.length > 1 ? ["Country", s.ctry] : null, s.yearBands && s.yearBands.length ? ["Year built", s.yearBands] : null, s.storyBands && s.storyBands.length ? ["Stories", s.storyBands] : null]
        .filter(Boolean).map(function (x) { return "<div><h4>" + x[0] + "</h4>" + bandList(x[1], s.tiv) + "</div>"; }).join("") + "</div>" +
      "<h2>Data quality</h2><div id='xrQ'>" + qualityHTML(s.quality).replace(/<div class='btnrow'>[\s\S]*<\/div>$/, "") + "</div>" +
      "<p class='muted small'>How to read the tables: TIV is building plus contents plus business interruption. <b>% of portfolio TIV</b> is that TIV divided by the whole portfolio's TIV. A location can sit inside more than one hazard, so the percentages in a table can add up to more than 100%.</p>" +
      "<h2>Under current hazards <span class='muted'>(live feeds, as of " + esc(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) + ")</span></h2><div id='xrCur'><p class='muted'>Working out…</p></div>" +
      "<h2>Historical hazards</h2><p class='muted small'>Events from the history layers that are loaded, with the years and filters set in the History menu. Change them there and the report updates.</p><div id='xrHist'><p class='muted'>Working out…</p></div>" +
      "<h2>FEMA flood zones</h2><div id='xrZ'>" + floodReportHTML() + "</div>" +
      "<h2>Past billion-dollar hurricanes along your portfolio</h2><p class='muted small'>Every U.S. billion-dollar hurricane and tropical storm since 1980 (NOAA), with your TIV within the hurricane-track distance set above of its HURDAT2 track, next to what the storm cost.</p><div id='xrLoss'><p class='muted'>Working out…</p></div>" +
      "<h2>Forecast, next 7 days</h2><div id='xrF'>" + (X.fc ? fcRowsHTML(X.fc.rows, false) : "<p class='muted'>Not checked yet. <button type='button' class='chip' id='xrFgo'>Check the GFS and ECMWF forecasts</button></p>") + "</div>" +
      "<h2>Accumulation hotspots</h2><div id='xrH'>" + (X.hot ? "<p class='muted small'>The 10 largest non-overlapping circles of " + X.hot.km + " km radius.</p>" + hotTable(false) : "<p class='muted'>Not run yet. <button type='button' class='chip' id='xrHgo'>Find the top 10 within 5 km</button></p>") + "</div>" +
      (X.scenarios.length ? "<h2>Scenarios</h2><table class='tbl xrt'><thead><tr><th>Scenario</th><th>Locations</th><th>TIV</th><th title='This TIV as a percentage of the whole portfolio&#39;s TIV'>% of portfolio TIV</th><th>As it happened</th></tr></thead><tbody>" + X.scenarios.map(function (c) { return "<tr><td>" + esc(c.name) + "</td><td>" + int(c.moved.n) + "</td><td><b>" + money(c.moved.tiv) + "</b></td><td>" + pct(c.moved.tiv, s.tiv) + "</td><td class='muted'>" + (c.base ? money(c.base.tiv) + " in " + int(c.base.n) + " locations" : "") + "</td></tr>"; }).join("") + "</tbody></table>" : "") +
      "<p class='muted small xrfoot'>Atmorisk by UziWX lab. Exposure is counted where a location falls inside a hazard shape, or within the stated distance of a point or track. Live feeds are NWS, ECCC, SPC, MeteoAlarm, JMA, GDACS, USGS and model forecast tracks; history is SPC, HURDAT2, NIFC, CWFIS/NBAC, NWS DAT and GDACS. Forecasts are our own processing of NOAA GFS and ECMWF open data; return periods are NOAA Atlas 14. Not an official forecast or a loss estimate." +
      (s.kind === "sample" ? " The portfolio is synthetic: every location and value is invented." : "") + "</p></div>";
  };
  function openReport() {
    if (!X.loaded) return;
    A.closePop(); A.openSheet("xreport"); runReport();
  }
  var repT = null;
  function runReport() {
    clearTimeout(repT);
    repT = setTimeout(function () {
      if (!$("xrep")) return;
      var keep = $("xrep").parentNode, y = keep.scrollTop;
      if (runReport.full) { runReport.full = false; keep.innerHTML = A.SHEETS.xreport(); keep.scrollTop = y; }
      runLoss();
      ["cur", "hist"].forEach(function (which) {
        var b = which === "cur" ? currentGroups() : historyGroups(), el = $(which === "cur" ? "xrCur" : "xrHist");
        REP[which] = { groups: b.groups, rows: null };
        if (!b.groups.length) { el.innerHTML = "<p class='muted'>" + (which === "cur" ? "No live hazards loaded right now." : "No history layers loaded.") + "</p>" + missingHTML(b.missing); return; }
        ask({ type: "report", groups: b.groups.map(function (g) { return { key: g.key, geoms: g.geoms, km: g.km }; }), top: 3 }).then(function (r) {
          if (!$("xrep")) return;
          REP[which].rows = r.data; el.innerHTML = tableHTML(which, r.data, b.groups, which) + missingHTML(b.missing);
        }).catch(function (e) { el.innerHTML = "<p class='err'>" + esc(e.message) + "</p>"; });
      });
    }, 150);
  }
  A.dataHooks.push(function () { if ($("xrep")) runReport(); });

  // ---------- past billion-dollar hurricanes against the portfolio (uses js/losses.js) ----------
  var LOSS = { rows: null };
  function lossGroups() {
    var W = window.WXLoss; if (!W) return Promise.reject(new Error("loss record not loaded"));
    return Promise.all([W.load(), W.tracks()]).then(function (r) {
      var out = [];
      r[0].events.forEach(function (e) {
        if (!e.tracks || e.region !== "US") return;
        var geoms = e.tracks.map(function (t) { var s2 = W.stormOf(t, r[1]); return s2 && s2.pts.length > 1 ? { type: "LineString", coordinates: s2.pts.map(function (q) { return [q[0], q[1]]; }) } : null; }).filter(Boolean);
        if (geoms.length) out.push({ key: "loss" + e.i, e: e, geoms: geoms, km: +X.hurKm });
      });
      return out;
    });
  }
  function figPick(e, kinds) { var f = (e.figures || []).filter(function (x) { return kinds.indexOf(x.kind) >= 0; })[0]; return f ? window.WXLoss.money(f.value, f.currency) + (f.scope && /only/i.test(f.scope) ? " <span class='muted small'>" + esc(f.scope.split(",")[0]) + "</span>" : "") : "<span class='muted'>–</span>"; }
  function runLoss() {
    var el = $("xrLoss"); if (!el) return;
    lossGroups().then(function (gs) {
      if (!gs.length) { el.innerHTML = "<p class='muted'>No hurricane tracks matched (the history data may not be built yet).</p>"; return; }
      return ask({ type: "report", groups: gs.map(function (g) { return { key: g.key, geoms: g.geoms, km: g.km }; }), top: 3 }).then(function (r) {
        var by = {}; r.data.forEach(function (x) { by[x.key] = x; });
        var rows = gs.map(function (g) { return { g: g, r: by[g.key] }; }).filter(function (x) { return x.r && x.r.n > 0; }).sort(function (a, b) { return b.r.tiv - a.r.tiv; });
        LOSS.rows = rows;
        if (!$("xrLoss")) return;
        $("xrLoss").innerHTML = rows.length ? "<table class='tbl xrt'><thead><tr><th>Storm</th><th>Economic (NOAA, 2024 $)</th><th>Insured (official)</th><th>Your locations</th><th>Your TIV</th><th title='This TIV as a percentage of the whole portfolio&#39;s TIV'>% of portfolio TIV</th></tr></thead><tbody>" +
          rows.slice(0, 25).map(function (x) {
            var e = x.g.e;
            return "<tr class='xrrow'><td>" + esc(e.name) + "</td><td>" + figPick(e, ["economic"]) + "</td><td>" + figPick(e, ["insured", "insured_paid"]) + "</td><td>" + int(x.r.n) + "</td><td><b>" + money(x.r.tiv) + "</b></td><td>" + pct(x.r.tiv, X.summary.tiv) + "</td></tr>" +
              "<tr class='xrdet' hidden><td colspan='6'>Largest: " + x.r.top.map(function (t) { return "<a href='#' data-fly='" + t.lon + "," + t.lat + "'>" + esc(t.name || t.id) + "</a> " + money(t.tiv); }).join(" · ") + "</td></tr>";
          }).join("") + "</tbody></table>" + (rows.length > 25 ? "<p class='muted small'>And " + (rows.length - 25) + " more in the summary CSV.</p>" : "") +
          "<p class='muted small'>Your TIV is what lay within " + esc(X.hurKm) + " km of the track, as the portfolio stands today; it is not a loss estimate. The storm figures are national totals and, for insured, the state shown.</p>"
          : "<p class='muted'>None of your locations lie within " + esc(X.hurKm) + " km of a U.S. billion-dollar hurricane track since 1980.</p>";
      });
    }).catch(function (e) { if ($("xrLoss")) $("xrLoss").innerHTML = "<p class='muted'>" + esc(e.message) + "</p>"; });
  }
  window.WXLossLab = {
    ready: function () { return X.loaded; },
    one: function (e, el) {
      if (!el || !X.loaded) return; el.innerHTML = "<p class='muted small'>Counting your locations along the track…</p>";
      lossGroups().then(function (gs) {
        var g = gs.filter(function (x) { return x.e === e; })[0]; if (!g) { el.innerHTML = "<p class='muted small'>No track for this storm in the history data.</p>"; return; }
        return ask({ type: "inside", geoms: g.geoms, km: g.km }).then(function (r) {
          var d = r.data;
          el.innerHTML = "<p><b>Your portfolio:</b> " + int(d.n) + " locations, " + money(d.tiv) + " TIV (" + pct(d.tiv, X.summary.tiv) + ") within " + esc(g.km) + " km of the track." + (d.top.length ? "<br><span class='muted small'>Largest: " + d.top.slice(0, 3).map(function (t) { return esc(t.name || t.id) + " " + money(t.tiv); }).join(" · ") + "</span>" : "") + "</p>";
        });
      }).catch(function (er) { el.innerHTML = "<p class='muted small'>" + esc(er.message) + "</p>"; });
    }
  };
  document.addEventListener("change", function (e) {
    if (e.target.id === "xrKm") { X.km = +e.target.value; A.savePref("x.km", X.km); if ($("xKm")) $("xKm").value = X.km; runReport(); updateGroups(); }
    else if (e.target.id === "xrHur") { X.hurKm = +e.target.value; A.savePref("x.hurKm", X.hurKm); runReport(); }
  });
  document.addEventListener("click", function (e) {
    var t = e.target;
    var row = t.closest && t.closest("tr.xrrow"); if (row && !t.closest("a")) { var d = row.nextElementSibling; if (d) d.hidden = !d.hidden; return; }
    var fly = t.closest && t.closest("a[data-fly]"); if (fly) { e.preventDefault(); var c = fly.getAttribute("data-fly").split(","); A.closeSheet(); map.flyTo({ center: [+c[0], +c[1]], zoom: 13 }); return; }
    var all = t.closest && t.closest(".xrall"); if (all) { all.previousElementSibling.querySelectorAll(".xrmore").forEach(function (r) { r.classList.remove("xrmore"); }); all.remove(); return; }
    var ld = t.closest && t.closest("[data-xload]"); if (ld) { ld.textContent = "Loading…"; ld.disabled = true; A.turnOn([ld.getAttribute("data-xload")]); return; }
    var dl = t.closest && t.closest("[data-xdl]"); if (dl) download(dl.getAttribute("data-xdl"), dl);
    if (t.id === "xrFgo") { t.textContent = "Checking…"; t.disabled = true; runForecast(); }
    if (t.id === "xrHgo") { t.textContent = "Searching…"; runHotspots(5); }
    if (t.id === "xrZgo") { t.textContent = "Checking…"; t.disabled = true; runFlood(400); }
  });
  function save(blob, name) { var u = URL.createObjectURL(blob), l = document.createElement("a"); l.href = u; l.download = name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 4000); }
  function slug() { var f = X.summary.kind === "sample" ? "atmorisk-sample-" + X.summary.n : (X.summary.file || "portfolio").replace(/\.[a-z]+$/i, ""); return f.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60).toLowerCase() + "-exposure-" + new Date().toISOString().slice(0, 10); }
  function download(kind, btn) {
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    if (kind === "print") { window.print(); return; }
    if (kind === "fc") { btn.textContent = "Preparing…"; ask({ type: "forecastCsv" }).then(function (r) { save(r.blob, slug() + "-forecast-7-days.csv"); btn.textContent = int(r.rows) + " rows saved"; }); return; }
    if (kind === "summary") {
      var lines = ["Section,Hazard,Event,Locations,TIV,BuildingTIV,ContentsTIV,BITIV,ShareOfPortfolio"];
      ["cur", "hist"].forEach(function (w) { var R = REP[w]; if (!R || !R.rows) return; var gk = {}; R.groups.forEach(function (g) { gk[g.key] = g; });
        R.rows.filter(function (r) { return r.n > 0; }).sort(function (a, b) { return b.tiv - a.tiv; }).forEach(function (r) { var g = gk[r.key]; lines.push([(w === "cur" ? "Current: " : "Historical: ") + g.section, g.hazard, g.event || "", r.n, Math.round(r.tiv), Math.round(r.bldg), Math.round(r.cont), Math.round(r.bi), (r.tiv / X.summary.tiv).toFixed(6)].map(q).join(",")); }); });
      if (X.fc) X.fc.rows.filter(function (r) { return r.n > 0; }).forEach(function (r) { lines.push(["Forecast: " + r.model.toUpperCase() + " run " + X.fc.meta[r.model].run, r.label, "next 7 days", r.n, Math.round(r.tiv), Math.round(r.bldg), Math.round(r.cont), Math.round(r.bi), (r.tiv / X.summary.tiv).toFixed(6)].map(q).join(",")); });
      if (X.fz) X.fz.rows.forEach(function (r) { if (r.n) lines.push(["FEMA flood zone (" + int(X.fz.checked) + " of " + int(X.fz.us) + " US locations checked)", r.label, r.sfha ? "Special Flood Hazard Area" : "", r.n, Math.round(r.tiv), Math.round(r.bldg), Math.round(r.cont), Math.round(r.bi), (r.tiv / X.summary.tiv).toFixed(6)].map(q).join(",")); });
      if (LOSS.rows) LOSS.rows.forEach(function (x) { var e = x.g.e, ec = (e.figures || []).filter(function (f) { return f.kind === "economic"; })[0];
        lines.push(["Past billion-dollar hurricane within " + X.hurKm + " km of the track", e.name, ec ? "NOAA cost " + Math.round(ec.value) + " USD (2024)" : "", x.r.n, Math.round(x.r.tiv), Math.round(x.r.bldg), Math.round(x.r.cont), Math.round(x.r.bi), (x.r.tiv / X.summary.tiv).toFixed(6)].map(q).join(",")); });
      if (X.hot) X.hot.list.forEach(function (h, k) { lines.push(["Hotspot: " + X.hot.km + " km radius", "#" + (k + 1) + " at " + h.lat.toFixed(4) + ", " + h.lon.toFixed(4), h.top[0] ? h.top[0].city || "" : "", h.n, Math.round(h.tiv), Math.round(h.bldg), Math.round(h.cont), Math.round(h.bi), (h.tiv / X.summary.tiv).toFixed(6)].map(q).join(",")); });
      X.scenarios.forEach(function (c) { var m = c.moved; lines.push(["Scenario", c.name, "", m.n, Math.round(m.tiv), Math.round(m.bldg || 0), Math.round(m.cont || 0), Math.round(m.bi || 0), (m.tiv / X.summary.tiv).toFixed(6)].map(q).join(",")); });
      if (X.summary.quality && X.summary.quality.n) X.summary.quality.flags.forEach(function (f) { lines.push(["Data quality", f.label, "", f.n, Math.round(f.tiv), "", "", "", (f.tiv / X.summary.tiv).toFixed(6)].map(q).join(",")); });
      var S0 = X.summary; lines.splice(1, 0, ["Portfolio: " + S0.file + " (generated " + new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC)", "All locations", "", S0.n, Math.round(S0.tiv), Math.round(S0.bldg), Math.round(S0.cont), Math.round(S0.bi), "1"].map(q).join(","));
      save(new Blob([lines.join("\n") + "\n"], { type: "text/csv" }), slug() + "-summary.csv"); return;
    }
    if (kind === "html") {
      var css = "body{font:14px/1.5 Inter,Arial,sans-serif;color:#1d1730;max-width:1000px;margin:24px auto;padding:0 20px}h1{font-size:26px}h2{font-size:19px;margin-top:28px}h4{margin:14px 0 6px}table{border-collapse:collapse;width:100%;font-size:12.5px}th,td{text-align:left;padding:5px 7px;border-bottom:1px solid #ddd}th{color:#666;font-weight:500}td i,.xkey i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}.muted{color:#666}.small{font-size:12px}.xstats{display:flex;gap:10px}.stat{border:1px solid #ddd;border-radius:8px;padding:8px 14px}.stat b{display:block;font-size:18px}.xbar{display:flex;height:9px;border-radius:5px;overflow:hidden;margin:8px 0}.xbar i{display:block}.xgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}.xlist{list-style:none;padding:0;margin:0;font-size:12.5px}.xlist li{display:grid;grid-template-columns:1fr auto;border-top:1px solid #eee;padding:3px 0}.xlist em{grid-column:1/-1;font-style:normal;color:#888;font-size:11px}.xrtools,.xrset,.xrmiss button,.xrall{display:none}.xrdet[hidden]{display:table-row}.xrmore{display:table-row}a{color:#6234aa}";
      var body = $("xrep").cloneNode(true); body.querySelectorAll(".xrtools,.xrset,.xrall,[data-xload]").forEach(function (n) { n.remove(); }); body.querySelectorAll("[hidden]").forEach(function (n) { n.removeAttribute("hidden"); });
      save(new Blob(["<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'><title>Exposure report: " + esc(X.summary.file) + "</title><style>" + css + "</style></head><body>" + body.innerHTML + "</body></html>"], { type: "text/html" }), slug() + "-report.html"); return;
    }
    var R = REP[kind]; if (!R || !R.groups.length) { btn.textContent = "Nothing to export yet"; return; }
    var label = btn.textContent; btn.disabled = true; btn.textContent = "Preparing…";
    ask({ type: "export", cap: 1000000, groups: R.groups.map(function (g) { return { key: g.key, geoms: g.geoms, km: g.km, section: (kind === "cur" ? "Current: " : "Historical: ") + g.section, hazard: g.hazard, event: g.event || "" }; }) }).then(function (r) {
      save(r.blob, slug() + (kind === "cur" ? "-current-hazards.csv" : "-historical-hits.csv"));
      btn.textContent = int(r.rows) + " rows saved" + (r.truncated ? " (first 1,000,000)" : ""); btn.disabled = false; setTimeout(function () { btn.textContent = label; }, 4000);
    }).catch(function (e) { btn.textContent = "Failed: " + e.message; btn.disabled = false; });
  }

  // ---------- synthetic global sample (made in the worker; every value is invented) ----------
  function openSample(n) {
    openPanel(); msg("Making " + int(n) + " synthetic locations…");
    return ask({ type: "sample", n: n }).then(function (r) {
      loaded(r);
      var a = document.createElement("p"); a.className = "muted small";
      a.innerHTML = "Synthetic: " + int(n) + " made-up locations around about 120 cities worldwide, for trying the overlay. <a href='#' id='xSampleDl'>Download the first 25,000 as CSV</a> to see the column layout.";
      $("xSum").insertBefore(a, $("xSum").children[1]);
      $("xSampleDl").addEventListener("click", function (e) {
        e.preventDefault();
        ask({ type: "sampleCsv", n: 25000 }).then(function (c) { var u = URL.createObjectURL(new Blob([c.text], { type: "text/csv" })); var l = document.createElement("a"); l.href = u; l.download = "atmorisk-sample-portfolio.csv"; document.body.appendChild(l); l.click(); l.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 2000); });
      });
    }).catch(function (e) { msg("Could not make the sample: " + e.message, true); });
  }

  // Lab badge in the top bar and a one-line welcome in the Exposure menu button.
  var eb = document.querySelector('.mbtn[data-pop="exposure"] .lock'); if (eb) eb.remove();
  document.title = "Atmorisk lab: " + document.title.replace(/^Atmorisk by UziWX: /, "");
})();
