# UziWx blueprint

## 1. What makes it yours

Most weather sites show what the weather is. This one answers the question a catastrophe analyst asks next: how unusual is it here, and what has weather like this cost before?

Three signatures carry that through every phase:

1. Climate context on everything. No forecast number appears without its percentile against 1991 to 2020 climatology. (In v0.1 via ERA5.)
2. Extremes framed as return periods. Annual maxima and fitted return levels, the vocabulary of cat modeling, shown next to live hazards.
3. Hazard next to consequence. Phase 2 places loss and exposure proxies beside the weather that drove them, at a shared geography (county, then H3 hexagons).

## 2. Architecture

Static site plus scheduled pipelines. No server to run, no database to secure, no bill.

```
Browser (GitHub Pages)
 ├─ live feeds, fetched directly (CORS-enabled, refresh 2 to 15 min)
 │    NWS alerts · ECCC alerts · SPC outlook · USGS quakes · Open-Meteo
 ├─ radar tiles (IEM, image tiles, no CORS needed)
 └─ data/derived/*.json  <── GitHub Actions pipelines (daily or weekly)
                              FEMA · NFIP · SPC reports · Storm Events · IBTrACS
```

Rule of thumb for where a feed goes:

| Feed is… | Goes… |
|---|---|
| small, live, CORS-enabled | browser, through `getJSON()` |
| large, slow-changing, or no CORS | pipeline, written to `data/derived/` |
| needs a key or is paid | pipeline only, key in GitHub Secrets, never in the page |
| licensed non-commercial | fine while this stays personal; flag it in `sources.js` |

## 3. Roadmap

Status: v0.1 base and v0.2 layer system shipped and live on Cloudflare Pages. v0.3 in progress: step 1 (GFS sea-level pressure) built.

### v0.3 specification (agreed 2026-12-13)

Models: GFS 0.25° and ECMWF IFS 0.1° (open data, CC BY 4.0), 7 days ahead; GFS 00z and 12z runs only. AIFS later, noting it lacks gusts, MUCAPE and precip type.

Starter fields (all exist in both models, so compare mode works from day one):
1. Mean sea-level pressure (IFS msl)
2. 500 mb geopotential height (IFS gh at 500)
3. 10 m max wind gust (IFS 10fg)
4. Total precipitation, accumulated (IFS tp)
5. Precipitable water (IFS tcwv)
6. Most-unstable CAPE (IFS mucape)

Second batch (derived, not downloaded): deep-layer shear, snowfall, ice accretion.

Pipeline: GitHub Action per model run, subset to North America (10 to 75 N, 170 to 50 W), write value-encoded PNGs (values stored, not colours), upload to Cloudflare R2. The browser colours them in WebGL, so hover readouts, custom palettes and animation all work client-side.

Storage plan (decided 2026-12-26): forecasts only, within R2's free tier (10 GB, 1M writes and 10M reads a month, free egress).
- Rolling forecasts: latest 4 runs per model (two-day trend loop). Worst case about 0.5 GB GFS + 3 GB ECMWF, flat.
- No model archive (ARCHIVE = False). Past events are covered by the radar archive, v0.4 history layers and ERA5. If archive mode is wanted later: switch ARCHIVE on and archive ECMWF at 0.25 degrees (about 3 GB a year in total), plus an R2 age rule.
- One-off: climatology-percentile tables (0.3 to 1.6 GB) and history layers (about 0.3 GB).

Climatology-percentile view (in v0.3 scope): colour any field as its percentile against ERA5 1991 to 2020 for that location and time of year. Needs a precomputed percentile lookup per field, per grid cell, per calendar window; build once, store in R2.

Compare mode and trend loop (same valid time across the last 4 runs) follow PolarWx's model viewer. Archive mode is deferred (no model archive).

### Direction and access (agreed 2026-12-26)

- Purpose: indirect value. A free, non-commercial showcase of peril expertise. No paid tiers for now, which keeps data licences and outside-activity questions simple.
- Access: hybrid. Public map, model viewer and point report; an invite-only lab (exposure upload, 30-year archive, compare mode) behind Cloudflare Access on `/lab/`. Free for up to 50 lab users.
- Hosting: Cloudflare Pages + R2 + Access, deployed from GitHub. See docs/DEPLOY.md.

### Exposure overlay (agreed 2026-12-13)

User drops a location file on the map and sees live, forecast and historical hazards against it. The file never leaves the browser: no upload, no storage.

- Formats: CSV, Excel, shapefile. Excel caps at 1,048,576 rows per sheet.
- Columns: auto-detect common names (OED-style and other common location headers), with a column-picker fallback that is remembered per layout.
- TIV split: building, contents, BI, shown on hover and summed in the roll-up.
- Scale target: 1M to 10M+ locations.
  - Step 1 (up to about 1M): parse in a Web Worker, individual points, hexagon roll-up when zoomed out, checks against live warnings, outlooks and NHC cone.
  - Step 2 (1M to 10M+): one-time conversion to Parquet with a provided script; queried in-browser with DuckDB-WASM; hexagon roll-up at any zoom.
