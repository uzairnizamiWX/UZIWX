/* Atmorisk lab: exposure overlay worker (module). Reads location files in the visitor's browser
   (CSV/TSV, Excel .xlsx, zipped point shapefiles, Parquet), or makes a synthetic global portfolio,
   keeps locations in compact typed arrays (1 to 10 million), and answers map and hazard queries.
   No network code: files never leave the browser. Parquet via hyparquet (MIT, lab/vendor). */
import { parquetMetadataAsync, parquetRead, parquetSchema, compressors } from "./vendor/hyparquet.js";

// ---------- column detection (OED-style and other common location headers) ----------
var ALIASES = {
  lat: ["latitude", "lat", "y", "ycoord", "geolat", "latdd"],
  lon: ["longitude", "lon", "long", "lng", "x", "xcoord", "geolon", "londd"],
  id: ["locnumber", "locnum", "locid", "locationid", "locationnumber", "locno", "siteid", "sitenumber", "id", "fdid"],
  name: ["locname", "locationname", "sitename", "buildingname", "propertyname", "locationdescription", "name"],
  acc: ["accnumber", "accountnumber", "account", "accountname", "insured", "insuredname", "accname"],
  addr: ["streetaddress", "address", "address1", "addr", "street", "locaddress"],
  city: ["city", "cityname", "town"],
  st: ["areacode", "state", "statecode", "province", "st", "stateprovince"],
  zip: ["postalcode", "zip", "zipcode", "postcode"],
  ctry: ["countrycode", "country", "countryiso", "iso2", "ctry"],
  cons: ["constructioncode", "construction", "constcode", "constructionclass", "constructiontype", "bldgtype", "cons"],
  occ: ["occupancycode", "occupancy", "occtype", "occupancytype", "occupancydescription", "occ"],
  stories: ["numberofstoreys", "numberofstories", "numstories", "numstoreys", "stories", "storeys", "floors", "nostories", "numstory"],
  year: ["yearbuilt", "yrbuilt", "yearblt", "yrblt", "medyrblt", "builtyear"],
  bldg: ["buildingtiv", "buildingvalue", "bldgvalue", "bldgtiv", "building", "valstruct", "buildingreplacementvalue", "bldgval"],
  cont: ["contentstiv", "contentsvalue", "contents", "conttiv", "valcont", "contentvalue", "contval"],
  bi: ["bitiv", "bivalue", "businessinterruption", "timeelement", "timeelementvalue", "bi", "tetiv"],
  tiv: ["tiv", "totaltiv", "totalvalue", "totalinsuredvalue", "totalinsurablevalue", "totaltivusd"]
};
var TEXT_KEYS = ["id", "name", "acc", "addr", "city", "st", "zip"];   // kept out of memory for big files; read back on demand
var NUM_KEYS = ["lat", "lon", "bldg", "cont", "bi", "tiv", "year", "stories", "cons", "occ", "ctry"];
function norm(h) { return String(h || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
function detect(headers) {
  var m = {}, used = {};
  Object.keys(ALIASES).forEach(function (k) {
    for (var a = 0; a < ALIASES[k].length && m[k] == null; a++) {
      for (var i = 0; i < headers.length; i++) if (!used[i] && norm(headers[i]) === ALIASES[k][a]) { m[k] = i; used[i] = 1; break; }
    }
  });
  return m;
}
function progress(pct, what) { self.postMessage({ type: "progress", pct: Math.round(pct), what: what }); }

// ---------- readers ----------
function sniffDelim(line) {
  var best = ",", n = -1;
  [",", "\t", ";", "|"].forEach(function (d) { var c = line.split(d).length; if (c > n) { n = c; best = d; } });
  return best;
}
// Calls row(cells) for each record; handles quotes, doubled quotes and CRLF.
function csvEach(text, delim, row, limit) {
  var i = 0, n = text.length, cell = "", cells = [], q = false, count = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  for (; i < n; i++) {
    var c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { cells.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      cells.push(cell); cell = "";
      if (cells.length > 1 || cells[0] !== "") { row(cells); if (limit && ++count >= limit) return; }
      cells = [];
    } else cell += c;
  }
  if (cell !== "" || cells.length) { cells.push(cell); row(cells); }
}

// Zip: read the central directory and inflate entries with the browser's own DecompressionStream.
function zipEntries(buf) {
  var dv = new DataView(buf), u8 = new Uint8Array(buf), eocd = -1;
  for (var i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip file");
  var cnt = dv.getUint16(eocd + 10, true), off = dv.getUint32(eocd + 16, true), out = {};
  for (var k = 0; k < cnt; k++) {
    if (dv.getUint32(off, true) !== 0x02014b50) break;
    var method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true), nlen = dv.getUint16(off + 28, true),
      xlen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true), loc = dv.getUint32(off + 42, true);
    var name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nlen));
    out[name] = { method: method, csize: csize, loc: loc };
    off += 46 + nlen + xlen + clen;
  }
  return out;
}
function zipRead(buf, e) {
  var dv = new DataView(buf), start = e.loc + 30 + dv.getUint16(e.loc + 26, true) + dv.getUint16(e.loc + 28, true);
  var data = new Uint8Array(buf, start, e.csize);
  if (e.method === 0) return Promise.resolve(data.slice().buffer);
  if (e.method !== 8) return Promise.reject(new Error("unsupported zip compression"));
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
}
function findEntry(ents, re) { var k = Object.keys(ents).filter(function (n) { return re.test(n) && !/__MACOSX/.test(n); }); return k.length ? k[0] : null; }
var dec = function (b) { return new TextDecoder().decode(b); };
function xmlText(s) { return s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"); }
function colIndex(ref) { var m = /^([A-Z]+)/.exec(ref), n = 0; for (var i = 0; i < m[1].length; i++) n = n * 26 + m[1].charCodeAt(i) - 64; return n - 1; }

// Excel: the first worksheet as rows of cell text.
function xlsxRows(buf, row, limit) {
  var ents = zipEntries(buf);
  var wbName = findEntry(ents, /^xl\/workbook\.xml$/), relName = findEntry(ents, /^xl\/_rels\/workbook\.xml\.rels$/), ssName = findEntry(ents, /^xl\/sharedStrings\.xml$/);
  if (!wbName) throw new Error("this .xlsx has no workbook (try saving it again from Excel, or export CSV)");
  return Promise.all([zipRead(buf, ents[wbName]), relName ? zipRead(buf, ents[relName]) : null, ssName ? zipRead(buf, ents[ssName]) : null]).then(function (r) {
    var wb = dec(r[0]), rels = r[1] ? dec(r[1]) : "", sst = [];
    if (r[2]) dec(r[2]).replace(/<si>([\s\S]*?)<\/si>/g, function (_, x) { var t = []; x.replace(/<t[^>]*>([\s\S]*?)<\/t>/g, function (__, y) { t.push(y); }); sst.push(xmlText(t.join(""))); return ""; });
    var first = /<sheet [^>]*r:id="([^"]+)"/.exec(wb), target = null;
    if (first && rels) { var re = new RegExp('<Relationship [^>]*Id="' + first[1] + '"[^>]*Target="([^"]+)"'), mm = re.exec(rels) || new RegExp('Target="([^"]+)"[^>]*Id="' + first[1] + '"').exec(rels); if (mm) target = mm[1].replace(/^\/?xl\//, ""); }
    var shName = target ? findEntry(ents, new RegExp("^xl/" + target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$")) : findEntry(ents, /^xl\/worksheets\/sheet1\.xml$/);
    if (!shName) shName = findEntry(ents, /^xl\/worksheets\/sheet\d+\.xml$/);
    return zipRead(buf, ents[shName]).then(function (b) {
      var xml = dec(b), count = 0, rx = /<row[^>]*>([\s\S]*?)<\/row>/g, m;
      while ((m = rx.exec(xml))) {
        var cells = [], cx = /<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, c;
        while ((c = cx.exec(m[1]))) {
          var attrs = c[1], body = c[2] || "", ref = /r="([A-Z]+)\d*"/.exec(attrs), t = (/t="([^"]+)"/.exec(attrs) || [])[1], v = /<v>([\s\S]*?)<\/v>/.exec(body), val = "";
          if (t === "s" && v) val = sst[+v[1]] || "";
          else if (t === "inlineStr") val = xmlText((/<is>([\s\S]*?)<\/is>/.exec(body) || ["", ""])[1]);
          else if (v) val = xmlText(v[1]);
          cells[ref ? colIndex(ref[1]) : cells.length] = val;
        }
        for (var i = 0; i < cells.length; i++) if (cells[i] == null) cells[i] = "";
        if (cells.length) { row(cells); if (limit && ++count >= limit) break; }
      }
    });
  });
}

// Zipped shapefile: points only (Point, PointZ, PointM; first point of MultiPoint), attributes from the .dbf.
function shpRows(buf, row, limit) {
  var ents = zipEntries(buf), shp = findEntry(ents, /\.shp$/i), dbf = findEntry(ents, /\.dbf$/i), prj = findEntry(ents, /\.prj$/i);
  if (!shp) throw new Error("no .shp inside the zip");
  return Promise.all([zipRead(buf, ents[shp]), dbf ? zipRead(buf, ents[dbf]) : null, prj ? zipRead(buf, ents[prj]) : null]).then(function (r) {
    if (r[2] && /PROJCS/i.test(dec(r[2]))) throw new Error("this shapefile is in a projected coordinate system; please export it in WGS84 (EPSG:4326) longitude/latitude");
    var dv = new DataView(r[0]), pts = [], off = 100, len = r[0].byteLength;
    while (off + 8 <= len) {
      var clen = dv.getInt32(off + 4, false) * 2, type = dv.getInt32(off + 8, true), p = null;
      if (type === 1 || type === 11 || type === 21) p = [dv.getFloat64(off + 12, true), dv.getFloat64(off + 20, true)];
      else if ((type === 8 || type === 18 || type === 28) && dv.getInt32(off + 44, true) > 0) p = [dv.getFloat64(off + 48, true), dv.getFloat64(off + 56, true)];
      pts.push(p); off += 8 + clen;
    }
    var fields = [], recs = [];
    if (r[1]) {
      var d = new DataView(r[1]), u = new Uint8Array(r[1]), nrec = d.getUint32(4, true), hlen = d.getUint16(8, true), rlen = d.getUint16(10, true);
      for (var fo = 32; fo < hlen - 1 && u[fo] !== 0x0d; fo += 32) fields.push({ name: dec(u.subarray(fo, fo + 11)).replace(/\0.*$/, "").trim(), len: u[fo + 16] });
      for (var k = 0; k < nrec; k++) {
        var base = hlen + k * rlen + 1, vals = [], at = base;
        fields.forEach(function (f) { vals.push(dec(u.subarray(at, at + f.len)).trim()); at += f.len; });
        recs.push(vals);
      }
    }
    row(["_lon", "_lat"].concat(fields.map(function (f) { return f.name; })));
    for (var i = 0, n = 0; i < pts.length; i++) {
      if (!pts[i]) continue;
      row([String(pts[i][0]), String(pts[i][1])].concat(recs[i] || []));
      if (limit && ++n >= limit) break;
    }
  });
}
function readRows(file, buf, row, limit) {
  var name = (file || "").toLowerCase();
  if (/\.xlsx$/.test(name)) return xlsxRows(buf, row, limit);
  if (/\.xls$/.test(name)) return Promise.reject(new Error("old .xls files cannot be read; save as .xlsx or CSV"));
  if (/\.zip$/.test(name)) return shpRows(buf, row, limit);
  var text = dec(buf), nl = text.indexOf("\n"), delim = sniffDelim(text.slice(0, nl < 0 ? 2000 : nl));
  csvEach(text, delim, row, limit);
  return Promise.resolve();
}

// ---------- the portfolio in memory: compact typed arrays, sized for up to about 10 million locations ----------
var P = null, SRC = null;
function num(s) { if (s == null) return NaN; if (typeof s === "number") return s; if (typeof s === "bigint") return Number(s); s = String(s).replace(/[$,\s£€]/g, ""); if (s === "") return NaN; return +s; }
function Dict() { return { idx: Object.create(null), list: [] }; }
function dictAdd(d, v) { v = v == null ? "" : String(v).trim(); if (!v) v = "Unknown"; var i = d.idx[v]; if (i == null) { if (d.list.length >= 65535) return 65535; i = d.idx[v] = d.list.length; d.list.push(v); } return i; }
function alloc(n) {
  return { n: n, lon: new Float32Array(n), lat: new Float32Array(n), bldg: new Float32Array(n), cont: new Float32Array(n), bi: new Float32Array(n),
    year: new Int16Array(n), stories: new Uint8Array(n), cons: new Uint16Array(n), occ: new Uint16Array(n), ctry: new Uint16Array(n),
    consD: Dict(), occD: Dict(), ctryD: Dict(), rowOf: null, skipped: 0, splitKnown: true };
}
function tiv(i) { return P.bldg[i] + P.cont[i] + P.bi[i]; }
// Put one location's values in slot j. If the file has only a total, it is kept in the building slot.
function setVals(p, j, lat, lon, b, c, bi, t, y, s) {
  p.lat[j] = lat; p.lon[j] = lon > 180 ? lon - 360 : lon;
  b = b > 0 ? b : 0; c = c > 0 ? c : 0; bi = bi > 0 ? bi : 0;
  if (!(b + c + bi > 0) && t > 0) b = t;
  p.bldg[j] = b; p.cont[j] = c; p.bi[j] = bi;
  p.year[j] = y > 1500 && y < 2200 ? y : 0; p.stories[j] = s > 0 && s < 256 ? Math.round(s) : 0;
}
function validLL(lat, lon) { return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 360 && !(lat === 0 && lon === 0); }
// Drop rows without usable coordinates (in place), remembering each kept location's original row.
function compact(p, valid) {
  var j = 0, rowOf = new Uint32Array(p.n), keys = ["lon", "lat", "bldg", "cont", "bi", "year", "stories", "cons", "occ", "ctry"];
  for (var i = 0; i < p.n; i++) {
    if (!valid[i]) continue;
    if (j !== i) for (var k = 0; k < keys.length; k++) p[keys[k]][j] = p[keys[k]][i];
    rowOf[j++] = i;
  }
  p.skipped = p.n - j; p.n = j;
  if (p.skipped) { keys.forEach(function (k) { p[k] = p[k].subarray(0, j); }); p.rowOf = rowOf.subarray(0, j); }
}
function finishLoad(p) {
  // spatial index: locations sorted by 1-degree cell (counting sort), with each cell's start offset
  var n = p.n, start = new Int32Array(64801), idx = new Uint32Array(n), cell = new Uint16Array(n);
  for (var i = 0; i < n; i++) { var c = Math.min(359, Math.max(0, Math.floor(p.lon[i] + 180))) + 360 * Math.min(179, Math.max(0, Math.floor(p.lat[i] + 90))); cell[i] = c; start[c + 1]++; }
  for (var k = 1; k <= 64800; k++) start[k] += start[k - 1];
  var fill = start.slice(0, 64800);
  for (var m = 0; m < n; m++) idx[fill[cell[m]]++] = m;
  p.cellStart = start; p.cellIdx = idx; p.seen = new Uint8Array(n);
  return p;
}
function eachInBox(b, fn) {
  var x0 = Math.max(0, Math.floor(b[0] + 180)), x1 = Math.min(359, Math.floor(b[2] + 180)), y0 = Math.max(0, Math.floor(b[1] + 90)), y1 = Math.min(179, Math.floor(b[3] + 90));
  for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) {
    var c = x + 360 * y, e = P.cellStart[c + 1];
    for (var k = P.cellStart[c]; k < e; k++) { var j = P.cellIdx[k], lo = P.lon[j], la = P.lat[j]; if (lo >= b[0] && lo <= b[2] && la >= b[1] && la <= b[3]) fn(j); }
  }
}

// ---------- loading: rows (CSV, Excel, shapefile) ----------
function loadRows(mapping, rows) {
  var n = rows.length, p = alloc(n), m = mapping, valid = new Uint8Array(n), keepText = n <= 1500000;
  var text = keepText ? TEXT_KEYS.filter(function (k) { return m[k] != null; }) : [];
  var g = function (r, k) { return m[k] == null ? undefined : r[m[k]]; };
  p.splitKnown = m.bldg != null || m.cont != null || m.bi != null;
  var info = keepText ? new Array(n) : null;
  for (var i = 0; i < n; i++) {
    var r = rows[i], lat = num(g(r, "lat")), lon = num(g(r, "lon"));
    if (!validLL(lat, lon)) continue;
    valid[i] = 1;
    setVals(p, i, lat, lon, num(g(r, "bldg")), num(g(r, "cont")), num(g(r, "bi")), num(g(r, "tiv")), num(g(r, "year")), num(g(r, "stories")));
    p.cons[i] = dictAdd(p.consD, g(r, "cons")); p.occ[i] = dictAdd(p.occD, g(r, "occ")); p.ctry[i] = dictAdd(p.ctryD, g(r, "ctry"));
    if (info) { var o = {}; for (var t = 0; t < text.length; t++) { var v = g(r, text[t]); if (v != null && v !== "") o[text[t]] = String(v); } info[i] = o; }
    if ((i & 262143) === 0) progress(60 + 35 * i / n, "Building the map");
  }
  compact(p, valid);
  SRC = { kind: "rows", info: info };
  return finishLoad(p);
}

// ---------- loading: Parquet (read in pieces straight from the file; text columns stay in the file) ----------
function pqFile(file) { return { byteLength: file.size, slice: function (s, e) { return file.slice(s, e).arrayBuffer(); } }; }
async function pqOpen(file) {
  var f = pqFile(file), md = await parquetMetadataAsync(f), names = parquetSchema(md).children.map(function (c) { return c.element.name; }), sample = [];
  await parquetRead({ file: f, metadata: md, compressors: compressors, rowStart: 0, rowEnd: 5, onComplete: function (rows) { sample = rows.map(function (r) { return r.map(function (v) { return v == null ? "" : typeof v === "bigint" ? String(v) : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : v; }); }); } });
  SRC = { kind: "parquet", file: f, md: md, names: names, rows: Number(md.num_rows) };
  return { headers: names, sample: sample, rows: Number(md.num_rows) };
}
async function pqLoad(mapping) {
  var n = SRC.rows, p = alloc(n), m = mapping, cols = {}, names = SRC.names, lat = new Float64Array(n).fill(NaN), lon = new Float64Array(n).fill(NaN);
  var tot = null, done = 0, want = NUM_KEYS.filter(function (k) { return m[k] != null; });
  if (m.tiv != null && m.bldg == null && m.cont == null && m.bi == null) tot = new Float32Array(n);
  p.splitKnown = m.bldg != null || m.cont != null || m.bi != null;
  want.forEach(function (k) { cols[names[m[k]]] = (cols[names[m[k]]] || []).concat(k); });
  var total = Object.keys(cols).length * n;
  await parquetRead({ file: SRC.file, metadata: SRC.md, compressors: compressors, columns: Object.keys(cols), onChunk: function (ch) {
    var d = ch.columnData, s = ch.rowStart, ks = cols[ch.columnName] || [];
    ks.forEach(function (k) {
      var i, v;
      if (k === "lat") for (i = 0; i < d.length; i++) lat[s + i] = num(d[i]);
      else if (k === "lon") for (i = 0; i < d.length; i++) lon[s + i] = num(d[i]);
      else if (k === "cons" || k === "occ" || k === "ctry") { var D = p[k + "D"], A = p[k]; for (i = 0; i < d.length; i++) A[s + i] = dictAdd(D, d[i]); }
      else if (k === "year") for (i = 0; i < d.length; i++) { v = num(d[i]); p.year[s + i] = v > 1500 && v < 2200 ? v : 0; }
      else if (k === "stories") for (i = 0; i < d.length; i++) { v = num(d[i]); p.stories[s + i] = v > 0 && v < 256 ? Math.round(v) : 0; }
      else if (k === "tiv") { if (tot) for (i = 0; i < d.length; i++) { v = num(d[i]); tot[s + i] = v > 0 ? v : 0; } }
      else { var T = p[k]; for (i = 0; i < d.length; i++) { v = num(d[i]); T[s + i] = v > 0 ? v : 0; } }
    });
    done += d.length; if ((done & 1048575) < d.length) progress(5 + 85 * done / total, "Reading the file");
  } });
  var valid = new Uint8Array(n);
  for (var i = 0; i < n; i++) {
    if (!validLL(lat[i], lon[i])) continue;
    valid[i] = 1; p.lat[i] = lat[i]; p.lon[i] = lon[i] > 180 ? lon[i] - 360 : lon[i];
    if (tot) p.bldg[i] = tot[i];
  }
  lat = lon = tot = null;
  progress(92, "Building the map");
  compact(p, valid);
  SRC.mapping = m;
  return finishLoad(p);
}

// ---------- synthetic global sample: every value comes from the row number, so any row can be rebuilt ----------
function hash(a, b) { var h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15; return (h >>> 0) / 4294967296; }
function gauss(i, k) { return Math.sqrt(-2 * Math.log(hash(i, k) + 1e-12)) * Math.cos(6.283185307 * hash(i, k + 1)); }
// Cities and their land / built-up grids come from lab/data/metros.json (Natural Earth 1:10m, about 1 km cells;
// see scripts/exposure/build_metro_masks.py). Each entry: [city, country, area, lat, lon, weight, value factor, grid].
var METROS = null, CUM_M = null;
async function inflate(b64) { var bin = Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); }); return new Uint8Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()); }
async function loadMetros() {
  if (METROS) return;
  var j = await (await fetch(new URL("./data/metros.json", import.meta.url))).json(), out = [];
  for (var k = 0; k < j.cities.length; k++) {
    var c = j.cities[k], g = c.grid, cells = await inflate(g.deflate), urb = [], land = [];
    for (var q = 0; q < cells.length; q++) { if (cells[q] >= 1) land.push(q); if (cells[q] === 2) urb.push(q); }
    out.push([c.city, c.cc, c.area, c.lat, c.lon, c.w, c.f, { lat1: g.lat1, lon0: g.lon0, step: g.step, nx: g.nx, ny: g.ny, cells: cells, urb: Uint32Array.from(urb), land: Uint32Array.from(land) }]);
  }
  METROS = out; CUM_M = []; var t = 0; METROS.forEach(function (m) { t += m[5]; CUM_M.push(t); }); CUM_M.tot = t;
}
// A spot on land near the city: tries a spread around the centre and keeps the first try that lands on the
// wanted kind of cell (built-up, or any land for warehouses and plants); otherwise a random cell of that kind.
function placeIn(m, i, sp, wantUrban) {
  var g = m[7], need = wantUrban && g.urb.length >= 30 ? 2 : 1;
  for (var t = 0; t < 24; t++) {
    var s2 = sp * (1 + t / 8), la = m[3] + gauss(i, 40 + 2 * t) * s2 * 0.8, lo = m[4] + gauss(i, 90 + 2 * t) * s2;
    var r = Math.floor((g.lat1 - la) / g.step), c = Math.floor((lo - g.lon0) / g.step);
    if (r >= 0 && r < g.ny && c >= 0 && c < g.nx && g.cells[r * g.nx + c] >= need) return [la, lo];
  }
  var list = need === 2 ? g.urb : g.land.length ? g.land : null;
  if (!list) return [m[3], m[4]];
  var q = list[Math.floor(hash(i, 150) * list.length)], rr = Math.floor(q / g.nx), cc = q % g.nx;
  return [g.lat1 - (rr + hash(i, 151)) * g.step, g.lon0 + (cc + hash(i, 152)) * g.step];
}
var OCCS = [["Office", 9e6, 0.6, 0.35, 2, 12, 16], ["Retail", 3e6, 0.9, 0.25, 1, 2, 18], ["Warehouse", 7e6, 1.2, 0.15, 1, 1, 14], ["Light manufacturing", 8e6, 1, 0.3, 1, 2, 10], ["Restaurant", 1.2e6, 0.5, 0.3, 1, 1, 8],
  ["Hotel", 15e6, 0.4, 0.4, 3, 20, 6], ["Apartments", 12e6, 0.2, 0.1, 2, 15, 14], ["Hospital", 40e6, 0.8, 0.4, 3, 10, 3], ["School", 10e6, 0.3, 0.05, 1, 3, 6], ["Data center", 25e6, 1.2, 0.5, 1, 2, 2]];
