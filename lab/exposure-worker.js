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
    consD: Dict(), occD: Dict(), ctryD: Dict(), rowOf: null, skipped: 0, splitKnown: true, qf: new Uint8Array(n) };
}
function tiv(i) { return P.bldg[i] + P.cont[i] + P.bi[i]; }
// Put one location's values in slot j. If the file has only a total, it is kept in the building slot.
function setVals(p, j, lat, lon, b, c, bi, t, y, s) {
  if (p.qf && ((y === y && !(y > 1500 && y < 2200)) || (s === s && !(s >= 0 && s < 256)) || (y > new Date().getFullYear() + 1 && y < 2200) || s > 150)) p.qf[j] |= 64;
  p.lat[j] = lat; p.lon[j] = lon > 180 ? lon - 360 : lon;
  b = b > 0 ? b : 0; c = c > 0 ? c : 0; bi = bi > 0 ? bi : 0;
  if (!(b + c + bi > 0) && t > 0) b = t;
  p.bldg[j] = b; p.cont[j] = c; p.bi[j] = bi;
  p.year[j] = y > 1500 && y < 2200 ? y : 0; p.stories[j] = s > 0 && s < 256 ? Math.round(s) : 0;
}
function validLL(lat, lon) { return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 360 && !(lat === 0 && lon === 0); }
// Drop rows without usable coordinates (in place), remembering each kept location's original row.
function compact(p, valid) {
  var j = 0, rowOf = new Uint32Array(p.n), keys = ["lon", "lat", "bldg", "cont", "bi", "year", "stories", "cons", "occ", "ctry", "qf"];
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
      else if (k === "year") for (i = 0; i < d.length; i++) { v = num(d[i]); p.year[s + i] = v > 1500 && v < 2200 ? v : 0; if (v === v && (!(v > 1500 && v < 2200) || v > new Date().getFullYear() + 1)) p.qf[s + i] |= 64; }
      else if (k === "stories") for (i = 0; i < d.length; i++) { v = num(d[i]); p.stories[s + i] = v > 0 && v < 256 ? Math.round(v) : 0; if (v === v && (v < 0 || v > 150)) p.qf[s + i] |= 64; }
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
// Portfolio B of a synthetic pair: rows past SRC.n0 are new business, a share of it in the chosen cities.
function metroFor(i) {
  var v = SRC && SRC.v;
  if (v && i >= SRC.n0 && v.region && v.region.length && hash(i, 42) < v.share) {
    var w = v.region.map(function (k) { return METROS[k][5]; }), t = w.reduce(function (a, b) { return a + b; }, 0), u = hash(i, 43) * t;
    for (var k = 0; k < w.length; k++) { u -= w[k]; if (u <= 0) return METROS[v.region[k]]; }
    return METROS[v.region[v.region.length - 1]];
  }
  return METROS[pickCum(CUM_M, hash(i, 1))];
}
function sampleCore(i) {
  var m = metroFor(i), oi = pickCum(CUM_O, hash(i, 2)), o = OCCS[oi], sp = 0.08 + 0.22 * hash(i, 3);
  var ll = placeIn(m, i, sp, hash(i, 5) >= (OUTSKIRTS[o[0]] || 0.08)), lat = ll[0], lon = ll[1];
  if (Math.abs(lat * 100 - Math.round(lat * 100)) < 0.004 && Math.abs(lon * 100 - Math.round(lon * 100)) < 0.004) lon += 0.00037;   // never look like rounded coordinates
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
// v (optional) makes portfolio B of a synthetic pair from the same n locations: a share is lost (drop), the rest keep
// their LocNumber with values changed by `growth` (plus or minus a little per location), and `add` times n new
// locations are written, a `share` of them in the cities listed in `region` (names).
function makeSample(n, v) {
  var keep = null, addN = 0, region = [];
  if (v) {
    region = (v.region || []).map(function (nm) { return METROS.findIndex(function (m) { return m[0] === nm; }); }).filter(function (k) { return k >= 0; });
    keep = []; for (var q = 0; q < n; q++) if (hash(q, 40) >= (v.drop || 0)) keep.push(q);
    addN = Math.round(n * (v.add || 0));
  }
  var total = keep ? keep.length + addN : n, p = alloc(total), src = keep ? new Int32Array(total) : null;
  SRC = { kind: "sample", n: total, n0: n, v: v ? { region: region, share: v.share == null ? 0.6 : v.share, growth: v.growth || 0 } : null, src: src };
  CONS.forEach(function (c) { dictAdd(p.consD, c); }); OCCS.forEach(function (o) { dictAdd(p.occD, o[0]); });
  for (var j = 0; j < total; j++) {
    var i = keep ? (j < keep.length ? keep[j] : n + (j - keep.length)) : j, c = sampleCore(i);
    var g = v && i < n ? (1 + (v.growth || 0)) * Math.exp(0.05 * gauss(i, 41)) : 1;
    if (src) src[j] = i;
    setVals(p, j, c.lat, c.lon, Math.round(c.bv * g / 1000) * 1000, Math.round(c.cv * g / 1000) * 1000, Math.round(c.bi * g / 1000) * 1000, 0, c.yr, c.st);
    p.cons[j] = p.consD.idx[c.cons]; p.occ[j] = p.occD.idx[c.o[0]]; p.ctry[j] = dictAdd(p.ctryD, c.m[1]);
    if ((j & 262143) === 0) progress(5 + 85 * j / total, "Making " + total.toLocaleString() + " locations");
  }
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
  if (SRC.kind === "sample") return sampleText(SRC.src ? SRC.src[row] : row);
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
    feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: { k: b[0] + "," + b[1], n: b[2], tiv: t, bldg: b[3], cont: b[4], bi: b[5], lt: Math.log10(t + 1) } });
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
    var F = FC[VIEW_MODEL] || FC.gfs || FC.ecmwf, pr = { i: i, tiv: t, r: Math.sqrt(t / maxT), c: P.cons[i], o: P.occ[i], y: P.year[i], q: P.qf[i] };
    if (ENS && ENS.p.pgust58) pr.e58 = ENS.p.pgust58[i] === ENS.p.pgust58[i] ? ENS.p.pgust58[i] : -1;
    if (ENS && ENS.p.prain4) pr.e4 = ENS.p.prain4[i] === ENS.p.prain4[i] ? ENS.p.prain4[i] : -1;
    if (F) { pr.fg = F.gust[i] === F.gust[i] ? F.gust[i] : -1; pr.fr = F.rain[i] === F.rain[i] ? F.rain[i] : -1; if (F.hasPc) { pr.gp = F.gp[i] === F.gp[i] ? F.gp[i] : -1; pr.rq = F.rq[i] === F.rq[i] ? F.rq[i] : -1; } }
    if (FZ) pr.fz = FZ.cat[i];
    feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [P.lon[i], P.lat[i]] }, properties: pr });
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
  var full = function (arr, list) { var o = []; for (var q = 0; q < list.length; q++) if (arr[q] > 0) o.push([list[q], arr[q]]); return o.sort(function (a, b) { return b[1] - a[1]; }); };
  f.all = { cons: full(s.cons, P.consD.list), occ: full(s.occ, P.occD.list), ctry: full(s.ctry, P.ctryD.list) };
  f.box = box; f.skipped = P.skipped; f.splitKnown = P.splitKnown; f.consList = P.consD.list; f.occList = P.occD.list; f.ctryList = P.ctryD.list; f.file = file; f.kind = SRC.kind;
  return f;
}


