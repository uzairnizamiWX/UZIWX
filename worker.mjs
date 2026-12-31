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

async function relay(request, ctx, key, upstream, ttl, check, accept) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  let up;
  try { up = await fetch(upstream, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)", accept: accept || "application/json" } }); }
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
// /api/iem/{c|cache}/tile.py/1.0.0/LAYER/z/x/y.png relays IEM map tiles (radar, GOES, MRMS, HRRR) for browsers
// or networks that block mesonet.agron.iastate.edu. Only those layer names; timestamped tiles are cached 14 days.
const IEM_LAYER = /^(ridge::USCOMP-N0[QR]-(0|\d{12})|q2-[a-z0-9]{2,8}|mrms::[a-z0-9]{2,8}-\d{12}|hrrr::REF[DP]-F\d{4}-(0|\d{12})|goes_(east|west)_(conus|fulldisk)_ch\d{2})$/;
export function iemTilePath(p) {
  const m = /^\/api\/iem\/(c|cache)\/tile\.py\/1\.0\.0\/([^/]+)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/.exec(p);
  if (!m) return null;
  const layer = decodeURIComponent(m[2]), z = +m[3];
  if (!IEM_LAYER.test(layer) || z > 14) return null;
  return { cache: m[1], layer, z, x: +m[4], y: +m[5], fixed: /\d{12}$/.test(layer) };
}
async function iemTile(request, url, ctx) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const t = iemTilePath(url.pathname);
  if (!t) return new Response("Not found", { status: 404 });
  const key = new Request(url.origin + url.pathname), cache = caches.default, hit = await cache.match(key);
  if (hit) return hit;
  let up;
  try { up = await fetch(`https://mesonet.agron.iastate.edu/${t.cache}/tile.py/1.0.0/${encodeURIComponent(t.layer).replace(/%3A/g, ":")}/${t.z}/${t.x}/${t.y}.png`, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)" } }); }
  catch (e) { return new Response("upstream unreachable", { status: 502 }); }
  if (!up.ok || !/^image\//.test(up.headers.get("content-type") || "")) return new Response("upstream failed", { status: 502 });
  const res = new Response(up.body, { status: 200, headers: { "content-type": up.headers.get("content-type"), "x-content-type-options": "nosniff",
    "cache-control": t.fixed ? "public, max-age=1209600, immutable" : "public, max-age=300" } });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
// /api/nws-alerts relays the NWS active alerts feed (edge-cached 60 s). The page asks api.weather.gov directly
// first; this is the fallback when a browser, extension or network blocks that request.
function nwsAlerts(request, url, ctx) {
  return relay(request, ctx, new Request(url.origin + "/api/nws-alerts"), "https://api.weather.gov/alerts/active?status=actual", 60,
    (b) => /"features"/.test(b), "application/geo+json");
}
// /api/nws-zones?off=N relays one page (1000 shapes) of NOAA's watches/warnings zone outlines, edge-cached 2 minutes.
// The page asks NOAA directly first; this is the fallback when that big request fails or times out in the browser.
export const NWS_ZONES = "https://mapservices.weather.noaa.gov/eventdriven/rest/services/WWA/watch_warn_adv/MapServer/1/query" +
  "?where=1%3D1&outFields=prod_type,cap_id,sig,ends,expiration,url,wfo&returnGeometry=true&outSR=4326&maxAllowableOffset=0.01" +
  "&geometryPrecision=3&resultRecordCount=1000&f=geojson";
function nwsZones(request, url, ctx) {
  const off = Number(url.searchParams.get("off") || "0");
  if (!Number.isInteger(off) || off < 0 || off > 9000 || off % 1000) return new Response("Bad offset", { status: 400 });
  return relay(request, ctx, new Request(url.origin + "/api/nws-zones?off=" + off), NWS_ZONES + "&resultOffset=" + off, 120,
    (b) => /"features"/.test(b), "application/geo+json");
}
// /api/iem-lsr relays IEM's storm reports (same query as the page: hours=1..72, or sts/ets in YYYY-MM-DDTHH:MMZ).
export function lsrQuery(sp) {
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/, sts = sp.get("sts"), ets = sp.get("ets"), hours = sp.get("hours");
  if (sts || ets) return iso.test(sts || "") && iso.test(ets || "") && Date.parse(ets) > Date.parse(sts) && Date.parse(ets) - Date.parse(sts) <= 3 * 864e5 ? { sts, ets } : null;
  const h = Number(hours || 24);
  return h >= 1 && h <= 72 && h % 1 === 0 ? { hours: String(h) } : null;
}
function iemLsr(request, url, ctx) {
  const q = lsrQuery(url.searchParams);
  if (!q) return json({ error: "bad query" }, 400);
  const qs = new URLSearchParams(q).toString(), past = q.ets && Date.parse(q.ets) < Date.now() - 864e5;
  return relay(request, ctx, new Request(url.origin + "/api/iem-lsr?" + qs), "https://mesonet.agron.iastate.edu/geojson/lsr.geojson?" + qs,
    past ? 3600 : 120, (b) => /"features"/.test(b), "application/geo+json");
}
// /api/spc-reports: SPC's storm reports (tornado, wind, hail) as GeoJSON shaped like IEM's, the backup when IEM is down.
// day=live gives the last 24 hours (SPC's yesterday and today files); day=YYYY-MM-DD gives that 12z-to-12z day (archive from 2004).
export function spcCsvToFeatures(csv, dayIso) {
  const d0 = Date.parse(dayIso + "T00:00:00Z"), out = [];
  let kind = null;
  for (const raw of csv.split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    if (/^Time,/i.test(line)) { kind = /F_Scale/i.test(line) ? "T" : /Speed/i.test(line) ? "G" : /Size/i.test(line) ? "H" : null; continue; }
    if (!kind) continue;
    const c = line.split(","); if (c.length < 7) continue;
    const hhmm = c[0], lat = parseFloat(c[5]), lon = parseFloat(c[6]);
    if (!/^\d{3,4}$/.test(hhmm) || !isFinite(lat) || !isFinite(lon)) continue;
    const hh = +hhmm.slice(0, -2), mm = +hhmm.slice(-2), t = d0 + (hh < 12 ? 864e5 : 0) + (hh * 60 + mm) * 60000;
    let mag = parseFloat(c[1]), unit = "";
    if (kind === "H") { mag = isFinite(mag) ? mag / 100 : NaN; unit = "INCH"; }
    else if (kind === "G") unit = "MPH";
    else { mag = NaN; }
    out.push({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: {
      type: kind, typetext: kind === "T" ? "TORNADO" : kind === "H" ? "HAIL" : "TSTM WND GST", magnitude: isFinite(mag) ? String(mag) : "",
      unit, city: c[2], county: c[3], state: c[4], valid: new Date(t).toISOString().slice(0, 19), source: "SPC storm reports",
      remark: c.slice(7).join(",").replace(/^"|"$/g, ""), f_scale: kind === "T" ? c[1] : "" } });
  }
  return out;
}
async function spcFile(name) {
  const r = await fetch("https://www.spc.noaa.gov/climo/reports/" + name, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)" } });
  if (!r.ok) return null;
  const t = await r.text();
  return /^Time,/im.test(t) ? t : null;
}
async function spcReports(request, url, ctx) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const day = url.searchParams.get("day") || "live";
  if (day !== "live" && !(/^\d{4}-\d{2}-\d{2}$/.test(day) && Date.parse(day) >= Date.UTC(2004, 0, 1))) return json({ error: "bad day" }, 400);
  const key = new Request(url.origin + "/api/spc-reports?day=" + day), cache = caches.default, hit = await cache.match(key);
  if (hit) return hit;
  // SPC's report day runs 12z to 12z and is named by its start date.
  const repDay = (t) => new Date(t - 12 * 3600000).toISOString().slice(0, 10);
  let feats = [];
  try {
    if (day === "live") {
      const now = Date.now(), today = repDay(now), yest = repDay(now - 864e5);
      const [a, b] = await Promise.all([spcFile("yesterday_filtered.csv").then((x) => x || spcFile("yesterday.csv")), spcFile("today_filtered.csv").then((x) => x || spcFile("today.csv"))]);
      if (a == null && b == null) return json({ error: "upstream query failed" }, 502);
      feats = [...(a ? spcCsvToFeatures(a, yest) : []), ...(b ? spcCsvToFeatures(b, today) : [])].filter((f) => now - Date.parse(f.properties.valid + "Z") <= 864e5);
    } else {
      const n = day.slice(2).replace(/-/g, "");
      const a = (await spcFile(n + "_rpts_filtered.csv")) || (await spcFile(n + "_rpts.csv"));
      if (a == null) return json({ error: "upstream query failed" }, 502);
      feats = spcCsvToFeatures(a, day);
    }
  } catch (e) { return json({ error: "upstream unreachable" }, 502); }
  const past = day !== "live" && Date.parse(day) < Date.now() - 2 * 864e5;
  const res = new Response(JSON.stringify({ type: "FeatureCollection", source: "spc", features: feats }), { headers: {
    "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": "public, max-age=" + (past ? 86400 : 120) } });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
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

// ---------- FEMA National Flood Hazard Layer ----------
// /api/nfhl?x=..&y=..&o=.. returns FEMA's flood hazard zones (layer 28) that touch one square of a fixed
// 0.02-degree grid (x, y are the square's column and row from -180, -90), 1,000 at a time from offset o.
// Only grid squares are accepted, so the lab never sends a location's coordinates, and the answers cache well.
// /api/nfhl/tile/z/x/y.png relays FEMA's own rendering of the zones as map tiles (zoom 12 to 18).
const NFHL = "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer";
const FZ_STEP = 0.02;
export function nfhlSquare(x, y) {
  if (!(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < 18000 && y >= 0 && y < 9000)) return null;
  const w = -180 + x * FZ_STEP, s = -90 + y * FZ_STEP, cx = w + FZ_STEP / 2, cy = s + FZ_STEP / 2;
  const us = cy > -15 && cy < 72 && (cx < -64 || (cx > 144 && cx < 146.5));
  return us ? [+w.toFixed(4), +s.toFixed(4), +(w + FZ_STEP).toFixed(4), +(s + FZ_STEP).toFixed(4)] : null;
}
function nfhl(request, url, ctx) {
  const x = Number(url.searchParams.get("x")), y = Number(url.searchParams.get("y")), o = Number(url.searchParams.get("o") || 0);
  const box = nfhlSquare(x, y);
  if (!box || !(Number.isInteger(o) && o >= 0 && o <= 20000 && o % 1000 === 0)) return json({ error: "bad square" }, 400);
  const q = new URLSearchParams({ geometry: box.join(","), geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects",
    outFields: "OBJECTID,FLD_ZONE,ZONE_SUBTY,SFHA_TF", returnGeometry: "true", outSR: "4326", geometryPrecision: "6", maxAllowableOffset: "0.00001",
    resultOffset: String(o), resultRecordCount: "1000", orderByFields: "OBJECTID", f: "json" });
  return relay(request, ctx, new Request(url.origin + `/api/nfhl?x=${x}&y=${y}&o=${o}`), NFHL + "/28/query?" + q, 30 * 86400,
    (b) => /"features"/.test(b) && !/^\s*\{\s*"error"/.test(b));
}
export function tileBox(z, x, y) {   // Web Mercator bounds of a map tile
  const n = 2 ** z, R = 20037508.342789244, sz = 2 * R / n;
  return [-R + x * sz, R - (y + 1) * sz, -R + (x + 1) * sz, R - y * sz];
}
async function nfhlTile(request, url, ctx) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const m = url.pathname.match(/^\/api\/nfhl\/tile\/(\d+)\/(\d+)\/(\d+)\.png$/);
  if (!m) return json({ error: "bad tile" }, 400);
  const z = +m[1], x = +m[2], y = +m[3];
  if (z < 12 || z > 18 || x >= 2 ** z || y >= 2 ** z) return json({ error: "zoom 12 to 18 only" }, 400);
  const key = new Request(url.origin + `/api/nfhl/tile/${z}/${x}/${y}.png`), cache = caches.default, hit = await cache.match(key);
  if (hit) return hit;
  // FEMA draws layer 28 only at 1:50,000 and closer, and the server works out the scale from the box, the image size and
  // the dpi. At zoom 14 a 256 px tile at 96 dpi is about 1:36,000; for zooms 12 and 13 a lower dpi keeps the same scale.
  const dpi = z >= 14 ? 96 : 96 / 2 ** (14 - z);
  const q = new URLSearchParams({ bbox: tileBox(z, x, y).map((v) => v.toFixed(2)).join(","), bboxSR: "3857", imageSR: "3857", size: "256,256", dpi: String(dpi),
    format: "png32", transparent: "true", layers: "show:28", f: "image" });
  let up;
  try { up = await fetch(NFHL + "/export?" + q, { headers: { "user-agent": "UziWx (personal, non-commercial weather site)" } }); }
  catch (e) { return new Response("upstream unreachable", { status: 502 }); }
  const ok = up.ok && /^image\//.test(up.headers.get("content-type") || "");
  const res = new Response(ok ? up.body : "flood map tile failed", { status: ok ? 200 : 502, headers: {
    "content-type": ok ? "image/png" : "text/plain", "x-content-type-options": "nosniff", "cache-control": ok ? "public, max-age=2592000" : "no-store" } });
  if (ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// ---------- invite-only lab (/lab/), behind Cloudflare Access ----------
// Cloudflare Access signs in visitors before a request reaches this Worker and adds a signed token
// (Cf-Access-Jwt-Assertion). The lab is served only when that token is present, so if the Access
// application is ever removed or misconfigured the lab locks instead of opening. With ACCESS_TEAM and
// ACCESS_AUD set (wrangler.jsonc vars), the token's signature, audience and expiry are checked too.
function labPath(url) {
  let p = url.pathname;
  try { p = decodeURIComponent(p); } catch { /* keep raw */ }
  p = p.toLowerCase().replace(/\/{2,}/g, "/");
  return p === "/lab" || p.startsWith("/lab/");
}
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
let jwksCache = { at: 0, keys: null, team: "" };
async function accessKeys(team) {
  if (jwksCache.keys && jwksCache.team === team && Date.now() - jwksCache.at < 3600e3) return jwksCache.keys;
  const r = await fetch(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("certs " + r.status);
  jwksCache = { at: Date.now(), keys: (await r.json()).keys || [], team };
  return jwksCache.keys;
}
export async function verifyAccess(token, env, now = Date.now()) {
  if (!token) return { ok: false, why: "no Access token" };
  if (!env.ACCESS_TEAM || !env.ACCESS_AUD) return { ok: true, why: "token present (signature check off: set ACCESS_TEAM and ACCESS_AUD)" };
  try {
    const [h, p, sig] = token.split(".");
    const head = JSON.parse(new TextDecoder().decode(b64u(h))), body = JSON.parse(new TextDecoder().decode(b64u(p)));
    if (head.alg !== "RS256") return { ok: false, why: "bad algorithm" };
    const jwk = (await accessKeys(env.ACCESS_TEAM)).find((k) => k.kid === head.kid);
    if (!jwk) return { ok: false, why: "unknown key" };
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(sig), new TextEncoder().encode(h + "." + p));
    if (!good) return { ok: false, why: "bad signature" };
    const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
    if (!aud.includes(env.ACCESS_AUD)) return { ok: false, why: "wrong audience" };
    if (body.exp && body.exp * 1000 < now) return { ok: false, why: "expired" };
    if (body.iss && body.iss !== `https://${env.ACCESS_TEAM}.cloudflareaccess.com`) return { ok: false, why: "wrong issuer" };
    return { ok: true, email: body.email || "" };
  } catch (e) {
    return { ok: false, why: "unreadable token" };
  }
}
const PRIVATE = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff" };
function labLocked(why) {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Atmorisk lab: invite only</title><link rel="stylesheet" href="/css/styles.css"></head>
<body style="display:grid;place-items:center;min-height:100vh;padding:24px"><main style="max-width:520px"><h1>Atmorisk lab is invite only</h1>
<p class="muted">The lab holds the exposure overlay and other tools in testing. Access is by invitation. If you have one, open this page again and sign in with the email address you were invited with.</p>
<p><a href="/">Back to the public map</a></p><p class="muted small">(${why.replace(/[<>&]/g, "")})</p></main></body></html>`, { status: 403, headers: { "content-type": "text/html; charset=utf-8", ...PRIVATE } });
}
async function lab(request, url, env) {
  const v = await verifyAccess(request.headers.get("cf-access-jwt-assertion"), env);
  if (!v.ok) return labLocked(v.why);
  const p = url.pathname.toLowerCase();
  if (p === "/lab") return Response.redirect(url.origin + "/lab/", 301);
  if (p === "/lab/" || p === "/lab/index.html") {
    // The lab is the public map plus the lab scripts: same page, base set to the site root.
    const asset = await env.ASSETS.fetch(new Request(url.origin + "/index.html")), page = await asset.text();
    const html = page
      .replace("<head>", '<head>\n<base href="/">')
      .replace("</head>", '<link rel="stylesheet" href="/lab/exposure.css">\n<meta name="robots" content="noindex, nofollow">\n</head>')
      .replace("<body>", '<body class="lab">')
      .replace("</body>", '<script src="/lab/exposure.js"></script>\n</body>');
    const h = new Headers(asset.headers);   // keeps the site's security headers (CSP and others from _headers)
    h.delete("content-length"); h.delete("etag"); h.set("content-type", "text/html; charset=utf-8");
    Object.entries(PRIVATE).forEach(([k, val]) => h.set(k, val));
    return new Response(html, { headers: h });
  }
  const res = await env.ASSETS.fetch(request);
  const h = new Headers(res.headers); Object.entries(PRIVATE).forEach(([k, val]) => h.set(k, val));
  return new Response(res.body, { status: res.status, headers: h });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (labPath(url)) return lab(request, url, env);
    if (url.pathname.startsWith("/api/acis/")) return acis(request, url, ctx);
    if (url.pathname === "/api/era5") return era5(request, url, env);
    if (url.pathname === "/api/dat") return dat(request, url, ctx);
    if (url.pathname === "/api/jma") return jma(request, url, ctx);
    if (url.pathname === "/api/gdacs") return gdacs(request, url, ctx);
    if (url.pathname === "/api/nws-alerts") return nwsAlerts(request, url, ctx);
    if (url.pathname === "/api/nws-zones") return nwsZones(request, url, ctx);
    if (url.pathname === "/api/iem-lsr") return iemLsr(request, url, ctx);
    if (url.pathname === "/api/spc-reports") return spcReports(request, url, ctx);
    if (url.pathname.startsWith("/api/iem/")) return iemTile(request, url, ctx);
    if (url.pathname === "/api/nfhl") return nfhl(request, url, ctx);
    if (url.pathname.startsWith("/api/nfhl/tile/")) return nfhlTile(request, url, ctx);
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
