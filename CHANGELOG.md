# Changelog

## 0.13.2: NOAA radar backup

- Radar: when IEM's radar tiles keep failing, directly and through the site's relay, the last four hours of radar switch to NOAA's own base reflectivity service (mapservices.weather.noaa.gov). The layer then reads "NOAA backup" and Feed health lists it separately. Every 2.5 minutes the site tests one IEM tile and switches back as soon as IEM answers, since only IEM has the archive back to 1995.
- Radar layer sources are rebuilt on each switch, which also stops a rare drawing error after many failed tiles.
- Start here card (Event now, Check a location, Review a portfolio): still opens by itself on the first visit only, and can now be reopened any time from the ⋯ menu (Start here) as well as Views.
- Storm reports: if IEM does not answer, the page tries IEM through the site's relay, then SPC's own reports (tornado, hail and wind only, labelled as the SPC backup). Feed health lists the SPC backup separately.
- Radar backup: switching back to IEM now needs three test tiles to load, and each failed return doubles the wait (5, 10, 20, then 30 minutes), so the radar no longer flips between IEM and NOAA while IEM is struggling. Feed health no longer shows IEM "using NOAA backup" after the switch back.
- Losses: a hurricane track or loss markers shown from the Losses tab now come with a chip on the map ("Loss events: name" with a ×) and a "Remove from map" button in their popup. Before, they could not be removed.
- Radar status: after the switch back from the NOAA backup, Feed health now says "back on IEM (test tiles loaded)" instead of staying on a yellow "trying IEM radar again".
- Expert resources: reorganised around insurance use (official forecasts and warnings, hurricane season, severe convective storms, climate, history and claims context), with new links such as the AOML hurricane model viewer, Google Weather Lab, SPC mesoanalysis, HREF, severe climatology, NCEI Storm Events and the NCEI radar archive.
- Meteorology toolbox (new, from Expert resources or the ⋯ menu): 56 forecasting and research links in seven topics (everyday, observations, radar and satellite, models, tropical, severe and lightning, reading), with a search box across all of them.
- Flood water seen by satellite (new layer in Hazards, also in the Heavy rain and flooding view): the daily GOES flood extent product through SSEC RealEarth, where standing water is now.
- Point report: a "More on this place" row with live lightning at that spot (LightningMaps.org), the NWS point forecast, the local NWS forecast discussion, SPC mesoanalysis for US places, and CW3E atmospheric river forecasts for western places.
- Alert zone shapes (winter, wind, heat, cold, most watches and advisories): fetched from NOAA in pages of 1000 with a 25-second limit; a page that fails is retried through the site's Worker (new /api/nws-zones), and pages already loaded are kept if a later one fails. Before, any failure dropped every zone outline and Feed health showed "zone shapes unavailable".
- Feed health: while the NOAA backup is covering radar, the IEM row is amber ("IEM radar slow: NOAA backup covering the last 4 hours") and radar no longer counts toward the "layers not loading" pill. Red is kept for radar actually missing, when IEM and the NOAA backup both fail.
- Feed health check: NASA GIBS is now tested with a real Blue Marble tile instead of its XML capabilities document, which the check always flagged as "expected an image".
- ERA5 build: all missing years are now sent to the CDS at once (12 waiting at a time) and collected as each finishes, instead of one after another, so the Copernicus queue works through them in parallel. The download step stops by itself before the time limit and keeps its queued requests for the next run; a year the CDS rejects 3 times is skipped with a warning; the build step publishes only when every year is in.
- ERA5 build: the CDS client is now always imported with the real "ecmwf" package, even if scripts/models/ecmwf.py was loaded first; a missing ecmwf-datastores-client now stops with a plain message.

## 0.13.1: feeds that a browser or network blocks

- NWS alerts: if the browser cannot reach api.weather.gov (an extension, firewall or VPN, or a brief NWS outage), the alerts now come through the site's own Worker (/api/nws-alerts, cached 60 seconds).
- IEM tiles (radar, GOES, MRMS, HRRR): when most tiles fail, the map switches to the Worker's tile relay (/api/iem/...), which serves only the site's own IEM layers and caches timestamped tiles for 14 days. Live radar also steps back one scan if the newest one is not ready.
- Header: menus no longer slide off the edge on narrower screens or when zoomed in. The bar tightens, then shows icons only for Climate, Losses, Exposure and Guide, then for every menu (names stay as tooltips). The alert count caps at 99+.
- ERA5 build: fixed a clash between scripts/models/ecmwf.py and the "ecmwf" package that newer cdsapi versions load; the workflow also installs ecmwf-datastores-client.

## 0.13.0: three ways in, hail swaths, county loss history, storm analogs, rough losses, Mexico alerts, snow and ice, AIFS (includes 0.12)

