# Deploying Atmorisk by UziWX (hybrid: public map, invite-only lab)

Target setup: code on GitHub, site on Cloudflare Pages, model data on Cloudflare R2, invite-only tools behind Cloudflare Access. All on free plans.

## How the hybrid works

| Part | Who can see it | Where it lives |
|---|---|---|
| Live map, model viewer, point report | Everyone | `/` (site root) |
| Lab: exposure upload, 30-year archive, compare mode | Invited emails only | `/lab/` |
| Public model data | Everyone (cached) | `/data/models/` (R2 through a Pages Function) |
| Lab-only data | Invited emails only | `/lab/data/` (R2, behind Access) |

Rule: lab code and lab data live only under `/lab/` paths. Nothing in the public pages may load or link lab data. That is what makes the gate real: Access sits in front of the path, so there is no way around it from the browser.

Scaling: the public part has no user limit (static files on Cloudflare's network). The lab is limited to 50 invited users on the free Access plan; beyond that it is $7 per user per month, or we build our own accounts.

## One-time setup

### 1. GitHub
1. Create a repository (public is fine; it gives unlimited Actions minutes). Upload the *contents* of the project folder to the top level of the repository, not the folder itself. Browsers skip folders starting with a dot when dragging, so create `.github/workflows/ci.yml` with Add file > Create new file, then upload the other workflow files into that folder.
2. Turn on two-factor authentication for your GitHub account.
3. Settings > Rules > Rulesets > new branch ruleset on the default branch: Restrict deletions and Block force pushes. Leave "Require status checks" off while you upload through the website (it would block direct uploads); after each upload, check the Actions tab for a green ci tick.
4. Disable the `deploy` workflow (Actions > deploy > ... > Disable workflow) since Cloudflare hosts the site.
5. Replace `YOUR_USER` and `YOUR_EMAIL` in `scripts/check_sources.py` and `scripts/phase2/*.py`.

### 2. Cloudflare account
1. Sign up (free) and turn on two-factor authentication.
2. Optional but recommended: a domain (about $10 a year). Access, R2 custom domains and the hotlink rule all work best on your own domain. Without one, the site lives at `<project>.pages.dev`.

### 3. Cloudflare Pages
1. Workers & Pages > Create > Pages > Connect to Git > pick the repository.
2. Build settings: framework "None", build command empty, output directory `/`.
3. Deploy. Every push to `main` now redeploys automatically; `_headers` is applied (caching and security policy).
4. If you added a domain, attach it under the project's Custom domains tab.
5. The GitHub Pages workflow (`deploy.yml`) can stay as a fallback mirror or be disabled.

### 4. Cloudflare Access for the lab (v0.6, about 10 minutes)
The lab (`/lab/`, the exposure overlay) is served by the Worker only to requests that came through Cloudflare Access. Until the steps below are done, `/lab/` shows an "invite only" page to everyone, you included. That is intended: it fails closed.

1. Cloudflare dashboard > Zero Trust. If asked, pick a team name and the Free plan (up to 50 users).
2. Settings > Authentication > Login methods: make sure "One-time PIN" is there (people type their email and get a code; no passwords). Google or GitHub sign-in can be added as a backup.
3. Access > Applications > Add an application > Self-hosted.
   - Name: Atmorisk lab. Session duration: 24 hours (or what you prefer).
   - Public hostname: your workers.dev hostname (for example `uziwx.atmorisk.workers.dev`), path `lab*` so it covers `/lab`, `/lab/` and everything under it.
   - Policy: Action Allow, Include > Emails > your own address. Add invited people's emails here later.
   - Save.
4. Open `/lab/` in a private window: you should get the Cloudflare sign-in, a code by email, then the lab.
5. Turn on the full token check (recommended): in the application's overview, copy the "Application Audience (AUD) Tag". In `wrangler.jsonc`, set `"ACCESS_TEAM"` to your Zero Trust team name (the part before `.cloudflareaccess.com`) and `"ACCESS_AUD"` to that tag, and upload the file. The Worker then checks each sign-in token's signature, audience and expiry, not only that one is present.
6. To invite someone: add their email to the policy. To remove someone: delete it. Changes apply within a minute.

The lab reads location files in the visitor's browser only. Nothing is uploaded, so the gate decides who can use the tool; it does not guard stored data, because there is none.

### 5. R2 for model data (v0.3)
No domain is needed: the Worker (`worker.mjs`) serves the bucket at your site's own address, `/data/models/...`. The site runs as a Cloudflare Worker with static assets (Workers Builds, deploy command `npx wrangler deploy`). Its settings, including the R2 binding `MODELS`, live in `wrangler.jsonc`; a deploy replaces settings made only in the dashboard, so change bindings in that file.
1. Storage & databases > R2 Object Storage > Overview: complete the checkout for the free plan. Cloudflare usually asks for a payment method; with forecasts-only storage (about 3.5 GB) usage stays inside the free tier. Then Create bucket: name `uziwx-data`, location Automatic, storage class Standard (the free tier covers Standard only). Do not enable public access or the `r2.dev` address.
2. Connect it to the site: already done in `wrangler.jsonc` (binding `MODELS` -> `uziwx-data`). Upload wrangler.jsonc, worker.mjs and .assetsignore to the repo's top level; Workers Builds deploys automatically. Check: `/data/models/gfs/latest.json` returns a short "Not found" until the first model run.
3. R2 > Manage API tokens > Create API token: permission "Object Read & Write", applied to the `uziwx-data` bucket only. Copy the Access Key ID, Secret Access Key, and your Account ID (shown on the R2 overview page).
4. GitHub repository > Settings > Secrets and variables > Actions > New repository secret, three times: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. Never put these in any file.
5. Actions > models-gfs > Run workflow. When it finishes, switch on "GFS sea-level pressure" on the live site.

Before R2 exists, the same workflow still runs: it saves its output as a downloadable artifact (Actions > the run > Artifacts > gfs-output) so you can inspect real GFS frames.

### 6. Protection rules (Security > WAF, on your domain)
1. Hotlink rule (custom rule, Block; needs your own domain): requests to `/data/models/*` whose Referer is not empty and not your site. This stops other sites embedding your data; it does not stop a determined scraper.
2. Rate limit (the free plan includes one rule; needs your own domain): `/data/models/*`, more than 600 requests per 10 seconds from one IP, block for 10 seconds. Tune after watching real traffic.
3. Cloudflare Web Analytics (cookie-free): turn on for the Pages project to see visitors and page-load times.

## Checks after each deploy
- Open the site, check Feed health is mostly green.
- Open the browser console: no "Refused to connect" (security policy) messages.
- Open `/lab/` in a private window: you should get the Cloudflare sign-in page, not the content.

## 7. Return-period grids (v0.3.9, once)

Actions > climo-atlas14 > Run workflow. It downloads NOAA Atlas 14 24-hour grids for the contiguous US (7 return periods x 7 regions), averages them onto the 0.25-degree model grid and publishes them to R2 at models/climo/atlas14/. Takes a few minutes; re-run only if NOAA updates Atlas 14 (Atlas 15 is due to replace it).

## 8. Cyclone tracks (v0.3.10)

Actions > tc-tracks runs every 6 hours by itself; run it once by hand after uploading. Its log ends with "done: N systems in the North America basins" and, above it, how many ECMWF tracks were decoded worldwide (a check that decoding works even when the Atlantic and Pacific are quiet).

## 9. History and climate data (v0.4)

Run once by hand after uploading, then they run on their own:
- Actions > hist-data > Run workflow (mode full). Downloads the SPC report database and this year's daily reports, and HURDAT2 with ENSO phases. About 10 to 20 minutes the first time. Log ends with "done: N years" and "done: N storms; US hurricane landfall every ... yr".
- Actions > enso > Run workflow. Log ends with the CPC alert status and the current issue month.
Wildfire perimeters and CPC seasonal outlooks load straight from NIFC and NOAA map services; nothing to run.

## 10. Loss data (v0.10)

The Losses menu works as soon as the files are uploaded: its event list is data/losses/events.json, built from NOAA's archive and scripts/losses/curated.json. To refresh it after editing curated.json: `python scripts/losses/build_events.py --out data/losses/events.json`, then upload the new file.
County damage and flood claims (point report and NFIP figures on events) come from a workflow. Run it once by hand, then it runs on the 3rd of each month:
- Actions > losses > Run workflow. Downloads NWS Storm Events since 1996 and every NFIP claim from OpenFEMA. About 30 to 90 minutes the first time. The log ends with `done:` and the number of states and NFIP events. Tick "Storm Events only" for a quicker first try.

## 11. Ensemble chances and climate ranks (v0.12)

- Actions > models-gefs runs twice a day by itself (06:17 and 18:17 UTC); run it once by hand after uploading. It reads the 31 GEFS members for the next 7 days (about 3 GB of byte-range requests, 20 to 40 minutes) and publishes models/gefs/. The log lists each member's peak gust and wettest 24 hours, then `done: 10 products from 31 members`.
- Actions > climo-era5 is a one-off. First make a free account at cds.climate.copernicus.eu, open the dataset "ERA5 post-processed daily statistics on single levels from 1940 to present" and accept its licence, then copy your personal access token from your CDS profile into a new GitHub secret named CDSAPI_KEY (Settings > Secrets and variables > Actions; never in a file or a chat). Run the workflow. The Copernicus queue decides the speed: expect several hours. If it stops at the time limit, run it again; finished years are kept and it carries on. The log ends with `done: 120 grids`.
- In the lab, Exposure panel > Data self-check shows both as green once published.

## 12. Hail swaths, Mexico alerts, county history, AIFS, snow and ice (v0.13)

- Actions > mesh runs every hour by itself. Run it once by hand; to fill past seasons, run it with "days", for example 2024-03-01:2024-09-30 (about 1 minute per 30 days; each day is a 0.1 to 0.5 MB image).
- Actions > global-warnings now also builds Mexico's alerts (scripts/global/smn.py). Nothing to set up.
- Actions > losses: run it once more by hand so it adds FEMA declarations and NFIP take-up (models/losses/decl/ and nfip-pif.json). Tick nothing; about 5 extra minutes.
- Actions > models-aifs runs twice a day by itself; run it once by hand. Log ends with `done in ... s: mslp 29 frames ...`.
- Snowfall and freezing rain come with the next models-gfs and models-ecmwf runs (fields snow and ice are now in the default list).
- The Sandy surge scenario loads from a public ArcGIS layer (services1.arcgis.com, added to the security policy in _headers).
- Exposure panel > Data self-check shows each of these once published.

