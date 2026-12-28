# Deploying UziWx (hybrid: public map, invite-only lab)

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

### 4. Cloudflare Access for the lab
1. Zero Trust > choose the Free plan.
2. Settings > Authentication > add "One-time PIN". Also add Google or GitHub sign-in as a backup, since PIN emails are occasionally delayed or filtered.
3. Access > Applications > Add > Self-hosted.
   - Domain: `<your-site>/lab` (this also covers `/lab/data/`).
   - Policy: Allow, Include, Emails: the addresses you approve.
4. To approve someone: add their email to the policy. To remove: delete it. Changes apply within a minute.
5. Request flow for now: a "Request access" link that opens an email to you. Optional later: a short form protected by Cloudflare Turnstile.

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
