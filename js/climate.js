// Pure climate math. No network, no DOM, so it can be unit-tested with Node
// (see scripts/test_climate.js). Keep it that way.
(function (root) {
  "use strict";

  // Day of year, 1..366, from "YYYY-MM-DD" without timezone drift.
  function doy(iso) {
    var p = iso.split("-").map(Number);
    var start = Date.UTC(p[0], 0, 1);
    return Math.round((Date.UTC(p[0], p[1] - 1, p[2]) - start) / 86400000) + 1;
  }

  // Circular distance between two days of year.
  function doyDist(a, b) {
    var d = Math.abs(a - b);
    return Math.min(d, 366 - d);
  }

  // Values from the climatology whose calendar day is within +/- halfWin of target.
  function windowValues(times, values, targetIso, halfWin) {
    var t = doy(targetIso), out = [];
    for (var i = 0; i < times.length; i++) {
      var v = values[i];
      if (v === null || v === undefined || isNaN(v)) continue;
      if (doyDist(doy(times[i]), t) <= halfWin) out.push(v);
    }
    return out;
  }

  // Percentile rank (0..100) of x within sample, mid-rank for ties.
  function pctRank(sample, x) {
    if (!sample.length || x === null || x === undefined) return null;
    var below = 0, equal = 0;
    for (var i = 0; i < sample.length; i++) {
      if (sample[i] < x) below++; else if (sample[i] === x) equal++;
    }
    return 100 * (below + 0.5 * equal) / sample.length;
  }

  // Annual maximum series: {year: max}.
  function annualMax(times, values) {
    var m = {};
    for (var i = 0; i < times.length; i++) {
      var v = values[i];
      if (v === null || v === undefined || isNaN(v)) continue;
      var y = +times[i].slice(0, 4);
      if (!(y in m) || v > m[y]) m[y] = v;
    }
    return m;
  }

  // Gumbel (EV1) fit by method of moments. Returns return-level function.
  function gumbel(sample) {
    var n = sample.length;
    if (n < 10) return null;
    var mean = sample.reduce(function (a, b) { return a + b; }, 0) / n;
    var sd = Math.sqrt(sample.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / (n - 1));
    var beta = sd * Math.sqrt(6) / Math.PI;
    var mu = mean - 0.5772156649 * beta;
    return {
      mu: mu, beta: beta, n: n,
      level: function (T) { return mu - beta * Math.log(-Math.log(1 - 1 / T)); }
    };
  }

  // Unit conversions. Data is fetched metric; display converts.
  var U = {
    temp: function (c, imp) { return c === null ? null : imp ? c * 9 / 5 + 32 : c; },
    wind: function (kmh, imp) { return kmh === null ? null : imp ? kmh * 0.621371 : kmh; },
    precip: function (mm, imp) { return mm === null ? null : imp ? mm / 25.4 : mm; },
    label: function (imp) { return imp ? { t: "°F", w: "mph", p: "in" } : { t: "°C", w: "km/h", p: "mm" }; }
  };

  var api = { doy: doy, doyDist: doyDist, windowValues: windowValues, pctRank: pctRank, annualMax: annualMax, gumbel: gumbel, U: U };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.WXClimate = api;
})(this);
