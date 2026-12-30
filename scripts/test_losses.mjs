// Unit test for js/losses.js without a browser: loss record lookups, money formatting, ENSO table, point lookups.
import fs from "node:fs";
import vm from "node:vm";
const ev = JSON.parse(fs.readFileSync(new URL("../data/losses/events.json", import.meta.url)));
const files = { "data/losses/events.json": ev, "data/models/hist/hurdat/tracks.json": { storms: [{ name: "IAN", year: 2022, maxkt: 140, pts: [[-83.4, 24.5], [-82.2, 26.7], [-81.5, 27.8], [-80.6, 28.8]] }] },
  "data/models/losses/se/FL.json": { years: [1996, 2025], C: { "057": [[2022, 0, 1800000000, 0, 3, 2]] }, Z: {} }, "data/models/losses/nfip/FL.json": { "057": [[2022, 800, 60000000]] },
  "data/models/losses/decl/FL.json": { "057": [["2022-09-29", "Hurricane", "Hurricane Ian", 4673, "DR"], ["2017-09-10", "Hurricane", "Hurricane Irma", 4337, "DR"]] },
  "data/models/losses/nfip-pif.json": { as_of: "2025-06-30", FL: { "057": [60000, 0.12, 500000] } } };
const ctx = { console, setTimeout, clearTimeout, URL, Blob: class {}, location: { hash: "" }, localStorage: { getItem: () => null, setItem() {} },
  document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {} }) },
  fetch: async (u) => ({ ok: !!files[u], json: async () => JSON.parse(JSON.stringify(files[u])) }) };
ctx.window = ctx; ctx.ATMO = { SHEETS: {}, styleHooks: [] };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL("../js/losses.js", import.meta.url), "utf8"), ctx);
const L = ctx.WXLoss;
await L.load();
let bad = 0; const check = (ok, what, got) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) { bad++; console.log("     got:", got); } };
check(L.money(22235966358, "USD") === "$22.2B" && L.money(1067800000000, "JPY") === "¥1.07T" && L.money(466e6, "CAD") === "C$466M" && L.money(29212900000, "EUR") === "€29.2B", "money formatting", [L.money(22235966358, "USD"), L.money(1067800000000, "JPY")]);
const ian = L.forStorm("Ian", 2022);
check(ian && /Hurricane Ian/.test(ian.name) && ian.figures.some((f) => f.src === "floir"), "Ian found by track name with its Florida insured figure", ian && ian.name);
check(!L.forStorm("Ian", 2021), "no match in the wrong year");
const pop = L.trackPopupHTML({ name: "IAN", year: 2022 });
check(/Economic loss/.test(pop) && /Florida Office of Insurance Regulation/.test(pop) && /Government/.test(pop), "track popup lists figures with publisher and type");
const enso = { roni: {} }; for (let y = 1980; y <= 2024; y++) { enso.roni[y] = {}; ["DJF", "JFM", "FMA", "MAM", "AMJ", "MJJ", "JJA", "JAS", "ASO", "SON", "OND", "NDJ"].forEach((s, k) => { enso.roni[y][s] = ((y * 7 + k) % 5 - 2) * 0.4; }); }
const eh = L.ensoHTML(enso);
check(/El Niño/.test(eh) && /La Niña/.test(eh) && /Neutral/.test(eh) && /average a year over \d+ years/.test(eh), "ENSO phase table has all three phases", eh.slice(0, 300));
check(Math.abs(L.trackDistance([[-81, 27], [-81, 29]], -80, 28) - 98.2) < 2, "distance from a point to a track", L.trackDistance([[-81, 27], [-81, 29]], -80, 28));
const P = { lat: 27.95, lon: -82.46, nws: { county: "FLC057", zone: "FLZ151" } };
L.pointHTML(P, () => {});
for (let i = 0; i < 50 && P.loss.busy; i++) await new Promise((r) => setTimeout(r, 10));
const ph = L.pointHTML(P);
check(/Hurricane Ian/.test(ph) && /\$1\.8B/.test(ph) && /\$60\.0M/.test(ph) && /800/.test(ph), "losses near a point: nearby billion-dollar track, county damage and flood claims", ph.slice(0, 500));
check(/2<\/b> major disaster declarations/.test(ph) && /60,000<\/b> NFIP residential policies/.test(ph) && /12\.0%/.test(ph) && /Worst years here/.test(ph) && /DR-4673/.test(ph), "county history: declarations, NFIP take-up and worst years", ph.slice(500, 2500));
const an = await L.analogs([[-82.9, 25.5], [-82.0, 26.9], [-81.4, 27.9], [-80.5, 28.9]]);
check(an.length === 1 && an[0].name === "IAN" && an[0].km < 60 && /Ian 2022/.test(L.analogHTML(an)), "a track close to Ian finds Ian as its analog", an.map((o) => [o.name, o.km]));
const regs = new Set(ev.events.map((e) => e.region));
check(["US", "CA", "EU", "JP"].every((r) => regs.has(r)) && ev.events.every((e) => e.figures.every((f) => ev.sources[f.src] && f.asof)), "every figure has a known source and an as-of date");
check(typeof ctx.ATMO.SHEETS.losses === "function" && typeof ctx.ATMO.SHEETS.losses.after === "function", "Losses sheet registered");
if (bad) process.exit(1);
console.log("losses test passed");
