// Cloudflare Worker for UziWx (Workers + static assets).
// /data/models/* is read from the R2 bucket bound as MODELS (same origin: no extra domain, no CORS,
// and no public bucket). Everything else is the static site, served by the ASSETS binding with _headers applied.
// Without the MODELS binding (before R2 exists) model requests fall through to static files.
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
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
