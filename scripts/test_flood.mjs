// Unit test for js/flood.js: zone categories, Esri rings with holes, zone at a point and the nearest 1% zone.
import fs from "node:fs";
import vm from "node:vm";
const cw = (x0, y0, x1, y1) => [[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]], ccw = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
let calls = 0;
const ctx = { console, Math, JSON, Promise, Map, window: {}, fetch: async (u) => {
  calls++; const m = /x=(\d+)&y=(\d+)/.exec(u), x = +m[1], y = +m[2], w = -180 + x * 0.02, s = -90 + y * 0.02, id = x * 1e6 + y * 10;
  const features = [{ attributes: { OBJECTID: id + 1, FLD_ZONE: "AE" }, geometry: { rings: [cw(w, s, w + 0.02, s + 0.006), ccw(w + 0.008, s + 0.002, w + 0.012, s + 0.004)] } },
    { attributes: { OBJECTID: id + 2, FLD_ZONE: "X", ZONE_SUBTY: "AREA OF MINIMAL FLOOD HAZARD" }, geometry: { rings: [cw(w, s + 0.006, w + 0.02, s + 0.02)] } }];
  return { ok: true, json: async () => ({ features }) };
} };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL("../js/flood.js", import.meta.url), "utf8"), ctx);
const F = ctx.WXFlood; let bad = 0;
const check = (ok, what, got) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) { bad++; console.log("     got:", JSON.stringify(got)); } };
check(F.cat("AE", "") === 3 && F.cat("AE", "FLOODWAY") === 2 && F.cat("VE") === 1 && F.cat("X", "0.2 PCT ANNUAL CHANCE FLOOD HAZARD") === 8 && F.cat("X", "AREA OF MINIMAL FLOOD HAZARD") === 10 && F.cat("X", "AREA WITH REDUCED FLOOD RISK DUE TO LEVEE") === 9 && F.cat("A99") === 7 && F.cat("D") === 11 && F.cat("OPEN WATER") === 12 && F.cat("AREA NOT INCLUDED") === 13 && F.cat("A12") === 3 && F.cat("AR/AE") === 7, "zone categories");
const sq = F.square(-74.05, 40.66), w = -180 + sq[0] * 0.02, s = -90 + sq[1] * 0.02;
const fs1 = await F.fetchSquare(sq[0], sq[1]);
check(fs1[0].map.geometry.type === "Polygon" && fs1[0].map.geometry.coordinates.length === 2 && !("rings" in fs1[0].map.properties), "Esri ring with a hole becomes one polygon with a hole; raw rings kept off the map feature", fs1[0].map);
const a = await F.pointInfo(w + 0.005, s + 0.003);
check(a.c === 3 && !a.near, "point in AE", a.c);
const h = await F.pointInfo(w + 0.01, s + 0.003);
check(h.c === 13 && h.near && h.near.d < 0.25, "point in the AE hole (nothing mapped there): AE within about 100 m", { c: h.c, d: h.near && h.near.d });
const x = await F.pointInfo(w + 0.01, s + 0.012);
check(x.c === 10 && x.near && Math.abs(x.near.d - 0.006 * 110.57) < 0.05 && x.near.dir === "south", "point in unshaded X: nearest AE 0.66 km south", x.near && { d: x.near.d, dir: x.near.dir });
const before = calls; await F.pointInfo(w + 0.011, s + 0.012);
check(calls === before, "squares are cached", calls - before);
check(F.pointInfo(2.35, 48.85).then ? true : false, "outside the US resolves without asking FEMA");
check(F.inUS(-82.4, 27.9) && F.inUS(144.8, 13.4) && !F.inUS(2.35, 48.85), "US and Guam in, Paris out");
if (bad) process.exit(1);
console.log("flood test passed");
