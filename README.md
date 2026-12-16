# TRACE Act Watch

A dependency-free public data site following H.R. 11301, potentially covered open models, and archive availability. The bill names no companies or models; Commerce has not set the parameter threshold. This watchlist is a sample, not a legal determination.

## Data and refresh

- Congress.gov API (Library of Congress): bill, actions, cosponsors and text formats. Up to four sequential calls when changed, otherwise one. API keys are sent only in a header.
- Hugging Face Hub API: each configured organization's top 25 downloads plus models created in the last seven days. Downloads are rolling 30-day counts.
- OpenFace (MIT): global stats and a streamed catalog filtered to configured organizations. Archive joins are case-insensitive.

Organizations and sampling settings live only in config/families.json. Refresh is scheduled every six hours. Sources fail independently and preserve previous good data with stale status; no previous snapshot means Unavailable. data/run.json records per-run checks and is included in builds but ignored by git. Timestamp-only changes do not rewrite snapshots. History records at most one changed entry per UTC day. Events retain 30 days.

The December 16, 2026 round 4 live refresh succeeded for all three sources (Congress.gov, Hugging Face and OpenFace); the OpenFace catalog line-size limit was raised to 64 MB after a real catalog line exceeded the old 4 MB guard. The committed snapshot records one cosponsor, two distinct actions and committee referral, with the API-provided introduced bill PDF. Actions with the same date and text are counted once regardless of code; the raw API count remains in bill.api_counts. It tracks 120 models, of which 95 (79.2%) are archived, 423 OpenFace repos from the configured organizations, and one release in the last seven days. These figures describe this snapshot, not fixed totals. Bootstrap archive events have been removed; subsequent events require a valid previous model archive state and record archive additions, removals, tier changes or health changes.

We use PostHog for anonymous usage analytics. The public client project key is intentionally included. Assets and data use relative paths and work at a domain root or repository subpath.

## Local commands

Use Node 22, with no npm dependencies:

```sh
node scripts/refresh.mjs
node --test tests/*.test.mjs
DEPLOY_ENV=preview node scripts/build-site.mjs /tmp/traceactwatch-preview
DEPLOY_ENV=prod node scripts/build-site.mjs /tmp/traceactwatch-prod
```

Serve a built directory with any static HTTP server. The page fetches local JSON and requires JavaScript for live data; static context and sources remain readable without it.

scripts/og-card.html is the source for the 1200×630 social card and declares the bundled Manrope variable font's weight range. The existing PNG is under 150 KB; the operator will re-render it with Chrome after round 3. The operator verified both preview and production at 1280px and 390px with no overflow or JavaScript errors. Builds supply a minimal data/run.json when no refresh run file exists.

## Deployments

GitHub Pages only. The source repository's Pages build is a **preview**: noindex, canonical pointing to production, and a feedback pill that opens a prefilled issue in this repository. Production is built from the same revision, with self-canonical metadata, sitemap and robots.txt, and no feedback assets.

The workflow deploys preview to this repository and publishes the production artifact into site/ on alfred-pennyworth-ai/traceactwatch-prod using a non-forced push. deploy/prod-pages.yml is copied to that repository's Pages workflow. No deployment is performed by a local build.

Configuration in the source repository:

- SITE_URL variable: optional preview URL override.
- PROD_SITE_URL variable: optional production URL override. Set this when changing to a custom domain, and configure that domain in production GitHub Pages. A production CNAME is generated automatically for a host outside github.io; preview never gets one.
- CONGRESS_API_KEY secret: optional; an empty value uses the rate-limited public DEMO_KEY.
- PROD_DEPLOY_KEY secret: SSH deploy key with write access to the production repository.

DEPLOY_ENV accepts preview or prod; FEEDBACK accepts 1 or 0 (defaults follow the environment). SITE_URL and PROD_URL accept HTTP(S) URLs without credentials, query or fragment. Build commit metadata comes from GITHUB_SHA.

Refresh validation restores committed data if a refresh or tests fail. Scheduled data changes are committed by github-actions[bot] before both builds. Source failures are represented in the data and do not erase good snapshots.

Not affiliated with Congress, Hugging Face or OpenFace. Not legal advice.
