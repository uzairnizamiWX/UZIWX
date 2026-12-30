// Exposure reader test: runs lab/exposure-worker.js (a module worker) in Node on Excel, zipped shapefile,
// CSV and Parquet files, and on the generated global sample.
// Run: node scripts/test_exposure.mjs DIR   (DIR holds t.xlsx, pts.zip, t.csv, t.parquet; test_reader.sh makes them)
import fs from "node:fs";
const dir = process.argv[2];
let inbox = [];
globalThis.self = globalThis;
import { fileURLToPath } from "node:url";
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => String(u).startsWith("file:") ? new Response(fs.readFileSync(fileURLToPath(u))) : realFetch(u, o);
globalThis.postMessage = (m) => { if (m.type !== "progress") inbox.push(m); };
await import(new URL("../lab/exposure-worker.js", import.meta.url));
const ask = async (m) => { inbox = []; self.onmessage({ data: m }); for (let i = 0; i < 6000 && !inbox.length; i++) await new Promise((r) => setTimeout(r, 10)); return inbox[0]; };
const file = (f) => new File([fs.readFileSync(dir + "/" + f)], f);
let bad = 0; const check = (ok, what, got) => { if (!ok) { console.error("FAIL", what, JSON.stringify(got).slice(0, 500)); bad++; } };
const near = (a, b) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 1e-6);

let o = await ask({ type: "open", file: file("t.xlsx") });
check(o.type === "opened" && o.headers[0] === "Location ID" && o.mapping.lat === 3 && o.mapping.name === 1 && o.mapping.bldg === 9 && o.mapping.stories === 8, "xlsx headers and detection", o);
let l = await ask({ type: "load", mapping: o.mapping });
check(l.type === "loaded" && l.summary.n === 2 && l.summary.skipped === 1 && near(l.summary.tiv, 37700000) && l.summary.splitKnown && l.summary.top[0].name === "Houston Tower", "xlsx load", l.summary);
let ins = await ask({ type: "inside", geoms: [{ type: "Polygon", coordinates: [[[-97, 32.5], [-96.5, 32.5], [-96.5, 33], [-97, 33], [-97, 32.5]]] }] });
check(ins.data.n === 1 && ins.data.top[0].id === "L1" && ins.data.top[0].name === "Dallas Store" && ins.data.top[0].acc === "Acme & Sons" && ins.data.cons[0][0] === "Joisted masonry", "polygon query", ins.data);
let rad = await ask({ type: "inside", geoms: [{ type: "Point", coordinates: [-95.4, 29.8] }], km: 10 });
check(rad.data.n === 1 && rad.data.top[0].id === "L2" && rad.data.top[0].stories === 12, "radius query", rad.data);
let line = await ask({ type: "inside", geoms: [{ type: "LineString", coordinates: [[-97, 32.78], [-96.6, 32.78]] }], km: 1.5 });
check(line.data.n === 1, "line query", line.data);
let twice = await ask({ type: "inside", geoms: [{ type: "Point", coordinates: [-95.4, 29.8] }, { type: "Point", coordinates: [-95.38, 29.77] }], km: 10 });
check(twice.data.n === 1, "a location counted once across overlapping shapes", twice.data);

o = await ask({ type: "open", file: file("pts.zip") });
check(o.type === "opened" && o.headers[0] === "_lon" && o.headers.includes("LOCNUM"), "shapefile headers", o);
l = await ask({ type: "load", mapping: { lon: 0, lat: 1, id: o.headers.indexOf("LOCNUM"), tiv: o.headers.indexOf("TIV"), occ: o.headers.indexOf("OCC") } });
check(l.summary.n === 2 && l.summary.tiv === 5750000 && !l.summary.splitKnown && l.summary.occ[0][0] === "Hotel", "shapefile load", l.summary);