- Ties to v0.3 (forecast value and percentile per location) and v0.4 (historical hits per location).
- Test with synthetic or public portfolios only. No employer data.
- Status (v0.6, 2026-12-30): step 1 built in the invite-only lab (CSV, Excel, zipped point shapefiles; hexagon roll-up; inside-this-hazard popups; live TIV-under-hazards list; synthetic sample; NSI converter). Step 2 done in v0.7 (2026-12-30) with hyparquet instead of DuckDB-WASM: DuckDB-WASM's engine files are over Cloudflare's 25 MB per-file limit and would need an outside CDN and a looser security policy; hyparquet is 170 KB and streams Parquet from the file. v0.8 added the exposure report with historical hits; v0.9 (2026-12-30) added data quality, the 7-day GFS and ECMWF forecast at each location with Atlas 14 return periods, scenarios (move a past event or a drawn shape) and accumulation hotspots. Next: candidates are percentile-of-climatology per location, ensemble spread, and a saved-scenario library. v0.10 (2026-12-30) added the Losses menu: official economic and insured losses for the US, Canada, Europe and Japan, tied into history popups, the point report, the Climate tab and the lab report.

### Direction check (2026-12-30) and v0.13

Audience: insurers (underwriting, exposure management, claims), many without their own cat modeling team. What they value: the event already on the book with no manual steps, results that fit their workflow (exports, one-page reports), and sourced, trustworthy data. So new data folds into existing layers and three entry points (Event now, Check a location, Review a portfolio) rather than adding menus. v0.12 to v0.13 added: portfolio comparison, scenario library, ERA5 climate ranks, GEFS chances, data self-check, MESH hail swaths, county loss history (declarations, NFIP take-up), storm analogs, rough losses by damage ratio, Sandy surge, Mexico alerts, model snow and ice, ECMWF AIFS.
Still open: event explorer (box and dates), H3 join (internal), ECMWF ensemble chances, source notes on every derived figure.

### Earlier roadmap

Phase 1, base (v0.1, this release)
- Map, radar loop, NWS and ECCC alerts, SPC outlook, quakes, point report with climatology and return levels, feed health.

Phase 1.5, hazards depth (v0.2 to v0.4)
- Tropical: NHC active storms and cone (CurrentStorms.json and GIS shapefiles), IBTrACS historical tracks for any point (“every hurricane within 100 km since 1950”).
- Severe convective: SPC storm reports today and yesterday (pipeline, CSV), SPC Day 2 and 3.
- Canada radar via MSC GeoMet WMS; GOES-East IR via IEM tiles.
- Hail and wind swaths: NOAA MRMS MESH via IEM.
- Mexico: CONAGUA/SMN alerts if a stable feed exists; otherwise Open-Meteo plus quakes.

Phase 2, insurance overlay (v0.5 to v1.0)
- FEMA disaster declarations by state and county (starter script included).
- NFIP redacted claims v3: paid building and contents by county and year, flood zone mix. Large: aggregate in the pipeline, ship only county-year totals.
- NFIP policies v2/v3: exposure proxy (policies in force, total coverage) so claims can be shown as a rate, not a raw count.
- NOAA NCEI Storm Events Database (bulk CSV): event counts, reported property damage by county since 1950.
- Billion-dollar events: Climate Central (continuation of the retired NOAA product). NOAA's archive covers 1980 to 2024.
- Canada: IBC published insured catastrophic losses (annual totals). CatIQ is subscription only, so excluded.
- Hazard-to-loss view: pick a county, see its hazard climatology (return levels), its declaration history, NFIP loss history and big events on one timeline.

Phase 3, analysis (v1.x)
- H3 hex layer for joining hazard, exposure and loss at one grain.
- Event explorer: draw a box and a date range, get radar archive, reports and declarations together.
- “This storm vs history”: compare a live event footprint to past events in IBTrACS or Storm Events.

## 4. Metrics worth building for phase 2

| Metric | Built from | Why it matters |
|---|---|---|
| NFIP paid loss per policy in force, county-year | NFIP claims v3 + policies | flood loss rate, normalised for exposure |
| Declaration frequency by peril, 1-in-N years | FEMA declarations | public-sector view of event frequency |
| Storm Events reported damage, inflation-adjusted | NCEI Storm Events + CPI | long hazard-damage record at county grain |
| Billion-dollar events per year by peril | Climate Central | headline trend, national only |
| Hazard percentile at time of loss | ERA5 + any loss date | ties a loss to how extreme the weather was |

Every derived metric carries its source, pull date and caveats in a `provenance` block. Reported damage and declarations are proxies; label them that way, never as insured loss.

## 5. Data catalogue (verified December 2026)

| Source | Use | Access | Licence and limits |
|---|---|---|---|
| NWS API (api.weather.gov) | alerts, point forecasts | browser, no key | public domain; send a contact User-Agent from scripts |
| ECCC MSC GeoMet OGC API (api.weather.gc.ca) | Canada alerts, climate normals, stations, hydrometric | browser, no key | ECCC end-use licence, attribute |
| Iowa Environmental Mesonet | NEXRAD mosaic tiles, loops, archive, MRMS | tiles in browser | free, credit the IEM |
| NOAA SPC | outlooks, storm reports | GeoJSON; CORS not verified, may need pipeline | public domain |
| USGS earthquake feeds | quakes | browser | public domain |
| Open-Meteo | forecast and ERA5 archive | browser, no key | free tier non-commercial, under 10,000 calls a day, CC BY 4.0 |
| OpenFEMA | declarations, NFIP claims and policies | pipeline | US government work, cite per terms. NFIP claims v2 frozen at 2026-06-01, use v3 |
| NOAA NCEI Storm Events | historical events and damage | pipeline, bulk CSV | public domain |
| IBTrACS | tropical cyclone tracks | pipeline | public domain |
| Climate Central billion-dollar disasters | large event costs | pipeline or manual | check their terms before republishing |

Deliberately excluded: RainViewer (free tier cut to zoom 7 and non-commercial in January 2026; IEM covers the US better), CatIQ and PCS (subscription), anything from your employer.
