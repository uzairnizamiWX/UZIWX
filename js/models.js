// Gridded model layers (v0.3): our own GFS and ECMWF fields, produced by scripts/models.
// Each frame is a PNG whose pixels store values (red = high byte, green = low byte), on a
// North America grid with rows spaced in Web Mercator. The browser decodes the values, colours
// them, draws contours with labels and H/L centres, and reads the value under the cursor.
// Pure helpers (decode, palette, contours, extrema) are exported for unit tests.
(function (root) {
  "use strict";

  // ---------- palettes ----------
  // Stepped scales in the style of the common model-viewer sites (one solid colour per bin), our own colours.
  // Each bin: [lower edge, r, g, b, a]. Values below the first edge are clear unless clampLow is set.
  function P(o) { return o; }
  var PALETTES = {
    pressure: P({ step: true, clampLow: true, units: "hPa", stops: [
      [-1e9, 96, 34, 150, 175], [960, 112, 52, 176, 170], [968, 86, 78, 200, 165], [976, 62, 112, 214, 160], [984, 70, 150, 226, 150],
      [992, 112, 184, 236, 135], [1000, 160, 210, 240, 110], [1006, 205, 228, 242, 75], [1010, 235, 238, 240, 35], [1014, 248, 232, 196, 70],
      [1018, 250, 210, 150, 105], [1022, 246, 180, 104, 130], [1026, 240, 148, 72, 150], [1030, 226, 112, 56, 165], [1036, 204, 76, 50, 175], [1044, 164, 42, 52, 185]] }),
    height500: P({ step: true, clampLow: true, units: "dam", stops: [
      [-1e9, 80, 16, 110, 190], [474, 104, 34, 150, 190], [480, 120, 64, 196, 190], [486, 92, 98, 222, 190], [492, 62, 130, 232, 190],
      [498, 50, 164, 230, 190], [504, 58, 194, 212, 190], [510, 70, 200, 160, 190], [516, 102, 206, 110, 190], [522, 152, 216, 80, 190],
      [528, 200, 226, 72, 190], [534, 240, 226, 72, 190], [540, 250, 200, 62, 190], [546, 250, 170, 52, 190], [552, 246, 136, 46, 190],
      [558, 236, 100, 42, 190], [564, 220, 70, 42, 190], [570, 200, 46, 46, 190], [576, 174, 30, 62, 190], [582, 150, 30, 92, 190],
      [588, 190, 62, 152, 190], [594, 226, 132, 202, 190]] }),
    gust: P({ step: true, units: "mph", stops: [
      [20, 186, 218, 238, 150], [25, 140, 194, 234, 175], [30, 82, 160, 226, 195], [35, 42, 120, 200, 205], [40, 60, 180, 92, 210],
      [45, 150, 210, 62, 215], [50, 250, 230, 62, 220], [55, 250, 182, 42, 220], [60, 240, 122, 32, 225], [70, 220, 42, 32, 225],
      [80, 160, 20, 42, 230], [90, 202, 52, 172, 230], [100, 150, 42, 202, 230], [120, 240, 202, 255, 235]] }),
    qpf: P({ step: true, units: "in", stops: [
      [0.01, 172, 230, 172, 170], [0.1, 104, 200, 104, 195], [0.25, 42, 160, 62, 210], [0.5, 22, 112, 52, 215], [0.75, 252, 238, 82, 215],
      [1, 250, 200, 42, 220], [1.5, 246, 140, 32, 220], [2, 230, 62, 32, 225], [2.5, 180, 22, 32, 225], [3, 212, 62, 172, 225],
      [4, 152, 52, 202, 225], [5, 102, 62, 182, 230], [6, 202, 182, 242, 230], [8, 242, 232, 255, 235]] }),
    pwat: P({ step: true, clampLow: true, units: "in", stops: [
      [-1e9, 130, 92, 52, 130], [0.25, 168, 126, 76, 145], [0.5, 206, 174, 114, 155], [0.75, 236, 226, 172, 150], [1, 162, 216, 142, 170],
      [1.25, 72, 182, 92, 185], [1.5, 32, 142, 172, 195], [1.75, 42, 92, 202, 205], [2, 92, 52, 192, 210], [2.25, 172, 42, 172, 215],
      [2.5, 232, 62, 132, 220], [2.75, 252, 172, 202, 225]] }),
    // IMERG normals: monthly totals and annual totals, inches (dry browns to wet blues and violets)
    normal_m: P({ step: true, clampLow: true, units: "in", stops: [
      [-1e9, 150, 104, 60, 170], [0.25, 186, 140, 86, 175], [0.5, 220, 188, 128, 175], [1, 238, 226, 170, 170], [1.5, 196, 226, 150, 180],
      [2, 128, 200, 120, 190], [3, 58, 164, 110, 200], [4, 34, 132, 150, 205], [5, 40, 98, 184, 210], [6, 62, 66, 196, 215],
      [8, 110, 52, 196, 220], [10, 164, 52, 186, 225], [12, 214, 92, 196, 230], [15, 240, 176, 232, 235]] }),
    normal_y: P({ step: true, clampLow: true, units: "in", stops: [
      [-1e9, 150, 104, 60, 170], [5, 186, 140, 86, 175], [10, 220, 188, 128, 175], [15, 238, 226, 170, 170], [20, 196, 226, 150, 180],
      [30, 128, 200, 120, 190], [40, 58, 164, 110, 200], [50, 34, 132, 150, 205], [60, 40, 98, 184, 210], [80, 62, 66, 196, 215],
      [100, 110, 52, 196, 220], [125, 164, 52, 186, 225], [150, 214, 92, 196, 230], [200, 240, 176, 232, 235]] }),
    // Temperature: stepped, with a hard colour break at freezing (blues below, greens above)
    temp: P({ step: true, clampLow: true, units: "°F", stops: [[-1e9, 250, 215, 250, 205], [-30, 215, 160, 240, 205], [-20, 170, 110, 220, 205], [-10, 125, 75, 200, 205], [0, 80, 70, 205, 205], [10, 45, 100, 225, 205], [20, 50, 145, 240, 205], [25, 90, 185, 250, 205], [30, 150, 215, 255, 205], [32, 30, 125, 95, 205], [35, 45, 150, 85, 205], [40, 85, 175, 75, 205], [45, 135, 195, 80, 205], [50, 185, 210, 90, 205], [55, 225, 220, 95, 205], [60, 250, 215, 95, 205], [65, 250, 190, 75, 205], [70, 248, 160, 60, 205], [75, 242, 130, 50, 205], [80, 232, 100, 45, 205], [85, 218, 70, 45, 205], [90, 195, 40, 50, 205], [95, 165, 20, 60, 205], [100, 150, 30, 100, 205], [105, 190, 80, 160, 205], [110, 230, 150, 215, 205], [115, 255, 220, 250, 205]] }),
    temp850: P({ step: true, clampLow: true, units: "°C", stops: [[-1e9, 215, 160, 240, 205], [-30, 170, 110, 220, 205], [-25, 125, 75, 200, 205], [-20, 80, 70, 205, 205], [-15, 45, 100, 225, 205], [-10, 50, 145, 240, 205], [-5, 90, 185, 250, 205], [-2, 150, 215, 255, 205], [0, 30, 125, 95, 205], [3, 60, 160, 80, 205], [6, 120, 190, 80, 205], [9, 185, 210, 90, 205], [12, 240, 215, 95, 205], [15, 248, 175, 65, 205], [18, 240, 130, 50, 205], [21, 220, 80, 45, 205], [24, 190, 35, 50, 205], [27, 150, 30, 100, 205], [30, 210, 120, 190, 205]] }),
    cape: P({ step: true, units: "J/kg", stops: [
      [100, 182, 222, 182, 140], [250, 122, 202, 112, 170], [500, 62, 172, 72, 190], [750, 252, 242, 102, 200], [1000, 250, 212, 62, 210],
      [1500, 246, 162, 42, 215], [2000, 236, 102, 32, 220], [2500, 216, 42, 32, 225], [3000, 172, 22, 42, 225], [3500, 202, 42, 152, 225],
      [4000, 162, 42, 202, 230], [5000, 122, 62, 222, 230], [6000, 232, 202, 255, 235]] })
  };
  // Difference palettes for compare and trend: symmetric bins, clear near zero.
  // Precipitation and moisture use brown (less) to green (more); the rest blue (lower) to red (higher).
  var DIFF = { mslp: [1, 2, 4, 6, 10, 16], z500: [1, 2, 4, 6, 10, 16], gust: [5, 10, 15, 20, 30, 40],
    apcp: [0.1, 0.25, 0.5, 1, 2, 3], pwat: [0.1, 0.2, 0.3, 0.5, 0.75, 1], mucape: [250, 500, 1000, 1500, 2000, 3000] };
  var COOL = [[198, 219, 239], [158, 202, 225], [107, 174, 214], [66, 146, 198], [33, 113, 181], [8, 69, 148]];
  var WARM = [[253, 212, 158], [253, 187, 132], [252, 141, 89], [239, 101, 72], [215, 48, 31], [153, 0, 0]];
  var DRY = [[223, 194, 125], [207, 165, 90], [191, 129, 45], [160, 100, 30], [140, 81, 10], [100, 56, 8]];
  var WET = [[199, 234, 229], [128, 205, 193], [53, 151, 143], [1, 133, 113], [1, 102, 94], [0, 60, 48]];
  Object.keys(DIFF).forEach(function (f) {
    var t = DIFF[f], neg = /apcp|pwat/.test(f) ? DRY : COOL, pos = /apcp|pwat/.test(f) ? WET : WARM, st = [];
    st.push([-1e9].concat(neg[5], [215]));
    for (var i = 5; i >= 1; i--) st.push([-t[i]].concat(neg[i - 1], [200]));
    st.push([-t[0], 0, 0, 0, 0]);
    for (var j = 0; j < 6; j++) st.push([t[j]].concat(pos[j], [j === 5 ? 215 : 200]));
    PALETTES["diff_" + f] = { step: true, clampLow: true, diverging: true, stops: st };
  });

  // Snowfall (in) and freezing rain (in of liquid)
  PALETTES.snow = { step: true, units: "in", stops: [[0.1, 200, 225, 245, 150], [1, 150, 200, 240, 185], [2, 100, 165, 230, 200], [4, 60, 120, 215, 210],
    [6, 90, 80, 200, 215], [8, 140, 70, 195, 220], [12, 190, 80, 190, 225], [18, 230, 120, 200, 230], [24, 250, 190, 230, 235], [36, 255, 240, 255, 240]] };
  PALETTES.ice = { step: true, units: "in", stops: [[0.01, 255, 200, 230, 160], [0.05, 252, 170, 215, 180], [0.1, 250, 140, 200, 195], [0.25, 230, 70, 160, 215], [0.5, 190, 30, 120, 225],
    [0.75, 140, 20, 110, 230], [1, 90, 20, 90, 235], [1.5, 255, 255, 255, 240]] };
  // Hail size (MESH, in): quarter (severe from 1 in), golf ball, baseball
  PALETTES.mesh = { step: true, units: "in", stops: [[0.25, 120, 220, 140, 150], [0.75, 250, 230, 62, 195], [1, 250, 170, 42, 215], [1.5, 240, 100, 32, 225],
    [2, 220, 32, 32, 230], [2.75, 190, 30, 150, 235], [4, 255, 255, 255, 240]] };
  // Rank against climate (percentile of the day): only the unusual end is coloured
  PALETTES.pct = { step: true, units: "%", stops: [[75, 150, 205, 240, 110], [85, 170, 220, 200, 150], [90, 250, 220, 80, 190], [93, 250, 185, 60, 205], [95, 250, 150, 40, 215], [98, 240, 90, 40, 225], [99, 230, 40, 40, 230], [99.5, 200, 40, 190, 235]] };
  // Where each value falls among a set of percentile grids (pcts ascending, e.g. 50, 75, 90, 95, 99):
  // linear between them, 49 below the first, 99.5 above the last, NaN without a climate value or (rain) a dry value.
  function pctRank(vals, grids, P) {
    var n = vals.length, out = new Float32Array(n).fill(NaN), k;
    for (var i = 0; i < n; i++) {
      var v = vals[i]; if (!(v === v)) continue;
      var lo = grids[0][i]; if (!(lo === lo)) continue;
      if (v < lo || v <= 0) { out[i] = 49; continue; }
      for (k = 1; k < P.length; k++) { var hi = grids[k][i]; if (!(hi === hi)) break; if (v < hi) { out[i] = P[k - 1] + (P[k] - P[k - 1]) * (hi > lo ? (v - lo) / (hi - lo) : 0); break; } lo = hi; }
      if (k === P.length) out[i] = 99.5;
    }
    return out;
  }

  // Return-period classes for 24 h rain: value = largest ARI (years) whose depth the rain reaches.
  PALETTES.rp = { step: true, units: "yr", stops: [[1, 155, 231, 255, 190], [2, 76, 201, 240, 205], [5, 255, 214, 10, 215],
    [10, 255, 159, 28, 220], [25, 247, 37, 133, 225], [50, 181, 23, 158, 230], [100, 255, 255, 255, 235]] };
  function classifyRP(rain, pf, aris, minRain) {
    var out = new Float32Array(rain.length);
    for (var i = 0; i < rain.length; i++) {
      var r = rain[i], c = NaN;
      if (r === r && r >= minRain) {
        for (var k = 0; k < aris.length; k++) { var d = pf[k][i]; if (d === d && r >= d) c = aris[k]; }
      }
      out[i] = c;
    }
    return out;
  }

  // Colour for value v: stepped palettes pick the bin; plain arrays of stops interpolate.
  function colourAt(pal, v) {
    if (!(v === v)) return null;
    if (pal && pal.step) {
      var st = pal.stops;
      if (v < st[0][0]) return pal.clampLow ? st[0] : null;
      var lo = 0, hi = st.length - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (st[mid][0] <= v) lo = mid; else hi = mid - 1; }
      return st[lo];
    }
    var stops = pal;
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

  // Nearest forecast hour to time t, or null if outside the run. Accepted within half the step
  // around that hour (90 min for 3-hourly, 3 h where ECMWF goes 6-hourly).
  function hourFor (m, field, t) {
    var f = m.fields[field]; if (!f || !f.hours.length) return null;
    var run = Date.parse(m.run_time), hs = f.hours, best = -1, bd = Infinity;
    for (var i = 0; i < hs.length; i++) { var d = Math.abs(run + hs[i] * 3600000 - t); if (d < bd) { bd = d; best = i; } }
    var gap = Math.max(best > 0 ? hs[best] - hs[best - 1] : 3, best < hs.length - 1 ? hs[best + 1] - hs[best] : 3, 3);
    return bd <= gap * 1800000 ? hs[best] : null;
  };

  var api = { PALETTES: PALETTES, colourAt: colourAt, decodeRGBA: decodeRGBA, grid: grid, contours: contours, extrema: extrema, hourFor: hourFor, classifyRP: classifyRP, pctRank: pctRank };

  // ---------- browser layer controller ----------
  if (typeof window !== "undefined") {
    var BASE = window.WX_MODEL_BASE || "data/models/";
    var manifests = {}, frames = new Map(), MAXCACHE = 120;

    api.manifest = function (model) {
      if (!manifests[model]) {
        manifests[model] = fetch(BASE + model + "/latest.json", { cache: "no-cache" })
          .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          // ?v= makes each publish a new address, so a re-run of the same cycle is never hidden by a cached copy
          .then(function (l) { return fetch(BASE + model + "/" + l.manifest + "?v=" + encodeURIComponent(l.generated || l.run)).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }); })
          .catch(function (e) { delete manifests[model]; throw e; });
      }
      return manifests[model];
    };
    api.reload = function (model) { delete manifests[model]; delete runLists[model]; };
    // Kept runs (oldest first) and the manifest of any one of them, for the trend view.
    var runLists = {}, runManifests = {};
    api.runs = function (model) {
      if (!runLists[model]) {
        runLists[model] = fetch(BASE + model + "/runs.json", { cache: "no-cache" })
          .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          .then(function (j) { return (j.runs || []).map(function (x) { return x.run; }); })
          .catch(function (e) { delete runLists[model]; throw e; });
      }
      return runLists[model];
    };
    api.manifestFor = function (model, run) {
      var k = model + "/" + run;
      if (!runManifests[k]) {
        runManifests[k] = fetch(BASE + model + "/" + run + "/manifest.json?v=" + run)
          .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          .catch(function (e) { delete runManifests[k]; throw e; });
      }
      return runManifests[k];
    };

    // Any value-encoded PNG (model frame or climatology grid) -> {w, h, vals}
    function loadValues(url, offset, scale, nodata) {
      return fetch(url)
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.blob(); })
        .then(function (b) { return createImageBitmap(b); })
        .then(function (bmp) {
          var c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
          var ctx = c.getContext("2d", { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
          return { w: c.width, h: c.height, vals: decodeRGBA(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, offset, scale, nodata) };
        });
    }
    // Climatology grids (e.g. "atlas14"): manifest plus every grid, loaded once.
    var climos = {};
    api.loadValues = loadValues;   // used by the lab for the GEFS chance grids
    api.climo = function (name) {
      if (!climos[name]) {
        climos[name] = fetch(BASE + "climo/" + name + "/manifest.json")
          .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          .then(function (m) {
            var keys = Object.keys(m.grids);
            return Promise.all(keys.map(function (k) { return loadValues(BASE + "climo/" + name + "/" + m.grids[k] + "?v=" + (m.version || 1), m.offset, m.scale, m.nodata); }))
              .then(function (gs) { var out = {}; keys.forEach(function (k, i) { out[k] = gs[i]; }); return { m: m, grids: out }; });
          })
          .catch(function (e) { delete climos[name]; throw e; });
      }
      return climos[name];
    };
    // One grid of a climatology at a time (e.g. "imerg", "jul"); manifest cached, last 4 grids kept.
    var cman = {}, cgrid = new Map();
    api.climoManifest = function (name) {
      if (!cman[name]) cman[name] = fetch(BASE + "climo/" + name + "/manifest.json")
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .catch(function (e) { delete cman[name]; throw e; });
      return cman[name];
    };
    api.climoGrid = function (name, key) {
      return api.climoManifest(name).then(function (m) {
        if (!m.grids[key]) throw new Error("no grid " + key);
        var k = name + "/" + key;
        if (!cgrid.has(k)) {
          var p = loadValues(BASE + "climo/" + name + "/" + m.grids[key] + "?v=" + (m.version || 1), m.offset, m.scale, m.nodata);
          p.catch(function () { cgrid.delete(k); });
          cgrid.set(k, p);
          while (cgrid.size > 12) cgrid.delete(cgrid.keys().next().value);
        }
        return cgrid.get(k).then(function (g) { return { m: m, g: g }; });
      });
    };
    api.frame = function (m, field, fh) {
      var k = m.model + "/" + m.run + "/" + (m.generated || "") + "/" + field + "/" + fh;
      if (frames.has(k)) { var hit = frames.get(k); frames.delete(k); frames.set(k, hit); return hit; }
      var f = m.fields[field];
      var p = loadValues(BASE + m.model + "/" + m.run + "/" + field + "/f" + String(fh).padStart(3, "0") + ".png?v=" + encodeURIComponent(m.generated || m.run), f.offset, f.scale, f.nodata);
      p.catch(function () { frames.delete(k); });
      frames.set(k, p);
      while (frames.size > MAXCACHE) frames.delete(frames.keys().next().value);
      return p;
    };

    // Colour a frame. Values are upsampled 2x with bilinear interpolation first, so band edges
    // come out smooth instead of stair-stepped grid squares when zoomed in.
    api.render = function (fr, paletteName) {
      var pal = PALETTES[paletteName] || PALETTES.pressure, K = fr.w > 800 ? 1 : 2;  // 0.1-degree grids are fine enough already
      var w = fr.w, h = fr.h, W = (w - 1) * K + 1, H = (h - 1) * K + 1, v = fr.vals;
      var c = document.createElement("canvas"); c.width = W; c.height = H;
      var ctx = c.getContext("2d"), img = ctx.createImageData(W, H), d = img.data;
      for (var Y = 0, p = 0; Y < H; Y++) {
        var y0 = (Y / K) | 0, fy = Y / K - y0, y1 = Math.min(y0 + 1, h - 1);
        for (var X = 0; X < W; X++, p += 4) {
          var x0 = (X / K) | 0, fx = X / K - x0, x1 = Math.min(x0 + 1, w - 1);
          var a = v[y0 * w + x0], b = v[y0 * w + x1], cc = v[y1 * w + x0], dd = v[y1 * w + x1], val;
          if (a === a && b === b && cc === cc && dd === dd) val = (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + dd * fx) * fy;
          else val = fx < 0.5 ? (fy < 0.5 ? a : cc) : (fy < 0.5 ? b : dd);
          var col = colourAt(pal, val);
          if (col) { d[p] = col[1]; d[p + 1] = col[2]; d[p + 2] = col[3]; d[p + 3] = col[4]; }
        }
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