var CONS = ["Wood frame", "Joisted masonry", "Non-combustible", "Masonry non-combustible", "Modified fire resistive", "Fire resistive"];
var COMPANY = ["Northwind", "Bluepeak", "Harborline", "Crescent", "Summit Ridge", "Ironwood", "Silverleaf", "Redstone", "Clearwater", "Granite Bay", "Lumen", "Orchard", "Meridian", "Pinecrest", "Starling", "Tidewater"];
var KIND = { Office: "Offices", Retail: "Store", Warehouse: "Distribution Centre", "Light manufacturing": "Plant", Restaurant: "Restaurant", Hotel: "Hotel", Apartments: "Residences", Hospital: "Medical Centre", School: "Academy", "Data center": "Data Centre" };
var CUM_O = [];
(function () { var t = 0; OCCS.forEach(function (o) { t += o[6]; CUM_O.push(t); }); CUM_O.tot = t; })();
var OUTSKIRTS = { Warehouse: 0.45, "Light manufacturing": 0.45, "Data center": 0.5, School: 0.15, Hospital: 0.05 };
function pickCum(cum, u) { var x = u * cum.tot, lo = 0, hi = cum.length - 1; while (lo < hi) { var mid = (lo + hi) >> 1; if (cum[mid] < x) lo = mid + 1; else hi = mid; } return lo; }
function sampleCore(i) {
  var m = METROS[pickCum(CUM_M, hash(i, 1))], oi = pickCum(CUM_O, hash(i, 2)), o = OCCS[oi], sp = 0.08 + 0.22 * hash(i, 3);
  var ll = placeIn(m, i, sp, hash(i, 5) >= (OUTSKIRTS[o[0]] || 0.08)), lat = ll[0], lon = ll[1];
  var st = o[4] + Math.floor(Math.pow(hash(i, 8), 2) * (o[5] - o[4] + 1));
  var bv = Math.round(o[1] * m[6] * Math.exp(0.75 * gauss(i, 9)) / 1000) * 1000, cv = Math.round(bv * o[2] * (0.6 + 0.8 * hash(i, 11)) / 1000) * 1000, bi = Math.round(bv * o[3] * (0.5 + hash(i, 12)) / 1000) * 1000;
  var yr = Math.min(2025, Math.round(1950 + 75 * Math.pow(hash(i, 13), 0.8) - (hash(i, 14) < 0.08 ? 40 * hash(i, 15) : 0)));
  var u = hash(i, 16), cons = st >= 7 ? (u < 0.6 ? 5 : 4) : st >= 3 ? [3, 2, 4, 1][Math.floor(u * 4)] : [0, 1, 2, 3, 0][Math.floor(u * 5)];
  return { m: m, o: o, lat: lat, lon: lon, st: st, bv: bv, cv: cv, bi: bi, yr: yr, cons: CONS[cons] };
}
var STREETS = ["Main St", "Harbour Rd", "Market St", "Commerce Dr", "Industrial Way", "Park Ave", "River Rd", "Station Rd", "King St", "Lakeview Dr"];
function sampleText(i) {
  var c = sampleCore(i), co = COMPANY[Math.floor(hash(i, 20) * COMPANY.length)];
  return { id: "SAMPLE-" + String(i + 1).padStart(8, "0"), name: co + " " + KIND[c.o[0]] + " " + c.m[0] + " " + (1 + Math.floor(hash(i, 21) * 99)), acc: co + " Holdings",
    addr: (10 + Math.floor(hash(i, 22) * 9900)) + " " + STREETS[Math.floor(hash(i, 23) * STREETS.length)], city: c.m[0], st: c.m[2], zip: "", core: c };
}
function makeSample(n) {
  var p = alloc(n);
  CONS.forEach(function (c) { dictAdd(p.consD, c); }); OCCS.forEach(function (o) { dictAdd(p.occD, o[0]); });
  for (var i = 0; i < n; i++) {
    var c = sampleCore(i);
    setVals(p, i, c.lat, c.lon, c.bv, c.cv, c.bi, 0, c.yr, c.st);
    p.cons[i] = p.consD.idx[c.cons]; p.occ[i] = p.occD.idx[c.o[0]]; p.ctry[i] = dictAdd(p.ctryD, c.m[1]);
    if ((i & 262143) === 0) progress(5 + 85 * i / n, "Making " + n.toLocaleString() + " locations");
  }
  SRC = { kind: "sample", n: n };
  progress(92, "Building the map");
  return finishLoad(p);
}
function sampleCsv(n) {
  var rows = ["LocNumber,LocName,AccNumber,StreetAddress,City,AreaCode,PostalCode,CountryCode,Latitude,Longitude,ConstructionCode,OccupancyCode,NumberOfStoreys,YearBuilt,BuildingTIV,ContentsTIV,BITIV"];
  var q = function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  for (var i = 0; i < n; i++) { var t = sampleText(i), c = t.core; rows.push([t.id, t.name, t.acc, t.addr, t.city, t.st, t.zip, c.m[1], c.lat.toFixed(5), c.lon.toFixed(5), c.cons, c.o[0], c.st, c.yr, c.bv, c.cv, c.bi].map(q).join(",")); }
  return rows.join("\n");
}