// ---------- data quality: sea or lake, wrong country, swapped coordinates, stacked or coarse geocodes, odd values ----------
// lab/data/geo.bin: 0.05-degree world grid of sea (0), coast (255) and country index (scripts/exposure/build_geo_grid.py).
var GEO = null;
async function loadGeo() {
  if (GEO) return GEO;
  var b = new Uint8Array(await (await fetch(new URL("./data/geo.bin", import.meta.url))).arrayBuffer()), n = new DataView(b.buffer).getUint32(0, true);
  var head = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + n)));
  var cells = new Uint8Array(await new Response(new Blob([b.subarray(4 + n)]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  var codeOf = {}; head.countries.forEach(function (c, k) { [c[0], c[1], c[2], c[3], c[4]].forEach(function (v) { if (v && String(v)[0] !== "?") codeOf[String(v).toUpperCase()] = k + 1; }); });
  ["US", "USA", "UNITED STATES OF AMERICA", "U.S.", "U.S.A."].forEach(function (v) { codeOf[v] = codeOf.US || codeOf["UNITED STATES OF AMERICA"]; });
  ["UK", "GREAT BRITAIN", "ENGLAND", "SCOTLAND", "WALES"].forEach(function (v) { codeOf[v] = codeOf.GB; });
  GEO = { w: head.w, h: head.h, step: head.step, cells: cells, countries: head.countries, codeOf: codeOf };
  return GEO;
}
function geoAt(lat, lon) {
  var r = Math.floor((90 - lat) / GEO.step), c = Math.floor((lon + 180) / GEO.step);
  if (r < 0 || r >= GEO.h || c < 0 || c >= GEO.w) return -1;
  return GEO.cells[r * GEO.w + c];
}
// Country index at a spot or any of its 8 neighbours (borders and coasts are fuzzy at 5 km).
function nearCountry(lat, lon, want) {
  for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) { var v = geoAt(lat + dy * GEO.step, lon + dx * GEO.step); if (v === want || v === 255) return true; }
  return false;
}
function allSea(lat, lon) {
  for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) if (geoAt(lat + dy * GEO.step, lon + dx * GEO.step) !== 0) return false;
  return true;
}
var QFLAGS = [[1, "In the sea or a lake (more than about 5 km from any shore)"], [2, "In a different country from its CountryCode"], [4, "Latitude and longitude look swapped"],
  [8, "Stacked: 10 or more locations at exactly the same point (often city or postcode centroids)"], [16, "Low-precision coordinates (2 decimals or fewer, roughly 1 km or worse)"],
  [32, "Zero TIV"], [64, "Year built or stories out of range"], [128, "Very large TIV for one location (over $10B: check the units)"]];
