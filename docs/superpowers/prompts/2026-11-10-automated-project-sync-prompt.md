# Automated Project Crawling & Data Sync — Implementation Prompt (v2, project-specific)

Site: https://aismart.thetowertech.com — Stack: React 18 + Vite, Node functions in `functions/`, MySQL (mysql2), systemd service `seo-crawl.service` (`vite preview` on :4173), Apache reverse proxy.

> Upgraded from the original master prompt. Changes: (a) every "inspect the app" item is already answered below from the real code, (b) generic wording is replaced by the actual tables/files/patterns, (c) scope is cut to what the architecture supports, (d) decisions the original left open are made explicit, (e) the cut-off tail (section 11 onward) is completed. Anything marked **DECIDE** is a choice for you before coding starts.

---

## 1. Goal

Per-project automation that, on a schedule and without anyone opening the app, refreshes **website crawl data, Google Search Console data, and the other project data sources already in the app**, writes the results to MySQL, and exposes status, history and manual controls in the UI.

Not a new standalone crawler: it must reuse the existing crawler logic, GSC code, storage and job patterns listed below.

## 2. What already exists (findings — do not rebuild)

| Area | Current state | Where |
|---|---|---|
| Projects | MySQL `user_projects` (unique `user_id`+`project_id`; `project_id` is a **string** like `proj_1731…`, `user_id` is bigint). Already has `schedule` (default `weekly`), `url_limit`, `respect_robots`, `render_js`, `total_urls`, `crawled_on`, `project_data` JSON. `schedule` is currently only a stored setting, **nothing executes it**. | `mysql_tables.sql`, `functions/api/projects.js` |
| Website crawling | Runs **in the browser**: `startCrawl` in `CrawlContext.jsx`, pure helpers in `src/lib/siteCrawler.js` (URL normalising, exclusions, robots rules, link discovery, row builders), fetching through `POST /api/crawler/fetch` (`functions/_handlers/crawler-fetch.js`). Results are held in **IndexedDB** (`src/lib/crawlStorage.js`). There is **no server-side crawl store and no server-side crawl loop.** | `src/context/CrawlContext.jsx`, `src/lib/siteCrawler.js`, `src/lib/crawlStorage.js` |
| Google Search Console | OAuth refresh tokens stored server-side in `gsc_connections` (unique `user_id`+`project_id`, has `refresh_token`, `expires_at`). Server-side fetch + token refresh + 24h freshness already exist in `gsc-server.js` (`resolveGscData`, `GSC_MODULES`, `GSC_MAX_AGE_MS`, `saveGscResult`); core fetchers shared with the browser in `src/lib/gscAuditCore.js` and `gscInsightsCore.js`. Query/page snapshots table `gsc_history`. Saved module results live in `tool_results` (unique `user_id`+`project_id`+`tool_key`, JSON `result`). | `functions/_lib/gsc-server.js`, `functions/api/gsc-token.js` |
| Other integrations | Google Business Profile (`gbp-*`), Jira (`jira-*`), WordPress, WPScan, DataForSEO / Ubersuggest keywords (`keyword-*-store.js`), PageSpeed, Bing/Yandex connection tables, Google Indexing (`google-indexing.js`). Bing Webmaster is hidden from menus. | `functions/_lib/`, `functions/api/` |
| Existing job pattern | **Jira and GBP already run scheduled work this way:** a secret-protected endpoint (`POST /api/gbp/jobs`, `/api/jira/jobs`, header `X-…-Scheduler-Token`) is called by **system cron** (`*/5`, `*/10` … `curl http://127.0.0.1:4173/api/.../jobs`). A tick enqueues due work, claims jobs with a lock token, runs them with retry (`RETRY_BACKOFF_SECONDS = [60, 300, 1800]`), dead-letters and raises alerts. Reuse this design. | `functions/api/gbp/jobs.js`, `functions/_lib/gbp-jobs.js`, `DEPLOY_VPS_SMARTCLIENTS.txt` |
| Module processing | `processModulesSequentially` with an in-memory per-project lock (`acquireProcessingLock`). In-memory locks do **not** survive a restart. | `functions/_lib/module-processor.js` |
| Auth | Bearer JWT (`requireUser`), `user_id` scoping on every query. Admin flag `is_admin`. | `functions/_lib/request-auth.js`, `admin-auth.js` |
| Google HTTP | All server calls to Google must use `googleFetch()` — the prod host has no IPv6 and ~324 ms RTT, so plain Node `fetch` fails its connect budget. | `functions/_lib/google-fetch.js` |