o = await ask({ type: "open", file: file("t.csv") });
check(o.headers[0] === "LocNumber" && o.sample[0][0] === "A;1" && o.sample[0][3] === 'Office, "tower"', "csv quoting, semicolons and BOM", o);
l = await ask({ type: "load", mapping: o.mapping });
check(l.summary.n === 2 && l.summary.skipped === 1 && l.summary.tiv === 6000000, "csv load", l.summary);
let v = await ask({ type: "view", box: [-80, 35, -70, 45], limit: 10 });
check(v.data.total === 1 && v.data.fc.features[0].properties.tiv === 3000000, "view query", v.data);
check(l.hex.big.features.length === 2 && l.hex.mid.features[0].geometry.coordinates[0].length === 7, "hexagons", l.hex.big);

o = await ask({ type: "open", file: file("t.parquet") });
check(o.type === "opened" && o.parquet && o.rows === 200000 && o.mapping.name != null && o.mapping.ctry != null && o.sample[0][0] === "P0", "parquet open", o);
l = await ask({ type: "load", mapping: o.mapping });
check(l.summary.n === 199999 && l.summary.skipped === 1 && l.summary.ctry[0][0] === "JP" && near(l.summary.bldg, 199999 * 1e6 + (199999 * 200000) / 2 - 1e6 * 0 - 7), "parquet load", { n: l.summary.n, sk: l.summary.skipped, c: l.summary.ctry, b: l.summary.bldg });
let pr = await ask({ type: "rec", i: 0 });
check(pr.data.id === "P0" && pr.data.name === "Plant 0 Osaka" && pr.data.year === 1950, "parquet text read back from the file", pr.data);
let pr2 = await ask({ type: "rec", i: 7 });
check(pr2.data.id === "P8", "row numbers after a skipped row", pr2.data);

let t0 = Date.now(); l = await ask({ type: "sample", n: 1000000 }); const secs = (Date.now() - t0) / 1000;
check(l.type === "loaded" && l.summary.n === 1000000 && l.summary.ctry.length >= 5 && l.summary.top[0].name.length > 5, "1M global sample", l.summary);
let sr = await ask({ type: "rec", i: 123456 }), sr2 = await ask({ type: "rec", i: 123456 });
check(sr.data.id === "SAMPLE-00123457" && sr.data.name === sr2.data.name && sr.data.ctry, "sample rows rebuild the same", sr.data);
let csv = await ask({ type: "sampleCsv", n: 3 });
check(csv.text.split("\n")[0].startsWith("LocNumber,LocName,") && csv.text.split("\n").length === 4, "sample CSV header", csv.text);
let tokyo = await ask({ type: "inside", geoms: [{ type: "Point", coordinates: [139.69, 35.68] }], km: 50 });
check(tokyo.data.n > 10000 && tokyo.data.ctry[0][0] === "JP", "query on 1M", { n: tokyo.data.n, c: tokyo.data.ctry });

// data quality on a file with known problems
const qrows = ["LocNumber,Latitude,Longitude,CountryCode,YearBuilt,BuildingTIV",
  "SEA,40.0,-73.2,US,1990,1000000", "WRONGCTRY,50.937,6.959,FR,1990,1000000", "SWAP,-73.9855,40.7580,US,1990,1000000", "OK,40.75801,-73.98551,US,1990,1000000",
  "COARSE,41.88,-87.63,US,1990,1000000", "ZERO,34.05221,-118.24369,US,1990,0", "Y2090,29.76043,-95.36980,US,2090,1000000", "HUGE,25.76168,-80.19179,US,1990,25000000000"];