// ---------- text for one location (name, address): from memory, the Parquet file, or rebuilt for the sample ----------
async function textOf(i) {
  var row = P.rowOf ? P.rowOf[i] : i;
  if (SRC.kind === "sample") return sampleText(row);
  if (SRC.kind === "rows") return (SRC.info && SRC.info[row]) || {};
  if (SRC.kind === "parquet") {
    var keys = TEXT_KEYS.filter(function (k) { return SRC.mapping[k] != null; }), out = {};
    if (!keys.length) return out;
    await parquetRead({ file: SRC.file, metadata: SRC.md, compressors: compressors, columns: keys.map(function (k) { return SRC.names[SRC.mapping[k]]; }), rowStart: row, rowEnd: row + 1,
      onComplete: function (rows) { var r = rows[0] || []; keys.forEach(function (k, j) { if (r[j] != null && r[j] !== "") out[k] = String(r[j]); }); } });
    return out;
  }
  return {};
}
async function rec(i) {
  var t = await textOf(i);
  return { i: i, id: t.id || "Row " + ((P.rowOf ? P.rowOf[i] : i) + 1), name: t.name || "", acc: t.acc || "", addr: t.addr || "", city: t.city || "", st: t.st || "", zip: t.zip || "",
    lon: P.lon[i], lat: P.lat[i], tiv: tiv(i), bldg: P.bldg[i], cont: P.cont[i], bi: P.bi[i], year: P.year[i] || null, stories: P.stories[i] || null,
    cons: P.consD.list[P.cons[i]], occ: P.occD.list[P.occ[i]], ctry: P.ctryD.list[P.ctry[i]] };
}

