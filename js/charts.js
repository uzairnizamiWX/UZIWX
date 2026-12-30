/* UziWx small SVG charts (no library): stacked bars, columns and lines. Returns SVG markup strings.
   Pure functions on window.WXCharts so they can be unit-tested in Node. */
(function (root) {
  "use strict";
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function svg(w, h, body, label) {
    return '<svg class="chart" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="' + esc(label || "chart") + '" preserveAspectRatio="xMidYMid meet">' + body + "</svg>";
  }
  // Stacked 0-100% bars: items [{label, parts: [{v, color, name}]}]
  function stacked(items, o) {
    o = o || {}; var W = 640, H = o.height || 220, L = 34, B = 26, T = 10, n = items.length, bw = (W - L - 10) / n;
    var body = "";
    [0, 25, 50, 75, 100].forEach(function (p) {
      var y = T + (H - T - B) * (1 - p / 100);
      body += '<line x1="' + L + '" x2="' + (W - 6) + '" y1="' + y + '" y2="' + y + '" class="grid"/><text x="' + (L - 6) + '" y="' + (y + 4) + '" class="ax" text-anchor="end">' + p + "%</text>";
    });
    items.forEach(function (it, i) {
      var x = L + i * bw + bw * 0.16, w = bw * 0.68, acc = 0;
      it.parts.forEach(function (pt) {
        var hgt = (H - T - B) * pt.v / 100, y = T + (H - T - B) * (1 - (acc + pt.v) / 100);
        if (pt.v > 0) body += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + hgt.toFixed(1) + '" fill="' + pt.color + '"><title>' + esc(it.label + ": " + pt.name + " " + pt.v + "%") + "</title></rect>";
        if (pt.v >= 12) body += '<text x="' + (x + w / 2).toFixed(1) + '" y="' + (y + hgt / 2 + 4).toFixed(1) + '" class="in" text-anchor="middle">' + pt.v + "</text>";
        acc += pt.v;
      });
      body += '<text x="' + (x + w / 2).toFixed(1) + '" y="' + (H - 8) + '" class="ax" text-anchor="middle">' + esc(it.label) + "</text>";
    });
    return svg(W, H, body, o.label);
  }
  // Columns around zero: values [{x, v, color, title, key}]; clickable when o.clickable (data-key on rect)
  function columns(vals, o) {
    o = o || {}; var W = 640, H = o.height || 200, L = 30, B = 22, T = 8, n = vals.length;
    var vmax = Math.max(1, Math.max.apply(null, vals.map(function (d) { return Math.abs(d.v || 0); })));
    var bw = (W - L - 6) / n, y0 = T + (H - T - B) / 2, sc = (H - T - B) / 2 / vmax, body = "";
    [-vmax, -0.5, 0.5, vmax].forEach(function (g) { var y = y0 - g * sc; body += '<line x1="' + L + '" x2="' + (W - 4) + '" y1="' + y + '" y2="' + y + '" class="' + (Math.abs(g) === 0.5 ? "thr" : "grid") + '"/>'; });
    body += '<line x1="' + L + '" x2="' + (W - 4) + '" y1="' + y0 + '" y2="' + y0 + '" class="zero"/>';
    [-Math.floor(vmax), 0, Math.floor(vmax)].forEach(function (g) { body += '<text x="' + (L - 4) + '" y="' + (y0 - g * sc + 4) + '" class="ax" text-anchor="end">' + (g > 0 ? "+" : "") + g + "</text>"; });
    vals.forEach(function (d, i) {
      if (d.v == null) return;
      var x = L + i * bw, h = Math.abs(d.v) * sc, y = d.v >= 0 ? y0 - h : y0;
      body += '<rect x="' + x.toFixed(2) + '" y="' + y.toFixed(1) + '" width="' + Math.max(1, bw - 0.6).toFixed(2) + '" height="' + Math.max(0.5, h).toFixed(1) + '" fill="' + d.color + '"' +
        (o.clickable ? ' class="hit" data-key="' + esc(d.key) + '"' : "") + "><title>" + esc(d.title || d.x + ": " + d.v) + "</title></rect>";
    });
    (o.ticks || []).forEach(function (t) { var i = vals.findIndex(function (d) { return d.x === t; }); if (i > -1) body += '<text x="' + (L + i * bw + bw / 2).toFixed(1) + '" y="' + (H - 6) + '" class="ax" text-anchor="middle">' + esc(t) + "</text>"; });
    return svg(W, H, body, o.label);
  }
  // Lines: series [{name, color, width, points: [[x, y]...]}], x numeric
  function lines(series, o) {
    o = o || {}; var W = 640, H = o.height || 220, L = 36, B = 24, T = 10, R = o.legendRight ? 110 : (o.padRight || 8);
    var xs = [], ys = [];
    series.forEach(function (s) { s.points.forEach(function (p) { if (p[1] != null) { xs.push(p[0]); ys.push(p[1]); } }); });
    if (!xs.length) return "";
    var x0 = o.xMin != null ? o.xMin : Math.min.apply(null, xs), x1 = o.xMax != null ? o.xMax : Math.max.apply(null, xs);
    var y0 = o.yMin != null ? o.yMin : Math.min.apply(null, ys), y1 = o.yMax != null ? o.yMax : Math.max.apply(null, ys);
    if (y1 === y0) { y1 += 1; y0 -= 1; }
    function X(v) { return L + (W - L - R) * (v - x0) / ((x1 - x0) || 1); }
    function Y(v) { return T + (H - T - B) * (1 - (v - y0) / (y1 - y0)); }
    var body = "";
    (o.yTicks || [y0, (y0 + y1) / 2, y1]).forEach(function (g) {
      body += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(g) + '" y2="' + Y(g) + '" class="' + (g === 0 ? "zero" : "grid") + '"/><text x="' + (L - 5) + '" y="' + (Y(g) + 4) + '" class="ax" text-anchor="end">' + esc(o.yFmt ? o.yFmt(g) : g) + "</text>";
    });
    (o.bands || []).forEach(function (b) { body += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(b) + '" y2="' + Y(b) + '" class="thr"/>'; });
    (o.xTicks || []).forEach(function (t) { body += '<text x="' + X(t[0]) + '" y="' + (H - 6) + '" class="ax" text-anchor="middle">' + esc(t[1]) + "</text>"; });
    series.forEach(function (s, k) {
      var d = "", pen = false;
      s.points.forEach(function (p) { if (p[1] == null) { pen = false; return; } d += (pen ? "L" : "M") + X(p[0]).toFixed(1) + " " + Y(p[1]).toFixed(1); pen = true; });
      body += '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="' + (s.width || 1.6) + '" stroke-linejoin="round"' + (s.dash ? ' stroke-dasharray="4 3"' : "") + "><title>" + esc(s.name) + "</title></path>";
      if (s.allDots) s.points.forEach(function (p) { if (p[1] != null) body += '<circle cx="' + X(p[0]).toFixed(1) + '" cy="' + Y(p[1]).toFixed(1) + '" r="2.6" fill="' + s.color + '"><title>' + esc(s.name + ": " + p[1] + "%") + "</title></circle>"; });
      var last = s.points.filter(function (p) { return p[1] != null; }).pop();
      if (s.dot !== false && last) body += '<circle cx="' + X(last[0]).toFixed(1) + '" cy="' + Y(last[1]).toFixed(1) + '" r="' + (s.width > 2 ? 3.5 : 2.2) + '" fill="' + s.color + '"/>';
      if (o.legendRight && last) body += '<text x="' + (W - R + 6) + '" y="' + (Y(last[1]) + 4).toFixed(1) + '" class="lg" fill="' + s.color + '">' + esc(s.name) + "</text>";
    });
    return svg(W, H, body, o.label);
  }
  var api = { stacked: stacked, columns: columns, lines: lines };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.WXCharts = api;
})(typeof window !== "undefined" ? window : this);