## 3. Constraints that shape the design

1. **No Cloudflare Workers / no in-process cron.** Prod is one Node service. Scheduling = persistent DB rows + a **system-cron tick endpoint** (the Jira/GBP pattern). Never rely on `setInterval` (lost on restart).
2. **The crawler must move server-side.** A browser-only crawler cannot run at 3 a.m. Reuse the pure functions in `siteCrawler.js` and the fetch/parse code behind `crawler-fetch.js` from a server job; do not fork them.
3. **MySQL prod has a 256 KB sort buffer** (local is 16 MB). Do not `ORDER BY` large JSON/`project_data` rows; index and paginate; test sorting queries against prod-like settings.
4. **Additive-only migrations.** New tables via `CREATE TABLE IF NOT EXISTS` (the `auth-schema.js` pattern) and mirrored in `mysql_tables.sql`; no drops or destructive alters. Check grants (`SHOW GRANTS`) before relying on runtime DDL.
5. **Deploy:** server files are CRLF and not a git checkout — patch with `patch --binary` after a dry run, back up first, build with the nvm node 24 path, restart `seo-crawl.service`. The server's source can drift from `main`; diff before overwriting.
6. **Tokens:** never log or return OAuth tokens or the scheduler token; use `secret-crypto.js` for anything new that stores a secret.
7. **Do not break:** the 24 h GSC freshness rule, the Dashboard/GSC Audit cards that write `tool_results` keys, and existing Jira/GBP crons.

## 4. Scope — what to build

### 4.1 Data model (new tables, all keyed by `user_id` + `project_id`)

- `project_sync_settings` — one row per project: `enabled`, `crawl_enabled`, `gsc_enabled`, `integrations_enabled` (JSON list of keys), `mode` (`full|incremental`), `frequency` (`1h|3h|6h|12h|daily|2d|weekly|monthly|custom`), `custom_interval_minutes`, `start_at`, `timezone` (default `Asia/Karachi`), crawl options (max URLs, max depth, include/exclude patterns, sitemap on/off, robots on/off, timeout, delay, concurrency, change detection), `next_run_at`, `last_run_at`, `paused_reason`. Seed defaults from the existing `user_projects` columns (`schedule`, `url_limit`, `respect_robots`) so current projects behave sensibly without anyone opening settings; **new projects default to automation OFF** (**DECIDE**: confirm).
- `project_sync_runs` — one row per execution: id, trigger (`schedule|manual`), mode, scope (`all|crawl|gsc|integration:<key>`), status, started/finished, per-source summary JSON, counts, error text.
- `project_sync_source_runs` — one row per source per run (crawl, gsc, each integration) with its own status/counts/error, so one failing source never hides the others.
- `project_sync_locks` (or a `locked_by`/`lock_expires_at` pair on the settings row) — DB lease so a project can't run twice, surviving restarts; stale leases expire.
- `project_crawl_pages` — server-side crawled URLs: `url_hash` (SHA-256 of normalised URL) + `url`, status code, content hash, title, meta description, canonical, robots flags, `first_seen_at`, `last_crawled_at`, `last_changed_at`, `prev_content_hash`, `state` (`new|updated|unchanged|removed|blocked|error`). Unique on (`user_id`,`project_id`,`url_hash`). Never delete rows when a page disappears — mark `removed` after N consecutive failures (**DECIDE** N, default 3).
- GSC data: reuse `gsc_history` for query/page snapshots and `tool_results` for module summaries. **Add** a unique key (or upsert by deterministic id) so re-syncing a date does not duplicate rows — today `id` is a random varchar, so naive re-runs would duplicate.

### 4.2 Scheduler & worker

- New `functions/api/sync/jobs.js` (`POST`, token auth `X-Sync-Scheduler-Token`, constant-time compare, new env `SYNC_SCHEDULER_TOKEN`) + `functions/_lib/sync-jobs.js` modelled on `gbp-jobs.js`: tick = enqueue due projects (`next_run_at <= now`, enabled, not leased) → claim with lease → run → retry with backoff → dead-letter + alert. One crontab line every 5 min, same as Jira/GBP.
- Compute `next_run_at` in the project's timezone (use `Intl`, not manual offsets); handle DST, month-end for "monthly", and "missed runs while the server was down" (run once, don't replay every missed slot).
- Concurrency: limit projects running per tick (e.g. 2) and per-source rate limits (reuse `rate-limit.js`); per-project crawl concurrency and delay from settings, hard-capped by server maxima.
- A tick must finish well inside the cron `-m 120` timeout: claim a bounded batch, and let long crawls continue as resumable chunks (a crawl run stores its frontier and continues on the next tick) instead of one 40-minute request. (**DECIDE**: chunked-resume vs. a detached worker process. Recommended: chunked-resume, no new infrastructure.)

