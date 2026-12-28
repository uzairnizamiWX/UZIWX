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
globalThis.fetch = realFetch;
if (acisCalls.length !== 1 || acisCalls[0][0] !== "https://data.rcc-acis.org/StnMeta" || !acisCalls[0][1].startsWith("params=")) { console.error("ACIS relay call wrong", acisCalls); bad++; }
if (bad) process.exit(1);
console.log("worker test passed:", checks.length, "cases");
