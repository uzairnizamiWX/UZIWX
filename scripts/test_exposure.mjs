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

if (bad) process.exit(1);
console.log("exposure reader test passed: xlsx, shapefile, csv, parquet (with text read back), polygon, radius, line, view, hexagons; 1M sample in " + secs.toFixed(1) + " s");
