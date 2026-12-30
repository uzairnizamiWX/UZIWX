// Unit test for worker.mjs with a fake R2 bucket and fake ASSETS (run: node scripts/test_worker.mjs).
import worker from "../worker.mjs";
const store = new Map([["models/gfs/latest.json", '{"run":"x"}']]);
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const MODELS = { get: async (k) => store.has(k) ? { body: store.get(k), httpEtag: '"e"', writeHttpMetadata: (h) => h.set("content-type", "application/json") } : null };
const ASSETS = { fetch: async () => new Response("asset", { status: 200 }) };
const ctx = { waitUntil: () => {} };
const go = (path, env, method = "GET") => worker.fetch(new Request("https://x.dev" + path, { method }), env, ctx);
const realFetch = globalThis.fetch;
let acisCalls = [];
globalThis.fetch = async (u, o) => { acisCalls.push([u, o.body]); return new Response('{"meta":[{"name":"ALBANY"}]}', { status: 200 }); };
const P = encodeURIComponent('{"sids":"kalb"}');
const checks = [
  [await go("/api/acis/StnMeta?params=" + P, { ASSETS }), 200, '{"meta":[{"name":"ALBANY"}]}'],
  [await go("/api/acis/GridData?params=" + P, { ASSETS }), 404],
  [await go("/api/acis/StnData?params=nope", { ASSETS }), 400],
  [await go("/api/acis/StnData?params=" + P, { ASSETS }, "POST"), 405],
  [await go("/data/models/gfs/latest.json", { MODELS, ASSETS }), 200, '{"run":"x"}'],
  [await go("/data/models/gfs/none.png", { MODELS, ASSETS }), 404],
  [await go("/data/models/gfs//x", { MODELS, ASSETS }), 400],
  [await go("/data/models/gfs/latest.json", { MODELS, ASSETS }, "POST"), 405],
  [await go("/index.html", { MODELS, ASSETS }), 200, "asset"],
  [await go("/data/models/gfs/latest.json", { ASSETS }), 200, "asset"],
];
let bad = 0;
for (const [i, [res, code, body]] of checks.entries()) {
  const text = await res.text();
  if (res.status !== code || (body && text !== body)) { console.error("case", i, "got", res.status, text); bad++; }
}
// ERA5 cache: miss fills R2 once, second call is a hit, budget cap returns busy
const r2 = new Map();
const R2 = {
  async get(k) { if (!r2.has(k)) return null; const v = r2.get(k); return { body: v, text: async () => v }; },
  async put(k, v) { r2.set(k, typeof v === "string" ? v : String(v)); },
};
let omCalls = 0;
globalThis.fetch = async (u) => { omCalls++; const n = 10957; return new Response(JSON.stringify({ timezone: "America/New_York", elevation: 90,
  daily: { time: Array.from({ length: n }, (_, i) => new Date(Date.UTC(1991, 0, 1 + i)).toISOString().slice(0, 10)), temperature_2m_max: Array(n).fill(10), precipitation_sum: Array(n).fill(1), wind_gusts_10m_max: Array(n).fill(30) } }), { status: 200 }); };