- Three ways in: a first-visit card and a "Start here" row in Views: Event now (radar, warnings, outlook, storms, hail swaths and reports, flown to the action), Check a location (search or click for the point report) and Review a portfolio (the lab's exposure overlay). The existing layers are untouched; the doors just turn on the right ones.
- Hail swaths (MRMS MESH): the radar-estimated largest hail over the last 24 hours or any day (12z to 12z) since the archive starts, on the map and, in the lab, against the portfolio by size band with a rough loss. Built hourly by the new mesh workflow; past seasons can be backfilled.
- Forecast against climate on the map: one layer ranks the GFS or ECMWF peak gust or 24 h rain against ERA5 days in the same month at every place, using the 0.12 climate percentiles.
- SPC outlook: day 1, 2 or 3 from the same layer.
- Snow and ice: GFS and ECMWF snowfall (10:1) and freezing rain totals, derived from each model's precipitation and precipitation type; storm reports now show snow and freezing rain reports (NWS, including spotters, CoCoRaHS and cooperative observers). The Winter storm view uses them.
- County loss history in the point report: FEMA disaster declarations since 1953, NFIP policies in force and take-up with a rough loss per policy, and the worst years here (NWS damage, NFIP paid, declarations side by side).
- This storm against history: model track popups list the closest past billion-dollar storms with what they cost; in the lab, each can be run as a scenario.
- Rough losses: scenarios, the scenario report and hail rows give TIV times a damage ratio, adjusted by construction, with a range. Editable; labelled as a quick sizing, not a catastrophe model.
- Storm surge scenario: the FEMA Modeling Task Force's observed Hurricane Sandy surge extent (New Jersey and New York).
- Mexico alerts (SMN, CONAGUA) by state from SMN's official CAP feed, refreshed every 30 minutes with the Europe warnings.
- ECMWF AIFS, the AI model (open data, CC BY 4.0): pressure, 500 mb height, temperature and precipitation, 6-hourly, 2 runs kept (about 0.2 GB).
- Fixed: a layer's opacity slider no longer overrides the style's own rules (areas with no warning stay faint).
- Data self-check now also covers AIFS, hail swaths, Mexico alerts and FEMA declarations.

### From 0.12.0 (not deployed separately)

- Compare two portfolios (lab): load portfolio B from a file next to the one already loaded, or make a synthetic pair, where B is the synthetic sample a year on (locations lost, values changed, new business written) following one of four stories: a renewal year, a growth push into Florida and the Gulf, an expansion in Japan, or pulling back. The panel shows totals and what moved (kept, lost, new); the map switches between A, B and the change per hexagon; a comparison report and CSV set A against B for the mix, the largest moves, today's hazards, the history layers, scenarios and past billion-dollar hurricanes. B runs in its own worker and never leaves the browser.
- Scenario library (lab): Save to my library keeps a footprint in this browser; Run all and add to the report counts every saved footprint against whatever portfolio is loaded. The library can be downloaded and loaded in another browser.
- New ready-made footprints: six tornadoes (Joplin 2011, Tuscaloosa-Birmingham 2011, Moore 2013, Mayfield 2021, Rolling Fork 2023, Greenfield 2024) from the NWS surveyed paths, counted within half the surveyed width, and six wildfires (Camp, Tubbs, Woolsey, Marshall, Palisades, Eaton) from the NIFC perimeters. A Sandy surge footprint was left out: no official surge polygon could be confirmed.
- Forecast against climate (lab): each location's peak gust and wettest 24 hours are ranked among ERA5 days in the same month, 1995 to 2024, with new rows for the 95th to 99th and above the 99th percentile, map colours and CSV columns. Built once by the new climo-era5 workflow (needs a free Copernicus CDS key).
- Ensemble chances (lab): the share of the 31 GEFS members with a 40, 58 or 74 mph gust, or 2, 4 or 8 in of rain in 24 hours, within 7 days, as likely (50% or more) and possible (10 to 50%) rows, map colours and CSV columns. Built twice a day by the new models-gefs workflow.
- Data self-check (lab): one button asks the loss record, flood claims, hurricane tracks, GFS, ECMWF, GEFS, ERA5 percentiles, ENSO and the flood and tornado relays whether they answer and how fresh they are.
- Fixed: live radar could show straight seams, with neighbouring tiles from different scans. The live frame used IEM's moving "latest" tiles, which are cached tile by tile; it now uses the newest composite IEM reports by its time stamp, so every tile shows the same scan, and moves to the next scan every few minutes.
- Includes everything in 0.11.2 to 0.11.5.

## 0.11.5: scenarios explained

- Scenarios: a one-line explanation in the panel and the card, and a "How to use it" list (pick a footprint, read the first box, move it, keep the ones that matter). The same steps are in the Guide under "Scenarios in the lab: how to use".
- Ready-made footprints: twelve past hurricanes (Andrew 1992 to Milton 2024) from the HURDAT2 tracks, counted within the hurricane-track distance.
- Clearer labels: the first box says "Real footprint", "Where you drew it" or "Saved position"; the second says how far it moved. The card's buttons stay in view at the bottom of the card.

## 0.11.4: drawing scenario shapes

- Fixed: a drawn shape could come out with no area (and so no locations) when it was finished with a double-click, because the double-click added the last corner again. Clicks within a few pixels of the last corner are now ignored, Finish stays off until there are three corners, and a shape with no area asks for more corners instead of closing.
- Drawing shows each corner as a dot and the shape filled as you go, with a corner count, and a scenario that finds nothing says so.

## 0.11.3: fixes

- Losses: the events table no longer breaks into stacked cells (its rows shared a class name with the layer panel rows).
- Lab report: the "Share" column is now "% of portfolio TIV" (or "% of checked TIV" for flood zones), with a note at the top of the report on how to read the tables.

## 0.11.2: flood zones drawn from FEMA's shapes, and in the point report

- FEMA flood zones layer now draws FEMA's zone shapes itself (from the same 2 km squares the lab uses) instead of FEMA's map images, which came back with gaps when FEMA's image server was slow. Colours match the lab: blues for the 1% annual chance zones (darkest for V and VE), red for the regulatory floodway, orange for shaded X (0.2%, old B), grey for unshaded X (old C). Click any zone for its name, what it means, whether it is in the Special Flood Hazard Area, and a link to FEMA's official map page. Shows from zoom 13; the status line says how many zones are in view or which squares failed.
- Point report: "FEMA flood zone" for any US point: the zone there, what it means, whether flood insurance is required for federally backed mortgages, and when outside the 1% zone, the nearest A or V zone with its distance and direction (within about 2 km), plus the FEMA Map Service Center link for the official FIRMette.
- Fixed: Zone A99 was counted as AE, and FEMA's "area not included" as AR, in the lab's flood zone check too.
- New js/flood.js shared by the layer and the point report; tests in scripts/test_flood.mjs (in CI).

## 0.11.1: fixes

- FEMA flood zones now draw from zoom 12. FEMA only renders the detailed zones at 1:50,000 and closer, and its server works out the scale from the tile's box and dpi, so zooms 12 and 13 are asked for at a lower dpi with the same scale as zoom 14. The layer says "zoom in to see" when you are further out.
- Climate, strength probabilities: CPC's nine RONI ranges are now labelled (very strong, strong, moderate and weak La Niña; neutral; weak to very strong El Niño, each with its range in °C), grouped under La Niña, Neutral and El Niño, shaded by chance, with the most likely range marked and the overall chance of El Niño. The ENSO pipeline now keeps CPC's own column labels too.
- Climate, how the forecast has changed: months are spaced as months, so a gap in the archive shows as a gap and is named; every forecast is a dot; the season names sit in a legend instead of piling up at the right edge; the scale starts nearer the data when every chance is high; and a table gives each season's chance in each forecast.

## 0.11.0: FEMA flood zones

- Map: FEMA flood zones (Hazards menu), FEMA's effective National Flood Hazard Layer drawn in FEMA's own style from zoom 13. Tiles are relayed and cached by the Worker (/api/nfhl/tile/z/x/y.png, 30 days).
- Lab: flood zone check for every US location, largest TIV first, 400 or 2,000 squares at a time or all of them. Each location gets its zone: V and VE, regulatory floodway, AE, A, AO, AH, AR and A99, shaded X (the old Zone B), X behind a levee, unshaded X (the old Zone C), D, open water, or not mapped. Locations and TIV per zone and for the Special Flood Hazard Area as a whole, in the panel, the exposure report and the summary CSV, with a CSV of every checked location and its zone, and the map coloured by flood zone.
- Privacy: the page asks the Worker for FEMA's zone shapes one 0.02-degree square (about 2 km) at a time, by grid number only (/api/nfhl?x=&y=). The Worker accepts nothing else, so a location's coordinates, names and values never leave the browser. Shapes are cached for 30 days.
- Tests: Worker relay (US squares only, paging, tiles from zoom 12) and worker assignment (holes, floodway, shaded and unshaded X, not mapped, CSV).

## 0.10.0: historic disaster losses

- Losses menu: weather and climate disasters and what they cost, from official sources only, for the United States, Canada, Europe and Japan. Yearly chart by peril (cost or number; click a bar to list a year), decade averages, filters by years, peril and name, and an event table with economic and insured columns. Each event opens to every figure on it, with its publisher (tagged Government or Industry body), scope and as-of date, and buttons to show it or its hurricane track on the map. CSV download of the selection with all figures and sources.
- United States: all 403 NOAA billion-dollar disasters, 1980 to 2024, CPI-adjusted to 2024 dollars (public domain archive). Insured figures from the Florida Office of Insurance Regulation's data calls for ten hurricanes (Irma to Milton), and NFIP flood claims paid by named event once Actions > losses has run. 2025 on: events with official figures (Los Angeles wildfires, California Department of Insurance claims paid; Hurricane Isaias 2026, Florida), with Climate Central's continuation of the NOAA totals quoted and linked rather than copied.
- Canada: insured losses for the costliest recent events and the 10 costliest years (CatIQ estimates published by IBC). Europe: total direct damage governments reported to the EU Solidarity Fund for 21 major floods, windstorms, fires and cyclones, 2002 to 2024, with the EEA's 1980 to 2024 total. Japan: claims paid for the largest typhoons, floods, hail and snow (General Insurance Association of Japan).
- Tie-ins: hurricane track popups in History show the storm's losses; the point report adds billion-dollar hurricanes that passed within 150 km, NWS property and crop damage for the county and forecast zone since 1996, and NFIP flood claims paid in the county; the Climate tab shows U.S. hurricane and all-disaster losses by El Niño, neutral and La Niña phase (averages, medians and worst years); the lab's exposure report lists past billion-dollar hurricanes with your TIV along each track next to what the storm cost, and each hurricane in Losses can be checked against the loaded portfolio.
- Pipelines: scripts/losses/build_events.py builds the event list (data/losses/events.json, 200 KB) from NOAA's file and scripts/losses/curated.json, where every hand-entered figure keeps its source and date. Actions > losses (monthly) builds county Storm Events damage and NFIP claims by county and by event into R2 from NOAA NCEI and OpenFEMA, finding the newest NFIP claims dataset from the OpenFEMA catalogue. Tests: scripts/losses/test_losses.sh and scripts/test_losses.mjs, both in CI.

## 0.9.0: data quality, forecast at each location, scenarios and hotspots

- Data quality (lab): every file is checked as it loads, against a world grid of sea, lakes and countries (Natural Earth 1:10m, about 5 km cells; lab/data/geo.bin, 0.29 MB). Flags locations in the sea or a lake, in a different country from their CountryCode, with latitude and longitude that look swapped, 10 or more stacked on exactly the same point (often city or postcode centroids), rounded to 2 decimals or fewer, with zero TIV, a year built or stories out of range, or TIV over $10B. Shown in the panel with counts and TIV, on the map (colour by "Data quality issues"), as a CSV of the flagged rows with the issues and the country found at the coordinates, and in the report. Rebuild the grid with scripts/exposure/build_geo_grid.py.
- Forecast at each location: peak gust and the wettest 24 hours in the next 7 days from our latest GFS and ECMWF runs, sampled at every location in North America, with the rain ranked as a NOAA Atlas 14 return period where it applies. TIV by band (gust 40 to 57, 58 to 73, 74+ mph; rain 2 to 4, 4 to 8, 8+ in; 10 to 25, 25 to 100, 100+ year), the largest locations in each, the map coloured by either model's gust or rain, and a CSV with each location's values and their times (UTC).
- Scenarios: any event on the map (a warning, a past hurricane track, a fire perimeter, a tornado path) can be taken from its popup as a scenario, or a shape drawn on the map. Move it up to 500 km in any direction and see the TIV and locations it would hit, against what it hit where it happened. Scenarios can be added to the report and their locations downloaded as CSV.
- Accumulation hotspots: the 10 largest TIV concentrations inside non-overlapping circles of 1, 5 or 25 km radius, drawn on the map with their rank, listed with the largest locations in each, in the report, and as CSV. 0.6 to 0.9 s on 1 million locations.
- Report and summary CSV gain the data quality, forecast, hotspot and scenario sections.
- Synthetic sample: each city's grid is now clipped to its own country (Hong Kong and Shenzhen, Singapore and Johor, Copenhagen and Malmo stay on their own sides), and the sample passes its own data-quality check with no flags (browser and Parquet samples). Islands in lakes now count as land in the quality grid (Flevoland).

## 0.8.0: realistic sample placement and the exposure report

- Synthetic sample on land: every sample location is now placed using a land and built-up-area grid for each of its 117 cities (Natural Earth 1:10m land, lakes and urban areas, drawn at about 250 m and pooled to 1 km cells, kept about a kilometre off shorelines; lab/data/metros.json, 245 KB). About 87% fall inside built-up areas; warehouses, plants and data centres also take outskirts. Checked against the original coastline and lake outlines: 0 of 200,000 browser-sample points and 0 of 100,000 Parquet-sample points in water. The Parquet sample script uses the same grids. Rebuild with scripts/exposure/build_metro_masks.py.
- Exposure report (lab): opens from the Exposure panel. Portfolio by construction, occupancy, country, year built and stories; TIV under every current hazard (US and Canada alerts by type, SPC day 1 categories, MeteoAlarm and JMA levels, GDACS events, M5+ earthquakes, model forecast cyclone tracks, storm reports, current fires); historical hits from the loaded history layers (hurricane tracks by storm, SPC reports by type and by day, US fire perimeters, Canada burned areas, NWS surveyed tornado paths, GDACS events by year). Layers not yet loaded are listed with a Load button. Each row opens to the top construction, occupancy and largest locations (click to fly there). Distances for point events and tracks can be set in the report.
- Downloads: summary CSV (one row per hazard, with a portfolio total), every location under current hazards or hit historically as CSV (one row per location and hazard, up to 1 million rows, with IDs, names and addresses, also read back from Parquet files), the report as a standalone HTML file, and print or save as PDF.
- Faster hazard searches: each polygon, point and track segment is searched only in its own small area, so hundreds of tracks or thousands of reports stay quick on millions of locations.

## 0.7.0: Parquet and 10-million-location portfolios (includes 0.6.0, which was not deployed on its own)

- Parquet files in the exposure overlay, read in pieces straight from the file with hyparquet (MIT, bundled with its zstd, gzip, brotli and lz4 decoders in lab/vendor, no WebAssembly). Only the numeric and category columns are held in memory; names and addresses stay in the file and are read back when a location is opened. 1 million rows load in about 2 seconds, 10 million in about 15.
- Built for 1 to 10 million locations: compact typed arrays (about 35 bytes a location), a spatial index sorted by 1-degree cell, single-pass sums, and map views that keep the largest values when a view holds more than 40,000 locations. A large warning polygon over 250,000 locations totals in under 0.2 s at 10 million.
- Synthetic global sample of 25,000, 1 million, 5 million or 10 million locations around about 120 cities on every continent, made in the browser (10 million in about 9 seconds, about 0.5 GB of memory), with names, accounts, addresses, construction, occupancy, stories, year built and values, plus a CSV download of the first 25,000 rows.
- Location name (LocName) joins the format: recognised in files, shown in hover, popups and the largest-locations lists. Country (CountryCode) is read too, with a by-country breakdown.
- scripts/exposure/to_parquet.py converts CSV or Excel to Parquet; Actions > sample-portfolio builds a synthetic Parquet file of 100,000 to 10 million rows; Actions > nsi-exposure now writes Parquet (or CSV) with a LocName column.
- Legend: a minimize button, remembered (minimized by default on phones). Map popups scroll when tall.

## 0.6.0: invite-only lab with the exposure overlay (released inside 0.7.0)

- Lab at /lab/, behind Cloudflare Access (one-time PIN sign-in, free for up to 50 people). The Worker serves the lab only to requests that came through Access and locks it otherwise, including if the Access application is removed or misconfigured. With ACCESS_TEAM and ACCESS_AUD set in wrangler.jsonc it also checks each sign-in token's signature, audience and expiry. Lab pages are private, uncached and kept out of search engines. Setup: docs/DEPLOY.md, step 4.
- Exposure overlay (lab): drop a CSV/TSV, Excel (.xlsx) or zipped point shapefile on the map, or try a 25,000-location synthetic sample portfolio. Read in a Web Worker in the browser with no outside libraries and nothing uploaded. Common OED-style column names are matched by themselves; otherwise a column picker, remembered for files with the same columns.
- Zoomed out, locations roll up into hexagons coloured by TIV; zoomed in, each location is drawn sized by TIV and coloured by TIV, construction, occupancy or year built (views with very many locations show the largest first). Hover for ID, address, the building, contents and BI split, construction, occupancy, stories and year built.
- What's inside this hazard: clicking a US or Canada alert, SPC outlook area, fire perimeter, NWS damage swath, MeteoAlarm country or JMA area adds your locations and TIV inside it to the popup, with the split, top construction and occupancy and the largest locations. Storm reports, earthquakes, GDACS events and fire points use a distance you choose (5 to 100 km); tornado tracks 1.5 km; hurricane tracks 100 km.
- Under hazards now: a live list of TIV under each current US and Canada alert type, SPC day 1 category, the storm reports on the map and current fire perimeters, updated as feeds refresh. Click a row to fly there.
- Public test data: Actions > nsi-exposure builds an OED-style CSV for any state or county from the USACE National Structure Inventory (structure and contents value estimates, Hazus occupancy, construction, stories, year built; no BI), as a download from the run.
- Public site: the Exposure menu now explains the invite-only lab and links to it.
- Tests: Worker lab gate (no token, encoded paths, forged, expired and wrong-audience tokens), the exposure reader on real Excel, shapefile and CSV files, the NSI converter. CI now uses Node 22.

## 0.5.2: layout, phone and live overview

- Brand: the UZI logo stays; its tagline now reads Atmorisk by UziWX.
- Fixed: the base map was stuck on Dark. The globe switch's hidden checkbox covered the whole Map menu, so clicks on Light or Blue Marble toggled the globe instead.
- Status: the red "issues" pill is gone. An amber pill shows only when a layer you have on is not loading; Feed health lives in the ⋯ menu.
- Footer: one short line (Not an official forecast · Data sources · Privacy) that opens the full credits.
- Phones: the menu row is replaced by a Layers button that opens every menu, Climate, Exposure, Active storms and the Guide in one place; each menu has a back button. Base map moves into ⋯. The point report opens as a half-height sheet with a handle to pull it full height, and the map moves so the pin stays in view.
- Menus: a Find a layer box in every menu filters all menus at once (try hail, fire, GFS) and offers the other menus with matches. Descriptions show one line; click to read all. A hand icon marks layers you can click on the map. Layer names drop "(clickable)" and are consistent.
- Panels: On the map moved to the right with the legend; zoom buttons moved to the bottom right. The top layer's legend is always visible, even with the card folded; other legends fold underneath. New legends for US alerts on the map, storm reports, earthquakes and NHC storms; WMS legend images now sit in the legend.
- Timeline: tooltips on every control and keyboard shortcuts: Space play, ← → step (Shift for 6), N now, D past date, L layers, ? guide.
- Right now card (top left): tropical systems, US and Canada warnings, the SPC day 1 risk, the last 24 hours of storm reports, big earthquakes, GDACS orange and red alerts and large wildfires. Each line flies there with the right layers on. Folds to a pill.
- First-visit tour in five steps, skippable, replayable from ⋯ or the Guide.
- Active storms sheet (Hazards menu, Layers on phones, Right now): NHC advisories with intensity and motion, every system in the GFS and ECMWF runs worldwide with peak forecast wind, fly-to buttons, and links to the official centres.
- Storm reports (live and by day), new in Hazards: NWS local storm reports via Iowa Environmental Mesonet. Last 24 hours, the 12z-to-12z day of the timeline in archive mode, or any day back to 2005. Hail sized by diameter, wind by speed, tornadoes on top; click for details and the SPC events page.
- Fixed: the cyclone feed's status line threw an error before it could report (a variable used before it was set), so its Feed health note never updated.
- Map clicks prefer points over lines over areas, so a storm report inside a warning opens the report.
- Fixed: US warning polygons showed only storm-based alerts (mostly flood warnings in winter). The NWS alert feed gives shapes only to tornado, severe thunderstorm, flash flood and some flood warnings; zone-based alerts such as winter storm, wind, cold, heat and most watches and advisories arrive without one. Their zone outlines now come from NOAA's watches/warnings map service, joined back to the full alert text by message ID. Warnings draw above advisories, and a click lists every alert in effect at that spot.
- Climate tab, How the forecast has changed: clearer text while only one month is saved. Seasons are now tracked with their year (a February forecast's DJF is last winter; December's is next winter), so the lines no longer mix different winters. The chart shows the target seasons in the latest forecast, with month labels.
- New one-time backfill of past CPC probability forecasts (February 2026 on): Actions > enso > Run workflow with "Also load past monthly CPC forecasts" ticked. It reads CPC's archive menu, saves a month only when the page itself names that month, and never overwrites. Test: scripts/enso/test_backfill.sh, now in CI.

## 0.5.1 (2026-12-29)
- Fixed US wildfire history showing 0 fires: the year filter now uses the numeric year field, and years the interagency history does not hold yet (2025 until NIFC finalises it in spring) come from the WFIGS perimeter archive by discovery date. The year menu also offers this year so far, and loads up to 6,000 perimeters.
- Wildfires in Canada (History): current active fires from the provinces and territories, sized by area and coloured by stage of control, with satellite perimeter estimates; past years show clickable burned areas from the National Burned Area Composite (1972 on, 400 ha and up). Shares the year menu with the US layer. Data from Natural Resources Canada (CWFIS), via Esri Canada's Living Atlas services, which browsers can read directly.
- Removed the Roadmap. Renamed About and the Guide to Atmorisk by UziWX, with a new About text. Expert resources now list NWS, SPC, WPC, NHC, CPC, NOAA, Tropical Tidbits, PolarWx, Pivotal Weather and College of DuPage.

## 0.5.0 (2026-12-29)
Worldwide.
- Regions button in the search bar: one click to US regions, Canada, Mexico and the Caribbean, Europe (and five sub-regions), Japan, East Asia, Southeast Asia, India, Australia, New Zealand, the tropical basins or the whole world.
- Europe warnings (MeteoAlarm): every member country coloured by its highest awareness level, clickable for the list of warnings, refreshed every 30 minutes by the new global-warnings workflow.
- Japan warnings (JMA): advisories, warnings and emergency warnings by municipality for heavy rain, flood, wind, snow, waves, storm surge and tsunami, with English names. Relayed by the Worker at /api/jma.
- Global disasters (GDACS): live layer for the last 14 days and a History layer for any year since 2008, clickable with alert level and event report. Relayed at /api/gdacs.
- Worldwide radar (RainViewer, past 2 hours), Himawari infrared (NASA GIBS) and Meteosat Third Generation infrared (EUMETSAT) satellite layers.
- Model cyclone tracks now cover every basin, kept continuous across the 180th meridian.
- New views: Europe today, Japan and West Pacific, World disasters now. Guide updated.

## 0.4.6 (2026-12-29)
- The search list now fits between the search bar and the timeline (or the header on phones), sits above everything else, and the timeline fades back while it is open.
- Map labels restyled: cities in title case sized by importance with a soft dark halo, states and provinces as spaced lavender small capitals, bolder country names, quieter water names, and softer dashed state borders (dark, light and Blue Marble bases).
- Compact timeline: the ▾ button shrinks the timeline to play, time and Now; ▴ restores it. Remembered in the browser.

## 0.4.5 (2026-12-29)
Usability and models.
- Place search at the top of the map (place names, postcodes or lat, lon; press / to jump there), with saved places (☆ in a point report) kept in the browser.
- Views: eight ready-made layer sets with zoom (severe day, hurricane watch, winter storm, heavy rain and flooding, wind, heat and cold, tornado history, hurricanes and El Niño).
- GFS vs ECMWF hourly chart in the point report: temperature, running rain total and gusts for 7 days (Open-Meteo).
- New model fields for GFS and ECMWF: 2 m temperature (°F, break at freezing) and 850 mb temperature (°C), plus 10 m wind components.
- Wind animation layers for GFS and ECMWF: moving streaks that follow the timeline, with direction and speed on hover. A still frame when the system asks for reduced motion.
- Loop controls: speed (0.5x to 4x) and range (whole timeline, past only, next 24 h); the next model frames are fetched ahead.
- Legend entries for surveyed tornado damage and wind; Guide updated.
- Model workflows now process 10 fields; their time limits rose to 45 minutes.

## 0.4.4 (2026-12-28)
- Surveyed tornado paths (History): NWS Damage Assessment Toolkit paths with EF damage swaths, clickable for rating, length, width, peak wind, casualties and survey notes. The period follows the timeline (archive date, or the last 30 days) or a chosen year and month; "Show SPC reports for the same period" overlays the reported tracks. SPC tornado popups gain "Surveyed paths that day". Relayed and cached by the Worker at /api/dat.
- Guide: a new tab (and More > How to use UziWx) explaining layers, the timeline and archive, the point report, models, hazards, history, the Climate tab, sharing and feed health.
- The exposure feature is now called Exposure overlay throughout. Docs reworded to keep only general guardrail wording.
- The map hint hides on the first click.

## 0.4.3 (2026-12-28)
Ready for more visitors.
- Shared 30-year climate: the point report's percentiles and 30-year extremes now come from one 1991-2020 ERA5 series per 0.1° place, fetched once by the Worker and kept in R2 for everyone (/api/era5). Extremes show straight away with no button. New places are capped at 8 a day to stay inside Open-Meteo's free limit; past that, the page falls back to fetching from the visitor's own browser as before.
- Shareable views: the address bar now holds the map position, layers, archive time and opened point, and More > "Copy link to this view" copies it. Opening such a link restores that exact view.
- Radar archive now reaches back to 1995 (coarser composite before November 2010).
- A visitor's own layer order is kept when new layers are added (it used to reset).
- robots.txt keeps search engines off /api/ and /data/.

## 0.4.2 (2026-12-28)
Climatology extras.
- Precipitation normals layer (History menu): NASA GPM IMERG monthly normals (2001 to 2022) and annual normal (June 2000 to May 2023) at 0.25°, land and ocean. "Auto" follows the month of the selected time; hover shows inches and mm. Built once by the new climo-imerg workflow.
- Station records in the point report: nearest long-record US station, record high and low for the date (and the opposite records), record precipitation and snow with years, 1991-2020 normals, period of record, and links to xmACIS and NWS NOWData. In archive mode it also shows what was observed that day. Data from ACIS, relayed and cached 6 h by the Worker at /api/acis/.
- Radar archive: a past-date button on the timeline jumps the map to any date and time (12 h either side, every 10 min), with shortcuts to major events. Storm report popups have "Radar at this time". Live-only layers hide in the past; "Now" returns to live.

## 0.4.1 (2026-12-28)
- Fix: historical hurricane tracks never drew. The map engine rejected the colour rule (a 0.5 "tropical storm" class is not allowed in that rule), so the line layer was never created even though the data loaded. Tracks are now coloured by peak wind (same colours).
- Map style errors are now logged to the browser console instead of failing silently.

## 0.4.0 (2026-12-28)
History and climate.
- History menu (live): SPC storm reports (tornado tracks by EF rating, hail by size, wind by speed) for any year since 1950 and month, with this year's preliminary reports; HURDAT2 hurricane tracks since 1851 (Atlantic) and 1949 (East and Central Pacific), filterable by years, ENSO phase, strength, basin and US landfall; US wildfire perimeters (current or any year since 2000, over 1,000 acres).
- Climate tab: CPC ENSO alert status and synopsis, RONI, monthly relative and weekly Niño 3.4, official probabilities and strength probabilities, how the forecast has changed (each monthly issue archived), RONI since 1950 (click a year to map its hurricanes), closest analog years with their following hurricane seasons, US hurricane landfall return periods by ENSO phase and coast, and CPC seasonal temperature and precipitation outlook layers.
- Expert resources page (More menu): Albany forecast links, Climate Reanalyzer, IMERG climatology, xmACIS, ENSO Tracker and more.
- New workflows: hist-data (monthly full, weekly recent reports) and enso (daily).

## 0.3.11 (2026-12-28)
- Timeline: tick labels sit at their true positions, so "Now" moves left when the timeline runs to 7 days; a marker shows where now is; day ticks out to +7 d.
- Cyclone tracks grow with the timeline: drawn up to the selected time, with the rest of the deterministic track as a faint dotted guide; intensity dots appear as time passes.
- Popups explain and link out: NWS alerts show the description and what to do, with a link to the point forecast and full alert text; ECCC alerts show their text; SPC outlook categories are explained with a link to the day 1 outlook; quakes link to the USGS event page; model tracks link to the NHC storm page or outlook.
- New: NHC active storms layer (Hazards) with position, intensity, movement and links to the storm page, advisory and discussion (from NHC's CurrentStorms feed, added to the tc-tracks job, now run after each advisory).

## 0.3.10 (2026-12-27)
- Cyclone tracks (Models > Tropical): ECMWF deterministic and 50 ensemble members from ECMWF's public tropical cyclone track archive, plus GFS tracker tracks from NHC model guidance (a-decks), for the Atlantic and Pacific basins. Developing lows not yet named are dashed. Dots show intensity (TD to Cat 5); rings show each forecast's position at the selected time. Click for time, wind and pressure.
- New workflow tc-tracks builds models/tc/latest.json every 6 h.
- The timeline extends to 7 days when the track layer is on.

## 0.3.9 (2026-12-27)
- Rain vs return period (US): GFS or ECMWF rain over the 24 h ending at the selected time, classed against NOAA Atlas 14 24-hour depths (1, 2, 5, 10, 25, 50, 100-year). Hover gives the rain and the depths either side. Screening signal for flood risk; contiguous US only.
- New one-off workflow climo-atlas14 builds the return-period grids (7 PNGs, about 2 MB) in R2 at models/climo/atlas14/.
- Models menu: "Compare and risk" section (compare and trend, rain vs return period).
- Fix: the hover readout threw an error when the mouse was outside the model area.

## 0.3.8 (2026-12-27)
- New look, "night strike": UZI logo with a lightning bolt through it, a bolt tab icon (favicon.svg), and an electric-violet accent on near-black panels. Map weather colours unchanged.
- Compare and trend (Models > Compare): pick a field, then ECMWF minus GFS at the same time, or how the latest GFS or ECMWF run changed from a run 12, 24 or 36 h earlier. Stepped difference colours, clear near zero; hover shows the difference.
- Pipelines publish runs.json (the kept runs) for the trend view. Trend fills in as runs accumulate (4 kept).

## 0.3.7 (2026-12-27)
- Models menu: GFS, ECMWF and Canadian are collapsible sections (closed by default, remembered), each showing how many fields are on. Names inside a section drop the model prefix.
- NWS point forecast: retries up to 3 times (1.5 s, then 3 s) when the gridpoint service hiccups.
- HRRR: no more probing archived runs (IEM never serves them); latest-run tiles are used directly, so no 404s in the console.
- GitHub Actions: checkout v5 and setup-python v7 (Node 24), clearing the Node 20 warning. Supersedes Dependabot's setup-python PR.

## 0.3.6 (2026-12-27)
- ECMWF IFS: the same six fields from ECMWF's free open data (CC BY 4.0) at 0.25°, 00z and 12z, 7 days (3-hourly to 144 h, then 6-hourly). New workflow models-ecmwf runs at 08:25 and 20:25 UTC. Data from the Google Cloud mirror, falling back to data.ecmwf.int.
- ECMWF gust is the strongest gust since the previous step (3 or 6 h); none at hour 0. Precipitation is ECMWF's own running total.
- The 0.1° tier (published since 20 Oct 2026) is one setting away (ECMWF_RES in fields.py); 0.25° keeps it comparable with GFS and light in the browser.
- Models menu grouped into GFS (NOAA) and ECMWF; the shared note moved to the menu introduction.
- Timeline: where ECMWF steps every 6 h, in-between times use the nearest step.
- Credits: "Contains modified ECMWF open data (CC BY 4.0)" in the footer and the credits list.

## 0.3.5 (2026-12-27)
- Fix: re-running the same cycle (e.g. 00z again with more fields) could leave browsers and Cloudflare showing the earlier copy for up to 7 days, because run files are cached as never-changing. Each publish now has its own version tag (?v=), so the newest copy always loads.
- New runs show up at once: latest.json is no longer cached at Cloudflare's edge (it was held up to 5 minutes).
- Five more GFS fields: 500 mb height (dam, contours every 6), surface wind gust (mph), total precipitation since run start (in), precipitable water (in) and most-unstable CAPE (J/kg). All six run by default, twice a day.
- Precipitation: GFS stores rain in buckets (0-3, 0-6, 6-9, 6-12 h ...); the pipeline chains them into a running total, or uses GFS's own 0-to-hour total when a file has one.
- Stepped colour scales in the style of the model-viewer sites (own colours) for all six fields, with stepped legends. Pressure moved to the same style.
- Smoother shading: frames are upsampled 2x before colouring, so band edges no longer look like grid squares.
- Hover values use each field's own precision (e.g. 1.27 in, 2350 J/kg).
- Pipeline fetches each hour's index once for all fields. Storage: about 0.1 GB per run, 0.4 GB for the 4 kept runs.

## 0.3.4 (2026-12-27)
- models-gfs: the manual-run box is now "Forecast length in hours" (default 168), not a list of hours. Typing 168 in the old box published only the +168 h frame, so the map showed "no data at this time".
- The pipeline refuses to publish a run without hour 0 and at least two frames.

## 0.3.3 (2026-12-26)
- Deploy fix: the site runs on Cloudflare Workers (Workers Builds, `npx wrangler deploy`), not Pages, so Pages Functions never ran. Added wrangler.jsonc (Worker "uziwx", static assets, R2 binding MODELS -> uziwx-data), worker.mjs (serves /data/models/* from R2, everything else from static assets) and .assetsignore (keeps scripts, docs, workflows and config off the website).
- functions/ and _routes.json are no longer used (ignored at deploy).
- CI runs a worker unit test with a fake bucket.

## 0.3.2 (2026-12-26)
- Storage policy: forecasts only. The model archive (every run's hour-0 analysis) is off by default (ARCHIVE = False in scripts/models/fields.py), so R2 storage stays flat at about 3.5 GB worst case and inside the free 10 GB.
- The latest 4 runs are kept instead of 2, for a two-day trend loop.

## 0.3.1 (2026-12-26)
Redesigned interface: map first, less clutter, room to grow.
- The left sidebar is replaced by top-bar menus (Radar and satellite, Models, Hazards, History, Exposure), each a dropdown of layers with on/off switches, grouped into sub-sections. Badges show how many layers are on per menu.
- "On the map" card: only the layers that are on, with transparency, reorder across groups (the list is the drawing order), remove, and their legends. Collapsible; collapsed by default on phones.
- Alerts (with a warning-count badge), Feed health (with a status pill), Map settings and More are compact buttons on the right.
- Full-screen panels for features that need room: About, Roadmap, Data sources and credits, and previews of the History explorer and Exposure lab. They open from the menus or by link (#about, #roadmap, #history, #exposure, #credits) and close with Esc.
- Translucent floating panels, custom icons, toggle switches. On phones, menus scroll horizontally and dropdowns open as bottom sheets.
- Fix found in testing: a hidden full-screen panel could still block clicks; hidden elements now always stay hidden.

## 0.3.0 (2026-12-26)
v0.3 step 1: our own GFS processing, starting with sea-level pressure.
- scripts/models: field registry (fields.py), GFS fetcher (gfs.py) and grid encoding (encode.py). Picks the newest complete 00z or 12z run, downloads only the needed bytes via NOAA's .idx files, cuts out North America (10 to 75 N, 170 to 50 W), reprojects rows to Web Mercator and writes value-encoded PNGs plus a manifest. Keeps the latest two runs and archives every analysis (hour 0).
- .github/workflows/models-gfs.yml: runs at 05:40 and 17:40 UTC. Publishes to R2 when the secrets exist, otherwise saves the output as a downloadable artifact.
- functions/data/models: Cloudflare Pages Function serving R2 at /data/models on the site's own address (no domain needed), with edge caching.
- js/models.js: decodes values in the browser, colours them, draws isobars every 4 hPa with labels, finds H and L centres, and shows the value under the cursor.
- New layer "GFS sea-level pressure (isobars, H/L)". The timeline extends to 7 days in 3-hourly steps while a model layer is on.
- Fix found in testing: the security policy blocked MapLibre's local image data; connect-src now allows data: and blob:.
- CI: model maths unit tests, and an end-to-end pipeline test on synthetic GRIB2 data (checks the low lands where it was placed).
- Settings: 7-day forecasts, 00z and 12z runs only.

## 0.2.6 (2026-12-26)
First live deployment on Cloudflare Pages.
- Canadian precipitation type restored to GDPS_15km_PrecipType-Significant1h (from ECCC documentation). The GDPS.DIAG_NW_PT1H name introduced in 0.2.1 does not exist on the live server.
- Feed health lists every missing WMS layer for a source, not only the last one checked.
- docs/DEPLOY.md: branch protection without required status checks while uploading through the website; GitHub Pages workflow disabled; uploading files into the repository root.

## 0.2.5 (2026-12-26)
- Fix: satellite (and radar) layers from Environment Canada showed nothing on "Now". Images publish 10 to 30 minutes after their timestamp, and the site only accepted a frame within one 10-minute step. The newest image is now used for up to 45 minutes after its time.
- Status tag on these layers shows the time of the image on screen, for example "image 05:50 UTC".
- New layer: GOES-West night IR (Environment Canada), so the western half has night coverage.
- Natural colour layers note that they are blank at night.

## 0.2.4 (2026-12-26)
Hardening and hosting prep.
- Base maps switched from CARTO (now needs an API key, watermark without one) to OpenFreeMap: free, no key, no request limits, commercial use allowed. Blue Marble draws NASA imagery under OpenFreeMap labels and borders. If a base style fails to load within 10 s, the map falls back to NASA imagery; this now also covers switching base maps.
- MapLibre and fonts are self-hosted in vendor/ (no unpkg or Google Fonts at runtime). CI verifies their checksums.
- _headers for Cloudflare Pages: content security policy limited to the registered data hosts, security headers, and cache rules (libraries cached a year, code 5 minutes). CI checks every data host is allowed by the policy.
- Environment Canada attribution statement added as its licence requires; footer credits updated.
- Privacy page: no cookies or tracking, what is sent to data providers, what stays in the browser.
- docs/DEPLOY.md: Cloudflare Pages, invite-only lab behind Cloudflare Access, R2 custom domain, protection rules.

Reused: Inter 5.3.2 and Outfit 5.3.1 via Fontsource (SIL Open Font License 1.1).

## 0.2.3 (2026-12-18)
- Canadian GDPS 2 m temperature renamed to GDPS_15km_AirTemp_2m (ECCC retired legacy names such as GDPS.ETA_TT in its July 2026 release).
- Canadian alerts: only clean polygon features with a small set of properties are sent to the map, so one malformed item can no longer break the layer.
- The 0.2.1 edits were not made by the project owner or by Claude in this chat. They were audited on 2026-12-18 (no new hosts, no data sent anywhere, nothing hidden) and kept because live testing showed them working.

## 0.2.2 (2026-12-18)
Fixes from the first live test.
- NDFD layer removed from the browser: the server sends no CORS header, and MapLibre needs one to load tiles. NDFD moves to the v0.3 pipeline.
- HRRR: the site now probes the last five hourly runs and uses the newest one IEM serves, falling back to IEM's latest-run tiles. Fixes the 503 errors.
- Point report no longer hits Open-Meteo's free limit (429). Percentiles use one 23-day window per year (about 50 call units instead of about 780). The 30-year extremes chart loads only on request and states its cost. Both are cached in the browser for 30 days.
- Clear messages when Open-Meteo's limit is reached; NWS "no forecast at this point" wording.
- Globe view labelled experimental (WebGL errors seen on one machine).
- Health check now requires CORS on tile and WMS servers as well as JSON feeds.

## 0.2.1 (2026-12-18)
- Archived NEXRAD, MRMS and HRRR frames load from IEM's 14-day-cache endpoint (/c/).
- Canadian precipitation type now uses GDPS.DIAG_NW_PT1H with the SIGPRECIPITATIONTYPE style.
- NDFD requests use WMS 1.1.1 (srs, not crs).
- Tile health judged per layer on the share of failed tiles; every failure and every missing WMS layer is logged to the console with the layer id.
- Base map status reported in Feed health.

## 0.2.0 (2026-12-13)
Layer system on MapLibre GL.
- Map engine moved from Leaflet to MapLibre GL JS 5.24.1 (WebGL). Pinned to 5.x because 6.x ships only as ES modules, which break opening index.html from disk.
- Base maps: CARTO dark, CARTO light, NASA Blue Marble; globe view toggle. Falls back to Blue Marble if the chosen base fails to load.
- Layer catalogue in js/layers.js, grouped: live observations, forecast models, hazards and outlooks, historical (placeholder).
- New layers: NEXRAD archive (any 5-minute time), ECCC North America radar (rain, snow), GOES-East/West natural colour and night IR (GeoMet), GOES-East IR band 13 and water vapour band 9 (IEM), MRMS 24 h rainfall with archive, lightning density (nowCOAST, experimental), HRRR simulated radar 0 to 18 h, Canadian GDPS 2 m temperature and precipitation type, NDFD max temperature (experimental), NWS watches/warnings/advisories (all zones), NHC tropical.
- Per-layer opacity, reorder within group, status badge (latest, no data at this time, not found, tile error), WMS legends.
- Unified timeline from 3 h ago to 18 h ahead driving every timed layer; play, step with arrow keys, Now button; frames swap double-buffered to avoid flicker.
- WMS layers read their real time steps from the server at load; unknown or renamed layers are greyed out instead of failing silently.
- Health check validates every registered WMS layer name daily; CI checks every layer points to a registered source.

Reused: MapLibre GL JS 5.24.1 (BSD-3-Clause).

## 0.1.0 (2026-12-12)
Base layer.
- Map with CARTO dark basemap; IEM NEXRAD mosaic with 55-minute loop.
- NWS and ECCC active alerts, alert list by event and severity, top-line counts.
- Optional SPC Day 1 outlook and USGS M2.5+ earthquakes.
- Point report: Open-Meteo forecast, NWS text forecast, ERA5 1991–2020 percentiles, week's biggest signal, annual maxima with Gumbel return levels.
- Feed health panel; daily source-health workflow; ci, deploy and Dependabot.
- Phase 2 starter: FEMA declarations pipeline.

Reused: Leaflet 1.9.4 (BSD-2-Clause).