async function quality() {
  await loadGeo();
  var n = P.n, qf = P.qf, keys = new Float64Array(n);
  var stated = P.ctryD.list.map(function (c) { return GEO.codeOf[String(c).toUpperCase()] || 0; });
  for (var i = 0; i < n; i++) {
    var la = P.lat[i], lo = P.lon[i], t = tiv(i), sc = stated[P.ctry[i]];
    var here = geoAt(la, lo), sea = here === 0 && allSea(la, lo);
    if (sea) qf[i] |= 1;
    if (sc && here !== 255 && !sea && here !== sc && !nearCountry(la, lo, sc)) qf[i] |= 2;
    if ((sea || qf[i] & 2) && Math.abs(lo) <= 90) {   // try the coordinates the other way round
      var sw = geoAt(lo, la);
      if (sc ? (sw === sc || (sw > 0 && nearCountry(lo, la, sc))) : (sw > 0 && sw !== 255)) qf[i] |= 4;
    }
    if (Math.abs(la * 100 - Math.round(la * 100)) < 0.001 && Math.abs(lo * 100 - Math.round(lo * 100)) < 0.001) qf[i] |= 16;
    if (!(t > 0)) qf[i] |= 32;
    if (t > 1e10) qf[i] |= 128;
    keys[i] = Math.round((la + 90) * 1e4) * 4e6 + Math.round((lo + 180) * 1e4);
    if ((i & 1048575) === 0) progress(96 + 3 * i / n, "Checking the data");
  }
  var sorted = keys.slice().sort(), stacked = new Set();
  for (var a = 0; a < n;) { var b2 = a; while (b2 < n && sorted[b2] === sorted[a]) b2++; if (b2 - a >= 10) stacked.add(sorted[a]); a = b2; }
  if (stacked.size) for (var k = 0; k < n; k++) if (stacked.has(keys[k])) qf[k] |= 8;
  var out = QFLAGS.map(function (f) { return { bit: f[0], label: f[1], n: 0, tiv: 0 }; }), any = 0, anyTiv = 0;
  for (var m = 0; m < n; m++) { var q = qf[m]; if (!q) continue; any++; anyTiv += tiv(m); for (var z = 0; z < out.length; z++) if (q & out[z].bit) { out[z].n++; out[z].tiv += tiv(m); } }
  return { flags: out.filter(function (o) { return o.n > 0; }), n: any, tiv: anyTiv, points: stacked.size, skipped: P.skipped };
}
async function qualityCsv(mask) {
  var idx = []; for (var i = 0; i < P.n; i++) if (P.qf[i] & mask) idx.push(i);
  var text = await textMany(idx.slice(0, 1000000)), q = function (v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  var lines = ["Issues,LocNumber,LocName,AccNumber,City,AreaCode,CountryCode,Latitude,Longitude,CountryAtCoordinates,ConstructionCode,OccupancyCode,NumberOfStoreys,YearBuilt,TIV"];
  idx.slice(0, 1000000).forEach(function (i) {
    var t = text.get(i) || {}, here = geoAt(P.lat[i], P.lon[i]);
    lines.push([QFLAGS.filter(function (f) { return P.qf[i] & f[0]; }).map(function (f) { return f[1].split(" (")[0]; }).join("; "), t.id || "Row " + ((P.rowOf ? P.rowOf[i] : i) + 1), t.name, t.acc, t.city, t.st,
      P.ctryD.list[P.ctry[i]] === "Unknown" ? "" : P.ctryD.list[P.ctry[i]], P.lat[i].toFixed(5), P.lon[i].toFixed(5), here === 0 ? "sea or lake" : here === 255 ? "coast" : here > 0 ? GEO.countries[here - 1][0] : "",
      P.consD.list[P.cons[i]], P.occD.list[P.occ[i]], P.stories[i] || "", P.year[i] || "", Math.round(tiv(i))].map(q).join(","));
  });
  return { blob: new Blob([lines.join("\n") + "\n"], { type: "text/csv" }), rows: idx.length };
}

// ---------- forecast at each location: peak gust and wettest 24 h from our GFS and ECMWF grids ----------
// The page sends, per model, grids over the North America domain (Mercator rows): 7-day peak gust (mph) and
// its hour, wettest 24 h rain (in) and its hour, and that rain as an Atlas 14 return period (years, US only).
var FC = {}, ENS = null;
// GEFS chances (scripts/models/gefs.py): per location, the % of members over each threshold.
var ENS_KEYS = [["pgust40", "a peak gust of 40 mph or more"], ["pgust58", "a peak gust of 58 mph or more"], ["pgust74", "a peak gust of 74 mph or more"],
  ["prain2", "2 in or more of rain in 24 hours"], ["prain4", "4 in or more of rain in 24 hours"], ["prain8", "8 in or more of rain in 24 hours"]];
// Locations and TIV in value bands of a raster on its own grid (hail swaths): [[min, max, label]] -> rows.
async function rasterBands(g, bands) {
  var S = bands.map(function () { return Sum(); });
  for (var i = 0; i < P.n; i++) {
    var px = fcPixel(g, P.lon[i], P.lat[i]); if (px < 0) continue;
    var v = g.vals[px]; if (!(v > 0)) continue;
    for (var k = 0; k < bands.length; k++) if (v >= bands[k][0] && v < bands[k][1]) add(S[k], i);
  }
  var out = [];
  for (var j = 0; j < bands.length; j++) { var d = await done(S[j], true); d.label = bands[j][2]; d.top = d.top.slice(0, 3); out.push(d); }
  return out;
}
function ensembleSet(g) {
  var n = P.n, out = {}, inDom = 0;
  ENS_KEYS.forEach(function (k) { if (g.grids[k[0]]) out[k[0]] = new Float32Array(n).fill(NaN); });
  for (var i = 0; i < n; i++) {
    var px = fcPixel(g, P.lon[i], P.lat[i]); if (px < 0) continue; inDom++;
    for (var k in out) out[k][i] = g.grids[k][px];
  }
  ENS = { run: g.run, runTime: g.runTime, members: g.members, p: out, inDom: inDom };
  return { run: g.run, inDom: inDom, keys: Object.keys(out) };
}
function fcPixel(g, lon, lat) {
  var my = Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)), y0 = Math.log(Math.tan(Math.PI / 4 + g.domain.lat_max * Math.PI / 360)), y1 = Math.log(Math.tan(Math.PI / 4 + g.domain.lat_min * Math.PI / 360));
  var x = Math.round((lon - g.domain.lon_min) / (g.domain.lon_max - g.domain.lon_min) * (g.w - 1)), y = Math.round((my - y0) / (y1 - y0) * (g.h - 1));
  return x < 0 || y < 0 || x >= g.w || y >= g.h ? -1 : y * g.w + x;
}
function forecastSet(g) {
  var n = P.n, gust = new Float32Array(n).fill(NaN), rain = new Float32Array(n).fill(NaN), rp = new Float32Array(n), gh = new Int16Array(n), rh = new Int16Array(n), inDom = 0;
  var gp = new Float32Array(n).fill(NaN), rq = new Float32Array(n).fill(NaN);
  for (var i = 0; i < n; i++) {
    var px = fcPixel(g, P.lon[i], P.lat[i]); if (px < 0) continue;
    inDom++; gust[i] = g.gust[px]; rain[i] = g.rain[px]; gh[i] = g.gustHr[px]; rh[i] = g.rainHr[px]; rp[i] = g.rp ? g.rp[px] || 0 : 0;
    if (g.gpc) gp[i] = g.gpc[px]; if (g.rpc) rq[i] = g.rpc[px];
  }
  FC[g.model] = { run: g.run, runTime: g.runTime, gust: gust, rain: rain, rp: rp, gh: gh, rh: rh, gp: gp, rq: rq, inDom: inDom, hasRp: !!g.rp, hasPc: !!(g.gpc || g.rpc), pcMonth: g.pcMonth || null, pcYears: g.pcYears || "" };
  return { model: g.model, run: g.run, inDom: inDom };
}
var FC_BANDS = [["gust", 40, 58, "Peak gust 40 to 57 mph"], ["gust", 58, 74, "Peak gust 58 to 73 mph"], ["gust", 74, 1e9, "Peak gust 74 mph or more"],
  ["rain", 2, 4, "Wettest 24 h: 2 to 4 in"], ["rain", 4, 8, "Wettest 24 h: 4 to 8 in"], ["rain", 8, 1e9, "Wettest 24 h: 8 in or more"],
  ["gp", 95, 99, "Peak gust at the 95th to 99th percentile day for the month (ERA5)"], ["gp", 99, 1e9, "Peak gust above the 99th percentile day for the month (ERA5)"],
  ["rq", 95, 99, "Wettest 24 h at the 95th to 99th percentile day for the month (ERA5)"], ["rq", 99, 1e9, "Wettest 24 h above the 99th percentile day for the month (ERA5)"],
  ["rp", 10, 25, "24 h rain of a 10 to 25-year return period"], ["rp", 25, 100, "24 h rain of a 25 to 100-year return period"], ["rp", 100, 1e9, "24 h rain of a 100-year return period or rarer"]];
