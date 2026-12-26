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
// palette interpolation
const col = M.colourAt(M.PALETTES.pressure, 1013);
assert(col && col[4] <= 30, "1013 hPa nearly transparent");
console.log("models.js: all tests passed");