// ---------- hexagon roll-up (pointy-top hexes in Web Mercator metres) ----------
var R = 6378137, D2R = Math.PI / 180;
function unmerc(x, y) { return [x / R / D2R, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / D2R]; }
function hexBins(s) {
  var bins = new Map(), k3 = Math.sqrt(3) / 3;
  for (var i = 0; i < P.n; i++) {
    var la = Math.max(-85, Math.min(85, P.lat[i])), mx = R * P.lon[i] * D2R, my = R * Math.log(Math.tan(Math.PI / 4 + la * D2R / 2));
    var x = (k3 * mx - my / 3) / s, z = (2 / 3 * my) / s, yy = -x - z, rx = Math.round(x), rz = Math.round(z), ry = Math.round(yy);
    var dx = Math.abs(rx - x), dy = Math.abs(ry - yy), dz = Math.abs(rz - z);
    if (dx > dy && dx > dz) rx = -ry - rz; else if (dy <= dz) rz = -rx - ry;
    var key = rx * 100000 + rz, b = bins.get(key);
    if (!b) { b = [rx, rz, 0, 0, 0, 0]; bins.set(key, b); }
    b[2]++; b[3] += P.bldg[i]; b[4] += P.cont[i]; b[5] += P.bi[i];
  }
  var feats = [];
  bins.forEach(function (b) {
    var cx = s * Math.sqrt(3) * (b[0] + b[1] / 2), cy = s * 1.5 * b[1], ring = [], t = b[3] + b[4] + b[5];
    for (var a = 0; a <= 6; a++) { var ang = (60 * a - 30) * D2R; ring.push(unmerc(cx + s * Math.cos(ang), cy + s * Math.sin(ang))); }
    feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { n: b[2], tiv: t, bldg: b[3], cont: b[4], bi: b[5], lt: Math.log10(t + 1) } });
  });
  return { type: "FeatureCollection", features: feats };
}