function pcTxt(v) { return v >= 99.5 ? ">99" : v < 50 ? "<50" : String(Math.round(v)); }
function fcMatch(F, b, i) { var v = F[b[0]][i]; return v >= b[1] && v < b[2]; }
async function forecastRows() {
  var rows = [], need = [];
  Object.keys(FC).forEach(function (model) {
    var F = FC[model];
    FC_BANDS.forEach(function (b, k) {
      if (b[0] === "rp" && !F.hasRp) return;
      if ((b[0] === "gp" || b[0] === "rq") && !F.hasPc) return;
      var s = Sum(); for (var i = 0; i < P.n; i++) if (fcMatch(F, b, i)) add(s, i);
      var r = { key: "fc:" + model + ":" + k, model: model, band: k, label: b[3], n: s.n, tiv: s.bldg + s.cont + s.bi, bldg: s.bldg, cont: s.cont, bi: s.bi, cons: tops(s.cons, P.consD.list).slice(0, 3), occ: tops(s.occ, P.occD.list).slice(0, 3), topIdx: s.top.slice(0, 3).map(function (t) { return t[0]; }) };
      rows.push(r); need = need.concat(r.topIdx);
    });
  });
  var text = await textMany(need);
  rows.forEach(function (r) { var F = FC[r.model]; r.top = r.topIdx.map(function (i) { var t = text.get(i) || {}; return { id: t.id || "Row " + (i + 1), name: t.name || "", tiv: tiv(i), lon: P.lon[i], lat: P.lat[i], gust: F.gust[i], rain: F.rain[i] }; }); delete r.topIdx; });
  if (ENS) {
    need = [];
    ENS_KEYS.forEach(function (k) {
      var A = ENS.p[k[0]]; if (!A) return;
      [[50, 101, "Likely (50% or more of members): "], [10, 50, "Possible (10 to 50% of members): "]].forEach(function (b, j) {
        var s = Sum(); for (var i = 0; i < P.n; i++) if (A[i] >= b[0] && A[i] < b[1]) add(s, i);
        var r = { key: "ens:" + k[0] + ":" + j, model: "gefs", label: b[2] + k[1], n: s.n, tiv: s.bldg + s.cont + s.bi, bldg: s.bldg, cont: s.cont, bi: s.bi, topIdx: s.top.map(function (t) { return t[0]; }) };
        rows.push(r); need = need.concat(r.topIdx);
      });
    });
    var et = await textMany(need.filter(function (v, k2, a) { return a.indexOf(v) === k2; }));
    rows.forEach(function (r) { if (r.model !== "gefs" || !r.topIdx) return; var key = r.key.split(":")[1]; r.top = r.topIdx.map(function (i) { var t = et.get(i) || {}; return { id: t.id || "Row " + (i + 1), name: t.name || "", tiv: tiv(i), lon: P.lon[i], lat: P.lat[i], chance: ENS.p[key][i] }; }); delete r.topIdx; });
  }
  var meta = {}; Object.keys(FC).forEach(function (m) { meta[m] = { run: FC[m].run, runTime: FC[m].runTime, inDom: FC[m].inDom, hasRp: FC[m].hasRp, hasPc: FC[m].hasPc, pcMonth: FC[m].pcMonth, pcYears: FC[m].pcYears }; });
  if (ENS) meta.gefs = { run: ENS.run, runTime: ENS.runTime, inDom: ENS.inDom, members: ENS.members, ensemble: true };
  return { rows: rows, meta: meta };
}
async function forecastCsv() {
  var models = Object.keys(FC), idx = [];
  var EK = ENS ? Object.keys(ENS.p) : [];
  for (var i = 0; i < P.n; i++) if (models.some(function (m) { var F = FC[m]; return F.gust[i] >= 40 || F.rain[i] >= 2 || F.rp[i] >= 2; }) || EK.some(function (k) { return ENS.p[k][i] >= 10; })) idx.push(i);
  idx = idx.slice(0, 1000000);
  var text = await textMany(idx), q = function (v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  var head = ["LocNumber", "LocName", "AccNumber", "City", "CountryCode", "Latitude", "Longitude", "ConstructionCode", "OccupancyCode", "TIV"];
  models.forEach(function (m) { var M = m.toUpperCase(); head.push(M + "_PeakGust_mph", M + "_PeakGust_UTC", M + "_Max24hRain_in", M + "_Max24hRain_End_UTC", M + "_ReturnPeriod_yr", M + "_PeakGust_Percentile", M + "_Max24hRain_Percentile"); });
  EK.forEach(function (k) { head.push("GEFS_Chance_" + { pgust40: "Gust40mph", pgust58: "Gust58mph", pgust74: "Gust74mph", prain2: "Rain2in24h", prain4: "Rain4in24h", prain8: "Rain8in24h" }[k] + "_pct"); });
  var lines = [head.join(",")];
  idx.forEach(function (i) {
    var t = text.get(i) || {}, row = [t.id || "Row " + (i + 1), t.name, t.acc, t.city, P.ctryD.list[P.ctry[i]] === "Unknown" ? "" : P.ctryD.list[P.ctry[i]], P.lat[i].toFixed(5), P.lon[i].toFixed(5), P.consD.list[P.cons[i]], P.occD.list[P.occ[i]], Math.round(tiv(i))];
    models.forEach(function (m) { var F = FC[m], rt = Date.parse(F.runTime); row.push(F.gust[i] === F.gust[i] ? Math.round(F.gust[i]) : "", F.gust[i] === F.gust[i] ? new Date(rt + F.gh[i] * 3600e3).toISOString().slice(0, 16).replace("T", " ") : "",
      F.rain[i] === F.rain[i] ? F.rain[i].toFixed(2) : "", F.rain[i] === F.rain[i] ? new Date(rt + F.rh[i] * 3600e3).toISOString().slice(0, 16).replace("T", " ") : "", F.hasRp && F.rp[i] ? F.rp[i] : "", F.hasPc && F.gp[i] === F.gp[i] ? pcTxt(F.gp[i]) : "", F.hasPc && F.rq[i] === F.rq[i] ? pcTxt(F.rq[i]) : ""); });
    EK.forEach(function (k) { var v = ENS.p[k][i]; row.push(v === v ? Math.round(v) : ""); });
    lines.push(row.map(q).join(","));
  });
  return { blob: new Blob([lines.join("\n") + "\n"], { type: "text/csv" }), rows: idx.length };
}


// ---------- FEMA flood zones (NFHL) ----------
// Locations are grouped into fixed 0.02-degree squares. The page asks the Worker for FEMA's flood zone shapes square by
// square (only the square's numbers leave the browser), then each location here gets the zone it falls in.
var FZ_STEP = 0.02, FZ = null;   // FZ = { cat: Uint8Array per row (0 not checked), tiles: Map key -> rows, done: Set }
var FZ_CATS = [null, ["VE", "V zones: coastal high hazard (1% annual chance, waves)", 1], ["FW", "Regulatory floodway (inside AE)", 1], ["AE", "AE: 1% annual chance, base flood elevation set", 1],
  ["A", "A: 1% annual chance, no base flood elevation", 1], ["AO", "AO: 1% annual chance, shallow flooding (sheet flow)", 1], ["AH", "AH: 1% annual chance, shallow ponding", 1],
  ["AR", "AR and A99: 1% annual chance, levee being restored or under construction", 1], ["X02", "Shaded X (formerly B): 0.2% annual chance, or 1% under 1 ft deep", 0],
  ["XL", "X protected by levee: reduced risk, levee could fail", 0], ["X", "Unshaded X (formerly C): minimal flood hazard", 0], ["D", "D: possible but undetermined hazard", 0],
  ["W", "Open water", 0], ["NM", "Not mapped by FEMA (no flood zone at this spot)", 0]];
// NFHL FLD_ZONE and ZONE_SUBTY to a category; a lower number is a higher hazard.
function fzCat(zone, sub) {
  zone = String(zone || "").toUpperCase().trim(); sub = String(sub || "").toUpperCase();
  if (/^V/.test(zone)) return 1;
  var ae = zone === "AE" || (/^A\d{1,2}$/.test(zone) && zone !== "A99");   // old numbered zones A1 to A30 are AE today
  if (ae && /FLOODWAY/.test(sub)) return 2;
  if (ae) return 3;
  if (zone === "A") return 4;
  if (zone === "AO") return 5;
  if (zone === "AH") return 6;
  if (zone === "A99" || /^AR(\/|$)/.test(zone)) return 7;
  if (zone === "X" || zone === "B" || zone === "C" || zone === "X500") {
    if (zone === "B" || zone === "X500" || /0\.2 PCT|1 PCT/.test(sub)) return 8;
    if (/LEVEE/.test(sub)) return 9;
    return 10;
  }
  if (zone === "D") return 11;
  if (/OPEN WATER/.test(zone)) return 12;
  return 13;
}
function fzUS(lon, lat) { return lat > -15 && lat < 72 && (lon < -64 || (lon > 144 && lon < 146.5)); }
function fzKey(lon, lat) { return Math.floor((lon + 180) / FZ_STEP) + "," + Math.floor((lat + 90) / FZ_STEP); }
function floodTiles() {
  if (!FZ || FZ.n !== P.n) { FZ = { n: P.n, cat: new Uint8Array(P.n), tiles: new Map(), tiv: new Map(), done: new Set() }; }
  if (!FZ.tiles.size) {
    for (var i = 0; i < P.n; i++) {
      var lo = P.lon[i], la = P.lat[i]; if (!fzUS(lo, la)) continue;
      var k = fzKey(lo, la), a = FZ.tiles.get(k); if (!a) { a = []; FZ.tiles.set(k, a); FZ.tiv.set(k, 0); }
      a.push(i); FZ.tiv.set(k, FZ.tiv.get(k) + tiv(i));
    }
  }
  var list = []; FZ.tiles.forEach(function (rows, k) { if (!FZ.done.has(k)) { var xy = k.split(","); list.push({ x: +xy[0], y: +xy[1], n: rows.length, tiv: FZ.tiv.get(k) }); } });
  list.sort(function (a, b) { return b.tiv - a.tiv; });
  var us = 0; FZ.tiles.forEach(function (r) { us += r.length; });
  return { todo: list, tiles: FZ.tiles.size, done: FZ.done.size, us: us };
}
function inRings(x, y, rings) {   // even-odd over all rings, so holes work
  var inside = false;
  for (var r = 0; r < rings.length; r++) {
    var g = rings[r];
    for (var a = 0, b = g.length - 1; a < g.length; b = a++) {
      var xa = g[a][0], ya = g[a][1], xb = g[b][0], yb = g[b][1];
      if ((ya > y) !== (yb > y) && x < (xb - xa) * (y - ya) / (yb - ya) + xa) inside = !inside;
    }
  }
  return inside;
}
function floodAssign(tiles) {
  var n = 0;
  tiles.forEach(function (t) {
    var k = t.x + "," + t.y, rows = FZ && FZ.tiles.get(k); if (!rows) return;
    var polys = (t.polys || []).map(function (p) {
      var bx = [1e9, 1e9, -1e9, -1e9];
      p.rings.forEach(function (g) { g.forEach(function (c) { if (c[0] < bx[0]) bx[0] = c[0]; if (c[1] < bx[1]) bx[1] = c[1]; if (c[0] > bx[2]) bx[2] = c[0]; if (c[1] > bx[3]) bx[3] = c[1]; }); });
      return { c: fzCat(p.zone, p.sub), rings: p.rings, bx: bx };
    });
    polys.sort(function (a, b) { return a.c - b.c; });   // a point on a shared edge takes the higher hazard
    rows.forEach(function (i) {
      var x = P.lon[i], y = P.lat[i], c = 13;
      for (var j = 0; j < polys.length; j++) { var q = polys[j]; if (x < q.bx[0] || x > q.bx[2] || y < q.bx[1] || y > q.bx[3]) continue; if (inRings(x, y, q.rings)) { c = q.c; break; } }
      FZ.cat[i] = c; n++;
    });
    FZ.done.add(k);
  });
  return n;
}
function floodSummary() {
  if (!FZ) return null;
  var cats = FZ_CATS.map(function () { return { n: 0, tiv: 0, bldg: 0, cont: 0, bi: 0, top: [] }; }), checked = 0, us = 0;
  FZ.tiles.forEach(function (r) { us += r.length; });
  for (var i = 0; i < P.n; i++) {
    var c = FZ.cat[i]; if (!c) continue;
    var o = cats[c], t = tiv(i); checked++; o.n++; o.tiv += t; o.bldg += P.bldg[i]; o.cont += P.cont[i]; o.bi += P.bi[i];
    if (o.top.length < 5 || t > o.top[o.top.length - 1].t) { o.top.push({ i: i, t: t }); o.top.sort(function (a, b) { return b.t - a.t; }); if (o.top.length > 5) o.top.pop(); }
  }
  var tivUS = 0, tivChecked = 0; FZ.tiv.forEach(function (v) { tivUS += v; }); cats.forEach(function (o) { tivChecked += o.tiv; });
  return { checked: checked, us: us, tivUS: tivUS, tivChecked: tivChecked, tiles: FZ.tiles.size, done: FZ.done.size, rows: FZ_CATS.map(function (d, c) { return d ? { cat: c, key: d[0], label: d[1], sfha: !!d[2], n: cats[c].n, tiv: cats[c].tiv, bldg: cats[c].bldg, cont: cats[c].cont, bi: cats[c].bi, top: cats[c].top } : null; }).filter(Boolean) };
}
async function floodRows() {
  var s = floodSummary(); if (!s) return null;
  var idx = []; s.rows.forEach(function (r) { r.top.forEach(function (t) { idx.push(t.i); }); });
  var text = await textMany(idx);
  s.rows.forEach(function (r) { r.top = r.top.map(function (t) { var x = text.get(t.i) || {}; return { id: x.id || "Row " + (t.i + 1), name: x.name || "", tiv: t.t, lon: P.lon[t.i], lat: P.lat[t.i] }; }); });
  return s;
}
async function floodCsv() {
  var idx = []; for (var i = 0; i < P.n && idx.length < 1000000; i++) if (FZ && FZ.cat[i]) idx.push(i);
  var text = await textMany(idx), q = function (v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  var lines = ["LocNumber,LocName,AccNumber,City,CountryCode,Latitude,Longitude,ConstructionCode,OccupancyCode,BuildingTIV,ContentsTIV,BITIV,TIV,FloodZone,FloodZoneDescription,InSFHA"];
  idx.forEach(function (i) {
    var t = text.get(i) || {}, d = FZ_CATS[FZ.cat[i]];
    lines.push([t.id || "Row " + (i + 1), t.name, t.acc, t.city, P.ctryD.list[P.ctry[i]] === "Unknown" ? "" : P.ctryD.list[P.ctry[i]], P.lat[i].toFixed(5), P.lon[i].toFixed(5), P.consD.list[P.cons[i]], P.occD.list[P.occ[i]],
      Math.round(P.bldg[i]), Math.round(P.cont[i]), Math.round(P.bi[i]), Math.round(tiv(i)), ({ X02: "X (shaded)", XL: "X (levee)", NM: "", FW: "AE (floodway)", VE: "V or VE", AR: "AR or A99" })[d[0]] != null ? ({ X02: "X (shaded)", XL: "X (levee)", NM: "", FW: "AE (floodway)", VE: "V or VE", AR: "AR or A99" })[d[0]] : d[0], d[1], d[2] ? "Y" : "N"].map(q).join(","));
  });
  return { blob: new Blob([lines.join("\n") + "\n"], { type: "text/csv" }), rows: idx.length };
}

// ---------- accumulation hotspots: the largest TIV inside any circle of radius R ----------
// Sum TIV on a fine grid (cell R/3), score each heavy cell by the cells within R of it, keep the best
// non-overlapping centres, then refine each centre with exact circle sums.
async function hotspots(km, nTop) {
  var g = km / 3, n = P.n, keys = new Float64Array(n);
  for (var i = 0; i < n; i++) {
    var row = Math.floor((P.lat[i] + 90) * 111.195 / g), latc = (row + 0.5) * g / 111.195 - 90, col = Math.floor((P.lon[i] + 180) * 111.195 * Math.max(0.05, Math.cos(latc * D2R)) / g);
    keys[i] = row * 1e7 + col;
  }
  var uk = keys.slice().sort(), u = [];
  for (var a = 0; a < n; a++) if (a === 0 || uk[a] !== uk[a - 1]) u.push(uk[a]);
  u = Float64Array.from(u);
  var sum = new Float64Array(u.length), find = function (k) { var lo = 0, hi = u.length - 1; while (lo <= hi) { var mid = (lo + hi) >> 1; if (u[mid] < k) lo = mid + 1; else if (u[mid] > k) hi = mid - 1; else return mid; } return -1; };
  for (var b = 0; b < n; b++) sum[find(keys[b])] += tiv(b);
  var order = Array.from(sum.keys()).sort(function (x, y) { return sum[y] - sum[x]; }).slice(0, 20000), off = [];
  for (var dy = -3; dy <= 3; dy++) for (var dx = -3; dx <= 3; dx++) if (dx * dx + dy * dy <= 9) off.push([dy, dx]);
  var cand = order.map(function (c) { var k = u[c], row = Math.floor(k / 1e7), col = k - row * 1e7, tot = 0; off.forEach(function (o) { var j = find((row + o[0]) * 1e7 + col + o[1]); if (j >= 0) tot += sum[j]; }); return [row, col, tot]; })
    .sort(function (x, y) { return y[2] - x[2]; });
  var centre = function (row, col) { var lat = (row + 0.5) * g / 111.195 - 90; return [(col + 0.5) * g / (111.195 * Math.max(0.05, Math.cos(lat * D2R))) - 180, lat]; };
  var circle = function (lon, lat) { var s = Sum(); scan([{ type: "Point", coordinates: [lon, lat] }], km, function (i) { add(s, i); }); return s; };
  var picks = [];
  for (var c2 = 0; c2 < cand.length && picks.length < nTop * 3; c2++) {   // three times as many, then rank by the exact sums
    var ce = centre(cand[c2][0], cand[c2][1]);
    if (picks.some(function (p) { return kmBetween(p.lon, p.lat, ce[0], ce[1]) < 2 * km; })) continue;
    var best = null;
    for (var oy = -1; oy <= 1; oy++) for (var ox = -1; ox <= 1; ox++) {   // refine: nine nearby centres, exact sums
      var la = ce[1] + oy * g / 2 / 111.195, lo = ce[0] + ox * g / 2 / (111.195 * Math.max(0.05, Math.cos(la * D2R))), s = circle(lo, la), t = s.bldg + s.cont + s.bi;
      if (!best || t > best.t) best = { lon: lo, lat: la, s: s, t: t };
    }
    if (picks.some(function (p) { return kmBetween(p.lon, p.lat, best.lon, best.lat) < 2 * km; })) continue;
    picks.push({ lon: best.lon, lat: best.lat, s: best.s, t: best.t });
    progress(20 + 75 * picks.length / (nTop * 3), "Finding hotspots");
  }
  picks.sort(function (x, y) { return y.t - x.t; }); picks = picks.slice(0, nTop);
  var out = [];
  for (var k = 0; k < picks.length; k++) { var d = await done(picks[k].s, true); d.lon = picks[k].lon; d.lat = picks[k].lat; d.top = d.top.slice(0, 3); out.push(d); }
  return out;
}

// ---------- scenarios: move a shape by dx, dy kilometres ----------
function shiftGeom(g, dxKm, dyKm) {
  if (!g) return g;
  if (g.type === "GeometryCollection") return { type: g.type, geometries: g.geometries.map(function (x) { return shiftGeom(x, dxKm, dyKm); }) };
  var lat0 = geomBox(g), lc = (lat0[1] + lat0[3]) / 2, dLat = dyKm / 111.195, dLon = dxKm / (111.195 * Math.max(0.05, Math.cos(lc * D2R)));
  var mv = function (c) { return typeof c[0] === "number" ? [c[0] + dLon, c[1] + dLat] : c.map(mv); };
  return { type: g.type, coordinates: mv(g.coordinates) };
}

// ---------- messages ----------
var FILE = null, NAME = "", VIEW_MODEL = "gfs";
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
      var t1 = Date.now(); FILE = null;
      await loadMetros();
      P = makeSample(m.n, m.variant || null);
      NAME = m.name || ("Atmorisk global sample, " + P.n.toLocaleString() + " locations (synthetic)");
      await finishReply(reply, NAME, t1);
    } else if (m.type === "sampleCsv") reply({ type: "csv", text: sampleCsv(m.n || 25000) });
    else if (m.type === "viewModel") { VIEW_MODEL = m.model; reply({ type: "ok" }); }
    else if (m.type === "view") reply({ type: "view", data: P ? viewPoints(m.box, m.limit || 40000) : null });
    else if (m.type === "inside") reply({ type: "inside", data: P ? await done(insideSum(m.geoms, m.km || 0), true) : null });
    else if (m.type === "report") reply({ type: "report", data: P ? await report(m.groups || [], m.top || 3) : [] });
    else if (m.type === "export") { var ex = await exportCsv(m.groups || [], m.cap || 1000000); reply({ type: "export", blob: ex.blob, rows: ex.rows, truncated: ex.truncated }); }
    else if (m.type === "quality") reply({ type: "quality", data: P ? await quality() : null });
    else if (m.type === "qualityCsv") { var qc = await qualityCsv(m.mask || 255); reply({ type: "csv", blob: qc.blob, rows: qc.rows }); }
    else if (m.type === "forecast") { var fr = (m.grids || []).map(forecastSet); reply({ type: "forecast", data: fr }); }
    else if (m.type === "raster") reply({ type: "raster", data: P ? await rasterBands(m.grid, m.bands || []) : null });
    else if (m.type === "ensemble") reply({ type: "ensemble", data: P ? ensembleSet(m.grid) : null });
    else if (m.type === "forecastRows") reply({ type: "fcrows", data: P && (Object.keys(FC).length || ENS) ? await forecastRows() : null });
    else if (m.type === "forecastCsv") { var fc = await forecastCsv(); reply({ type: "csv", blob: fc.blob, rows: fc.rows }); }
    else if (m.type === "floodTiles") reply({ type: "floodTiles", data: P ? floodTiles() : null });
    else if (m.type === "floodAssign") reply({ type: "floodAssign", data: P ? { n: floodAssign(m.tiles || []), sum: floodSummary() } : null });
    else if (m.type === "floodRows") reply({ type: "floodRows", data: P && FZ ? await floodRows() : null });
    else if (m.type === "floodCsv") { var fzc = await floodCsv(); reply({ type: "csv", blob: fzc.blob, rows: fzc.rows }); }
    else if (m.type === "hotspots") reply({ type: "hotspots", data: P ? await hotspots(m.km || 5, m.top || 10) : [] });
    else if (m.type === "shift") reply({ type: "shift", data: (m.geoms || []).map(function (g) { return shiftGeom(g, m.dx || 0, m.dy || 0); }) });
    else if (m.type === "groups") reply({ type: "groups", data: (m.groups || []).map(function (g) { var s = insideSum(g.geoms, g.km || 0); return { key: g.key, label: g.label, n: s.n, tiv: s.bldg + s.cont + s.bi, cons: tops(s.cons, P.consD.list) }; }) });
    else if (m.type === "keys") { var lk = locKeys(!!m.byId); reply({ type: "keys", keys: lk.keys, tiv: lk.tiv }); }
    else if (m.type === "match") reply({ type: "match", data: P ? await matchWith(m.keys, m.tiv, !!m.byId, m.top || 10) : null });
    else if (m.type === "recs") { var rr = []; for (var ri = 0; ri < (m.rows || []).length; ri++) rr.push(await rec(m.rows[ri])); reply({ type: "recs", data: rr }); }
    else if (m.type === "rec") reply({ type: "rec", data: P ? await rec(m.i) : null });
    else if (m.type === "clear") { P = null; SRC = null; FILE = null; FC = {}; ENS = null; FZ = null; reply({ type: "cleared" }); }
  } catch (e) { reply({ type: "error", message: e && e.message ? e.message : String(e) }); }
};
// ---------- comparing two portfolios ----------
// Each location gets a key: its sample number for a synthetic pair (the same LocNumber in A and B), otherwise
// its position rounded to about 10 m, so rows at one spot are added together and compared as one place.
function locKeys(byId) {
  var k = new Uint32Array(P.n), t = new Float64Array(P.n);
  for (var i = 0; i < P.n; i++) {
    t[i] = tiv(i);
    if (byId) { var r = P.rowOf ? P.rowOf[i] : i; k[i] = SRC.src ? SRC.src[r] : r; }
    else { var a = Math.round(P.lat[i] * 1e4), b = Math.round(P.lon[i] * 1e4), h = Math.imul(a ^ 0x5bd1e995, 0x27d4eb2d) ^ Math.imul(b + 0x165667b1, 0x85ebca77); h ^= h >>> 13; k[i] = h >>> 0; }
  }
  return { keys: k, tiv: t };
}
// Sorted by key with rows at one key added together: [keys, tiv, first row, rows].
function grouped(keys, tv) {
  var o = new Uint32Array(keys.length); for (var i = 0; i < o.length; i++) o[i] = i;
  o.sort(function (a, b) { return keys[a] - keys[b]; });
  var K = [], T = [], F = [], C = [];
  for (var j = 0; j < o.length; j++) { var x = o[j], kk = keys[x]; if (K.length && K[K.length - 1] === kk) { T[T.length - 1] += tv[x]; C[C.length - 1]++; } else { K.push(kk); T.push(tv[x]); F.push(x); C.push(1); } }
  return [K, T, F, C];
}
// Runs in B's worker with A's keys and values: what was kept, lost, new, and how the kept ones changed.
async function matchWith(aKeys, aTiv, byId, nTop) {
  var mine = locKeys(byId), A = grouped(aKeys, aTiv), B = grouped(mine.keys, mine.tiv), i = 0, j = 0;
  var o = { kept: { n: 0, a: 0, b: 0, up: 0, down: 0, same: 0 }, lost: { n: 0, tiv: 0 }, added: { n: 0, tiv: 0 }, rowsA: aKeys.length, rowsB: P.n, placesA: A[0].length, placesB: B[0].length, byId: byId };
  var ups = [], downs = [], lost = [], added = [], push = function (arr, v) { arr.push(v); if (arr.length > nTop * 4) { arr.sort(function (x, y) { return y[0] - x[0]; }); arr.length = nTop; } };
  while (i < A[0].length || j < B[0].length) {
    if (j >= B[0].length || (i < A[0].length && A[0][i] < B[0][j])) { o.lost.n += A[3][i]; o.lost.tiv += A[1][i]; push(lost, [A[1][i], A[2][i]]); i++; }
    else if (i >= A[0].length || B[0][j] < A[0][i]) { o.added.n += B[3][j]; o.added.tiv += B[1][j]; push(added, [B[1][j], B[2][j]]); j++; }
    else {
      var a = A[1][i], b = B[1][j], d = b - a; o.kept.n += B[3][j]; o.kept.a += a; o.kept.b += b;
      if (Math.abs(d) <= Math.max(1, 0.001 * a)) o.kept.same++; else if (d > 0) { o.kept.up++; push(ups, [d, B[2][j], a, b]); } else { o.kept.down++; push(downs, [-d, B[2][j], a, b]); }
      i++; j++;
    }
  }
  var fin = function (arr) { return arr.sort(function (x, y) { return y[0] - x[0]; }).slice(0, nTop); };
  ups = fin(ups); downs = fin(downs); lost = fin(lost); added = fin(added);
  var recOf = async function (row) { var r = await rec(row); return { id: r.id, name: r.name, city: r.city, ctry: r.ctry, lat: r.lat, lon: r.lon }; };
  o.ups = []; for (var u = 0; u < ups.length; u++) o.ups.push(Object.assign(await recOf(ups[u][1]), { a: ups[u][2], b: ups[u][3] }));
  o.downs = []; for (var w = 0; w < downs.length; w++) o.downs.push(Object.assign(await recOf(downs[w][1]), { a: downs[w][2], b: downs[w][3] }));
  o.added.top = []; for (var q = 0; q < added.length; q++) o.added.top.push(Object.assign(await recOf(added[q][1]), { b: added[q][0] }));
  o.lost.rows = lost.map(function (x) { return [x[1], x[0]]; }); // rows in A, looked up in A's worker
  return o;
}
async function finishReply(reply, name, t0) {
  progress(95, "Summing up");
  FC = {}; ENS = null; FZ = null;
  var qual = null; try { qual = await quality(); } catch (e) { qual = { error: e.message }; }
  var sum = await summary(name), hex = { big: hexBins(120000), mid: hexBins(40000), small: hexBins(14000) };
  sum.seconds = (Date.now() - t0) / 1000; sum.quality = qual;
  reply({ type: "loaded", summary: sum, hex: hex });
}
