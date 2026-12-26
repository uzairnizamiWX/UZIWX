// Run: node scripts/test_climate.js   (CI runs this on every push)
const C = require("../js/climate.js");
const assert = require("assert");
assert.strictEqual(C.doy("2021-01-01"), 1);
assert.strictEqual(C.doy("2020-12-31"), 366);
assert.strictEqual(C.doyDist(2, 364), 4);
assert.strictEqual(C.pctRank([1, 2, 3, 4], 5), 100);
assert.strictEqual(C.pctRank([1, 2, 3, 4], 0), 0);
assert.strictEqual(C.pctRank([1, 2, 3, 4], 2.5), 50);
const t = ["2019-01-01", "2019-06-01", "2020-01-01", "2020-01-05"];
assert.deepStrictEqual(C.annualMax(t, [1, 5, 2, null]), { 2019: 5, 2020: 2 });
assert.deepStrictEqual(C.windowValues(t, [1, 5, 2, 9], "2021-01-03", 7), [1, 2, 9]);
const am = Array.from({ length: 30 }, (_, i) => 80 + (i % 7) * 3);
const g = C.gumbel(am);
assert(g.level(100) > g.level(10) && g.level(10) > g.level(2));
assert(Math.abs(C.U.temp(100, true) - 212) < 1e-9);
assert(Math.abs(C.U.precip(25.4, true) - 1) < 1e-9);
console.log("climate.js: all tests passed");
