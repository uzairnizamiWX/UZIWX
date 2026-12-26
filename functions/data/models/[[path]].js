// Cloudflare Pages Function: serves model data from the R2 bucket bound as MODELS at /data/models/*.
// Same origin as the site, so no extra domain, no CORS, and the lab's Access rules can cover it later.
// Without the binding (local testing, or before R2 exists) it falls through to static files.
export async function onRequestGet(context) {
  const { request, env, params, next, waitUntil } = context;
  if (!env.MODELS) return next();
  const parts = Array.isArray(params.path) ? params.path : [params.path];
  if (parts.some((p) => !p || p === ".." || p.includes("\\"))) return new Response("Bad path", { status: 400 });
  const key = "models/" + parts.join("/");

  const cache = caches.default;
  const hit = await cache.match(request);
  if (hit) return hit;

  const obj = await env.MODELS.get(key);
  if (!obj) return new Response("Not found", { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  if (!headers.has("cache-control")) headers.set("cache-control", "public, max-age=300");
  headers.set("x-content-type-options", "nosniff");
  const res = new Response(obj.body, { headers });
  waitUntil(cache.put(request, res.clone()));
  return res;
}
