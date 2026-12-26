# UziWx

North America weather and catastrophe desk. A personal, non-commercial site that puts live hazards, radar and 30 years of climate on one map. An insurance and loss overlay comes next (phase 2).

Version 0.3.1 (redesigned map-first interface; GFS sea-level pressure from our own pipeline).

## What it does today

- Top-bar menus (Radar and satellite, Models, Hazards, History, Exposure) and an "On the map" card with transparency, reordering, remove and legends.
- Full-screen panels for About, Roadmap, credits, and upcoming History and Exposure tools.
- One timeline from 3 h ago to 18 h ahead that drives every timed layer, with play and arrow-key stepping.
- Radar: NEXRAD (archive at any 5-minute time), ECCC North America rain and snow, MRMS 24 h rainfall.
- Satellite: GOES-East/West natural colour and night IR, GOES-East IR and water vapour.
- Models: HRRR simulated radar 0 to 18 h, Canadian GDPS temperature and precipitation type, NWS NDFD.
- Base maps: dark, light, Blue Marble (OpenFreeMap and NASA), and a globe view.
- Active NWS alerts (US) and ECCC alerts (Canada), colour-coded, counted and clickable.
- SPC Day 1 convective outlook and USGS earthquakes as optional layers.
- Point report: click anywhere and get
  - the current conditions and 7-day forecast (Open-Meteo), plus NWS text forecast in the US
  - each day's high ranked as a percentile against 1991 to 2020 ERA5 climatology for that time of year
  - the week's biggest signal (gust, rain or temperature in the 10% tail)
  - annual maximum gust or 1-day precipitation, 1991 to 2020, with Gumbel 10, 50 and 100-year levels
- Feed health panel showing which sources are up, slow or blocked.

## Run it

Option A, quickest: open `index.html` in Chrome, Edge or Firefox.

Option B, closer to production:

```
cd uziwx
python -m http.server 8000
```

then open http://localhost:8000.

## Put it online (free)

Recommended: Cloudflare Pages with an invite-only lab. Follow docs/DEPLOY.md.

Quick alternative (public only, no lab gate): GitHub Pages.


1. Create a GitHub repo (public or private) and push this folder to `main`.
2. Repo Settings > Pages > Source: GitHub Actions.
3. The `ci` workflow runs tests. When it passes, `deploy` publishes to `https://YOUR_USER.github.io/REPO/`.
4. In `scripts/check_sources.py` and `scripts/phase2/*.py`, replace `YOUR_USER` and `YOUR_EMAIL` in the User-Agent. NWS asks for a contact in the User-Agent.

## Layout

```
index.html                 page shell
css/styles.css             all styling
js/sources.js              registry of every external feed (single source of truth)
js/climate.js              pure climate maths, unit tested
js/app.js                  map, layers, point report
scripts/check_sources.py   feed health check (daily in CI)
scripts/test_climate.js    unit tests
scripts/phase2/            insurance overlay pipeline (starts with FEMA declarations)
data/derived/              small JSON the site reads in phase 2
docs/BLUEPRINT.md          architecture, roadmap, data catalogue
docs/GUARDRAILS.md         build, reuse, data and update rules
.github/                   ci, deploy, health check, phase 2 pipeline, Dependabot
```

## Read next

docs/GUARDRAILS.md before changing anything. docs/BLUEPRINT.md for where this is going.
