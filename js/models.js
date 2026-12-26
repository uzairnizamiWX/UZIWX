// Gridded model layers (v0.3): our own GFS and ECMWF fields, produced by scripts/models.
// Each frame is a PNG whose pixels store values (red = high byte, green = low byte), on a
// North America grid with rows spaced in Web Mercator. The browser decodes the values, colours
// them, draws contours with labels and H/L centres, and reads the value under the cursor.
// Pure helpers (decode, palette, contours, extrema) are exported for unit tests.
(function (root) {
  "use strict";

  // ---------- palettes: [value, r, g, b, a] stops ----------
  var PALETTES = {
    pressure: [[960, 88, 28, 140, 200], [980, 54, 84, 196, 190], [996, 92, 156, 220, 150], [1008, 170, 210, 235, 70],
      [1013, 230, 236, 240, 20], [1018, 250, 214, 160, 70], [1026, 245, 160, 80, 150], [1036, 220, 90, 50, 190], [1050, 150, 30, 30, 210]]
  };
  function colourAt(stops, v) {
    if (!(v === v)) return null;
    if (v <= stops[0][0]) return stops[0];
    for (var i = 1; i < stops.length; i++) {
      if (v <= stops[i][0]) {
        var a = stops[i - 1], b = stops[i], f = (v - a[0]) / (b[0] - a[0]);
        return [v, a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2]), a[3] + f * (b[3] - a[3]), a[4] + f * (b[4] - a[4])];
      }
    }
    return stops[stops.length - 1];
  }

  // ---------- decode ----------
  function decodeRGBA(rgba, w, h, offset, scale, nodata) {
    var out = new Float32Array(w * h);
    for (var i = 0, p = 0; i < out.length; i++, p += 4) {
      var code = (rgba[p] << 8) | rgba[p + 1];
      out[i] = code === nodata ? NaN : offset + code * scale;
    }
    return out;
  }

  // ---------- geometry: grid pixel <-> lon/lat ----------
  function mercY(lat) { return Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)); }
  function grid(dom, w, h) {
    var y0 = mercY(dom.lat_max), y1 = mercY(dom.lat_min);
    return {
      toLonLat: function (x, y) {
        var lon = dom.lon_min + x * (dom.lon_max - dom.lon_min) / (w - 1);
        var my = y0 + (y1 - y0) * y / (h - 1);
        return [lon, (2 * Math.atan(Math.exp(my)) - Math.PI / 2) * 180 / Math.PI];
      },
      toPixel: function (lon, lat) {
        return [(lon - dom.lon_min) / (dom.lon_max - dom.lon_min) * (w - 1), (mercY(lat) - y0) / (y1 - y0) * (h - 1)];
      },
      corners: [[dom.lon_min, dom.lat_max], [dom.lon_max, dom.lat_max], [dom.lon_max, dom.lat_min], [dom.lon_min, dom.lat_min]]
    };
  }

  // ---------- contours: marching squares, segments joined into lines ----------
  function contours(vals, w, h, levels) {
    var out = [];
    levels.forEach(function (lv) {
      var segs = [];
      for (var y = 0; y < h - 1; y++) {
        for (var x = 0; x < w - 1; x++) {
          var a = vals[y * w + x], b = vals[y * w + x + 1], c = vals[(y + 1) * w + x + 1], d = vals[(y + 1) * w + x];
          if (!(a === a && b === b && c === c && d === d)) continue;
          var idx = (a > lv ? 8 : 0) | (b > lv ? 4 : 0) | (c > lv ? 2 : 0) | (d > lv ? 1 : 0);
          if (idx === 0 || idx === 15) continue;
          var T = [x + (lv - a) / (b - a), y], R = [x + 1, y + (lv - b) / (c - b)],
            B = [x + (lv - d) / (c - d), y + 1], L = [x, y + (lv - a) / (d - a)];
          switch (idx) {
            case 1: case 14: segs.push([L, B]); break;
            case 2: case 13: segs.push([B, R]); break;
            case 3: case 12: segs.push([L, R]); break;
            case 4: case 11: segs.push([T, R]); break;
            case 6: case 9: segs.push([T, B]); break;
            case 7: case 8: segs.push([L, T]); break;
            case 5: segs.push([L, T]); segs.push([B, R]); break;
            case 10: segs.push([T, R]); segs.push([L, B]); break;
          }
        }
      }
      joinSegments(segs).forEach(function (line) { if (line.length >= 4) out.push({ level: lv, points: line }); });
    });
    return out;
  }
  function key(p) { return Math.round(p[0] * 1000) + "," + Math.round(p[1] * 1000); }
  function joinSegments(segs) {
    var ends = {}, used = new Uint8Array(segs.length), lines = [];
    segs.forEach(function (s, i) { [0, 1].forEach(function (e) { var k = key(s[e]); (ends[k] || (ends[k] = [])).push(i); }); });
    function next(pt) {
      var list = ends[key(pt)] || [];
      for (var i = 0; i < list.length; i++) if (!used[list[i]]) return list[i];
      return -1;
    }
    for (var i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      var line = [segs[i][0], segs[i][1]];
      for (var dir = 0; dir < 2; dir++) {
        for (;;) {
          var tip = line[line.length - 1], j = next(tip);
          if (j < 0) break;
          used[j] = 1;
          line.push(key(segs[j][0]) === key(tip) ? segs[j][1] : segs[j][0]);
        }
        line.reverse();
      }
      lines.push(line);
    }
    return lines;
  }

  // ---------- H/L centres: local extrema over a window, with a minimum depth ----------
  function extrema(vals, w, h, radius, minDepth) {
    var out = [];
    for (var y = radius; y < h - radius; y += 2) {
      for (var x = radius; x < w - radius; x += 2) {
        var v = vals[y * w + x]; if (!(v === v)) continue;
        var isMin = true, isMax = true, lo = v, hi = v;
        for (var dy = -radius; dy <= radius && (isMin || isMax); dy += 2) {
          for (var dx = -radius; dx <= radius; dx += 2) {
            var u = vals[(y + dy) * w + x + dx]; if (!(u === u)) continue;
            if (u < v) isMin = false; if (u > v) isMax = false;
            if (u < lo) lo = u; if (u > hi) hi = u;
          }
        }
        if (isMin && hi - v >= minDepth) out.push({ type: "L", x: x, y: y, v: v });
        if (isMax && v - lo >= minDepth) out.push({ type: "H", x: x, y: y, v: v });
      }
    }
    return out;
  }

  var api = { PALETTES: PALETTES, colourAt: colourAt, decodeRGBA: decodeRGBA, grid: grid, contours: contours, extrema: extrema };

  // ---------- browser layer controller ----------
  if (typeof window !== "undefined") {
    var BASE = window.WX_MODEL_BASE || "data/models/";
    var manifests = {}, frames = new Map(), MAXCACHE = 120;

    api.manifest = function (model) {
      if (!manifests[model]) {
        manifests[model] = fetch(BASE + model + "/latest.json", { cache: "no-cache" })
          .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          .then(function (l) { return fetch(BASE + model + "/" + l.manifest).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }); })
          .catch(function (e) { delete manifests[model]; throw e; });
      }
      return manifests[model];
    };
    api.reload = function (model) { delete manifests[model]; };

    // Nearest forecast hour to time t, or null if outside the run or more than 90 min away.
    api.hourFor = function (m, field, t) {
      var f = m.fields[field]; if (!f) return null;
      var run = Date.parse(m.run_time), best = null, bd = Infinity;
      f.hours.forEach(function (h) { var d = Math.abs(run + h * 3600000 - t); if (d < bd) { bd = d; best = h; } });
      return bd <= 90 * 60000 ? best : null;
    };

    api.frame = function (m, field, fh) {
      var k = m.model + "/" + m.run + "/" + field + "/" + fh;
      if (frames.has(k)) { var hit = frames.get(k); frames.delete(k); frames.set(k, hit); return hit; }
      var f = m.fields[field];
      var p = fetch(BASE + m.model + "/" + m.run + "/" + field + "/f" + String(fh).padStart(3, "0") + ".png")
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.blob(); })
        .then(function (b) { return createImageBitmap(b); })
        .then(function (bmp) {
          var c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
          var ctx = c.getContext("2d", { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
          var px = ctx.getImageData(0, 0, c.width, c.height).data;
          return { w: c.width, h: c.height, vals: decodeRGBA(px, c.width, c.height, f.offset, f.scale, f.nodata) };
        });
      p.catch(function () { frames.delete(k); });
      frames.set(k, p);
      while (frames.size > MAXCACHE) frames.delete(frames.keys().next().value);
      return p;
    };

    api.render = function (fr, paletteName) {
      var stops = PALETTES[paletteName] || PALETTES.pressure;
      var c = document.createElement("canvas"); c.width = fr.w; c.height = fr.h;
      var ctx = c.getContext("2d"), img = ctx.createImageData(fr.w, fr.h), d = img.data;
      for (var i = 0, p = 0; i < fr.vals.length; i++, p += 4) {
        var col = colourAt(stops, fr.vals[i]);
        if (col) { d[p] = col[1]; d[p + 1] = col[2]; d[p + 2] = col[3]; d[p + 3] = col[4]; }
      }
      ctx.putImageData(img, 0, 0);
      return c.toDataURL("image/png");
    };

    api.vectors = function (fr, m, field) {
      var f = m.fields[field], g = grid(m.domain, fr.w, fr.h), feats = [], pts = [];
      if (f.contour) {
        var lo = Math.floor(f.min / f.contour.interval) * f.contour.interval, levels = [];
        for (var lv = lo; lv <= f.max; lv += f.contour.interval) levels.push(lv);
        contours(fr.vals, fr.w, fr.h, levels).forEach(function (c) {
          feats.push({ type: "Feature", properties: { level: c.level, label: String(c.level), major: c.level % (f.contour.interval * 2) === 0 },
            geometry: { type: "LineString", coordinates: c.points.map(function (p) { return g.toLonLat(p[0], p[1]); }) } });
        });
      }
      if (field === "mslp") {
        extrema(fr.vals, fr.w, fr.h, 24, 4).forEach(function (e) {
          pts.push({ type: "Feature", properties: { kind: e.type, label: e.type + "\n" + Math.round(e.v) },
            geometry: { type: "Point", coordinates: g.toLonLat(e.x, e.y) } });
        });
      }
      return { lines: { type: "FeatureCollection", features: feats }, points: { type: "FeatureCollection", features: pts } };
    };

    api.valueAt = function (fr, m, lon, lat) {
      var p = grid(m.domain, fr.w, fr.h).toPixel(lon, lat), x = Math.round(p[0]), y = Math.round(p[1]);
      if (x < 0 || y < 0 || x >= fr.w || y >= fr.h) return null;
      var v = fr.vals[y * fr.w + x];
      return v === v ? v : null;
    };
    api.grid = grid;
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.WXModels = api;
})(this);