### 4.3 Sync pipeline (per project run)

1. Load settings, take the lease, create a run row. Skip if disabled/paused.
2. **Crawl** (if enabled): seed from sitemap + known URLs; apply include/exclude and robots; fetch via the shared crawler code; store hash + metadata; classify new/updated/unchanged/removed; write only changed rows; update `user_projects.total_urls`/`crawled_on`.
3. **GSC** (if enabled and a `gsc_connections` row exists): refresh token via existing code; Search Analytics (clicks, impressions, CTR, position by date/query/page/country/device) with pagination and the 2–3 day reporting lag; sitemaps list/status. URL Inspection is **separate and tightly quota-limited (≈2,000/day/property)** — sample a bounded number of URLs per run (**DECIDE** default, e.g. 50), prioritising new/changed pages. Full mode = configurable date window (default 90 days; API max 16 months); incremental = since last stored date minus a 3-day overlap to catch late-arriving data.
4. **Other integrations**: only those already connected for the project; each behind a small adapter `{ key, isConnected, sync }` calling the **existing** service. Initial list (**DECIDE** which are in v1): GBP sync, PageSpeed, Google Indexing, keyword snapshots. Integrations that cost money per call (DataForSEO, Ubersuggest, DeepSeek) are **opt-in per project and off by default**, with a per-run budget cap.
5. Each source runs in its own try/catch → its own `source_run`. A failure never aborts the others; overall status becomes `completed_with_errors`.
6. Post-processing: invalidate/recompute dependent saved results (e.g. stale `tool_results` keys the dashboard reads) without overwriting manually edited project fields; set `last_run_at`, compute `next_run_at`, write the summary.

Full vs incremental: **full** = re-crawl every known URL + full GSC window; **incremental** = new/changed URLs only (conditional requests with `ETag`/`Last-Modified` where the site supports it, otherwise sitemap `lastmod` + hash compare) and GSC since the last stored date. Per-integration "needs refresh" rules replace the vague "expiration policy" wording.

### 4.4 API (all `requireUser`, owner-scoped; admin sees all)

- `GET/PUT /api/sync/settings?projectId=`
- `GET /api/sync/overview` (dashboard table, filters, pagination)
- `GET /api/sync/runs?projectId=` and `GET /api/sync/runs/:id` (+ source runs, logs)
- `POST /api/sync/run` `{ projectId, scope: all|crawl|gsc|integration, mode }` — enqueues, returns immediately (never runs inline); rejects with 409 if a run/lease is active
- `POST /api/sync/pause|resume`
- `GET /api/sync/pages?projectId=&state=` (paginated crawl results)

Validation: frequency whitelist; custom interval min 15 min (**DECIDE**); caps on max URLs/depth/concurrency; include/exclude patterns validated and length-limited (reject ReDoS-prone regex — prefer glob matching); reuse `url-security.js` so a project URL can't point the crawler at internal addresses (SSRF).

### 4.5 UI (follow the existing app styling)

- **Settings per project**: a new "Automation" panel in the project settings area, not a new top-level product.
- **Dashboard** (`/sync`): the overview table from the original prompt (project, website, automation, mode, frequency, last/next run, URLs total/processed/new/updated, GSC status, other APIs, overall status) with status chips and filters (project, status, automation, mode, date range, failures only).
- **Project detail**: tabs Overview · Website Crawling · Search Console · Integrations · History · Logs.
- **Manual controls**: Run full sync, Run incremental sync, Crawl only, GSC only, Run selected integration, Pause/Resume. Disabled with a reason while a run is active.
- Run status polling every few seconds only while a run is `running`.

### 4.6 Logging, alerts, retention

- Structured log rows per run (level, source, message) capped per run; prune runs/logs older than 90 days and crawl page history by policy (**DECIDE**).
- Raise an alert (reuse the GBP/Jira alert pattern) after repeated failures or when GSC authorisation is revoked (`invalid_grant`) — mark the connection "needs reconnect" instead of retrying forever.
- Heartbeat row like `recordHeartbeat` so the dashboard can show "scheduler not ticking".

