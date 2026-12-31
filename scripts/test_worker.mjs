// Unit test for worker.mjs with a fake R2 bucket and fake ASSETS (run: node scripts/test_worker.mjs).
import worker, { spcCsvToFeatures } from "../worker.mjs";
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
let relayAccept = "";
globalThis.fetch = async (u, o) => { relayUrl = String(u); relayAccept = o.headers.accept; return new Response('{"type":"FeatureCollection","features":[]}', { status: 200 }); };
const n1 = await go("/api/nws-alerts", { ASSETS });
if (n1.status !== 200 || relayUrl !== "https://api.weather.gov/alerts/active?status=actual" || relayAccept !== "application/geo+json") { console.error("NWS alerts relay wrong", n1.status, relayUrl, relayAccept); bad++; }
// NWS zone outlines relay: pages of 1000 by offset only
const z1 = await go("/api/nws-zones?off=2000", { ASSETS }), z2 = await go("/api/nws-zones?off=1500", { ASSETS }), z3 = await go("/api/nws-zones?off=abc", { ASSETS });
if (z1.status !== 200 || !/resultRecordCount=1000/.test(relayUrl) || !/resultOffset=2000$/.test(relayUrl) || !/WWA\/watch_warn_adv\/MapServer\/1\/query/.test(relayUrl)) { console.error("NWS zones relay wrong", z1.status, relayUrl); bad++; }
if (z2.status !== 400 || z3.status !== 400) { console.error("NWS zones relay accepted a bad offset", z2.status, z3.status); bad++; }
// IEM tile relay: only the site's own tile layers, through the Worker
globalThis.fetch = async (u) => { relayUrl = String(u); return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } }); };
const it1 = await go("/api/iem/c/tile.py/1.0.0/ridge::USCOMP-N0Q-202612302245/5/8/12.png", { ASSETS });
if (it1.status !== 200 || relayUrl !== "https://mesonet.agron.iastate.edu/c/tile.py/1.0.0/ridge::USCOMP-N0Q-202612302245/5/8/12.png" || !/immutable/.test(it1.headers.get("cache-control"))) { console.error("IEM tile relay wrong", it1.status, relayUrl); bad++; }
const it2 = await go("/api/iem/cache/tile.py/1.0.0/goes_east_conus_ch13/4/3/6.png", { ASSETS }), it3 = await go("/api/iem/c/tile.py/1.0.0/someone-elses-layer/4/3/6.png", { ASSETS }), it4 = await go("/api/iem/c/tile.py/1.0.0/ridge::USCOMP-N0Q-0/19/3/6.png", { ASSETS });
if (it2.status !== 200 || it3.status !== 404 || it4.status !== 404) { console.error("IEM tile relay allowlist wrong", it2.status, it3.status, it4.status); bad++; }
if (j2.status !== 400 || g2.status !== 400) { console.error("relay bad input accepted", j2.status, g2.status); bad++; }
// Lab: locked without an Access token (also for encoded paths), served with one, full signature check with vars set.
const PAGE = '<!DOCTYPE html><html><head><title>t</title></head><body><script src="js/app.js"></script></body></html>';
const LASSETS = { fetch: async (r) => new Response(new URL(r.url || r).pathname === "/index.html" ? PAGE : "labfile", { status: 200, headers: { "content-type": "text/plain" } }) };
const lab = (path, hdr, env) => worker.fetch(new Request("https://x.dev" + path, { headers: hdr || {} }), { ASSETS: LASSETS, ...(env || {}) }, ctx);
const l1 = await lab("/lab/"), l2 = await lab("/%6Cab/exposure.js"), l3 = await lab("/LAB/exposure.js"), l4 = await lab("/lab//exposure.js");
if ([l1, l2, l3, l4].some((r) => r.status !== 403)) { console.error("lab not locked", l1.status, l2.status, l3.status, l4.status); bad++; }
const l5 = await lab("/lab/", { "cf-access-jwt-assertion": "a.b.c" }), t5 = await l5.text();
if (l5.status !== 200 || !t5.includes('<base href="/">') || !t5.includes('src="/lab/exposure.js"') || !t5.includes('class="lab"') || !/no-store/.test(l5.headers.get("cache-control"))) { console.error("lab page wrong", l5.status, t5); bad++; }
const l6 = await lab("/lab", { "cf-access-jwt-assertion": "a.b.c" });
if (l6.status !== 301) { console.error("lab redirect wrong", l6.status); bad++; }
const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pub = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid: "k1" };
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function jwt(body) { const h = enc({ alg: "RS256", kid: "k1" }), p = enc(body); const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(h + "." + p)); return h + "." + p + "." + Buffer.from(sig).toString("base64url"); }
let certUrl = ""; globalThis.fetch = async (u) => { certUrl = String(u); return new Response(JSON.stringify({ keys: [pub] }), { status: 200 }); };
const V = { ACCESS_TEAM: "uzi", ACCESS_AUD: "aud123" }, exp = Math.floor(Date.now() / 1000) + 600;
const good = await lab("/lab/exposure.js", { "cf-access-jwt-assertion": await jwt({ aud: ["aud123"], exp, iss: "https://uzi.cloudflareaccess.com", email: "a@b.c" }) }, V);
const wrongAud = await lab("/lab/exposure.js", { "cf-access-jwt-assertion": await jwt({ aud: ["other"], exp, iss: "https://uzi.cloudflareaccess.com" }) }, V);
const expired = await lab("/lab/exposure.js", { "cf-access-jwt-assertion": await jwt({ aud: ["aud123"], exp: 1000, iss: "https://uzi.cloudflareaccess.com" }) }, V);
const forged = await lab("/lab/exposure.js", { "cf-access-jwt-assertion": (await jwt({ aud: ["aud123"], exp })).slice(0, -6) + "AAAAAA" }, V);
if (good.status !== 200 || (await good.text()) !== "labfile" || certUrl !== "https://uzi.cloudflareaccess.com/cdn-cgi/access/certs" || [wrongAud, expired, forged].some((r) => r.status !== 403)) {
  console.error("lab token check wrong", good.status, certUrl, wrongAud.status, expired.status, forged.status); bad++; }
