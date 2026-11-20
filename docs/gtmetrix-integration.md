# GTmetrix integration

Technical SEO → **GTmetrix** (`/tech-seo/gtmetrix`). API key: Settings → **GTmetrix** (or the page's *API settings* tab).
Built against the official GTmetrix REST API 2.0 docs (https://gtmetrix.com/api/docs/2.0/). Only documented endpoints and
fields are used; anything GTmetrix does not return is stored as `NULL` and shown as "Not provided".

## How it works

1. **Key** – verified with `GET /status`, then stored AES-GCM encrypted (`gtmetrix_settings.api_key_enc`). Encryption key:
   `GTMETRIX_ENCRYPTION_KEY`, falling back to `GBP_TOKEN_ENCRYPTION_KEY` (already provisioned). The key is never returned
   by any endpoint and never stored in the browser.
2. **Run a test** – `POST /tests` (`report: lighthouse`). A test already running for the same page is reused (no second
   credit). The test row is saved before GTmetrix is called.
3. **Track it** – `GET /tests/{id}` (3 s interval, honours `Retry-After`): `queued → started → completed|error`; a 303 means
   completed. Polled by the browser **and** by a server-side poller (so closing the tab loses nothing). On page load,
   unfinished tests are reconciled.
4. **Ingest** – `GET /reports/{id}`, then the report's `lighthouse` and `har` links and `resources/resource-summary`.
   Each resource is best-effort; a missing one is recorded in `notes` and never fails the report.
5. **Store** – normalised columns **and** the complete raw responses (gzip, `gtmetrix_report_raw`). Recommendations come from
   Lighthouse audits that did not pass; the waterfall comes from the HAR.
6. **Show** – dashboard reads the database. A slim, non-sensitive summary is cached in `localStorage`
   (`gtmetrix_cache_v1_<user>_<project>`, 30 min TTL) for instant first paint; the database always wins.

## Tables (additive, created lazily with `CREATE TABLE IF NOT EXISTS`, no foreign keys – same convention as the Studio)

`gtmetrix_settings`, `gtmetrix_tests`, `gtmetrix_reports`, `gtmetrix_report_raw`, `gtmetrix_recommendations`, `gtmetrix_waterfall`.
History is the ordered set of `gtmetrix_reports` rows (no separate history table: it would duplicate the same data).
Every row is scoped by `user_id` (and `project_id`); idempotency via unique keys on `(user_id, gt_report_id)` etc.

## Endpoint

One route, `/api/gtmetrix` (registered once in `vite.config.js`): `GET ?view=settings|options|dashboard|report|export|compare|raw`,
`POST {action: save-key|test-key|start|poll|reconcile|ai-summary}`, `DELETE` (disconnect; saved reports are kept).

## Files

- Backend: `functions/_lib/gtmetrix-{client,normalize,store,service,ai}.js`, `functions/api/gtmetrix.js`
- Frontend: `src/pages/techseo/GtmetrixAudit.jsx`, `src/components/gtmetrix/*`, `src/hooks/useGtmetrix.js`,
  `src/lib/gtmetrix{Api,Cache,Export,Format,Metrics}.js`, `src/pages/settings/panels/GtmetrixPanel.jsx`
- Edited (additive lines only): `src/App.jsx` (route), `TechSeoSecondaryNav.jsx`, `TechSeoTopBar.jsx`, `DashboardSidebar.jsx`
  (nav), `settingsCatalog.js` + `SettingsPage.jsx` (Settings tab), `vite.config.js` (route registration)
- Tests: `tests/gtmetrix.test.js`, `src/lib/gtmetrixClient.test.js`; `tests/settingsTabs.test.js` expected tab list gained `gtmetrix`

## Honest limits

- INP is not shown: GTmetrix does not report it, and TBT is a different metric.
- Severity of a recommendation is derived from the Lighthouse audit's own score (GTmetrix supplies no severity field).
- Waterfall stores the first 500 HAR entries; HAR extensions (`_initiator`, `_transferSize`) are used when present.
- Each test costs GTmetrix API credits (Lighthouse report = 1 credit); concurrent-test and rate limits are surfaced, not hidden.
- Verified against a fake GTmetrix server and a real MySQL, not against the live GTmetrix API (no key was available).

## Rollback

The feature is isolated; rolling back does not touch existing data.

1. Restore the previous build: `rm -rf dist && cp -a dist.bak-<date> dist` (backups are taken before each deploy), restore the
   `*.bak-<date>` copies of the edited files, and restart `seo-crawl.service`.
2. Remove the new files listed above (optional; unreferenced files are inert).
3. Tables are optional to drop: `DROP TABLE gtmetrix_waterfall, gtmetrix_recommendations, gtmetrix_report_raw, gtmetrix_reports, gtmetrix_tests, gtmetrix_settings;`
   Dropping them discards saved GTmetrix history only; nothing else references them.