for (let k = 0; k < 12; k++) qrows.push("STACK" + k + ",39.95233,-75.16379,US,1990,500000");
const qf = new File([qrows.join("\n")], "q.csv");
o = await ask({ type: "open", file: qf }); l = await ask({ type: "load", mapping: o.mapping });
const Q = l.summary.quality, fl = Object.fromEntries((Q.flags || []).map((f) => [f.bit, f.n]));
check(fl[1] === 1 && fl[2] === 2 && fl[4] === 1 && fl[8] === 12 && fl[16] === 2 && fl[32] === 1 && fl[64] === 1 && fl[128] === 1, "quality flags", Q);
const qc = await ask({ type: "qualityCsv", mask: 255 }), qtext = await qc.blob.text();
check(qc.rows === 19 && /SWAP/.test(qtext) && /look swapped/.test(qtext) && /sea or lake/.test(qtext) && /,DE,/.test(qtext), "quality CSV", qtext.slice(0, 600));
// forecast sampling on a tiny grid over North America
const dom = { lat_min: 10, lat_max: 75, lon_min: -170, lon_max: -50 }, W = 121, H = 80, gust = new Float32Array(W * H).fill(30), rain = new Float32Array(W * H).fill(0.5), z = new Int16Array(W * H).fill(30), rp = new Float32Array(W * H);
const pxOf = (lon, lat) => { const my = (v) => Math.log(Math.tan(Math.PI / 4 + v * Math.PI / 360)); return Math.round((my(lat) - my(75)) / (my(10) - my(75)) * (H - 1)) * W + Math.round((lon + 170) / 120 * (W - 1)); };
gust[pxOf(-95.37, 29.76)] = 80; rain[pxOf(-95.37, 29.76)] = 9; rp[pxOf(-95.37, 29.76)] = 100;
const fset = await ask({ type: "forecast", grids: [{ model: "gfs", run: "2026123000", runTime: "2026-12-30T00:00:00Z", domain: dom, w: W, h: H, gust, gustHr: z, rain, rainHr: z, rp }] });
const fr = await ask({ type: "forecastRows" }), r74 = fr.data.rows.find((r) => r.label.startsWith("Peak gust 74")), r100 = fr.data.rows.find((r) => r.label.startsWith("24 h rain of a 100"));
check(fset.data[0].inDom === 18 && r74.n === 1 && r74.top[0].id === "Y2090" && r100.n === 1, "forecast rows", { fset, r74, r100 });
const fcsv = await (await ask({ type: "forecastCsv" })).blob.text();
check(/GFS_PeakGust_mph/.test(fcsv) && /Y2090/.test(fcsv) && fcsv.trim().split("\n").length === 2, "forecast CSV", fcsv);
// climate ranks (ERA5 percentiles, worked out on the page) carried per location
const gpc = new Float32Array(W * H).fill(60), rpc = new Float32Array(W * H).fill(NaN); gpc[pxOf(-95.37, 29.76)] = 99.5; rpc[pxOf(-95.37, 29.76)] = 97;
await ask({ type: "forecast", grids: [{ model: "gfs", run: "2026123000", runTime: "2026-12-30T00:00:00Z", domain: dom, w: W, h: H, gust, gustHr: z, rain, rainHr: z, rp, gpc, rpc, pcMonth: 12, pcYears: "1995 to 2024" }] });
const fp = (await ask({ type: "forecastRows" })).data, g99 = fp.rows.find((r) => /gust above the 99th/.test(r.label)), q95 = fp.rows.find((r) => /24 h at the 95th/.test(r.label));
check(g99 && g99.n === 1 && q95 && q95.n === 1 && fp.meta.gfs.hasPc && fp.meta.gfs.pcMonth === 12, "forecast against climate rows", fp.meta);
const fpc = await (await ask({ type: "forecastCsv" })).blob.text();
check(/GFS_PeakGust_Percentile/.test(fpc) && />99,97/.test(fpc), "forecast CSV has the climate ranks", fpc);
// GEFS chances
const pg58 = new Float32Array(W * H).fill(0), pr4 = new Float32Array(W * H).fill(0); pg58[pxOf(-95.37, 29.76)] = 64.5; pr4[pxOf(-95.37, 29.76)] = 19.4;
const es = (await ask({ type: "ensemble", grid: { model: "gefs", run: "2026123000", runTime: "2026-12-30T00:00:00Z", members: 31, domain: dom, w: W, h: H, grids: { pgust58: pg58, prain4: pr4 } } })).data;
const er = (await ask({ type: "forecastRows" })).data, eL = er.rows.find((r) => /^Likely.*58 mph/.test(r.label)), eP = er.rows.find((r) => /^Possible.*4 in/.test(r.label));
check(es.inDom === 18 && eL.n === 1 && eL.top[0].id === "Y2090" && Math.abs(eL.top[0].chance - 64.5) < 0.01 && eP.n === 1 && er.meta.gefs.members === 31, "ensemble chances rows", { es, eL, meta: er.meta });
const ecsv = await (await ask({ type: "forecastCsv" })).blob.text();
check(/GEFS_Chance_Gust58mph_pct/.test(ecsv) && /,65,19/.test(ecsv), "forecast CSV has the ensemble chances", ecsv.slice(0, 900));
// hail swath (or any raster on its own grid): locations and TIV by value band
const hv = new Float32Array(W * H).fill(0); hv[pxOf(-95.37, 29.76)] = 2.1;
const hb = (await ask({ type: "raster", grid: { domain: dom, w: W, h: H, vals: hv }, bands: [[1, 1.75, "a"], [1.75, 2.5, "b"]] })).data;
check(hb[0].n === 0 && hb[1].n === 1 && hb[1].top[0].id === "Y2090" && hb[1].cons.length, "raster bands (hail) per location", hb);
const gc = (await ask({ type: "groups", groups: [{ key: "g", geoms: [{ type: "Point", coordinates: [-95.37, 29.76] }], km: 5 }] })).data[0];
check(gc.n >= 1 && Array.isArray(gc.cons) && gc.cons.length >= 1, "groups carry the construction mix (for rough losses)", gc);
// scenario shift: 111 km north is about one degree
const sh = await ask({ type: "shift", geoms: [{ type: "Point", coordinates: [-75, 40] }], dx: 0, dy: 111.195 });
check(Math.abs(sh.data[0].coordinates[1] - 41) < 1e-6, "scenario shift", sh.data);
// hotspots on the 1M sample
await ask({ type: "sample", n: 1000000 });
let th = Date.now(); const hs = await ask({ type: "hotspots", km: 5, top: 10 }); const hsec = (Date.now() - th) / 1000;
check(hs.data.length === 10 && hs.data.every((h, k) => k === 0 || hs.data[k - 1].tiv >= h.tiv) && hs.data[0].n > 100 && hs.data.every((a, i) => hs.data.every((b, j) => i === j || Math.hypot(a.lon - b.lon, a.lat - b.lat) > 0.05)), "hotspots", hs.data.slice(0, 3).map((h) => [h.lon, h.lat, h.n, h.tiv]));
const s1m = await ask({ type: "sample", n: 1000000 });
check(!s1m.summary.quality.n, "the synthetic sample passes its own data-quality check", s1m.summary.quality.flags);
console.log("  hotspots 5 km on 1M in " + hsec.toFixed(1) + " s: top " + hs.data[0].top[0].city + " $" + (hs.data[0].tiv / 1e9).toFixed(1) + "B in " + hs.data[0].n + " locations");