globalThis.fetch = realFetch;
if (acisCalls.length !== 1 || acisCalls[0][0] !== "https://data.rcc-acis.org/StnMeta" || !acisCalls[0][1].startsWith("params=")) { console.error("ACIS relay call wrong", acisCalls); bad++; }
// FEMA flood zones: only US grid squares, offsets in steps of 1,000; upstream gets the square's box, never anything else
let femaUrl = null;
globalThis.fetch = async (u) => { femaUrl = String(u); return new Response('{"features":[{"attributes":{"FLD_ZONE":"AE"},"geometry":{"rings":[]}}]}', { status: 200 }); };
const sq = (lon, lat) => `x=${Math.floor((lon + 180) / 0.02)}&y=${Math.floor((lat + 90) / 0.02)}`;
const f1 = await go("/api/nfhl?" + sq(-82.46, 27.95), { ASSETS });
if (f1.status !== 200 || !/geometry=-82\.46%2C27\.94%2C-82\.44%2C27\.96/.test(femaUrl) || !/NFHL\/MapServer\/28\/query/.test(femaUrl)) { console.error("nfhl query", f1.status, femaUrl); bad++; }
for (const [q, why] of [[sq(2.35, 48.85), "Paris is not in the NFHL"], ["x=1.5&y=3", "not a whole square"], [sq(-82.46, 27.95) + "&o=500", "offset not a page"], ["x=-1&y=10", "outside the grid"]]) {
  const r = await go("/api/nfhl?" + q, { ASSETS }); if (r.status !== 400) { console.error("nfhl should refuse:", why, r.status); bad++; }
}
globalThis.fetch = async (u) => { femaUrl = String(u); return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } }); };
const t1 = await go("/api/nfhl/tile/14/4422/6880.png", { ASSETS });
if (t1.status !== 200 || t1.headers.get("content-type") !== "image/png" || !/layers=show%3A28/.test(femaUrl) || !/bboxSR=3857/.test(femaUrl)) { console.error("nfhl tile", t1.status, femaUrl); bad++; }
await go("/api/nfhl/tile/12/1205/1539.png", { ASSETS });
if (!/dpi=24/.test(femaUrl)) { console.error("nfhl tile at zoom 12 should ask for 24 dpi (same scale as zoom 14)", femaUrl); bad++; }
if ((await go("/api/nfhl/tile/8/40/90.png", { ASSETS })).status !== 400) { console.error("nfhl tile below zoom 12 should be refused"); bad++; }
// SPC storm reports CSV (the storm report backup): sections by header, 12z-to-12z day, hail in hundredths of an inch
{
  const csv = "Time,F_Scale,Location,County,State,Lat,Lon,Comments\n2215,UNK,2 N Moore,Cleveland,OK,35.37,-97.49,Brief tornado (OUN)\n" +
    "Time,Speed,Location,County,State,Lat,Lon,Comments\n0130,65,Tulsa,Tulsa,OK,36.15,-95.99,Trees down\n" +
    "Time,Size,Location,County,State,Lat,Lon,Comments\n2300,175,Norman,Cleveland,OK,35.22,-97.44,Golf ball hail\n";
  const f = spcCsvToFeatures(csv, "2026-05-01"), byT = Object.fromEntries(f.map((x) => [x.properties.type, x.properties]));
  if (f.length !== 3) { console.error("spc csv: expected 3 reports, got", f.length); bad++; }
  if (byT.H && (byT.H.magnitude !== "1.75" || byT.H.unit !== "INCH")) { console.error("spc csv: hail size wrong", byT.H); bad++; }
  if (byT.G && byT.G.valid !== "2026-05-02T01:30:00") { console.error("spc csv: after-midnight wind report should fall on the next date", byT.G.valid); bad++; }
  if (byT.T && byT.T.valid !== "2026-05-01T22:15:00") { console.error("spc csv: tornado time wrong", byT.T.valid); bad++; }
}
if (bad) process.exit(1);
console.log("worker test passed:", checks.length, "cases");
