# Guardrails

Rules that keep this site accurate, legal, cheap and maintainable. Each rule is enforced by code or CI where possible; the rest are checklists.

## A. Scope and professional boundaries

1. Personal and non-commercial. Open-Meteo's free API and several others require it. If this ever earns money or is used at work, move to paid keys first.
2. No employer or client data. No real exposure, policy, claims, licensed vendor model output or internal material, even aggregated. Public and synthetic data only.
3. Check your outside-activity policy before going public with insurance commentary, and keep a "views are my own" line in the footer once phase 2 ships.
4. Not an official forecast. The footer says so; keep it.

## B. Building: from scratch or from GitHub

Default stance: write your own glue, reuse libraries for heavy lifting.

Reuse (libraries, pinned):
- Leaflet for the map. MapLibre GL JS later if you need vector tiles or 3D.
- Python pipelines: standard library first; pandas, geopandas, h3 only once a pipeline needs them, pinned in `requirements.txt`.
- For gridded model data later: xarray, Herbie (HRRR/GFS downloads), MetPy.

Before you copy or depend on any GitHub repo, it must pass all five:

| Check | Pass if |
|---|---|
| Licence | MIT, BSD, Apache-2.0 or ISC. Avoid GPL/AGPL code inside this repo. No licence means you may not use it |
| Maintenance | commits in the last 12 months, issues answered |
| Size of what you take | you understand every line you paste |
| Pinning | exact version or commit SHA, never `latest` or a branch |
| Secrets | it does not ask for keys in browser code |

Record each reused item in `CHANGELOG.md` with its licence.

Known exclusions: WeatherLayers GL needs a paid licence file for production use, so model rendering is our own WebGL. MapLibre stays on 5.x until the project has a build step (6.x is ES modules only).

## C. Code guardrails (enforced)

1. All feeds are registered in `js/sources.js`, with licence, attribution, docs and expected shape. CI fails if licence, attribution or docs is missing.
2. All browser fetches go through `getJSON()` so they report to Feed health and time out at 25 to 45 seconds.
3. Feed text is untrusted. Insert it with `esc()` or `textContent`, never as raw HTML.
4. Refresh intervals live in the registry. Nothing polls faster than 2 minutes, and polling pauses when the tab is hidden.
5. Pure maths lives in `js/climate.js` with unit tests. New statistics get a test first.
6. Libraries from CDNs are pinned to an exact version with an integrity (SRI) hash.
7. No API keys in the page. Keyed sources run in Actions with GitHub Secrets. This includes the Cloudflare R2 write keys from v0.3: Actions write, the browser only reads public URLs.
8. Every map overlay is defined in `js/layers.js` with a `src` that exists in `js/sources.js`. CI enforces this.
9. WMS layers are probed at load. A layer the server no longer lists is greyed out, never left blank without explanation.
10. Animation frames swap double-buffered; never point a visible layer at a frame that has not loaded.
11. A tile or WMS server must send CORS headers before it is added as a browser layer. MapLibre loads tiles with fetch(), unlike Leaflet's image tags (NDFD failed on this). Servers without CORS go through the pipeline.
12. Budget every free API per user action. Open-Meteo counts each 2 weeks of data per location as one call (600 a minute, 10,000 a day): keep a single click under about 100 calls, put heavier pulls behind a button that states the cost, and cache results.
13. Hybrid access: lab code and lab data live only under `/lab/` paths behind Cloudflare Access. Public pages never load or link lab data.
14. New data hosts go in `js/sources.js` and in the `_headers` content security policy together. CI enforces this.
15. Libraries and fonts are served from `vendor/` with recorded checksums. Upgrading one means a new versioned folder and new checksums.
16. Model fields are added only in `scripts/models/fields.py`; the browser reads their settings from each run's manifest. A new field ships with its encoding range checked against real extremes.

## D. Data guardrails

1. Every derived file carries a `provenance` block: source, URL, pull time, filter, caveats.
2. Name things honestly: declarations, reported damage and NFIP claims are not insured industry loss.
3. Normalise before comparing: losses per policy or per exposure, inflation-adjusted, same geography.
4. Show the baseline period on every percentile (currently 1991 to 2020) and the resolution of reanalysis (ERA5 is about 31 km, it underdoes convective gusts).
5. Never ship raw large files to the browser. Aggregate in the pipeline; keep each file under about 2 MB.
6. Attribute every source visibly on the page.

## E. Update guardrails

Versioning
- Semantic versions in `js/sources.js` and `CHANGELOG.md`. Patch for fixes, minor for new layers, major for breaking layout or data format changes.
- Work on a branch, open a pull request, merge only on a green `ci`. Deploy runs only after `ci` passes on `main`.

Provider changes (the main risk)
- `source-health` runs daily, tests every feed for status, CORS and expected fields, and opens a `feed-down` issue on failure.
- On a failure: read the provider's notice page, update only `js/sources.js` (and the parser if fields moved), bump the patch version, note it in the changelog.
- The health check also confirms every WMS layer name in `wms_check` still exists. Providers rename layers without notice (ECCC has done so before).
- Known recent changes to watch: NFIP claims v2 frozen (use v3); NOAA billion-dollar database retired after 2024 (Climate Central continues it); RainViewer free API restricted from January 2026; ECCC GeoMet 3.0 replaced its experimental alerts layer.
- Subscribe to: NWS API notices, OpenFEMA GovDelivery, the ECCC dd_info mailing list, Open-Meteo GitHub releases.

Dependencies
- Dependabot opens weekly PRs for GitHub Actions versions. Let `ci` run, then merge.
- Check Leaflet releases each quarter; upgrade on a branch with a new SRI hash.

Data refreshes
- Phase 2 pipelines open a pull request rather than committing to `main`, so every data change is reviewed.
- Spot-check one number against the source page before merging a refresh.

Quarterly review (30 minutes)
- Feed health history, open issues, Dependabot backlog, licence pages of the top five sources, Open-Meteo usage against the daily limit.