// FEMA flood zones: squares, point in polygon with a hole, categories, CSV
const frows = ["LocNumber,Latitude,Longitude,CountryCode,BuildingTIV", "IN_AE,27.9455,-82.4555,US,5000000", "IN_HOLE,27.9450,-82.4550,US,1000000", "IN_X02,27.9520,-82.4480,US,2000000",
  "FLOODWAY,27.9455,-82.4590,US,700000", "NOMAP,27.9590,-82.4410,US,300000", "PARIS,48.8566,2.3522,FR,9000000"];
o = await ask({ type: "open", file: new File([frows.join("\n")], "f.csv") }); await ask({ type: "load", mapping: o.mapping });
const ft = (await ask({ type: "floodTiles" })).data;
check(ft.us === 5 && ft.todo.length === 1 && ft.todo[0].x === Math.floor((-82.4555 + 180) / 0.02) && ft.todo[0].y === Math.floor((27.9455 + 90) / 0.02) && ft.todo[0].n === 5, "flood squares: US only, one square", ft);
const sqr = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const fa = await ask({ type: "floodAssign", tiles: [{ x: ft.todo[0].x, y: ft.todo[0].y, polys: [
  { zone: "AE", sub: "", rings: [sqr(-82.458, 27.943, -82.452, 27.948), sqr(-82.4552, 27.9448, -82.4548, 27.9452)] },   // AE with a hole around IN_HOLE
  { zone: "X", sub: "AREA OF MINIMAL FLOOD HAZARD", rings: [sqr(-82.4553, 27.9447, -82.4547, 27.9453)] },
  { zone: "X", sub: "0.2 PCT ANNUAL CHANCE FLOOD HAZARD", rings: [sqr(-82.45, 27.95, -82.446, 27.954)] },
  { zone: "AE", sub: "FLOODWAY", rings: [sqr(-82.46, 27.944, -82.458, 27.947)] }] }] });
