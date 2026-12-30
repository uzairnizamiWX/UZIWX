// Run: node scripts/test_models.js   (CI runs this on every push)
const M = require("../js/models.js");
const assert = require("assert");
// decode: code 0x1234 with offset 850, scale 0.01
const px = new Uint8ClampedArray([0x12, 0x34, 0, 255, 0xff, 0xff, 0, 255]);
const v = M.decodeRGBA(px, 2, 1, 850, 0.01, 65535);
assert(Math.abs(v[0] - (850 + 0x1234 * 0.01)) < 1e-4); assert(Number.isNaN(v[1]));
// grid round trip
const g = M.grid({ lat_min: 10, lat_max: 75, lon_min: -170, lon_max: -50 }, 481, 425);
const [x, y] = g.toPixel(-100, 45), [lo, la] = g.toLonLat(x, y);
assert(Math.abs(lo + 100) < 1e-9 && Math.abs(la - 45) < 1e-9);
// contours of a cone: one closed ring at level 5
const w = 21, h = 21, vals = new Float32Array(w * h);
for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) vals[j * w + i] = 10 - Math.hypot(i - 10, j - 10);
const c = M.contours(vals, w, h, [5]);
assert.strictEqual(c.length, 1, "one joined contour line");
assert(c[0].points.length > 20, "ring has many points");
const first = c[0].points[0], last = c[0].points[c[0].points.length - 1];
assert(Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6, "ring is closed");
// extrema: the cone peak is an H
const e = M.extrema(vals, w, h, 4, 2);
assert(e.some(p => p.type === "H" && p.x === 10 && p.y === 10));
// stepped palettes: bins, clear below the first edge unless clampLow
const P = M.PALETTES;
assert.strictEqual(M.colourAt(P.qpf, 0.005), null, "trace precip is clear");
assert.deepStrictEqual(M.colourAt(P.qpf, 1.2), P.qpf.stops[5], "1.2 in falls in the 1 to 1.5 bin");
assert.deepStrictEqual(M.colourAt(P.qpf, 99), P.qpf.stops[P.qpf.stops.length - 1], "top bin above the scale");
assert(M.colourAt(P.pressure, 900), "pressure clamps low");
assert(M.colourAt(P.pressure, 1012)[4] <= 40, "near-normal pressure nearly clear");
for (const [name, pal] of Object.entries(P)) {
  assert(pal.step && pal.stops.length >= 7, name + " has bins");
  for (let i = 1; i < pal.stops.length; i++) assert(pal.stops[i][0] > pal.stops[i - 1][0], name + " edges increase");
}
// pctRank: between percentiles, below the median, above the top
const pr = M.pctRank([5, 12, 40, 0, NaN], [[10, 10, 10, 10, 10], [20, 20, 20, 20, 20], [30, 30, 30, 30, 30]], [50, 90, 99]);
assert.strictEqual(pr[0], 49); assert(Math.abs(pr[1] - 58) < 1e-6, "12 is 20% of the way from p50 to p90"); assert.strictEqual(pr[2], 99.5); assert.strictEqual(pr[3], 49); assert(isNaN(pr[4]));
// hourFor: 90 min either side for 3-hourly steps, 3 h where ECMWF goes 6-hourly
const ec = { run_time: "2026-01-01T00:00:00Z", fields: { x: { hours: [0, 3, 141, 144, 150, 156] } } }, T0 = Date.parse(ec.run_time), H = 3600000;
assert.strictEqual(M.hourFor(ec, "x", T0 + 1.4 * H), 0);
assert.strictEqual(M.hourFor(ec, "x", T0 + 2.9 * H), 3);
assert.strictEqual(M.hourFor(ec, "x", T0 + 153 * H), 150, "6-hourly gap: 153 h uses 150 h");
assert.strictEqual(M.hourFor(ec, "x", T0 + 160 * H), null, "beyond the last step");
assert.strictEqual(M.hourFor(ec, "y", T0), null, "missing field");
// difference palettes: clear near zero, warm for higher, cool for lower, symmetric
const D = M.PALETTES.diff_mslp;
assert.strictEqual(M.colourAt(D, 0.5)[4], 0, "tiny difference is clear");
assert(M.colourAt(D, 5)[1] > M.colourAt(D, 5)[3], "positive is warm");
assert(M.colourAt(D, -5)[3] > M.colourAt(D, -5)[1], "negative is cool");
assert(M.colourAt(M.PALETTES.diff_apcp, 1.5)[2] > M.colourAt(M.PALETTES.diff_apcp, 1.5)[1], "more precipitation is green");
// return-period classes: 1, 2, 5 ... 100-yr depths; rain below the 1-yr depth or a trace stays clear
const aris = [1, 2, 5, 10, 25, 50, 100], pf = aris.map(a => new Float32Array([1 + a / 10, 1 + a / 10, NaN]));
const rp = M.classifyRP(new Float32Array([0.5, 3.6, 9]), pf, aris, 0.1);
assert(Number.isNaN(rp[0]) && rp[1] === 25 && Number.isNaN(rp[2]), "classes: below 1-yr clear, 3.6 in = 25-yr, no climatology clear");
console.log("models.js: all tests passed");
