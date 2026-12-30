/* Atmorisk by UziWX: FEMA flood zones (National Flood Hazard Layer), shared by the map layer and the point report.
   Zone shapes come from the Worker one 0.02-degree square at a time (/api/nfhl?x=&y=), cached in the Worker for 30 days
   and here for the session. Categories match the lab's flood zone check (lab/exposure-worker.js). */
(function () {
  "use strict";
  var F = window.WXFlood = {};
  var STEP = 0.02;
  // [key, short label, description, colour, in the Special Flood Hazard Area]
  F.CATS = [null,
    ["VE", "V, VE", "Coastal high hazard area: 1% annual chance flood with waves of 3 ft or more", "#1f4fd1", true],
    ["FW", "Floodway", "Regulatory floodway: the channel and nearby land kept free so the 1% flood can pass", "#e23d5a", true],
    ["AE", "AE", "1% annual chance flood, base flood elevation set", "#2f8cff", true],
    ["A", "A", "1% annual chance flood, no base flood elevation set", "#58a8ff", true],
    ["AO", "AO", "1% annual chance shallow flooding (sheet flow, 1 to 3 ft)", "#7fc2ff", true],
    ["AH", "AH", "1% annual chance shallow ponding (1 to 3 ft)", "#9fd4ff", true],
    ["AR", "AR, A99", "1% annual chance, where a levee is being restored or built", "#55d0c4", true],
    ["X02", "Shaded X", "0.2% annual chance flood (the old Zone B), or 1% flood under 1 ft deep or from under 1 sq mi", "#ffb020", false],
    ["XL", "X, levee", "Reduced risk because of a levee; the levee could be overtopped or fail", "#ffd34d", false],
    ["X", "Unshaded X", "Minimal flood hazard (the old Zone C)", "#7a7290", false],
    ["D", "D", "Possible but undetermined flood hazard", "#b7abd0", false],
    ["W", "Open water", "Open water", "#3aa0c8", false],
    ["NM", "Not mapped", "No FEMA flood zone mapped at this spot", "#3a3550", false]];
  F.cat = function (zone, sub) {
    zone = String(zone || "").toUpperCase().trim(); sub = String(sub || "").toUpperCase();
    var ae = zone === "AE" || (/^A\d{1,2}$/.test(zone) && zone !== "A99");   // old numbered zones A1 to A30 are AE today
    if (/^V/.test(zone)) return 1;
    if (ae && /FLOODWAY/.test(sub)) return 2;
    if (ae) return 3;
    if (zone === "A") return 4;
    if (zone === "AO") return 5;
    if (zone === "AH") return 6;
    if (zone === "A99" || /^AR(\/|$)/.test(zone)) return 7;
    if (zone === "X" || zone === "B" || zone === "C" || zone === "X500") {
      if (zone === "B" || zone === "X500" || /0\.2 PCT|1 PCT/.test(sub)) return 8;
      if (/LEVEE/.test(sub)) return 9;
      return 10;
    }
    if (zone === "D") return 11;
    if (/OPEN WATER/.test(zone)) return 12;
    return 13;
  };
  F.inUS = function (lon, lat) { return lat > -15 && lat < 72 && (lon < -64 || (lon > 144 && lon < 146.5)); };
  F.square = function (lon, lat) { return [Math.floor((lon + 180) / STEP), Math.floor((lat + 90) / STEP)]; };
  F.STEP = STEP;

  // Esri rings to GeoJSON: outer rings run clockwise, holes anticlockwise; each hole goes with the outer ring around it.
  function area(r) { var a = 0; for (var i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; }
  function inRing(x, y, g) { var c = false; for (var a = 0, b = g.length - 1; a < g.length; b = a++) { if ((g[a][1] > y) !== (g[b][1] > y) && x < (g[b][0] - g[a][0]) * (y - g[a][1]) / (g[b][1] - g[a][1]) + g[a][0]) c = !c; } return c; }
  F.inRing = inRing;
  function toGeo(rings) {
    var outs = [], holes = [];
    rings.forEach(function (r) { if (r.length >= 4) (area(r) < 0 ? outs : holes).push(r); });   // clockwise (Esri outer ring) is negative with this formula
    if (!outs.length) { outs = holes; holes = []; }
    var polys = outs.map(function (o) { return [o]; });
    holes.forEach(function (h) { var p = polys.filter(function (pp) { return inRing(h[0][0], h[0][1], pp[0]); })[0]; if (p) p.push(h); });
    return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
  }
  var CACHE = new Map(), ORDER = [];
  F.fetchSquare = function (x, y) {
    var k = x + "," + y;
    if (CACHE.has(k)) return CACHE.get(k);
    var feats = [], o = 0;
    var page = function () {
      return fetch("/api/nfhl?x=" + x + "&y=" + y + "&o=" + o).then(function (r) { if (!r.ok) throw new Error("FEMA flood map service did not answer (" + r.status + ")"); return r.json(); }).then(function (j) {
        if (j.error) throw new Error("FEMA flood map service: " + (j.error.message || j.error));
        (j.features || []).forEach(function (f) {
          if (!f.geometry || !f.geometry.rings || !f.geometry.rings.length) return;
          var a = f.attributes || {}, c = F.cat(a.FLD_ZONE, a.ZONE_SUBTY);
          // .map is the GeoJSON feature drawn on the map; the raw rings stay out of it (point tests use them)
          feats.push({ oid: a.OBJECTID == null ? null : a.OBJECTID, c: c, z: a.FLD_ZONE || "", sub: a.ZONE_SUBTY || "", rings: f.geometry.rings,
            map: { type: "Feature", geometry: toGeo(f.geometry.rings), properties: { oid: a.OBJECTID == null ? null : a.OBJECTID, z: a.FLD_ZONE || "", sub: a.ZONE_SUBTY || "", c: c } } });
        });
        if ((j.exceededTransferLimit || (j.features || []).length === 1000) && o < 20000) { o += 1000; return page(); }
        return feats;
      });
    };
    var p = page().catch(function (e) { CACHE.delete(k); throw e; });
    CACHE.set(k, p); ORDER.push(k);
    if (ORDER.length > 600) CACHE.delete(ORDER.shift());
    return p;
  };
  function segKm(p, a, b) {
    var kx = 111.32 * Math.cos(p[1] * Math.PI / 180), ky = 110.57, ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
    var dx = bx - ax, dy = by - ay, t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
    return { d: Math.hypot(ax + t * dx, ay + t * dy), x: p[0] + (ax + t * dx) / kx, y: p[1] + (ay + t * dy) / ky };
  }
  function bearing(dx, dy) { var a = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360; return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(a / 45) % 8]; }
  // Zone at a point, and the nearest 1% annual chance zone (A or V) within the surrounding squares.
  F.pointInfo = function (lon, lat) {
    if (!F.inUS(lon, lat)) return Promise.resolve({ outside: true });
    var s = F.square(lon, lat), jobs = [];
    for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) jobs.push(F.fetchSquare(s[0] + dx, s[1] + dy).then(function (f) { return { ok: true, f: f }; }, function (e) { return { ok: false, e: e }; }));
    return Promise.all(jobs).then(function (rs) {
      if (!rs[4].ok) throw rs[4].e;
      var seen = {}, all = [];
      rs.forEach(function (r) { if (r.ok) r.f.forEach(function (f) { var k = f.oid != null ? f.oid : JSON.stringify(f.rings[0][0]); if (!seen[k]) { seen[k] = 1; all.push(f); } }); });
      var here = null;
      all.slice().sort(function (a, b) { return a.c - b.c; }).forEach(function (f) {
        if (here) return;
        var rings = f.rings, inside = false;
        rings.forEach(function (g) { if (inRing(lon, lat, g)) inside = !inside; });
        if (inside) here = f;
      });
      var near = null;
      if (!here || !F.CATS[here.c][4]) {
        all.forEach(function (f) {
          if (!F.CATS[f.c][4]) return;
          f.rings.forEach(function (g) { for (var i = 1; i < g.length; i++) { var q = segKm([lon, lat], g[i - 1], g[i]); if (!near || q.d < near.d) near = { d: q.d, x: q.x, y: q.y, f: f }; } });
        });
        if (near) near.dir = bearing((near.x - lon) * Math.cos(lat * Math.PI / 180), near.y - lat);
      }
      return { here: here, c: here ? here.c : 13, zone: here ? here.z : "", sub: here ? here.sub : "", near: near, partial: rs.some(function (r) { return !r.ok; }), any: all.length > 0 };
    });
  };
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  F.zoneHTML = function (c, zone, sub) {
    var d = F.CATS[c] || F.CATS[13];
    return "<span class='fzchip' style='--c:" + d[3] + "'>" + esc(zone && c !== 13 ? (c === 2 ? "AE floodway" : c === 8 ? "Shaded X" : c === 10 ? "Unshaded X" : zone) : d[1]) + "</span> " + esc(d[2]) +
      (d[4] ? " <b>Special Flood Hazard Area</b>: flood insurance is required for federally backed mortgages." : "");
  };
  F.mscLink = function (lon, lat) { return "https://msc.fema.gov/portal/search?AddressQuery=" + lat.toFixed(5) + "%2C" + lon.toFixed(5); };
  // Point report section. P.fz is filled once the squares arrive; `again` redraws the report.
  F.pointHTML = function (P, again) {
    if (!F.inUS(P.lon, P.lat)) return "";
    var h = "<h3>FEMA flood zone</h3>";
    if (!P.fz) {
      P.fz = { busy: true };
      F.pointInfo(P.lon, P.lat).then(function (r) { P.fz = r; if (again) again(); }, function (e) { P.fz = { err: e.message }; if (again) again(); });
    }
    var z = P.fz;
    if (z.busy) return h + "<p class='loading'>Looking up FEMA's flood map…</p>";
    if (z.err) return h + "<p class='err'>" + esc(z.err) + "</p>";
    if (!z.any) return h + "<p class='muted'>FEMA has no digital flood map here (not every county has one). Check the paper map at the <a href='" + F.mscLink(P.lon, P.lat) + "' target='_blank' rel='noopener noreferrer'>FEMA Map Service Center ↗</a>.</p>";
    h += "<p>" + F.zoneHTML(z.c, z.zone, z.sub) + "</p>";
    if (z.near) {
      var km = z.near.d, dist = km < 1 ? Math.max(10, Math.round(km * 100) * 10) + " m" : km.toFixed(1) + " km";
      h += "<p>Nearest 1% annual chance zone: <b>" + esc(F.CATS[z.near.f.c][1]) + "</b>, " + dist + " " + z.near.dir + ".</p>";
    } else if (!F.CATS[z.c][4]) h += "<p class='muted small'>No 1% annual chance zone within about 2 km.</p>";
    return h + "<p class='muted small'>FEMA National Flood Hazard Layer, effective maps. A flood zone is FEMA's regulatory map, not a full flood risk score: flooding happens outside these zones too. " +
      "For an official map page (FIRMette), use the <a href='" + F.mscLink(P.lon, P.lat) + "' target='_blank' rel='noopener noreferrer'>FEMA Map Service Center ↗</a>." + (z.partial ? " Some nearby squares did not load, so the distance may be too far." : "") + "</p>" +
      "<button type='button' class='chip' data-layer='nfhl'>Show flood zones on the map</button>";
  };
})();
