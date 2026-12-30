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

// /api/era5?lat=..&lon=.. returns the 1991-2020 ERA5 daily series (max temperature, precipitation,
// max gust) for a 0.1-degree cell from Open-Meteo's archive, stored permanently in R2 so each place
// is fetched once for everyone. Open-Meteo limits Workers per Cloudflare account, and one 30-year
// pull counts as about 780 of its 10,000 free daily calls, so new fills are capped per UTC day
// (ERA5_FILLS_PER_DAY, default 8). Over the cap the reply is 503 {"busy":true} and the page
// falls back to fetching from the visitor's own browser.
const ERA5_VARS = "temperature_2m_max,precipitation_sum,wind_gusts_10m_max";
const json = (o, status, cc) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": cc || "no-store" } });

async function era5(request, url, env) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  if (!env.MODELS) return json({ busy: true, reason: "no storage" }, 503);
  const lat = Number(url.searchParams.get("lat")), lon = Number(url.searchParams.get("lon"));
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180) || url.searchParams.get("lat") === null || url.searchParams.get("lon") === null) return json({ error: "bad lat/lon" }, 400);
  const la = (Math.round(lat * 10) / 10).toFixed(1), lo = (Math.round(lon * 10) / 10).toFixed(1);
  const key = `cache/era5/v1/${la}_${lo}.json`;
  const hit = await env.MODELS.get(key);
  const cc = "public, max-age=2592000, immutable";
  if (hit) return new Response(hit.body, { headers: { "content-type": "application/json", "cache-control": cc, "x-uziwx-cache": "hit" } });
  const day = new Date().toISOString().slice(0, 10), bkey = `cache/era5/budget/${day}`;
  const used = Number(await (await env.MODELS.get(bkey))?.text() || 0);
  const cap = Number(env.ERA5_FILLS_PER_DAY || 8);
  if (used >= cap) return json({ busy: true, reason: "daily budget used" }, 503);
  await env.MODELS.put(bkey, String(used + 1));
  const src = `https://archive-api.open-meteo.com/v1/archive?latitude=${la}&longitude=${lo}&start_date=1991-01-01&end_date=2020-12-31&daily=${ERA5_VARS}&timezone=auto`;
  let up;
  try { up = await fetch(src, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)" } }); }
  catch (e) { return json({ busy: true, reason: "archive unreachable" }, 503); }
  if (!up.ok) return json({ busy: true, reason: "archive HTTP " + up.status }, 503);
  const j = await up.json();
  if (!j.daily || !Array.isArray(j.daily.time) || j.daily.time.length < 10000) return json({ busy: true, reason: "archive reply incomplete" }, 503);
  const body = JSON.stringify({ lat: Number(la), lon: Number(lo), timezone: j.timezone, elevation: j.elevation, daily: j.daily, source: "Open-Meteo ERA5 archive (CC BY 4.0)" });
  await env.MODELS.put(key, body, { httpMetadata: { contentType: "application/json" } });
  return new Response(body, { headers: { "content-type": "application/json", "cache-control": cc, "x-uziwx-cache": "fill" } });
}

