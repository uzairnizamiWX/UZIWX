# Deploying UziWx (hybrid: public map, invite-only lab)

Target setup: code on GitHub, site on Cloudflare Pages, model data on Cloudflare R2, invite-only tools behind Cloudflare Access. All on free plans.

## How the hybrid works

| Part | Who can see it | Where it lives |
|---|---|---|
| Live map, model viewer, point report | Everyone | `/` (site root) |
| Lab: exposure upload, 30-year archive, compare mode | Invited emails only | `/lab/` |
| Public model and climate data | Everyone (cached, rate-limited) | `data.<your-domain>` (R2) |
| Lab-only data | Invited emails only | `data.<your-domain>/lab/` (R2, behind Access) |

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
   - Domain: `<your-domain>/lab` (and `data.<your-domain>/lab` once R2 is set up).
   - Policy: Allow, Include, Emails: the addresses you approve.
4. To approve someone: add their email to the policy. To remove: delete it. Changes apply within a minute.
5. Request flow for now: a "Request access" link that opens an email to you. Optional later: a short form protected by Cloudflare Turnstile.

### 5. R2 (needed from v0.3)
1. R2 > Create bucket `uziwx-data`.
2. Settings > Custom domains > connect `data.<your-domain>`. Do not enable the public `r2.dev` address.
3. Create an API token with "Object Read & Write" on this bucket only. Save it in GitHub: Settings > Secrets > Actions as `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_ACCOUNT_ID`. Never put these in the site code.
4. Add `https://data.<your-domain>` to `connect-src` and `img-src` in `_headers` (CI will remind you).

### 6. Protection rules (Security > WAF, on your domain)
1. Hotlink rule (custom rule, Block): requests to `data.<your-domain>` whose Referer is not empty and not your site. This stops other sites embedding your data; it does not stop a determined scraper.
2. Rate limit (the free plan includes one rule): `data.<your-domain>`, more than 600 requests per 10 seconds from one IP, block for 10 seconds. Tune after watching real traffic.
3. Cloudflare Web Analytics (cookie-free): turn on for the Pages project to see visitors and page-load times.

## Checks after each deploy
- Open the site, check Feed health is mostly green.
- Open the browser console: no "Refused to connect" (security policy) messages.
- Open `/lab/` in a private window: you should get the Cloudflare sign-in page, not the content.