// ---------- geometry tests ----------
function ringContains(ring, x, y) {
  var inside = false;
  for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function polyContains(poly, x, y) { if (!ringContains(poly[0], x, y)) return false; for (var h = 1; h < poly.length; h++) if (ringContains(poly[h], x, y)) return false; return true; }
function geomBox(g) {
  var b = [180, 90, -180, -90];
  (function walk(c) { if (typeof c[0] === "number") { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(walk); })(g.coordinates);
  return b;
}
function kmBetween(lon1, lat1, lon2, lat2) {
  var dl = (lat2 - lat1) * D2R, dn = (lon2 - lon1) * D2R, a = Math.sin(dl / 2) * Math.sin(dl / 2) + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dn / 2) * Math.sin(dn / 2);
  return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
}
function kmToSegment(px, py, a, b) {
  var k = Math.cos(py * D2R), ax = (a[0] - px) * k, ay = a[1] - py, bx = (b[0] - px) * k, by = b[1] - py, dx = bx - ax, dy = by - ay;
  var t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0, x = ax + t * dx, y = ay + t * dy;
  return Math.sqrt(x * x + y * y) * 111.195;
}

// ---------- sums: totals, split, top construction / occupancy / country, and the 5 largest ----------
function Sum() { return { n: 0, bldg: 0, cont: 0, bi: 0, cons: new Float64Array(P.consD.list.length + 1), occ: new Float64Array(P.occD.list.length + 1), ctry: new Float64Array(P.ctryD.list.length + 1), top: [] }; }
function add(s, i) {
  var t = tiv(i);
  s.n++; s.bldg += P.bldg[i]; s.cont += P.cont[i]; s.bi += P.bi[i]; s.cons[P.cons[i]] += t; s.occ[P.occ[i]] += t; s.ctry[P.ctry[i]] += t;
  if (s.top.length < 5 || t > s.top[s.top.length - 1][1]) { s.top.push([i, t]); s.top.sort(function (a, b) { return b[1] - a[1]; }); if (s.top.length > 5) s.top.pop(); }
}
function tops(arr, list) { var o = []; for (var k = 0; k < list.length; k++) if (arr[k] > 0) o.push([list[k], arr[k]]); return o.sort(function (a, b) { return b[1] - a[1]; }).slice(0, 6); }
async function done(s, withRecs) {
  var out = { n: s.n, tiv: s.bldg + s.cont + s.bi, bldg: s.bldg, cont: s.cont, bi: s.bi, cons: tops(s.cons, P.consD.list), occ: tops(s.occ, P.occD.list), ctry: tops(s.ctry, P.ctryD.list), top: [] };
  if (withRecs) for (var k = 0; k < s.top.length; k++) out.top.push(await rec(s.top[k][0]));
  return out;
}
// Every location inside a set of shapes, each location counted once. Each part (polygon, point, segment)
// is searched only in its own small box, so thousands of reports or long tracks stay quick.
function scan(geoms, km, onHit) {
  var seen = P.seen, touched = [];
  var mark = function (i) { seen[i] = 1; touched.push(i); onHit(i); };
  var pad = function (b) { var py = km / 111, px = km / (111 * Math.max(0.2, Math.cos(((b[1] + b[3]) / 2) * D2R))); return [b[0] - px, b[1] - py, b[2] + px, b[3] + py]; };
  var ringBox = function (r) { var b = [180, 90, -180, -90]; for (var q = 0; q < r.length; q++) { b[0] = Math.min(b[0], r[q][0]); b[1] = Math.min(b[1], r[q][1]); b[2] = Math.max(b[2], r[q][0]); b[3] = Math.max(b[3], r[q][1]); } return b; };
  (function walk(list) {
    list.forEach(function (g) {
      if (!g) return;
      var t = g.type, c = g.coordinates;
      if (t === "GeometryCollection") return walk(g.geometries || []);
      if (!c) return;
      if (t === "Polygon" || t === "MultiPolygon") (t === "Polygon" ? [c] : c).forEach(function (poly) {
        eachInBox(ringBox(poly[0]), function (i) { if (!seen[i] && polyContains(poly, P.lon[i], P.lat[i])) mark(i); });
      });
      else if (t === "Point" || t === "MultiPoint") (t === "Point" ? [c] : c).forEach(function (pt) {
        eachInBox(pad([pt[0], pt[1], pt[0], pt[1]]), function (i) { if (!seen[i] && kmBetween(P.lon[i], P.lat[i], pt[0], pt[1]) <= km) mark(i); });
      });
      else if (t === "LineString" || t === "MultiLineString") (t === "LineString" ? [c] : c).forEach(function (line) {
        if (line.length === 1) line = [line[0], line[0]];
        for (var k = 1; k < line.length; k++) {
          var a0 = line[k - 1], a1 = line[k];
          eachInBox(pad([Math.min(a0[0], a1[0]), Math.min(a0[1], a1[1]), Math.max(a0[0], a1[0]), Math.max(a0[1], a1[1])]), function (i) { if (!seen[i] && kmToSegment(P.lon[i], P.lat[i], a0, a1) <= km) mark(i); });
        }
      });
    });
  })(geoms);
  for (var k = 0; k < touched.length; k++) seen[touched[k]] = 0;
  return touched;
}
function insideSum(geoms, km) { var s = Sum(); scan(geoms, km || 0, function (i) { add(s, i); }); return s; }

// Text (ID, name, address) for many locations at once: Parquet is read one row group at a time.
async function textMany(idx) {
  var out = new Map();
  if (SRC.kind !== "parquet") { for (var k = 0; k < idx.length; k++) out.set(idx[k], await textOf(idx[k])); return out; }
  var keys = TEXT_KEYS.filter(function (k) { return SRC.mapping[k] != null; }); if (!keys.length) return out;
  var rows = idx.map(function (i) { return [P.rowOf ? P.rowOf[i] : i, i]; }).sort(function (a, b) { return a[0] - b[0]; });
  var start = 0, groups = SRC.md.row_groups.map(function (g) { var r = [start, start + Number(g.num_rows)]; start = r[1]; return r; }), j = 0;
  for (var gi = 0; gi < groups.length && j < rows.length; gi++) {
    var g = groups[gi]; if (rows[j][0] >= g[1]) continue;
    var want = []; while (j < rows.length && rows[j][0] < g[1]) want.push(rows[j++]);
    await parquetRead({ file: SRC.file, metadata: SRC.md, compressors: compressors, columns: keys.map(function (k) { return SRC.names[SRC.mapping[k]]; }), rowStart: g[0], rowEnd: g[1],
      onComplete: function (data) { want.forEach(function (w) { var r = data[w[0] - g[0]] || [], o = {}; keys.forEach(function (k, n) { if (r[n] != null && r[n] !== "") o[k] = String(r[n]); }); out.set(w[1], o); }); } });
  }
  return out;
}
// The report: one line per hazard group, with the split, top construction and occupancy and the largest locations.
async function report(groups, nTop) {
  var res = [], need = [];
  groups.forEach(function (g) {
    var s = insideSum(g.geoms, g.km || 0);
    res.push({ key: g.key, n: s.n, tiv: s.bldg + s.cont + s.bi, bldg: s.bldg, cont: s.cont, bi: s.bi, cons: tops(s.cons, P.consD.list).slice(0, 3), occ: tops(s.occ, P.occD.list).slice(0, 3), topIdx: s.top.slice(0, nTop).map(function (t) { return t[0]; }) });
  });
  res.forEach(function (r) { need = need.concat(r.topIdx); });
  var text = await textMany(need.filter(function (v, k, a) { return a.indexOf(v) === k; }));
  res.forEach(function (r) { r.top = r.topIdx.map(function (i) { var t = text.get(i) || {}; return { id: t.id || "Row " + ((P.rowOf ? P.rowOf[i] : i) + 1), name: t.name || "", city: t.city || "", ctry: P.ctryD.list[P.ctry[i]], tiv: tiv(i), lon: P.lon[i], lat: P.lat[i] }; }); delete r.topIdx; });
  return res;
}
// CSV of every location in each group: one row per location and hazard.
async function exportCsv(groups, cap) {
  var q = function (v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  var lines = ["Section,Hazard,Event,LocNumber,LocName,AccNumber,City,AreaCode,CountryCode,Latitude,Longitude,ConstructionCode,OccupancyCode,NumberOfStoreys,YearBuilt,BuildingTIV,ContentsTIV,BITIV,TIV"];
  var hits = [], total = 0, truncated = false;
  for (var gi = 0; gi < groups.length && !truncated; gi++) {
    var g = groups[gi], idx = scan(g.geoms, g.km || 0, function () {});
    if (total + idx.length > cap) { idx = idx.slice(0, cap - total); truncated = true; }
    total += idx.length; hits.push([g, idx]);
    progress(10 + 40 * gi / groups.length, "Finding locations");
  }
  var all = []; hits.forEach(function (h) { all = all.concat(h[1]); });
  var text = await textMany(all.filter(function (v, k, a) { return k === 0 || v !== a[k - 1]; }));
  hits.forEach(function (h, hi) {
    var g = h[0];
    h[1].forEach(function (i) {
      var t = text.get(i) || {};
      lines.push([g.section, g.hazard, g.event || "", t.id || "Row " + ((P.rowOf ? P.rowOf[i] : i) + 1), t.name, t.acc, t.city, t.st, P.ctryD.list[P.ctry[i]] === "Unknown" ? "" : P.ctryD.list[P.ctry[i]],
        P.lat[i].toFixed(5), P.lon[i].toFixed(5), P.consD.list[P.cons[i]], P.occD.list[P.occ[i]], P.stories[i] || "", P.year[i] || "", Math.round(P.bldg[i]), Math.round(P.cont[i]), Math.round(P.bi[i]), Math.round(tiv(i))].map(q).join(","));
    });
    progress(60 + 35 * hi / hits.length, "Writing the file");
  });
  return { blob: new Blob([lines.join("\n") + "\n"], { type: "text/csv" }), rows: total, truncated: truncated };
}
function viewPoints(b, limit) {
  var total = 0; eachInBox(b, function () { total++; });
  var thr = 0;
  if (total > limit) {   // keep the largest values: a threshold from an even sample of the view
    var step = Math.max(1, Math.floor(total / 20000)), smp = [], c = 0;
    eachInBox(b, function (i) { if (c++ % step === 0) smp.push(tiv(i)); });
    smp.sort(function (x, y) { return y - x; }); thr = smp[Math.min(smp.length - 1, Math.floor(limit / step))] || 0;
  }
  var feats = [], maxT = P.maxTiv || 1;
  eachInBox(b, function (i) {
    var t = tiv(i); if (feats.length >= limit || t < thr) return;
    feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [P.lon[i], P.lat[i]] }, properties: { i: i, tiv: t, r: Math.sqrt(t / maxT), c: P.cons[i], o: P.occ[i], y: P.year[i] } });
  });
  return { total: total, shown: feats.length, fc: { type: "FeatureCollection", features: feats } };
}
async function summary(file) {
  var s = Sum(), box = [180, 90, -180, -90], mx = 0;
  for (var i = 0; i < P.n; i++) { add(s, i); var t = tiv(i); if (t > mx) mx = t; box[0] = Math.min(box[0], P.lon[i]); box[1] = Math.min(box[1], P.lat[i]); box[2] = Math.max(box[2], P.lon[i]); box[3] = Math.max(box[3], P.lat[i]); }
  P.maxTiv = mx;
  var f = await done(s, true);
  var yb = [["Before 1950", 0], ["1950 to 1979", 0], ["1980 to 1999", 0], ["2000 on", 0], ["Unknown", 0]], sb = [["1 story", 0], ["2 to 3", 0], ["4 to 7", 0], ["8 and up", 0], ["Unknown", 0]];
  for (var k = 0; k < P.n; k++) {
    var y = P.year[k], st = P.stories[k], tv = tiv(k);
    yb[!y ? 4 : y < 1950 ? 0 : y < 1980 ? 1 : y < 2000 ? 2 : 3][1] += tv;
    sb[!st ? 4 : st === 1 ? 0 : st <= 3 ? 1 : st <= 7 ? 2 : 3][1] += tv;
  }
  f.yearBands = yb.filter(function (x) { return x[1] > 0; }); f.storyBands = sb.filter(function (x) { return x[1] > 0; });
  f.box = box; f.skipped = P.skipped; f.splitKnown = P.splitKnown; f.consList = P.consD.list; f.occList = P.occD.list; f.ctryList = P.ctryD.list; f.file = file; f.kind = SRC.kind;
  return f;
}