const e1 = await go("/api/era5?lat=42.734&lon=-73.81", { ASSETS, MODELS: R2 });
const e2 = await go("/api/era5?lat=42.71&lon=-73.79", { ASSETS, MODELS: R2 });
if (e1.status !== 200 || e1.headers.get("x-uziwx-cache") !== "fill" || e2.headers.get("x-uziwx-cache") !== "hit" || omCalls !== 1 || !r2.has("cache/era5/v1/42.7_-73.8.json")) { console.error("ERA5 fill/hit wrong", e1.status, e1.headers.get("x-uziwx-cache"), e2.headers.get("x-uziwx-cache"), omCalls); bad++; }
const e3 = await go("/api/era5?lat=40&lon=-74", { ASSETS, MODELS: R2, ERA5_FILLS_PER_DAY: "1" });
if (e3.status !== 503 || omCalls !== 1) { console.error("ERA5 budget not enforced", e3.status, omCalls); bad++; }
const e4 = await go("/api/era5?lat=abc&lon=1", { ASSETS, MODELS: R2 });
if (e4.status !== 400) { console.error("ERA5 bad input accepted", e4.status); bad++; }
// DAT relay: builds the tornado-only query, validates input
let datUrl = "";
globalThis.fetch = async (u) => { datUrl = String(u); return new Response('{"type":"FeatureCollection","features":[]}', { status: 200 }); };
const d1 = await go("/api/dat?layer=lines&from=2021-12-10&to=2021-12-12", { ASSETS });
const dq = new URL(datUrl).searchParams;
if (d1.status !== 200 || !datUrl.includes("/MapServer/1/query") || !/efscale LIKE 'EF%'/.test(dq.get("where")) || dq.get("f") !== "geojson") { console.error("DAT relay wrong", d1.status, datUrl); bad++; }
const d2 = await go("/api/dat?layer=roads&from=2021-12-10&to=2021-12-12", { ASSETS });
const d3 = await go("/api/dat?layer=polys&from=2020-01-01&to=2022-01-01", { ASSETS });
const d4 = await go("/api/dat?layer=polys&from=2021-12-10'--&to=2021-12-12", { ASSETS });
if (d2.status !== 400 || d3.status !== 400 || d4.status !== 400) { console.error("DAT bad input accepted", d2.status, d3.status, d4.status); bad++; }
// JMA and GDACS relays
let relayUrl = "";
globalThis.fetch = async (u) => { relayUrl = String(u); return new Response('{"type":"FeatureCollection","features":[]}', { status: 200 }); };
const j1 = await go("/api/jma?kind=rain", { ASSETS });
if (j1.status !== 200 || !relayUrl.includes("JMA_WTH_Rain_Flood_WARN/MapServer/0/query") || !relayUrl.includes("f=geojson")) { console.error("JMA relay wrong", j1.status, relayUrl); bad++; }
const j2 = await go("/api/jma?kind=lava", { ASSETS });
const g1 = await go("/api/gdacs?from=2026-12-01&to=2026-12-29&page=1", { ASSETS });
if (g1.status !== 200 || !relayUrl.startsWith("https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?") || !relayUrl.includes("pageSize=100")) { console.error("GDACS relay wrong", g1.status, relayUrl); bad++; }
const g2 = await go("/api/gdacs?from=2020-01-01&to=2026-12-29", { ASSETS });
if (j2.status !== 400 || g2.status !== 400) { console.error("relay bad input accepted", j2.status, g2.status); bad++; }
// CWFIS: falls back to the second server; WMS passes the year filter and rejects bad input
let cw = [];
globalThis.fetch = async (u) => { cw.push(String(u)); if (String(u).includes("cwfif")) return new Response("down", { status: 503 });
  return String(u).includes("/wms?") ? new Response("PNG", { status: 200, headers: { "content-type": "image/png" } }) : new Response('{"type":"FeatureCollection","features":[]}', { status: 200 }); };
const c1 = await go("/api/cwfis/wfs?layer=active", { ASSETS });
const c2 = await go("/api/cwfis/wms?year=2023&bbox=-13149614.85,6261721.36,-12523442.71,6887893.49", { ASSETS });
const c3 = await go("/api/cwfis/wms?year=2023&bbox=1,2,3", { ASSETS });
if (c1.status !== 200 || !cw.some((u) => u.startsWith("https://cwfis.cfs.nrcan.gc.ca/geoserver/wfs?")) ||
    c2.status !== 200 || !cw.some((u) => u.includes("CQL_FILTER=YEAR%3D2023")) || c3.status !== 400) { console.error("CWFIS relay wrong", c1.status, c2.status, c3.status, cw); bad++; }
globalThis.fetch = realFetch;
if (acisCalls.length !== 1 || acisCalls[0][0] !== "https://data.rcc-acis.org/StnMeta" || !acisCalls[0][1].startsWith("params=")) { console.error("ACIS relay call wrong", acisCalls); bad++; }
if (bad) process.exit(1);
console.log("worker test passed:", checks.length, "cases");
