/* Atmorisk by UziWX: historic economic and insured losses from weather and climate disasters.
   The Losses sheet (dashboard), plus helpers the rest of the site uses: losses on hurricane track popups, losses near a
   point, billion-dollar hurricanes against a portfolio in the lab, and losses by ENSO phase on the Climate sheet.
   Every figure carries its publisher, as-of date and scope; nothing here is estimated by us. */
(function () {
  "use strict";
  var L = window.WXLoss = {};
  var A = function () { return window.ATMO || {}; };
  var HB = window.WX_MODEL_BASE || "data/models/";
  var D = null, PD = null, NF = null, PNF = null, TR = null, PTR = null;
  var REG = { US: "United States", CA: "Canada", EU: "Europe", JP: "Japan" };
  var PRIMARY = { US: "economic", CA: "insured", EU: "economic", JP: "insured_paid" };
  var COL = { "Tropical Cyclone": "#ff5a5f", "Severe Storm": "#ffb020", "Flooding": "#3d9bff", "Winter Storm": "#9fd8ff", "Windstorm": "#a78bfa",
    "Wildfire": "#ff7a2f", "Drought": "#d4a35a", "Freeze": "#5ad1c9", "Other": "#8a8aa3" };
  var KIND = { economic: "Economic loss", insured: "Insured loss", insured_paid: "Insured claims paid", nfip: "NFIP flood claims paid" };
  var CUR = { USD: "$", CAD: "C$", EUR: "€", JPY: "¥" };
  var st = { region: "US", from: 1980, to: 2100, perils: {}, q: "", sort: "value", more: false, open: null, chart: "value" };
  try { var sv = JSON.parse(localStorage.getItem("wx.loss")); if (sv) ["region", "from", "to", "sort", "chart"].forEach(function (k) { if (sv[k] != null) st[k] = sv[k]; }); } catch (e) { /* private mode */ }
  function save() { try { localStorage.setItem("wx.loss", JSON.stringify({ region: st.region, from: st.from, to: st.to, sort: st.sort, chart: st.chart })); } catch (e) { /* ignore */ } }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function $(id) { return document.getElementById(id); }
  function money(v, cur) {
    if (v == null || !isFinite(v)) return "–";
    var s = CUR[cur] || (cur + " "), a = Math.abs(v);
    return s + (a >= 1e12 ? (v / 1e12).toFixed(a >= 1e13 ? 1 : 2) + "T" : a >= 1e9 ? (v / 1e9).toFixed(a >= 1e11 ? 0 : 1) + "B" : a >= 1e6 ? (v / 1e6).toFixed(a >= 1e8 ? 0 : 1) + "M" : Math.round(v).toLocaleString());
  }
  L.money = money;
  function int(n) { return Math.round(n || 0).toLocaleString(); }
  function load() {
    return PD || (PD = fetch("data/losses/events.json").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (d) {
      D = d; d.events.forEach(function (e, i) { e.i = i; e.prim = primary(e); });
      return d;
    }));
  }
  L.load = load;
  // NFIP claims paid by named flood event (built monthly by Actions > losses); optional.
  function loadNfip() {
    return PNF || (PNF = fetch(HB + "losses/nfip-events.json").then(function (r) { return r.ok ? r.json() : { events: [] }; }).catch(function () { return { events: [] }; }).then(function (j) {
      NF = j.events || []; if (D) D.events.forEach(function (e) { e.nfip = nfipFor(e); e.prim = primary(e); }); return NF;
    }));
  }
  function nfipFor(e) {
    if (!NF || !NF.length || e.region !== "US") return null;
    var names = (e.tracks || []).map(function (t) { return t.name.toLowerCase(); }), s0 = Date.parse(e.start) - 3 * 864e5, s1 = Date.parse(e.end || e.start) + 7 * 864e5, best = null;
    NF.forEach(function (n) {
      if (n.year !== e.year) return;
      var nm = n.event.toLowerCase(), byName = names.some(function (t) { return nm.indexOf(t) >= 0; }), f = Date.parse(n.first);
      var byDate = !names.length && f >= s0 && f <= s1 && e.peril !== "Drought";
      if ((byName || byDate) && (!best || n.paid > best.paid)) best = n;
    });
    return best;
  }
  function figs(e) {
    var f = e.figures.slice();
    if (e.nfip) f.push({ kind: "nfip", value: e.nfip.paid, currency: "USD", scope: "NFIP flood policies only: \u201c" + e.nfip.event + "\u201d, " + int(e.nfip.claims) + " claims, top states " + e.nfip.states.map(function (s) { return s[0]; }).join(", "),
      src: "openfema", asof: "monthly", claims: e.nfip.claims });
    return f;
  }
  // The region's headline measure only (NOAA economic for the US, insured for Canada and so on), so totals never mix measures.
  function primary(e) {
    var a = figs(e).filter(function (x) { return x.kind === PRIMARY[e.region]; })[0];
    return a ? a.value : 0;
  }
  function sortVal(e) { var f = figs(e).filter(function (x) { return x.kind !== "nfip"; })[0] || figs(e)[0]; return e.prim || (f ? f.value : 0); }
  function econ(e) { var f = e.figures.filter(function (x) { return x.kind === "economic"; })[0]; return f || null; }
  function insured(e) { var f = figs(e).filter(function (x) { return x.kind === "insured" || x.kind === "insured_paid"; }); return f.length ? f : figs(e).filter(function (x) { return x.kind === "nfip"; }); }
  var SRCX = { openfema: { name: "FEMA OpenFEMA, NFIP redacted claims (paid building, contents and ICC amounts)", url: "https://www.fema.gov/about/openfema/data-sets", tier: "government" } };
  function srcOf(k) { return (D && D.sources[k]) || SRCX[k] || { name: k, url: "", tier: "" }; }
  function tierTag(t) { return t === "government" ? "<span class='ltag gov'>Government</span>" : t === "industry" ? "<span class='ltag ind'>Industry body</span>" : "<span class='ltag oth'>Other</span>"; }
  L.figureHTML = function (f) {
    var s = srcOf(f.src);
    return "<li><b>" + esc(KIND[f.kind] || f.kind) + ": " + (f.approx ? "about " : "") + money(f.value, f.currency) + "</b>" + (f.dollar_year ? " <span class='muted'>(" + f.dollar_year + " dollars" + (f.nominal ? ", " + money(f.nominal, f.currency) + " at the time" : "") + ")</span>" : "") +
      (f.claims ? " <span class='muted'>· " + int(f.claims) + " claims</span>" : "") + "<br><span class='muted small'>" + esc(f.scope || "") + "</span><br>" + tierTag(s.tier) + " " +
      (s.url ? "<a href='" + esc(s.url) + "' target='_blank' rel='noopener noreferrer'>" + esc(s.name) + " ↗</a>" : esc(s.name)) + (f.asof ? " <span class='muted small'>· " + (f.asof === "monthly" ? "updated monthly" : "as of " + esc(f.asof)) + "</span>" : "") + "</li>";
  };

  // ---------- filters ----------
  function inView(e) {
    if (e.region !== st.region || e.year < st.from || e.year > st.to) return false;
    var any = Object.keys(st.perils).some(function (k) { return st.perils[k]; });
    if (any && !st.perils[e.peril]) return false;
    if (st.q && (e.name + " " + (e.place || "") + " " + e.peril).toLowerCase().indexOf(st.q.toLowerCase()) < 0) return false;
    return true;
  }
  function years(region) { var ys = D.events.filter(function (e) { return e.region === region; }).map(function (e) { return e.year; }); return [Math.min.apply(null, ys), Math.max.apply(null, ys)]; }

  // ---------- chart: stacked yearly bars by peril ----------
  function yearChart(list, cur, y0, y1, byCount) {
    var W = 680, H = 230, Lm = 58, B = 24, T = 10, n = y1 - y0 + 1, bw = (W - Lm - 6) / n, by = {}, perils = D.perils.concat(["Other"]);
    list.forEach(function (e) { var y = by[e.year] = by[e.year] || {}; y[e.peril] = (y[e.peril] || 0) + (byCount ? 1 : e.prim || 0); });
    var mx = 0; Object.keys(by).forEach(function (y) { var t = 0; Object.keys(by[y]).forEach(function (p) { t += by[y][p]; }); mx = Math.max(mx, t); });
    if (!mx) return "<p class='muted'>No events in this selection.</p>";
    var step = byCount ? Math.max(1, Math.ceil(mx / 4)) : Math.pow(10, Math.floor(Math.log10(mx))) * ([1, 2, 2.5, 5, 10].find(function (m) { return mx / (Math.pow(10, Math.floor(Math.log10(mx))) * m) <= 4; }) || 10);
    var top = Math.ceil(mx / step) * step, body = "";
    for (var g = 0; g <= top + 1e-9; g += step) {
      var y = T + (H - T - B) * (1 - g / top);
      body += '<line x1="' + Lm + '" x2="' + (W - 4) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '" class="grid"/><text x="' + (Lm - 5) + '" y="' + (y + 4).toFixed(1) + '" class="ax" text-anchor="end">' + (byCount ? g : money(g, cur)) + "</text>";
    }
    for (var yr = y0; yr <= y1; yr++) {
      var acc = 0, x = Lm + (yr - y0) * bw, cell = by[yr] || {}, tot = 0;
      perils.forEach(function (p) { tot += cell[p] || 0; });
      perils.forEach(function (p) {
        var v = cell[p] || 0; if (!v) return;
        var h = (H - T - B) * v / top, yy = T + (H - T - B) * (1 - (acc + v) / top);
        body += '<rect class="hit" data-year="' + yr + '" x="' + (x + 0.4).toFixed(1) + '" y="' + yy.toFixed(1) + '" width="' + Math.max(1, bw - 0.8).toFixed(1) + '" height="' + Math.max(0.6, h).toFixed(1) + '" fill="' + (COL[p] || COL.Other) + '"><title>' +
          esc(yr + ": " + p + " " + (byCount ? v + " event" + (v > 1 ? "s" : "") : money(v, cur)) + " (year total " + (byCount ? tot : money(tot, cur)) + ")") + "</title></rect>";
        acc += v;
      });
      if (n <= 16 || (yr % (n > 30 ? 10 : 5) === 0)) body += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 7) + '" class="ax" text-anchor="middle">' + yr + "</text>";
    }
    return '<svg class="chart lchart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Losses by year and peril">' + body + "</svg>" +
      "<div class='lkey'>" + perils.filter(function (p) { return list.some(function (e) { return e.peril === p; }); }).map(function (p) { return "<span><i style='background:" + COL[p] + "'></i>" + esc(p) + "</span>"; }).join("") + "</div>";
  }

  // ---------- the sheet ----------
  function sheet() { return "<h1 id='sheetTitle'>Disaster losses</h1><div id='lossBody'><p class='loading'>Loading the loss record…</p></div>"; }
  sheet.after = function () { load().then(function () { render(); loadNfip().then(function () { if ($("lossBody")) render(); }); }).catch(function (e) { var b = $("lossBody"); if (b) b.innerHTML = "<p class='err'>The loss record did not load (" + esc(e.message) + ").</p>"; }); };
  function render() {
    var b = $("lossBody"); if (!b || !D) return;
    var yr = years(st.region), from = Math.max(st.from, yr[0]), to = Math.min(st.to, yr[1]);
    var list = D.events.filter(function (e) { return inView(e); }), cur = st.region === "US" ? "USD" : st.region === "CA" ? "CAD" : st.region === "EU" ? "EUR" : "JPY";
    // US totals use NOAA's record only (1980-2024); later events are listed but have no comparable total.
    var base = st.region === "US" ? list.filter(function (e) { return e.noaa; }) : list, bto = st.region === "US" ? Math.min(to, 2024) : to;
    var tot = base.reduce(function (s, e) { return s + (e.prim || 0); }, 0), deaths = base.reduce(function (s, e) { return s + (e.deaths || 0); }, 0);
    var measure = { US: "economic loss, CPI-adjusted to 2024 dollars (NOAA)", CA: "insured loss (CatIQ via IBC)", EU: "economic loss, government estimates (EU Solidarity Fund)", JP: "insured claims paid (GIAJ)" }[st.region];
    var h = "<p class='lede'>Weather and climate disasters and what they cost, from official sources only: government agencies and the insurance industry's own statistical bodies. Every figure says who published it, what it covers and when.</p>";
    h += "<div class='seg lreg' role='group' aria-label='Region'>" + Object.keys(REG).map(function (k) { return "<button type='button' data-lreg='" + k + "' class='" + (k === st.region ? "on" : "") + "'>" + REG[k] + "</button>"; }).join("") + "</div>";
    h += "<div class='lctl'><label>Years <span class='yr'><input type='number' id='lFrom' min='" + yr[0] + "' max='" + yr[1] + "' value='" + from + "'> to <input type='number' id='lTo' min='" + yr[0] + "' max='" + yr[1] + "' value='" + to + "'></span></label>" +
      "<label>Find <input type='search' id='lQ' placeholder='Ian, hail, Calgary…' value='" + esc(st.q) + "'></label></div>";
    var present = D.perils.filter(function (p) { return D.events.some(function (e) { return e.region === st.region && e.peril === p; }); });
    h += "<div class='lperils'>" + present.map(function (p) { return "<button type='button' class='chip" + (st.perils[p] ? " on" : "") + "' data-lper='" + esc(p) + "'><i style='background:" + COL[p] + "'></i>" + esc(p) + "</button>"; }).join("") + "</div>";
    var span = Math.max(1, bto - from + 1);
    h += "<div class='statgrid xstats'><div class='stat'><b>" + int(base.length) + "</b><span>" + (st.region === "US" ? "billion-dollar events" : "events") + "</span></div><div class='stat'><b>" + money(tot, cur) + "</b><span>" + esc(st.region === "US" ? "total cost" : st.region === "EU" ? "economic loss" : "insured") + "</span></div>" +
      (st.region === "US" ? "<div class='stat'><b>" + money(tot / span, cur) + "</b><span>a year on average</span></div><div class='stat'><b>" + int(deaths) + "</b><span>deaths</span></div>" : "<div class='stat'><b>" + money(list.length ? tot / list.length : 0, cur) + "</b><span>average event</span></div>") + "</div>";
    if (st.region === "CA" && D.annual.CA) h += annualHTML(D.annual.CA);
    if (st.region === "US") h += (to > 2024 ? "<p class='muted small'>Totals cover NOAA's record, " + from + " to " + bto + ".</p>" : "") + trendHTML(base, from, bto, cur);
    h += "<h3>By year <span class='seg mini'><button type='button' data-lchart='value' class='" + (st.chart !== "count" ? "on" : "") + "'>Cost</button><button type='button' data-lchart='count' class='" + (st.chart === "count" ? "on" : "") + "'>Number</button></span></h3>" +
      yearChart(list, cur, from, to, st.chart === "count") + "<p class='muted small'>Bars show " + esc(measure) + ". Click a bar to list that year." +
      (st.region !== "US" ? " Only events with a published figure are listed, so a year's bar is not that year's full total." : "") + "</p>";
    var ref = (D.reference || []).filter(function (r) { return r.region === st.region; });
    if (ref.length) h += "<div class='lref'>" + ref.map(function (r) { return "<p><b>" + esc(r.label) + ":</b> " + esc(r.text) + ". <a href='" + esc(r.url) + "' target='_blank' rel='noopener noreferrer'>Source ↗</a> <span class='muted small'>as of " + esc(r.asof) + "</span></p>"; }).join("") + "</div>";
    if (st.region === "US") h += "<p class='muted small'>NOAA retired its billion-dollar list after 2024. Climate Central continues it with the same method and lead scientist, but keeps its event data under its own terms, so for 2025 on we list only events with official figures we can show (state insurance regulators, FEMA flood claims) and quote Climate Central's totals with a link.</p>";
    // table
    var sorted = list.slice().sort(function (a, c) { return st.sort === "date" ? c.start.localeCompare(a.start) : st.sort === "deaths" ? (c.deaths || 0) - (a.deaths || 0) : sortVal(c) - sortVal(a); });
    var shown = st.more ? sorted : sorted.slice(0, 40);
    h += "<h3>Events <span class='muted'>(" + int(list.length) + ")</span></h3><div class='btnrow'><span class='muted small'>Sort by</span>" + [["value", "cost"], ["date", "date"], ["deaths", "deaths"]].map(function (s2) { return "<button type='button' class='chip" + (st.sort === s2[0] ? " on" : "") + "' data-lsort='" + s2[0] + "'>" + s2[1] + "</button>"; }).join("") +
      "<button type='button' class='chip' id='lCsv'>Download (CSV)</button><button type='button' class='chip' id='lMap'>Show on the map</button></div>";
    h += "<table class='tbl ltbl'><thead><tr><th>Event</th><th>Peril</th><th>Economic</th><th>Insured</th>" + (st.region === "US" ? "<th>Deaths</th>" : "") + "</tr></thead><tbody>" + shown.map(function (e) {
      var ec = econ(e), ins = insured(e), open = st.open === e.i;
      return "<tr class='lsrow" + (open ? " open" : "") + "' data-li='" + e.i + "'><td><b>" + esc(e.name) + "</b><br><span class='muted small'>" + esc(dates(e)) + (e.place ? " · " + esc(e.place) : "") + "</span></td><td><i class='ldot' style='background:" + (COL[e.peril] || COL.Other) + "'></i>" + esc(e.peril) + "</td>" +
        "<td>" + (ec ? money(ec.value, ec.currency) : "<span class='muted'>–</span>") + "</td><td>" + (ins.length ? ins.map(function (f) { return money(f.value, f.currency) + (f.kind === "nfip" ? "<span class='muted small'> NFIP</span>" : f.scope && /only/i.test(f.scope) ? "<span class='muted small'> " + esc(f.scope.split(",")[0]) + "</span>" : ""); }).join("<br>") : "<span class='muted'>–</span>") + "</td>" +
        (st.region === "US" ? "<td>" + (e.deaths != null ? int(e.deaths) : "") + "</td>" : "") + "</tr>" +
        (open ? "<tr class='ldet'><td colspan='" + (st.region === "US" ? 5 : 4) + "'>" + detailHTML(e) + "</td></tr>" : "");
    }).join("") + "</tbody></table>" + (sorted.length > shown.length ? "<button type='button' class='chip' id='lMore'>Show all " + int(sorted.length) + "</button>" : "");
    h += methodsHTML(st.region);
    b.innerHTML = h;
    if (st.scrollTo) { st.scrollTo = false; var o = b.querySelector("tr.lsrow.open"); if (o) setTimeout(function () { o.scrollIntoView({ block: "center" }); }, 60); }
  }
  function dates(e) {
    var f = function (s) { var d = new Date(s + "T12:00:00Z"); return isNaN(d) ? s : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }); };
    return e.end && e.end !== e.start ? f(e.start) + " to " + f(e.end) : f(e.start);
  }
  function trendHTML(list, from, to, cur) {
    var dec = {}; list.forEach(function (e) { var d = Math.floor(e.year / 10) * 10; var x = dec[d] = dec[d] || { n: 0, v: 0, y: {} }; x.n++; x.v += e.prim || 0; x.y[e.year] = 1; });
    var ds = Object.keys(dec).map(Number).sort();
    if (ds.length < 2) return "";
    return "<div class='ltrend'>" + ds.map(function (d) {
      var yrs = Math.min(d + 9, to) - Math.max(d, from) + 1;
      return "<div><b>" + d + "s</b><span>" + (dec[d].n / yrs).toFixed(1) + " a year</span><span>" + money(dec[d].v / yrs, cur) + " a year</span>" + (yrs < 10 ? "<em>" + yrs + " yr" + (yrs > 1 ? "s" : "") + "</em>" : "") + "</div>";
    }).join("") + "</div><p class='muted small'>Averages per year in each decade, in 2024 dollars. Part of the rise is more people and property in harm's way, and more complete reporting since the 1980s, not only more severe weather.</p>";
  }
  function annualHTML(a) {
    var mx = Math.max.apply(null, a.rows.map(function (r) { return r[1]; })), s = srcOf(a.src);
    return "<h3>" + esc(a.label) + "</h3><ol class='lbars'>" + a.rows.map(function (r) { return "<li><span>" + r[0] + "</span><i style='width:" + (r[1] / mx * 100).toFixed(1) + "%'></i><b>" + money(r[1], a.currency) + "</b><em>" + esc(r[2]) + "</em></li>"; }).join("") +
      "</ol><p class='muted small'>" + a.dollar_year + " dollars, insured losses including adjustment expenses. " + tierTag(s.tier) + " <a href='" + esc(s.url) + "' target='_blank' rel='noopener noreferrer'>" + esc(s.name) + " ↗</a></p>";
  }
  function detailHTML(e) {
    var h = "<ul class='lfigs'>" + figs(e).map(L.figureHTML).join("") + "</ul>";
    var acts = [];
    if (e.tracks && e.tracks.length) acts.push("<button type='button' class='chip' data-ltrack='" + e.i + "'>Show the track on the map</button>");
    if (e.lat != null) acts.push("<button type='button' class='chip' data-lfly='" + e.i + "'>Show on the map</button>");
    if (e.noaa) acts.push("<a class='chip' href='https://www.ncei.noaa.gov/access/billions/events' target='_blank' rel='noopener noreferrer'>NOAA event list ↗</a>");
    if (window.WXLossLab && WXLossLab.ready && WXLossLab.ready() && e.tracks) acts.push("<button type='button' class='chip' data-llab='" + e.i + "'>Your exposure along this track</button>");
    return h + (acts.length ? "<div class='btnrow'>" + acts.join("") + "</div>" : "") + "<div id='lLab" + e.i + "'></div>";
  }
  function methodsHTML(region) {
    var used = {}; D.events.forEach(function (e) { if (e.region === region) figs(e).forEach(function (f) { used[f.src] = 1; }); });
    if (region === "CA") used.ibc_years = 1;
    var txt = {
      US: "Economic losses are NOAA's totals of insured and uninsured direct damage (buildings, contents, vehicles, infrastructure, crops, business interruption), adjusted to 2024 dollars with the consumer price index. Insured figures are what state insurance regulators collected from insurers in their state (case incurred, so payments plus reserves) and FEMA's NFIP flood claims paid; they cover part of the event, so they do not add up to the economic total.",
      CA: "Canada publishes no government loss series. CatIQ, the industry's loss index provider, estimates insured catastrophe losses (events over $30 million) and IBC publishes them. Figures are insured losses including adjustment expenses; uninsured losses come on top.",
      EU: "Economic losses are the total direct damage each government reported when applying to the EU Solidarity Fund, checked by the European Commission. Only disasters that met the Fund's thresholds appear, so this is a list of large events, not a complete record. Insured figures for Europe come mostly from PERILS and national insurer associations and are not shown yet.",
      JP: "Figures are insurance claims paid by all general insurers operating in Japan, including foreign insurers, as published by the General Insurance Association of Japan: fire and miscellaneous, auto and marine. Earthquake insurance is left out here as it is not weather." }[region];
    return "<h3>How to read these figures</h3><p class='muted small'>" + esc(txt) + "</p><ul class='lsrc'>" + Object.keys(used).map(function (k) { var s = srcOf(k); return "<li>" + tierTag(s.tier) + " " + (s.url ? "<a href='" + esc(s.url) + "' target='_blank' rel='noopener noreferrer'>" + esc(s.name) + " ↗</a>" : esc(s.name)) + "</li>"; }).join("") + "</ul>";
  }

  // ---------- interactions ----------
  document.addEventListener("click", function (ev) {
    var t = ev.target, b;
    if (!$("lossBody") || !$("lossBody").contains(t)) return;
    if ((b = t.closest("[data-lreg]"))) { st.region = b.getAttribute("data-lreg"); st.perils = {}; st.open = null; st.more = false; st.from = 1980; st.to = 2100; save(); render(); return; }
    if ((b = t.closest("[data-lper]"))) { var p = b.getAttribute("data-lper"); st.perils[p] = !st.perils[p]; render(); return; }
    if ((b = t.closest("[data-lsort]"))) { st.sort = b.getAttribute("data-lsort"); save(); render(); return; }
    if ((b = t.closest("[data-lchart]"))) { st.chart = b.getAttribute("data-lchart"); save(); render(); return; }
    if ((b = t.closest("rect[data-year]"))) { st.from = st.to = +b.getAttribute("data-year"); st.sort = "value"; render(); var tb = document.querySelector(".ltbl"); if (tb) tb.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    if (t.id === "lMore") { st.more = true; render(); return; }
    if (t.id === "lCsv") { csv(); return; }
    if (t.id === "lMap") { showList(D.events.filter(inView)); return; }
    if ((b = t.closest("[data-ltrack]"))) { showTrack(D.events[+b.getAttribute("data-ltrack")]); return; }
    if ((b = t.closest("[data-lfly]"))) { showList([D.events[+b.getAttribute("data-lfly")]], true); return; }
    if ((b = t.closest("[data-llab]"))) { var e2 = D.events[+b.getAttribute("data-llab")]; WXLossLab.one(e2, $("lLab" + e2.i)); return; }
    if (t.closest("a")) return;
    if ((b = t.closest("tr.lsrow"))) { var i = +b.getAttribute("data-li"); st.open = st.open === i ? null : i; render(); }
  });
  document.addEventListener("change", function (ev) {
    var t = ev.target; if (!$("lossBody") || !$("lossBody").contains(t)) return;
    if (t.id === "lFrom" || t.id === "lTo") { var a = +$("lFrom").value, c = +$("lTo").value; if (a > c) { var x = a; a = c; c = x; } st.from = a; st.to = c; save(); render(); }
  });
  var qT = null;
  document.addEventListener("input", function (ev) { if (ev.target.id === "lQ") { clearTimeout(qT); var v = ev.target.value; qT = setTimeout(function () { st.q = v; st.more = false; render(); var q = $("lQ"); if (q) { q.focus(); q.setSelectionRange(v.length, v.length); } }, 250); } });
  function csv() {
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var lines = ["Region,Event,Peril,Start,End,Place,Deaths,Measure,Value,Currency,DollarYear,ValueAtTheTime,Scope,Claims,Publisher,PublisherType,AsOf,SourceUrl"];
    D.events.filter(inView).forEach(function (e) {
      figs(e).forEach(function (f) { var s = srcOf(f.src); lines.push([e.region, e.name, e.peril, e.start, e.end, e.place || "", e.deaths == null ? "" : e.deaths, KIND[f.kind] || f.kind, Math.round(f.value), f.currency, f.dollar_year || "", f.nominal || "", f.scope || "", f.claims || "", s.name, s.tier, f.asof || "", s.url].map(q).join(",")); });
    });
    var u = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/csv" })), a = document.createElement("a");
    a.href = u; a.download = "atmorisk-disaster-losses-" + st.region.toLowerCase() + "-" + Math.max(st.from, years(st.region)[0]) + "-" + Math.min(st.to, years(st.region)[1]) + ".csv"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 3000);
  }

  // ---------- map: event markers and hurricane tracks ----------
  function tracks() {
    if (A().state && A().state.hurData) return Promise.resolve(A().state.hurData);
    return PTR || (PTR = fetch(HB + "hist/hurdat/tracks.json").then(function (r) { if (!r.ok) throw new Error("hurricane tracks not built yet"); return r.json(); }).then(function (d) { TR = d; if (A().state) A().state.hurData = A().state.hurData || d; return d; }));
  }
  L.tracks = tracks;
  function stormOf(t, d) {
    var nm = t.name.toUpperCase();
    return d.storms.filter(function (s) { return s.year === t.year && String(s.name).toUpperCase() === nm; }).sort(function (a, b) { return (b.maxkt || 0) - (a.maxkt || 0); })[0];
  }
  L.stormOf = stormOf;
  function ensureLayer() {
    var map = A().map; if (!map || !map.isStyleLoaded()) return false;
    if (!map.getSource("loss_ev")) map.addSource("loss_ev", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    if (!map.getLayer("loss_ev_l")) map.addLayer({ id: "loss_ev_l", type: "line", source: "loss_ev", filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": ["get", "col"], "line-width": 3, "line-opacity": 0.9 } });
    if (!map.getLayer("loss_ev_c")) map.addLayer({ id: "loss_ev_c", type: "circle", source: "loss_ev", filter: ["==", ["geometry-type"], "Point"],
      paint: { "circle-color": ["get", "col"], "circle-opacity": 0.75, "circle-stroke-color": "#fff", "circle-stroke-width": 1, "circle-radius": ["interpolate", ["linear"], ["get", "r"], 0, 5, 1, 22] } });
    if (!map.getLayer("loss_ev_t")) map.addLayer({ id: "loss_ev_t", type: "symbol", source: "loss_ev", layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 11, "text-offset": [0, 1.6], "text-optional": true },
      paint: { "text-color": "#fff", "text-halo-color": "#07060c", "text-halo-width": 1.4 } });
    return true;
  }
  var lastFC = null, lastLabel = "";
  function setFC(fc) {
    lastFC = fc; var map = A().map;
    renderChip();
    if (!ensureLayer()) { if (map) map.once("idle", function () { setFC(lastFC); }); return; }
    map.getSource("loss_ev").setData(fc);
  }
  // A chip on the map while loss events or tracks are shown: they sit outside the layer menus, so this is how to clear them.
  function renderChip() {
    var c = document.getElementById("lossChip"), n = lastFC && lastFC.features.length;
    if (!n) { if (c) c.remove(); return; }
    if (!c) {
      c = document.createElement("div"); c.id = "lossChip"; c.className = "losschip";
      (document.querySelector(".stage") || document.body).appendChild(c);
    }
    c.innerHTML = "<span class='dot' style='background:" + COL["Tropical Cyclone"] + "'></span><span>Loss events: " + esc(lastLabel || "on the map") + "</span>" +
      "<button type='button' data-lclear aria-label='Remove loss events from the map' title='Remove from the map'>×</button>";
  }
  function clearMap() {
    lastFC = { type: "FeatureCollection", features: [] }; lastLabel = "";
    var map = A().map; if (map && map.getSource("loss_ev")) map.getSource("loss_ev").setData(lastFC);
    var pp = document.querySelector(".maplibregl-popup"); if (pp && /data-lclear/.test(pp.innerHTML)) { var x = pp.querySelector(".maplibregl-popup-close-button"); if (x) x.click(); }
    renderChip();
  }
  L.clearMap = clearMap;
  document.addEventListener("click", function (ev) { if (ev.target.closest && ev.target.closest("[data-lclear]")) { ev.preventDefault(); clearMap(); } });
  if (A().styleHooks) A().styleHooks.push(function () { if (lastFC) setFC(lastFC); });
  function showList(list, fly) {
    var pts = list.filter(function (e) { return e.lat != null; }), mx = Math.max.apply(null, pts.map(function (e) { return e.prim || 0; }).concat([1]));
    var feats = pts.map(function (e) { return { type: "Feature", geometry: { type: "Point", coordinates: [e.lon, e.lat] }, properties: { i: e.i, col: COL[e.peril] || COL.Other, r: Math.sqrt((e.prim || 0) / mx), label: e.name.replace(/\s*\(.*\)$/, ""),
      pop: e.name + "|" + (econ(e) ? "Economic " + money(econ(e).value, econ(e).currency) : "") + (insured(e)[0] ? (econ(e) ? " · " : "") + "Insured " + money(insured(e)[0].value, insured(e)[0].currency) : "") } }; });
    var withT = list.filter(function (e) { return e.tracks && e.tracks.length; });
    lastLabel = list.length === 1 ? list[0].name.replace(/\s*\(.*\)$/, "") : list.length + " events";
    var go = function (extra) {
      var fc = { type: "FeatureCollection", features: feats.concat(extra || []) };
      setFC(fc); A().closeSheet && A().closeSheet();
      if (fc.features.length && A().flyBox && A().bboxOf) A().flyBox(A().bboxOf(fc.features), fly ? 6 : 5);
      if (!fc.features.length && A().closeSheet) alertNote("These events have no map location in the record.");
    };
    if (!withT.length) return go();
    tracks().then(function (d) { go(trackFeats(withT, d)); }).catch(function () { go(); });
  }
  function trackFeats(list, d) {
    var out = [], mx = Math.max.apply(null, list.map(function (e) { return e.prim || 0; }).concat([1]));
    list.forEach(function (e) {
      e.tracks.forEach(function (t) {
        var s = stormOf(t, d); if (!s || s.pts.length < 2) return;
        out.push({ type: "Feature", geometry: { type: "LineString", coordinates: s.pts.map(function (q) { return [q[0], q[1]]; }) }, properties: { i: e.i, col: COL["Tropical Cyclone"], r: Math.sqrt((e.prim || 0) / mx),
          label: "", pop: e.name + "|" + (econ(e) ? "Economic " + money(econ(e).value, econ(e).currency) : "") } });
      });
    });
    return out;
  }
  function showTrack(e) { showList([e], true); }
  function alertNote(t) { var n = document.createElement("div"); n.className = "hint"; n.textContent = t; n.style.cssText = "position:absolute;left:50%;top:70px;transform:translateX(-50%);z-index:900;padding:8px 12px;border-radius:10px"; (document.querySelector(".stage") || document.body).appendChild(n); setTimeout(function () { n.remove(); }, 3500); }
  // Popup for a loss marker or track (called from the app's map popups).
  L.mapPopupHTML = function (p) {
    var e = D && D.events[p.i]; if (!e) return "<h3>Loss event</h3>";
    return "<h3>" + esc(e.name) + "</h3><p class='muted'>" + esc(e.peril + " · " + dates(e)) + (e.place ? " · " + esc(e.place) : "") + "</p><ul class='lfigs'>" + figs(e).map(L.figureHTML).join("") +
      "</ul><button type='button' class='chip' data-sheet='losses' data-lopen='" + e.i + "'>Open in Losses</button> <button type='button' class='chip' data-lclear>Remove from map</button>";
  };
  document.addEventListener("click", function (ev) { var b = ev.target.closest && ev.target.closest("[data-lopen]"); if (b && D) { var e = D.events[+b.getAttribute("data-lopen")]; st.region = e.region; st.open = e.i; st.q = ""; st.from = 1980; st.to = 2100; st.perils = {}; st.more = true; st.scrollTo = true; } }, true);

  // ---------- tie-in: hurricane track popups ----------
  L.forStorm = function (name, year) {
    if (!D || !name) return null;
    var nm = String(name).toUpperCase();
    return D.events.filter(function (e) { return (e.tracks || []).some(function (t) { return t.year === +year && t.name === nm; }); })[0] || null;
  };
  L.trackPopupHTML = function (p) {
    if (!D) { load(); return ""; }
    var e = L.forStorm(p.name, p.year); if (!e) return "";
    return "<div class='lpopsec'><b>Losses</b><ul class='lfigs'>" + figs(e).map(L.figureHTML).join("") + "</ul><button type='button' class='chip' data-sheet='losses' data-lopen='" + e.i + "'>Open in Losses</button></div>";
  };
  load();

  // ---------- "this storm against history": past billion-dollar storms whose tracks lie closest to a forecast track ----------
  // Mean distance from the forecast points near North America (15 to 50 N, 110 to 55 W) to each past track;
  // the closest three within 300 km, with what they cost.
  L.analogs = function (pts) {
    return Promise.all([load(), tracks()]).then(function (r) {
      var P = pts.filter(function (q) { return q[1] >= 15 && q[1] <= 50 && q[0] >= -110 && q[0] <= -55; });
      if (P.length < 3) return [];
      var out = [];
      D.events.forEach(function (e) {
        (e.tracks || []).forEach(function (t) {
          var st = stormOf(t, r[1]); if (!st || st.pts.length < 2) return;
          var sum = 0; P.forEach(function (q) { sum += L.trackDistance(st.pts, q[0], q[1]); });
          var km = sum / P.length; if (km <= 300) out.push({ e: e, name: t.name, year: t.year, km: km, pts: st.pts });
        });
      });
      return out.sort(function (a, b) { return a.km - b.km; }).slice(0, 3);
    });
  };
  L.analogHTML = function (list) {
    if (!list.length) return "<p class='muted small'>No past billion-dollar storm took a track within 300 km of this one.</p>";
    return "<ul class='lnear'>" + list.map(function (o) {
      var ec = econ(o.e), ins = insured(o.e)[0];
      return "<li><b>" + esc(o.name.charAt(0) + o.name.slice(1).toLowerCase() + " " + o.year) + "</b> <span class='muted'>about " + Math.round(o.km) + " km away on average</span><br>" +
        (ec ? money(ec.value, ec.currency) + " economic" : "") + (ins ? " · " + money(ins.value, ins.currency) + " insured" : "") +
        (document.body && document.body.classList.contains("lab") ? " <button type='button' class='chip' data-analog='" + esc(o.name + "|" + o.year) + "'>Run as a scenario</button>" : "") + "</li>"; }).join("") +
      "</ul><p class='muted small'>Closest past tracks among NOAA's billion-dollar storms (HURDAT2), averaged over this track's points near North America. A guide to what a similar path has cost, not a forecast of this storm's loss.</p>";
  };

  // ---------- tie-in: losses near a point (US counties) ----------
  var CACHE = {};
  function pifFile() { return CACHE.pif || (CACHE.pif = fetch(HB + "losses/nfip-pif.json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })); }
  function stateFile(kind, stc) {
    var k = kind + stc; if (CACHE[k]) return CACHE[k];
    return (CACHE[k] = fetch(HB + "losses/" + kind + "/" + stc + ".json").then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }));
  }
  function distKm(lon1, lat1, lon2, lat2) { var r = Math.PI / 180, x = (lon2 - lon1) * r * Math.cos((lat1 + lat2) / 2 * r), y = (lat2 - lat1) * r; return 6371 * Math.sqrt(x * x + y * y); }
  function segDist(p, a, b) {
    var kx = 111.32 * Math.cos(p[1] * Math.PI / 180), ky = 110.57, ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
    var dx = bx - ax, dy = by - ay, t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(ax + t * dx, ay + t * dy);
  }
  L.trackDistance = function (pts, lon, lat) { var m = Infinity; for (var i = 1; i < pts.length; i++) m = Math.min(m, segDist([lon, lat], pts[i - 1], pts[i])); return m; };
  L.pointHTML = function (P, again) {
    var h = "<h3>Losses near here</h3>";
    if (!P.loss) {
      P.loss = { busy: true };
      var nws = P.nws || {}, cz = String(nws.county || ""), fz = String(nws.zone || ""), stc = cz.slice(0, 2);
      Promise.all([load().catch(function () { return null; }), tracks().catch(function () { return null; }),
        stc ? stateFile("se", stc) : null, stc ? stateFile("nfip", stc) : null, stc ? stateFile("decl", stc) : null, stc ? pifFile() : null]).then(function (r) {
        var out = { hur: [], se: null, nfip: null, stc: stc, decl: null, pif: null, years: {} };
        if (r[0] && r[1]) {
          D.events.forEach(function (e) {
            if (!e.tracks) return;
            e.tracks.forEach(function (t) { var s = stormOf(t, r[1]); if (!s) return; var dkm = L.trackDistance(s.pts, P.lon, P.lat); if (dkm <= 150) out.hur.push({ e: e, km: dkm }); });
          });
          out.hur.sort(function (a, b) { return (b.e.prim || 0) - (a.e.prim || 0); });
        }
        var sum = function (rows, fn) { (rows || []).forEach(fn); };
        if (r[2]) {
          var g = {}, tot = [0, 0], byY = {}, groups = ["Tropical Cyclone", "Flooding", "Winter Storm", "Wildfire", "Drought", "Freeze", "Severe Storm", "Windstorm", "Other"];
          [["C", cz.slice(3)], ["Z", fz.slice(3)]].forEach(function (k) {
            sum(r[2][k[0]] && r[2][k[0]][k[1]], function (x) { var gn = groups[x[1]] || "Other"; g[gn] = (g[gn] || 0) + x[2] + x[3]; tot[0] += x[2]; tot[1] += x[3]; byY[x[0]] = (byY[x[0]] || 0) + x[2] + x[3]; });
          });
          var wy = Object.keys(byY).sort(function (a, b) { return byY[b] - byY[a]; })[0];
          out.se = { g: g, prop: tot[0], crop: tot[1], worst: wy ? [+wy, byY[wy]] : null, years: r[2].years };
          Object.keys(byY).forEach(function (y) { (out.years[y] = out.years[y] || { se: 0, nf: 0, d: [] }).se += byY[y]; });
        }
        if (r[3]) {
          var rows = r[3][cz.slice(3)] || [], cl = 0, pd = 0, wy2 = null;
          rows.forEach(function (x) { cl += x[1]; pd += x[2]; if (!wy2 || x[2] > wy2[1]) wy2 = [x[0], x[2]]; });
          out.nfip = { claims: cl, paid: pd, worst: wy2, first: rows.length ? rows[0][0] : null };
          rows.forEach(function (x) { (out.years[x[0]] = out.years[x[0]] || { se: 0, nf: 0, d: [] }).nf += x[2]; });
        }
        if (r[4]) {
          var dl = (r[4][cz.slice(3)] || []), types = {};
          dl.forEach(function (x) { if (x[4] === "DR" || x[4] === "EM" || x[4] === "FM") { types[x[1]] = (types[x[1]] || 0) + 1; var y = x[0].slice(0, 4); (out.years[y] = out.years[y] || { se: 0, nf: 0, d: [] }).d.push(x); } });
          out.decl = { rows: dl, types: types, major: dl.filter(function (x) { return x[4] === "DR"; }).length };
        }
        if (r[5] && r[5][stc]) { var pf = r[5][stc][cz.slice(3)]; if (pf) out.pif = { cif: pf[0], rate: pf[1], structures: pf[2], asof: r[5].as_of }; }
        P.loss = out; if (again) again();
      });
    }
    if (P.loss.busy) return h + "<p class='loading'>Looking up past losses…</p>";
    var x = P.loss, any = false;
    if (x.hur.length) {
      any = true;
      h += "<p class='muted small'>Billion-dollar hurricanes whose track passed within 150 km (NOAA, 2024 dollars, national totals):</p><ul class='lnear'>" + x.hur.slice(0, 8).map(function (o) {
        var ec = econ(o.e), ins = insured(o.e)[0];
        return "<li><b>" + esc(o.e.name) + "</b> " + Math.round(o.km) + " km away<br>" + (ec ? money(ec.value, ec.currency) + " economic" : "") + (ins ? " · " + money(ins.value, ins.currency) + " " + (ins.kind === "nfip" ? "NFIP" : "insured, " + esc((ins.scope || "").split(",")[0])) : "") + "</li>";
      }).join("") + "</ul>" + (x.hur.length > 8 ? "<p class='muted small'>And " + (x.hur.length - 8) + " more.</p>" : "");
    }
    if (x.se && (x.se.prop || x.se.crop)) {
      any = true;
      var gs = Object.keys(x.se.g).sort(function (a, b) { return x.se.g[b] - x.se.g[a]; }).filter(function (k) { return x.se.g[k] > 0; });
      h += "<p><b>" + money(x.se.prop + x.se.crop, "USD") + "</b> of property and crop damage recorded by the NWS in this county and forecast zone since " + (x.se.years ? x.se.years[0] : 1996) + (x.se.worst ? ", most in " + x.se.worst[0] + " (" + money(x.se.worst[1], "USD") + ")" : "") + ".</p>" +
        "<div class='lkey'>" + gs.slice(0, 5).map(function (k) { return "<span><i style='background:" + (COL[k] || COL.Other) + "'></i>" + esc(k) + " " + money(x.se.g[k], "USD") + "</span>"; }).join("") + "</div>" +
        "<p class='muted small'>NWS Storm Events estimates, in dollars of each year, not adjusted. <a href='https://www.ncei.noaa.gov/stormevents/' target='_blank' rel='noopener noreferrer'>NOAA NCEI Storm Events ↗</a></p>";
    }
    if (x.nfip && x.nfip.claims) {
      any = true;
      h += "<p><b>" + money(x.nfip.paid, "USD") + "</b> paid on " + int(x.nfip.claims) + " NFIP flood claims in this county since " + x.nfip.first + (x.nfip.worst ? ", most in " + x.nfip.worst[0] + " (" + money(x.nfip.worst[1], "USD") + ")" : "") + ".</p>" +
        "<p class='muted small'>Paid building, contents and ICC amounts on National Flood Insurance Program policies only. <a href='https://www.fema.gov/about/openfema/data-sets' target='_blank' rel='noopener noreferrer'>FEMA OpenFEMA ↗</a></p>";
    }
    if (x.pif && x.pif.cif) {
      any = true;
      var yrs = x.nfip && x.nfip.first ? Math.max(1, new Date().getFullYear() - x.nfip.first + 1) : null;
      h += "<p><b>" + int(x.pif.cif) + "</b> NFIP residential policies in force, " + (x.pif.rate * 100).toFixed(1) + "% of the county's " + int(x.pif.structures) + " homes" + (x.pif.asof ? " (" + esc(x.pif.asof.slice(0, 7)) + ")" : "") + "." +
        (yrs && x.nfip.paid ? " Claims paid average about <b>" + money(x.nfip.paid / yrs / x.pif.cif, "USD") + "</b> a year per policy in force today, a rough loss rate since the count of policies has changed over the years." : "") + "</p>" +
        "<p class='muted small'>Take-up below about 20% means most flood losses here are uninsured, or insured privately. FEMA OpenFEMA NFIP residential penetration rates.</p>";
    }
    if (x.decl && x.decl.rows.length) {
      any = true;
      var tk = Object.keys(x.decl.types).sort(function (a, b) { return x.decl.types[b] - x.decl.types[a]; });
      h += "<p><b>" + int(x.decl.major) + "</b> major disaster declaration" + (x.decl.major === 1 ? "" : "s") + " for this county since 1953" + (tk.length ? ", most for " + tk.slice(0, 3).map(function (k) { return esc(k.toLowerCase()) + " (" + x.decl.types[k] + ")"; }).join(", ") : "") + ".</p>" +
        "<ul class='lnear'>" + x.decl.rows.filter(function (d) { return d[4] === "DR"; }).slice(0, 4).map(function (d) { return "<li>" + esc(d[0].slice(0, 7)) + " <b>" + esc(d[2]) + "</b> <span class='muted'>DR-" + esc(d[3]) + "</span></li>"; }).join("") + "</ul>";
    }
    var yk = Object.keys(x.years || {}).filter(function (y) { var o = x.years[y]; return o.se + o.nf > 0 || o.d.length; }).sort(function (a, b) { var A = x.years[a], B = x.years[b]; return (B.se + B.nf + B.d.length * 1e5) - (A.se + A.nf + A.d.length * 1e5); }).slice(0, 8).sort().reverse();
    if (yk.length >= 2) {
      h += "<h4>Worst years here</h4><table class='ltbl lyrs'><thead><tr><th>Year</th><th>NWS damage</th><th>NFIP paid</th><th>Declarations</th></tr></thead><tbody>" + yk.map(function (y) {
        var o = x.years[y]; return "<tr><td>" + esc(y) + "</td><td>" + (o.se ? money(o.se, "USD") : "<span class='muted'>–</span>") + "</td><td>" + (o.nf ? money(o.nf, "USD") : "<span class='muted'>–</span>") + "</td><td>" + (o.d.length ? esc(o.d.map(function (d) { return d[1]; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(", ")) : "<span class='muted'>–</span>") + "</td></tr>"; }).join("") +
        "</tbody></table><p class='muted small'>Years ranked by NWS-recorded damage plus NFIP claims paid, with federal declarations; dollars of each year. Sources: NOAA NCEI Storm Events, FEMA OpenFEMA. These are proxies for loss, not insured loss.</p>";
    }
    if (!any) h += "<p class='muted small'>" + (x.stc ? "No losses on file for this county yet." + (x.se === null ? " County damage and flood claims appear once Actions > losses has run." : "") : "County loss records cover the United States. Hurricane losses show for any place within 150 km of a billion-dollar storm's track.") + "</p>";
    return h + "<button type='button' class='chip' data-sheet='losses'>Open Losses</button>";
  };

  // ---------- tie-in: Climate sheet, losses by ENSO phase ----------
  L.ensoHTML = function (e) {
    if (!D) return "";
    var ph = function (v) { return v == null ? null : v >= 0.5 ? "nino" : v <= -0.5 ? "nina" : "neutral"; }, NAME = { nino: "El Niño", neutral: "Neutral", nina: "La Niña" }, COLP = { nino: "#ff7a59", neutral: "#a99cc4", nina: "#4fb3e8" };
    var rows = { tc: {}, all: {} }, last = 2024;
    for (var y = 1980; y <= last; y++) {
      var r = e.roni && e.roni[y]; if (!r) continue;
      var aso = ph(r.ASO), vals = Object.keys(r).map(function (k) { return r[k]; }).filter(function (v) { return v != null; }), ann = vals.length >= 10 ? ph(vals.reduce(function (s, v) { return s + v; }, 0) / vals.length) : null;
      var tc = 0, all = 0;
      D.events.forEach(function (ev) { if (ev.region === "US" && ev.noaa && ev.year === y) { all += ev.prim || 0; if (ev.peril === "Tropical Cyclone") tc += ev.prim || 0; } });
      if (aso) (rows.tc[aso] = rows.tc[aso] || []).push([y, tc]);
      if (ann) (rows.all[ann] = rows.all[ann] || []).push([y, all]);
    }
    var med = function (a) { var s = a.map(function (x) { return x[1]; }).sort(function (p, q) { return p - q; }), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
    var block = function (title, set, note) {
      var keys = ["nino", "neutral", "nina"].filter(function (k) { return set[k]; }), mx = Math.max.apply(null, keys.map(function (k) { return set[k].reduce(function (s, x) { return s + x[1]; }, 0) / set[k].length; }).concat([1]));
      return "<h4>" + esc(title) + "</h4><ol class='lbars'>" + keys.map(function (k) {
        var a = set[k], avg = a.reduce(function (s, x) { return s + x[1]; }, 0) / a.length, top = a.slice().sort(function (p, q) { return q[1] - p[1]; })[0];
        return "<li><span>" + NAME[k] + "</span><i style='width:" + (avg / mx * 100).toFixed(1) + "%;background:" + COLP[k] + "'></i><b>" + money(avg, "USD") + "</b><em>average a year over " + a.length + " years · median " + money(med(a), "USD") + " · worst " + top[0] + " (" + money(top[1], "USD") + ")</em></li>";
      }).join("") + "</ol><p class='muted small'>" + esc(note) + "</p>";
    };
    return "<h3>U.S. disaster losses by ENSO phase, 1980 to 2024</h3>" +
      block("Hurricane losses, by the August to October RONI", rows.tc, "La Niña and neutral seasons usually have less wind shear over the Atlantic, so more and stronger hurricanes; El Niño suppresses them.") +
      block("All billion-dollar disasters, by the year's average RONI", rows.all, "Few years per phase and a strong upward trend in exposure, so treat these as a sketch, not a forecast. Medians are steadier than averages here.") +
      "<p class='muted small'>Losses: NOAA NCEI billion-dollar disasters, CPI-adjusted to 2024 dollars. Phase: RONI ±0.5 °C. <button type='button' class='chip' data-sheet='losses'>Open Losses</button></p>";
  };

  // Register the sheet with the app.
  (function reg() { var S = A().SHEETS; if (!S) return setTimeout(reg, 50); S.losses = sheet; if (location.hash === "#losses" && A().openSheet) A().openSheet("losses"); })();
})();