// ---------- messages ----------
var FILE = null, NAME = "";
self.onmessage = async function (ev) {
  var m = ev.data, reply = function (o) { o.req = m.req; self.postMessage(o); };
  try {
    if (m.type === "open") {
      FILE = m.file; NAME = m.name || (m.file && m.file.name) || "file";
      if (/\.parquet$/i.test(NAME)) { var o = await pqOpen(FILE); reply({ type: "opened", headers: o.headers, sample: o.sample, mapping: detect(o.headers), rows: o.rows, parquet: true }); return; }
      var buf = await FILE.arrayBuffer(), head = null, sample = [];
      await readRows(NAME, buf, function (r) { if (!head) head = r; else sample.push(r); }, 40);
      if (!head) throw new Error("the file is empty");
      reply({ type: "opened", headers: head, sample: sample.slice(0, 5), mapping: detect(head) });
    } else if (m.type === "load") {
      var t0 = Date.now();
      if (SRC && SRC.kind === "parquet" && /\.parquet$/i.test(NAME)) P = await pqLoad(m.mapping);
      else {
        var buf2 = await FILE.arrayBuffer(), rows = [], first = true, keys = Object.keys(m.mapping).filter(function (k) { return m.mapping[k] != null; }), slim = {};
        keys.forEach(function (k, i) { slim[k] = i; });
        progress(5, "Reading the file");
        await readRows(NAME, buf2, function (r) { if (first) { first = false; return; } var o = new Array(keys.length); for (var i = 0; i < keys.length; i++) o[i] = r[m.mapping[keys[i]]]; rows.push(o); });
        buf2 = null; P = loadRows(slim, rows); rows = null;
      }
      await finishReply(reply, NAME, t0);
    } else if (m.type === "sample") {
      var t1 = Date.now(); FILE = null; NAME = "Atmorisk global sample, " + m.n.toLocaleString() + " locations (synthetic)";
      await loadMetros();
      P = makeSample(m.n); await finishReply(reply, NAME, t1);
    } else if (m.type === "sampleCsv") reply({ type: "csv", text: sampleCsv(m.n || 25000) });
    else if (m.type === "view") reply({ type: "view", data: P ? viewPoints(m.box, m.limit || 40000) : null });
    else if (m.type === "inside") reply({ type: "inside", data: P ? await done(insideSum(m.geoms, m.km || 0), true) : null });
    else if (m.type === "report") reply({ type: "report", data: P ? await report(m.groups || [], m.top || 3) : [] });
    else if (m.type === "export") { var ex = await exportCsv(m.groups || [], m.cap || 1000000); reply({ type: "export", blob: ex.blob, rows: ex.rows, truncated: ex.truncated }); }
    else if (m.type === "groups") reply({ type: "groups", data: (m.groups || []).map(function (g) { var s = insideSum(g.geoms, g.km || 0); return { key: g.key, label: g.label, n: s.n, tiv: s.bldg + s.cont + s.bi }; }) });
    else if (m.type === "rec") reply({ type: "rec", data: P ? await rec(m.i) : null });
    else if (m.type === "clear") { P = null; SRC = null; FILE = null; reply({ type: "cleared" }); }
  } catch (e) { reply({ type: "error", message: e && e.message ? e.message : String(e) }); }
};
async function finishReply(reply, name, t0) {
  progress(95, "Summing up");
  var sum = await summary(name), hex = { big: hexBins(120000), mid: hexBins(40000), small: hexBins(14000) };
  sum.seconds = (Date.now() - t0) / 1000;
  reply({ type: "loaded", summary: sum, hex: hex });
}