// /api/dat?layer=lines|polys&from=YYYY-MM-DD&to=YYYY-MM-DD&offset=N relays NWS Damage Assessment
// Toolkit tornado surveys (surveyed paths and EF damage swaths) as GeoJSON. Only tornado ratings
// (EF0 to EF5 and EFU) are returned. Edge-cached: 7 days for ranges that ended over 60 days ago, else 1 hour.
const DAT = "https://services.dat.noaa.gov/arcgis/rest/services/nws_damageassessmenttoolkit/DamageViewer/MapServer/";
const DAT_LAYERS = {
  lines: { id: 1, fields: "globalid,event_id,stormdate,starttime,endtime,efscale,efnum,length,width,maxwind,injuries,fatalities,wfo,comments" },
  polys: { id: 2, fields: "path_guid,event_id,stormdate,efscale" },
};
async function dat(request, url, ctx) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const L = DAT_LAYERS[url.searchParams.get("layer")];
  const from = url.searchParams.get("from") || "", to = url.searchParams.get("to") || "", offset = Number(url.searchParams.get("offset") || 0);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!L || !day.test(from) || !day.test(to) || !(offset >= 0 && offset <= 40000 && offset % 1 === 0)) return json({ error: "bad query" }, 400);
  const span = (Date.parse(to) - Date.parse(from)) / 864e5;
  if (!(span > 0 && span <= 370)) return json({ error: "range must be 1 to 370 days" }, 400);
  const key = new Request(url.origin + `/api/dat?layer=${url.searchParams.get("layer")}&from=${from}&to=${to}&offset=${offset}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  const q = new URLSearchParams({
    where: `stormdate >= DATE '${from}' AND stormdate < DATE '${to}' AND efscale LIKE 'EF%'`,
    outFields: L.fields, returnGeometry: "true", outSR: "4326", geometryPrecision: "5", maxAllowableOffset: "0.0002",
    orderByFields: "objectid", resultOffset: String(offset), resultRecordCount: "2000", f: "geojson",
  });
  let up;
  try { up = await fetch(DAT + L.id + "/query?" + q, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)" } }); }
  catch (e) { return json({ error: "DAT unreachable" }, 502); }
  const body = await up.text();
  const ok = up.ok && /"features"/.test(body) && !/^\s*\{\s*"error"/.test(body);
  const old = Date.now() - Date.parse(to) > 60 * 864e5;
  const res = new Response(ok ? body : JSON.stringify({ error: "DAT query failed", status: up.status }), { status: ok ? 200 : 502, headers: {
    "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": ok ? (old ? "public, max-age=604800" : "public, max-age=3600") : "no-store" } });
  if (ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// /api/jma?kind=rain|wind|snow|waves|tsunami relays the Japan Meteorological Agency's current
// warnings and advisories (polygons; tsunami as coast lines) from Japan's disaster information
// service (trigger-info.bosai.go.jp) as GeoJSON. Edge-cached 5 minutes.
const JMA = "https://trigger-info.bosai.go.jp/webgis/rest/services/Trigger_Info/";
const JMA_KINDS = { rain: "JMA_WTH_Rain_Flood_WARN", wind: "JMA_WTH_Wind_WARN", snow: "JMA_WTH_Snow_WARN", waves: "JMA_WTH_Waves_Tide_WARN", tsunami: "JMA_TNM_WARN" };
// /api/gdacs?from=YYYY-MM-DD&to=YYYY-MM-DD&page=N relays the Global Disaster Alert and Coordination
// System event list (earthquakes, cyclones, floods, volcanoes, droughts, wildfires) as GeoJSON.
// Edge-cached 15 minutes for recent ranges, 7 days for ranges that ended over 30 days ago.
const GDACS = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH";

async function relay(request, ctx, key, upstream, ttl, check) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  let up;
  try { up = await fetch(upstream, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)", accept: "application/json" } }); }
  catch (e) { return json({ error: "upstream unreachable" }, 502); }
  const body = await up.text();
  const ok = up.ok && check(body);
  const res = new Response(ok ? body : JSON.stringify({ error: "upstream query failed", status: up.status }), { status: ok ? 200 : 502, headers: {
    "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": ok ? "public, max-age=" + ttl : "no-store" } });
  if (ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
function jma(request, url, ctx) {
  const kind = url.searchParams.get("kind");
  if (!JMA_KINDS[kind]) return json({ error: "bad kind" }, 400);
  const q = new URLSearchParams({ where: "1=1", outFields: "*", returnGeometry: "true", outSR: "4326", geometryPrecision: "4",
    maxAllowableOffset: "0.002", resultRecordCount: "2000", f: "geojson" });
  return relay(request, ctx, new Request(url.origin + "/api/jma?kind=" + kind), JMA + JMA_KINDS[kind] + "/MapServer/0/query?" + q, 300,
    (b) => /"features"/.test(b) && !/^\s*\{\s*"error"/.test(b));
}
function gdacs(request, url, ctx) {
  const from = url.searchParams.get("from") || "", to = url.searchParams.get("to") || "", page = Number(url.searchParams.get("page") || 1);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(from) || !day.test(to) || !(page >= 1 && page <= 20 && page % 1 === 0)) return json({ error: "bad query" }, 400);
  const span = (Date.parse(to) - Date.parse(from)) / 864e5;
  if (!(span > 0 && span <= 370)) return json({ error: "range must be 1 to 370 days" }, 400);
  const q = new URLSearchParams({ eventlist: "EQ;TC;FL;VO;DR;WF", fromdate: from, todate: to, alertlevel: "green;orange;red", pageSize: "100", pageNumber: String(page) });
  const old = Date.now() - Date.parse(to) > 30 * 864e5;
  return relay(request, ctx, new Request(url.origin + `/api/gdacs?from=${from}&to=${to}&page=${page}`), GDACS + "?" + q, old ? 604800 : 900,
    (b) => /"features"/.test(b));
}

// Canada's wildfires from the Canadian Wildland Fire Information System (Natural Resources Canada).
// /api/cwfis/wfs?layer=active|perim : current fires (points) and satellite perimeter estimates, GeoJSON,
//   cached 30 minutes. /api/cwfis/wms?year=YYYY&bbox=...&width=256&height=256 : burned areas for a past
//   year (National Burned Area Composite) as map tiles, cached 30 days. CWFIS is moving servers, so each
//   request tries the new server first and the older one second.
const CWFIS = ["https://geoserver.cwfif.nrcan.gc.ca/geoserver/", "https://cwfis.cfs.nrcan.gc.ca/geoserver/"];
const CWFIS_WFS = { active: ["public:cwfif_national_activefires", "public:activefires_current"], perim: ["public:m3_polygons_current"] };
async function cwfisWfs(request, url, ctx) {
  const names = CWFIS_WFS[url.searchParams.get("layer")];
  if (!names) return json({ error: "bad layer" }, 400);
  const key = new Request(url.origin + "/api/cwfis/wfs?layer=" + url.searchParams.get("layer"));
  const hit = await caches.default.match(key);
  if (hit) return hit;
  for (const base of CWFIS) for (const n of names) {
    const q = new URLSearchParams({ service: "WFS", version: "2.0.0", request: "GetFeature", typeNames: n, outputFormat: "application/json", srsName: "EPSG:4326", count: "5000" });
    try {
      const up = await fetch(base + "wfs?" + q, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)" } });
      const body = await up.text();
      if (up.ok && /"features"/.test(body)) {
        const res = new Response(body, { headers: { "content-type": "application/json", "cache-control": "public, max-age=1800", "x-uziwx-source": base + " " + n } });
        ctx.waitUntil(caches.default.put(key, res.clone()));
        return res;
      }
    } catch (e) { /* try the next server */ }
  }
  return json({ error: "CWFIS unavailable" }, 502);
}
async function cwfisWms(request, url, ctx) {
  const y = Number(url.searchParams.get("year")), bbox = url.searchParams.get("bbox") || "";
  if (!(y >= 1972 && y <= 2100 && y % 1 === 0) || !/^-?[\d.]+(,-?[\d.]+){3}$/.test(bbox)) return new Response("bad query", { status: 400 });
  const key = new Request(url.origin + `/api/cwfis/wms?year=${y}&bbox=${bbox}`);
  const hit = await caches.default.match(key);
  if (hit) return hit;
  const q = new URLSearchParams({ service: "WMS", version: "1.1.1", request: "GetMap", layers: "public:nbac", styles: "", srs: "EPSG:3857", bbox,
    width: "256", height: "256", format: "image/png", transparent: "true", CQL_FILTER: "YEAR=" + y });
  for (const base of CWFIS) {
    try {
      const up = await fetch(base + "wms?" + q, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)" } });
      if (up.ok && /^image\//.test(up.headers.get("content-type") || "")) {
        const res = new Response(up.body, { headers: { "content-type": up.headers.get("content-type"), "cache-control": "public, max-age=2592000" } });
        ctx.waitUntil(caches.default.put(key, res.clone()));
        return res;
      }
    } catch (e) { /* try the next server */ }
  }
  return new Response("CWFIS unavailable", { status: 502, headers: { "cache-control": "no-store" } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/acis/")) return acis(request, url, ctx);
    if (url.pathname === "/api/era5") return era5(request, url, env);
    if (url.pathname === "/api/dat") return dat(request, url, ctx);
    if (url.pathname === "/api/jma") return jma(request, url, ctx);
    if (url.pathname === "/api/gdacs") return gdacs(request, url, ctx);
    if (url.pathname === "/api/cwfis/wfs") return cwfisWfs(request, url, ctx);
    if (url.pathname === "/api/cwfis/wms") return cwfisWms(request, url, ctx);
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
