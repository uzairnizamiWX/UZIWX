// Cloudflare Worker for UziWx (Workers + static assets).
// /data/models/* is read from the R2 bucket bound as MODELS (same origin: no extra domain, no CORS,
// and no public bucket). Everything else is the static site, served by the ASSETS binding with _headers applied.
// Without the MODELS binding (before R2 exists) model requests fall through to static files.
// /api/acis/<StnMeta|StnData>?params=<json> relays station climate queries to the Regional Climate
// Centers' ACIS web services (no key needed), cached at the edge for 6 hours.
const ACIS = "https://data.rcc-acis.org/";
const ACIS_SERVICES = new Set(["StnMeta", "StnData"]);

async function acis(request, url, ctx) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const svc = url.pathname.slice("/api/acis/".length);
  const raw = url.searchParams.get("params") || "";
  if (!ACIS_SERVICES.has(svc)) return new Response("Unknown service", { status: 404 });
  let params;
  try { params = JSON.parse(raw); } catch (e) { params = null; }
  if (!params || typeof params !== "object" || Array.isArray(params) || raw.length > 1500) return new Response("Bad params", { status: 400 });
  const key = new Request(url.origin + "/api/acis/" + svc + "?params=" + encodeURIComponent(JSON.stringify(params)));
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  let up;
  try {
    up = await fetch(ACIS + svc, {
      method: "POST", body: "params=" + encodeURIComponent(JSON.stringify(params)),
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "UziWx (personal, non-commercial weather site)" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "ACIS unreachable" }), { status: 502, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  const body = await up.text();
  const ok = up.ok && !/^\s*\{\s*"error"/.test(body);
  const res = new Response(body, { status: up.ok ? 200 : 502, headers: {
    "content-type": "application/json", "x-content-type-options": "nosniff",
    "cache-control": ok ? "public, max-age=21600" : "no-store" } });
  if (ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/acis/")) return acis(request, url, ctx);
    if (!url.pathname.startsWith("/data/models/") || !env.MODELS) return env.ASSETS.fetch(request);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    const parts = url.pathname.slice("/data/models/".length).split("/");
    if (parts.some((p) => !p || p === "." || p === ".." || p.includes("\\"))) {
      return new Response("Bad path", { status: 400 });
    }
    const key = "models/" + parts.map(decodeURIComponent).join("/");

    const cache = caches.default;
    const v = url.searchParams.get("v");
    request = new Request(url.origin + url.pathname + (v ? "?v=" + encodeURIComponent(v) : ""), { method: request.method });
    const hit = key.endsWith("/latest.json") ? null : await cache.match(request);
    if (hit) return hit;

    const obj = await env.MODELS.get(key);
    if (!obj) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set("etag", obj.httpEtag);
    if (!headers.has("cache-control")) headers.set("cache-control", "public, max-age=300");
    headers.set("x-content-type-options", "nosniff");
    const res = new Response(request.method === "HEAD" ? null : obj.body, { headers });
    // Only immutable files (frames, run manifests) are kept in the edge cache. latest.json changes
    // every run, so it is always read fresh from the bucket and new runs show up at once.
    if (request.method === "GET" && /immutable/.test(headers.get("cache-control") || "")) ctx.waitUntil(cache.put(request, res.clone()));
    return res;
  },
};