## 5. Out of scope (v1)

New third-party API integrations; JS-rendered crawling (`render_js`) unless the existing server fetch already supports it; email notifications (the `notify_email` flag exists — wire later); queue brokers (Redis/BullMQ) — the DB-backed lease queue is the established pattern here; changing how users connect Google.

## 6. Rules for the implementer

1. Read the files in section 2 first and confirm the findings; report any that are wrong before coding.
2. Smallest set of new files; reuse, don't copy, existing crawler/GSC/job code. Extract shared code into `functions/_lib` only where the browser and server must share it.
3. TDD for pure logic: schedule/next-run (timezones, DST, month-end, missed runs), classification (new/updated/unchanged/removed), GSC date-window and overlap, lease acquire/expire, settings validation. Integration tests with a mocked fetch for GSC and the crawler.
4. Work on `azeem-dev`, small commits, explicit-path staging (the working tree has unrelated uncommitted edits — never `git add -A`).
5. After finishing: merge to local `main` and deploy per the standing deploy procedure (backup, dry-run, patch, build, restart, verify), then add the crontab line and `SYNC_SCHEDULER_TOKEN` on the server and verify one real tick end-to-end.

## 7. Manual controls — completed section (the original text stopped mid-list)

Run Full / Incremental / Crawl-only / GSC-only / Selected integration / Pause / Resume (above), plus: Retry failed source from a run, Cancel a running run (cooperative — the worker checks a cancel flag between batches), and Reset crawl state (clears the frontier only, never page history). Every manual action is audit-logged with the user id, and admin-only actions (global pause, run as another user) are checked server-side.

## 8. Acceptance criteria

1. A project with automation on and a 1-hour frequency runs by itself, with the browser closed, and `next_run_at` advances correctly after each run, including across a service restart.
2. Two ticks overlapping, or a manual run during a scheduled run, never produce two concurrent runs for one project (409 / lease).
3. A crawl of a changed site inserts new pages, updates only changed ones, marks vanished pages `removed` (not deleted), and an unchanged re-crawl writes ~0 page rows.
4. A GSC re-sync over an already-stored date range creates **no duplicate** `gsc_history` rows; revoked authorisation produces a visible "reconnect" state, not an infinite retry loop.
5. Killing GSC (bad token) still lets crawl and other integrations complete; run status is `completed_with_errors` and each source shows its own error.
6. Existing features (crawl from the UI, GSC Audit, Dashboard cards, Jira/GBP crons) behave exactly as before.
7. No endpoint returns tokens or the scheduler secret; users can only read/modify their own projects.
8. Full test suite stays at the current baseline (599/601 — two known unrelated failures in `tests/settingsTabs.test.js`) plus the new tests; `npm run build` passes.

## 9. Open decisions for you (answer before implementation)

1. Existing projects: automation **off** until enabled, or seeded **on** from their current `schedule` value?
2. Crawl execution: chunked-resume across cron ticks (recommended) or a detached long-running worker process?
3. v1 integrations beyond crawl + GSC: GBP sync, PageSpeed, Google Indexing, keyword snapshots — which?
4. Paid-API integrations (DataForSEO etc.): leave out of automation entirely, or opt-in with a per-run budget?
5. Minimum custom interval (suggested 15 min) and default URL Inspection sample size (suggested 50/run).
6. Retention: how long to keep run logs and removed-page history (suggested 90 days / indefinitely).

## 10. Decisions (approved 2026-11-10)

1. Existing projects: automation **off**; enabling seeds settings from the project's current `schedule`.
2. Crawl execution: **chunked-resume** across cron ticks, no separate worker process.
3. v1 sources: website crawl + Search Console + **PageSpeed** + **GBP sync**. Google Indexing and keyword snapshots later.
4. Paid APIs (DataForSEO, Ubersuggest, DeepSeek): **excluded** from automation in v1.
5. Minimum custom interval **60 min**; URL Inspection sample **50 URLs/run**.
6. Retention: run logs **90 days**; crawled pages and change history kept indefinitely; page marked `removed` after **3** consecutive failed crawls, never deleted.

Delivery order: **Stage 1** = scheduler/lease/tick endpoint + settings + Search Console sync (duplicate-free) + run history API; **Stage 2** = server-side crawler with change detection, PageSpeed/GBP adapters, dashboard UI and manual controls.