const fzr = (await ask({ type: "floodRows" })).data, byKey = Object.fromEntries(fzr.rows.map((r) => [r.key, r]));
check(fa.data.n === 5 && byKey.AE.n === 1 && byKey.X.n === 1 && byKey.X02.n === 1 && byKey.FW.n === 1 && byKey.NM.n === 1 && byKey.AE.top[0].id === "IN_AE" && fzr.checked === 5 && fzr.tivChecked === 9000000 && fzr.tivUS === 9000000,
  "flood zones assigned (AE, hole falls to X, shaded X, floodway, not mapped)", fzr.rows.filter((r) => r.n).map((r) => [r.key, r.n]));
const fzcsv = await (await ask({ type: "floodCsv" })).blob.text();
check(/IN_AE,.*,AE,"AE: 1% annual chance[^"]*",Y/.test(fzcsv) && /FLOODWAY,.*AE \(floodway\)/.test(fzcsv) && /IN_X02,.*X \(shaded\)/.test(fzcsv) && !/PARIS/.test(fzcsv), "flood zone CSV", fzcsv.slice(0, 400));
const fv = (await ask({ type: "view", box: [-83, 27, -82, 28.5], limit: 100 })).data;
check(fv.fc.features.every((f) => f.properties.fz > 0), "map points carry their flood zone");

// Comparing two portfolios: a synthetic pair, matched by LocNumber, and a self-match by position.
await ask({ type: "sample", n: 20000 });
const pk = await ask({ type: "keys", byId: true });
const pb = await ask({ type: "sample", n: 20000, variant: { drop: 0.1, growth: 0.05, add: 0.2, share: 0.8, region: ["Miami", "Houston"] }, name: "B" });
const pm = (await ask({ type: "match", keys: pk.keys, tiv: pk.tiv, byId: true })).data;
check(pm.kept.n + pm.lost.n === 20000 && pm.kept.n + pm.added.n === pb.summary.n, "pair: kept plus lost is A, kept plus new is B", pm);
check(Math.abs(pm.lost.n / 20000 - 0.1) < 0.015 && pm.added.n === 4000, "pair: about 10% lost and 20% new", pm);
check(Math.abs(pm.kept.b / pm.kept.a - 1.05) < 0.01, "pair: kept values up about 5%", [pm.kept.a, pm.kept.b]);
check(near(pm.kept.b + pm.added.tiv, pb.summary.tiv), "pair: B total is kept plus new", [pm.kept.b + pm.added.tiv, pb.summary.tiv]);
check(pm.added.top.filter((r) => r.city === "Miami" || r.city === "Houston").length >= 5, "pair: new business mostly in the chosen cities", pm.added.top.map((r) => r.city));
check(/^SAMPLE-000/.test(pm.ups[0].id) && pm.ups[0].b > pm.ups[0].a, "pair: kept locations keep their LocNumber", pm.ups[0]);
check(pb.hex.mid.features.every((f) => typeof f.properties.k === "string") && pb.summary.all.ctry.length >= pb.summary.ctry.length, "hexagons carry a key and the summary has full lists");
const sk = await ask({ type: "keys", byId: false }), sm = (await ask({ type: "match", keys: sk.keys, tiv: sk.tiv, byId: false })).data;
check(sm.lost.n === 0 && sm.added.n === 0 && near(sm.kept.a, sm.kept.b), "a portfolio matched against itself by position is unchanged", sm.kept);

if (bad) process.exit(1);
console.log("exposure reader test passed: xlsx, shapefile, csv, parquet (with text read back), polygon, radius, line, view, hexagons, data quality, forecast, scenarios, hotspots, hail bands, portfolio comparison; 1M sample in " + secs.toFixed(1) + " s");
