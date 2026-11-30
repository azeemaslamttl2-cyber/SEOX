# Automated Project Sync — Stage 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the server-side website crawler (with change detection and chunked resume), a PageSpeed source, stale-run cleanup, the extra read APIs, and the UI (sync dashboard + per-project automation panel) on top of the live Stage 1 scheduler.

**Architecture:** New sources plug into the existing `SOURCES` registry in `functions/_lib/sync-runner.js` (`{ key, enabled(settings), run({ env, project, settings, mode, ... }) }`). The crawler stores pages in a new `project_crawl_pages` table and its resume state in `project_crawl_state`; a source that cannot finish within its time budget returns `summary.hasMore = true` and the runner schedules the next slice 5 minutes later instead of at the normal slot. UI is React pages under `src/pages/sync/` calling `/api/sync`.

**Tech Stack:** Node ESM, mysql2 via `functions/_lib/mysql.js`, `node --test`, existing `fetchPublicHttpUrl`/`parseCrawlText` (crawler), `googleFetch` (PageSpeed), React 18 + Vite + Tailwind (existing app styling).

**Spec:** `docs/superpowers/prompts/2026-11-10-automated-project-sync-prompt.md` (sections 4, 5, 9–11, 10 decisions). Stage 1 plan/code: `docs/superpowers/plans/2026-11-10-automated-project-sync-stage1.md`, files `functions/_lib/sync-*.js`, `functions/api/sync/*.js`.

## Global Constraints

- Everything Stage 1 constrains still applies: additive DDL only (mirror in `mysql_tables.sql`), all datetimes stored as UTC strings via `toSqlUtc`/`fromSqlUtc` (never `NOW()` in comparisons), every query scoped by `user_id` + `project_id`, `db` injection as the optional last parameter, LIMIT/OFFSET inlined as sanitized integers, no secrets in logs/responses, no `ORDER BY` on JSON columns (prod sort buffer 256 KB).
- Crawler safety: every fetch goes through `fetchPublicHttpUrl` (SSRF guard, no redirects followed blindly — `maxRedirects: 0` then resolve with `resolvePublicRedirect`, max 5 hops); user agent `SEOXBot/1.0 (+https://seox.local/crawler; compatible; site-audit)`; honour `respectRobots`, `delayMs`, `concurrency` (hard-capped at 5), `timeoutMs`, `maxUrls`, `maxDepth` from settings; include/exclude patterns are glob-style (`*` wildcard only, no regex).
- Change detection: SHA-256 (`crypto.createHash('sha256')`) of normalised `title + '\n' + metaDescription + '\n' + canonical + '\n' + h1 + '\n' + contentText` (whitespace collapsed). Unchanged pages do **not** write a row (only a `last_crawled_at` touch is batched). Pages are never deleted; a page becomes `removed` only after **3** consecutive failed crawls.
- A crawl source must stay within a **60-second budget per invocation** (`options.budgetMs`, default 60000) so a cron tick (`curl -m 120`) always finishes; the frontier is persisted and resumed.
- PageSpeed: homepage only plus up to 2 recently changed pages, mobile strategy, uses the admin setting `pagespeed_api_key` via `getAdminSetting`, `googleFetch` with `timeoutMs: 55000, retries: 0`; results go to the run's `summary` only (it must **not** write the client-owned `tool_results` key `speed`).
- Google Business Profile is **out of Stage 2**: it already has its own scheduler (`/api/gbp/jobs`); do not add a second sync path. The `integrations` allow-list keeps `'gbp'` reserved but no source is registered for it.
- Retention: prune `project_sync_runs` (cascades to source runs) older than 90 days; crawled pages are kept indefinitely.
- UI follows the existing dark app theme (`bg-ink-900`, `text-white`, `brand-*` Tailwind tokens) like `src/pages/projects/ProjectsList.jsx`; no new UI dependency.
- Stage only files you touch (`git add <paths>`, never `-A`; the tree has unrelated uncommitted edits). Tests: `node --test <files>`; baseline 933/935 (two known failures in `tests/settingsTabs.test.js`).

## Review Focus

- **Chunked crawl resume**: a crawl that spans several ticks must not re-fetch already-crawled URLs, must not lose the queue on restart, and must finish (`hasMore=false`) and then wait for the normal slot.
- **SSRF and runaway crawling**: a page linking to `http://127.0.0.1`, a redirect chain, a 2 GB response, an infinite calendar of URLs — all bounded (`maxUrls`, `maxDepth`, byte cap 2 MB, timeout).
- **Change detection correctness**: re-crawling an unchanged page writes nothing; a changed title flips `state='updated'`, sets `prev_content_hash`; a 404 does not delete; the third consecutive failure marks `removed`; a removed page that returns 200 becomes `updated`.
- **Stale rows**: a service restart during a run must not leave `running` rows forever (reaper), and must not block the project (lease already expires).
- **Authorisation**: every new read endpoint (overview, pages) returns only the caller's rows; filters are whitelisted; pagination bounded.
- **UI honesty**: a skipped/failed source is shown as such (never as "OK"); "Run now" is disabled with a reason while a run is active; empty states for projects that never ran.

---

### Task 1: Crawl tables and page store

**Files:**
- Create: `functions/_lib/sync-crawl-schema.js`, `functions/_lib/sync-crawl-store.js`
- Modify: `functions/_lib/sync-store.js` (call `ensureSyncCrawlTables` where `ensureSyncTables` is memoised), `mysql_tables.sql`
- Test: `tests/syncCrawlStore.test.js`

**Interfaces:**
- Consumes: `functions/_lib/sync-schema.js` pattern (`ensureSyncTables(pool)`), `toSqlUtc/fromSqlUtc` from `sync-store.js`, `db` injection pattern.
- Produces:
  - `ensureSyncCrawlTables(pool): Promise<void>` creating (`CREATE TABLE IF NOT EXISTS` only):
    - `project_crawl_pages`: `id` bigint PK AI; `user_id` bigint unsigned; `project_id` varchar(255); `url_hash` char(64); `url` varchar(1000); `status_code` smallint NULL; `content_hash` char(64) NULL; `prev_content_hash` char(64) NULL; `title` varchar(500) NULL; `meta_description` varchar(1000) NULL; `canonical` varchar(1000) NULL; `h1` varchar(500) NULL; `robots_meta` varchar(255) NULL; `content_type` varchar(120) NULL; `size_kb` int NULL; `load_ms` int NULL; `depth` smallint DEFAULT 0; `state` varchar(20) (`new|updated|unchanged|removed|blocked|error`); `consecutive_failures` smallint DEFAULT 0; `first_seen_at`, `last_crawled_at`, `last_changed_at` datetime; unique (`user_id`,`project_id`,`url_hash`); index (`user_id`,`project_id`,`state`).
    - `project_crawl_state`: `id` PK AI; `user_id`, `project_id` (unique together); `status` varchar(20) (`idle|running`); `cycle_started_at` datetime NULL; `frontier` JSON NULL (array of `{url, depth}`); `seen_count` int; `sitemap_done` tinyint; `pages_this_cycle` int; `updated_at` datetime.
  - `classifyPage(existing: PageRow|null, fetched: { status, contentHash }): { state, changed: boolean }` — pure: `new` when no existing; `unchanged` when same hash and status < 400; `updated` when hash differs; error/blocked handled by `recordFailure`.
  - `urlHash(url: string): string` — SHA-256 hex of the normalised URL (use `normalizeCrawlUrl` from `src/lib/siteCrawler.js`).
  - `contentHash({ title, metaDescription, canonical, h1, contentText }): string` per Global Constraints.
  - `upsertPages(userId, projectId, pages: FetchedPage[], now: Date, db?): Promise<{ new, updated, unchanged }>` — batches of 200; unchanged pages only get a `last_crawled_at`/`consecutive_failures=0` touch in one `UPDATE … WHERE url_hash IN (…)`; new/updated use `INSERT … ON DUPLICATE KEY UPDATE` setting `prev_content_hash = content_hash` (old value) before overwriting; a previously `removed` page that returns 200 becomes `updated`.
  - `recordFailures(userId, projectId, failures: Array<{ url, status, error }>, now, db?, { removeAfter = 3 })` — increments `consecutive_failures`, sets `state='error'` (or `'blocked'` for robots) and `'removed'` at the threshold; never deletes.
  - `loadCrawlState(userId, projectId, db?)`, `saveCrawlState(userId, projectId, state, db?)`, `getKnownUrls(userId, projectId, limit, db?)` (url + url_hash for seeding), `crawlStats(userId, projectId, db?)` → `{ total, byState: {…}, lastCrawledAt }`, `listPages(userId, projectId, { state, limit = 50, offset = 0 }, db?)` (selects explicit columns, ordered by `id DESC`, `state` whitelisted).

- [ ] **Step 1: Write failing tests** (fake `db` with `query/queryOne/insert/update`): `classifyPage` returns new/unchanged/updated for the three cases and treats a changed hash on a `removed` row as `updated`; `contentHash` is stable under whitespace differences and changes when the title changes; `urlHash` equal for `https://a.com/x` and `https://a.com/x#frag`; `upsertPages` issues an unchanged-touch UPDATE and **no** INSERT for an all-unchanged batch; `recordFailures` marks `removed` only on the third consecutive failure and never issues DELETE; `listPages` rejects an unknown `state` filter and clamps `limit` to 200; `ensureSyncCrawlTables` runs only `CREATE TABLE IF NOT EXISTS` (no DROP/ALTER) for the two tables and the DDL strings contain the unique key.
- [ ] **Step 2: Run** `node --test tests/syncCrawlStore.test.js` → FAIL.
- [ ] **Step 3: Implement** both files; mirror the DDL in `mysql_tables.sql` (CRLF file); hook `ensureSyncCrawlTables` into the memoised ensure in `sync-store.js` so both table sets are created together.
- [ ] **Step 4: Run** the new test plus `node --test tests/syncStore.test.js tests/syncSchema.test.js` → PASS.
- [ ] **Step 5: Commit** — stage only the touched paths; `feat: crawl page store with change detection`.

---

### Task 2: Server-side crawler source

**Files:**
- Create: `functions/_lib/sync-crawl.js`, `functions/_lib/sync-crawl-fetch.js`
- Test: `tests/syncCrawl.test.js`

**Interfaces:**
- Consumes: Task 1 store functions; `fetchPublicHttpUrl`, `parsePublicHttpUrl`, `resolvePublicRedirect` (`functions/_lib/url-security.js`); `parseCrawlText` (exported from `functions/_handlers/crawler-fetch.js` — it returns `{ status?, audit, links, resources, sitemaps, disallow, headings, contentText, … }`; read it to see the exact fields); helpers from `src/lib/siteCrawler.js` (`normalizeCrawlUrl`, `shouldExcludeCrawlUrl`, `isLikelyAsset`, `shouldParseForLinks`) — import them, do not copy.
- Produces:
  - `fetchPage(url, { timeoutMs, userAgent = SEOX_UA, maxBytes = 2_000_000, maxRedirects = 5, fetchImpl? }): Promise<FetchedPage>` in `sync-crawl-fetch.js` — follows up to `maxRedirects` redirects manually (each hop re-validated by `parsePublicHttpUrl`), records `finalUrl`, `status`, `contentType`, `sizeKb`, `loadMs`, and for HTML runs `parseCrawlText`; throws a coded error (`SSRF_BLOCKED`, `TIMEOUT`, `TOO_MANY_REDIRECTS`, `FETCH_FAILED`) with a sanitised message.
  - `matchesPatterns(url, includePatterns, excludePatterns): boolean` — glob (`*` only), exclude wins, empty include = allow all.
  - `parseRobots(text, userAgent): { disallow: string[], allow: string[], sitemaps: string[], crawlDelayMs: number|null }` and `isAllowedByRobots(path, rules)` (longest-match wins).
  - `crawlProject({ env, project, settings, mode, now?, options?: { budgetMs = 60000, fetchPage?, db?, store? } }): Promise<SourceResult>` — the registry `run()`: loads `project_crawl_state`; if idle starts a cycle (seed = `project.full_url` + sitemap URLs from robots.txt/`/sitemap.xml` + (incremental mode) up to `maxUrls` known URLs; full mode re-queues all known URLs); processes the frontier breadth-first with `concurrency` workers and `delayMs` between requests until the queue is empty, `maxUrls` reached, or `budgetMs` elapsed; stays in scope (same registrable host; subdomains only when `settings` scope allows — default same host and `www.` variants), depth ≤ `maxDepth`, `matchesPatterns`, robots, assets skipped; batches results to `upsertPages`/`recordFailures`; persists the frontier + `pages_this_cycle`; returns `{ status: 'completed', recordsProcessed, recordsChanged, summary: { newPages, updatedPages, unchangedPages, failedPages, hasMore, pagesThisCycle, queueLeft } }` where `hasMore = true` when the budget ran out with a non-empty frontier. When the cycle finishes, state becomes `idle` and `crawlStats` is merged into `summary`. SSRF-blocked or robots-blocked URLs count as `blocked`/`error`, never throw. Errors that stop the whole crawl (project URL invalid) return `{ status: 'failed', error }`.
  - `crawlSource` object `{ key: 'crawl', enabled: (s) => Boolean(s.crawlEnabled), run }` exported for the registry (Task 4 registers it).

- [ ] **Step 1: Write failing tests** (inject `fetchPage` and `store`; no network): matchesPatterns (`/blog/*` include, `*?utm_*` exclude wins); parseRobots longest-match with Allow/Disallow, sitemap lines, crawl-delay; `fetchPage` blocks `http://127.0.0.1/`, `http://169.254.169.254/`, and a 302 to a private address (inject `fetchImpl`), stops at 5 redirects, truncates body at `maxBytes`; `crawlProject`: crawls a 3-page fake site (home → /a, /b) and reports 3 new; second run unchanged → `unchangedPages 3`, `newPages 0`, no INSERT; changed title → 1 updated; `maxUrls: 2` stops at 2; `maxDepth: 1` does not fetch depth-2 links; robots-disallowed path not fetched and counted `blocked`; budget exhausted (fake clock) with queue left → `hasMore: true` and frontier saved, the next call resumes without refetching crawled URLs and finishes (`hasMore: false`, state `idle`); a 404 recorded as failure not deletion; links to other domains ignored.
- [ ] **Step 2: Run** `node --test tests/syncCrawl.test.js` → FAIL.
- [ ] **Step 3: Implement.** Keep workers simple: a shared queue array plus N async loops with a `Date.now()` budget check; use `AbortController` for timeouts.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat: server-side crawler source with resume and change detection`.

---

### Task 3: PageSpeed source and stale-run reaper

**Files:**
- Create: `functions/_lib/sync-pagespeed.js`, `functions/_lib/sync-maintenance.js`
- Test: `tests/syncPagespeed.test.js`, `tests/syncMaintenance.test.js`

**Interfaces:**
- Consumes: `getAdminSetting`, `googleFetch`, `parsePublicHttpUrl`; Task 1 `listPages`; `sync-store.js` helpers.
- Produces:
  - `pagespeedSource = { key: 'pagespeed', enabled: (s) => Array.isArray(s.integrations) && s.integrations.includes('pagespeed'), run }` where `run({ env, project, settings, options?: { psiFetch?, listChanged? } })` analyses the homepage plus up to 2 pages from `listPages(..., { state: 'updated', limit: 2 })`, mobile strategy; returns `{ status, recordsProcessed, recordsChanged: 0, summary: { pages: [{ url, performance, accessibility, seo, bestPractices, lcpMs, cls }] } }`. Missing API key → `{ status: 'failed', error: 'PageSpeed API key not configured.' }`; HTTP 429/5xx from Google → `failed` with the code, no secrets; the API key must never appear in `error`/`summary` (scrub the URL).
  - `reapStaleRuns({ olderThanMinutes = 30, now?, db? }): Promise<{ runs, sources }>` — marks `project_sync_runs` still `running` and older than the threshold as `failed` with `error = 'Interrupted (service restart or timeout).'`, `finished_at = now`, and their `running` source rows the same; returns counts.
  - `pruneOldRuns({ olderThanDays = 90, now?, db? }): Promise<number>` — deletes runs older than the cutoff (source rows cascade) in batches of 500.

- [ ] **Step 1: Write failing tests:** PageSpeed: scores mapped from a fixture of Lighthouse JSON (categories ×100 rounded, `largest-contentful-paint`, `cumulative-layout-shift`); missing key → failed; 429 → failed with no key in the message; analyses homepage + at most 2 changed pages; builds the PSI URL with the key but never returns it. Maintenance: `reapStaleRuns` SQL touches only `running` rows older than the cutoff (UTC string param) and never touches recent ones; `pruneOldRuns` deletes in batches and returns the count; both use bound params.
- [ ] **Step 2: Run** the two test files → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat: PageSpeed source, stale-run reaper and run pruning`.

---

### Task 4: Wire sources into the runner, resume scheduling, and extra read APIs

**Files:**
- Modify: `functions/_lib/sync-runner.js`, `functions/_lib/sync-store.js` (only for `listOverview` filters and a `setPaused` helper), `functions/api/sync/index.js`, `functions/api/sync/jobs.js`
- Test: extend `tests/syncRunner.test.js`, `tests/syncApi.test.js`, `tests/syncStore.test.js`

**Interfaces:**
- Consumes: Tasks 1–3 (`crawlSource`, `pagespeedSource`, `reapStaleRuns`, `pruneOldRuns`, `crawlStats`, `listPages`); Stage 1 runner contracts (releaseLease throws on invalid nextRunAt — compute the slot before running; reauth-only runs release with `failed:false`).
- Produces:
  - `SOURCES` in `sync-runner.js` becomes `[gscSource, crawlSource, pagespeedSource]` run in that order (a failure in one never stops the others).
  - **Resume scheduling:** if any source result has `summary.hasMore === true`, the run status is `completed` (or `completed_with_errors`) and the lease is released with `nextRunAt = now + 5 minutes` (still floored by `releaseLease` at now+1m); when no source has `hasMore`, the normal slot is used. Tests: hasMore → next slot 5 minutes ahead; finished → normal slot; hasMore plus a failed GSC → next slot 5 minutes ahead and `failed` flag follows the Stage 1 rule.
  - `runSyncTick` calls `reapStaleRuns({ olderThanMinutes: 30 })` at the start (errors logged, never fatal) and `pruneOldRuns` at most once per hour (module-level timestamp; injectable clock).
  - `GET /api/sync?view=overview&limit&offset&status&automation&mode&failed=1` → rows from `listOverview` (add whitelisted filters in the store: `status` ∈ run statuses, `automation` ∈ `on|off`, `mode` ∈ `full|incremental`, `failed` boolean), each with project name/domain, settings summary, last run status/time, next run, and crawl stats; scoped to the caller. `GET /api/sync?projectId=&view=pages&state&limit&offset` → `{ pages, stats }` for the caller's project. `GET /api/sync?projectId=` (existing) keeps working and now also returns `crawlStats`.
  - `PUT /api/sync` additionally accepts `{ projectId, pause: true|false }` → `setPaused(userId, projectId, paused, reason)` which sets `enabled` accordingly and `paused_reason` ('Paused by user'); `POST` actions `'run'` keep their contract and accept `scope` ∈ `all|gsc|crawl|pagespeed`.
  - `SYNC_SOURCE_KEYS` export documenting the valid scopes (used by the API validation and the UI).

- [ ] **Step 1: Write failing tests** for each bullet above, plus: overview never returns another user's rows; unknown `status` filter → 400; `view=pages` for a project the user doesn't own → 404; manual `scope:'crawl'` bypasses the per-source flag (Stage 1 ruling) and the 422 check still applies when nothing is applicable; `reapStaleRuns` failure doesn't fail the tick.
- [ ] **Step 2: Run** the three test files → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the three test files plus `node --test tests/*.test.js src/lib/*.test.js functions/_lib/*.test.js` (only the two known failures) and `npm run build` → PASS.
- [ ] **Step 5: Commit** — `feat: register crawl and pagespeed sources, resume scheduling, overview and pages APIs`.

---

### Task 5: Sync dashboard UI

**Files:**
- Create: `src/lib/syncApi.js`, `src/pages/sync/SyncDashboard.jsx`, `src/pages/sync/syncStatus.js`
- Modify: `src/App.jsx` (route `/sync` inside the existing Dashboard layout block next to `/projects`), `src/components/dashboard/DashboardSidebar.jsx` (one nav item "Auto Sync")
- Test: `src/lib/syncApi.test.js`, `src/pages/sync/syncStatus.test.js`

**Interfaces:**
- Consumes: Task 4 APIs; `getSessionToken`/`clearSession` from `src/lib/authSession.js` (same pattern as `src/lib/projectsApi.js`).
- Produces:
  - `src/lib/syncApi.js`: `fetchOverview(params)`, `fetchProjectSync(projectId)`, `saveProjectSync(projectId, settings)`, `setProjectPaused(projectId, paused)`, `runProjectSync(projectId, { scope, mode })`, `fetchCrawlPages(projectId, { state, limit, offset })`; each throws `Error(message)` using the API's `error` field, clears the session on 401, and surfaces 409/422 messages verbatim.
  - `syncStatus.js`: `statusLabel(status)`, `statusTone(status)` mapping run statuses (`running`, `completed`, `completed_with_errors`, `failed`) plus derived states (`disabled`, `scheduled`, `paused`, `needs_reauth`) to label + tone (`success|warning|error|muted|info`); `formatNextRun(iso, timezone)`; `describeFrequency(settings)`.
  - `SyncDashboard.jsx`: table with columns Project, Website, Automation (chip), Mode, Frequency, Last run, Next run, URLs (total / new / updated), GSC, Other APIs, Status; filters for status, automation, mode, failed-only; pagination (50/page); row click → `/sync/:projectId` (Task 6); empty and error states; auto-refresh every 15 s only while any row is `running`.

- [ ] **Step 1: Write failing tests:** `syncApi` builds URLs/headers correctly with a fake `fetch`, clears the session on 401, throws the API message on 409/422; `syncStatus` maps every status and the derived states, formats next run in `Asia/Karachi`.
- [ ] **Step 2: Run** `node --test src/lib/syncApi.test.js src/pages/sync/syncStatus.test.js` → FAIL.
- [ ] **Step 3: Implement** the api client, status helpers and the dashboard page; register the route and sidebar link.
- [ ] **Step 4: Run** the tests and `npm run build` → PASS.
- [ ] **Step 5: Commit** — `feat: sync dashboard page`.

---

### Task 6: Project automation page (settings, run controls, history, pages)

**Files:**
- Create: `src/pages/sync/ProjectSync.jsx`, `src/pages/sync/SyncSettingsForm.jsx`, `src/pages/sync/syncForm.js`
- Modify: `src/App.jsx` (route `/sync/:projectId`)
- Test: `src/pages/sync/syncForm.test.js`

**Interfaces:**
- Consumes: Task 5 `syncApi.js` and `syncStatus.js`; Stage 1 settings shape (flat: `enabled, frequency, customIntervalMinutes, startAt, timezone, mode, crawlEnabled, gscEnabled, integrations, respectRobots, maxUrls, maxDepth, concurrency, delayMs, timeoutMs, includePatterns, excludePatterns`); frequencies `1h,3h,6h,12h,daily,2d,weekly,monthly,custom` (custom ≥ 60 minutes).
- Produces:
  - `syncForm.js`: `settingsToForm(settings)`, `formToSettings(form)` (patterns as one-per-line text ⇄ arrays; numbers coerced; empty `startAt` → null) and `validateForm(form): { ok, errors }` mirroring server limits (custom ≥ 60, `maxUrls` 1–100000, `maxDepth` 1–20, `concurrency` 1–5, `delayMs` 0–10000, `timeoutMs` 1000–60000, ≤ 50 patterns × 200 chars).
  - `ProjectSync.jsx` with tabs **Overview · Website Crawling · Search Console · Other Integrations · History · Settings**: Overview = status, last/next run, enable/pause toggle; Website Crawling = crawl stats by state + paginated pages table with state filter; Search Console = last run's GSC source summary (clicks rows, latest date, `needs_reauth` shown as "Reconnect Search Console" with a link to the existing GSC connect flow, never as OK) ; Other Integrations = PageSpeed scores from the last run summary and a note that Business Profile syncs on its own schedule; History = runs list with per-source results and errors; Settings = `SyncSettingsForm`. **Run controls:** "Run full sync", "Run incremental sync", "Crawl only", "Search Console only", "PageSpeed only" — each disabled with a visible reason while a run is `running` or the project has an active lease; success shows "Queued"; 409/422 messages shown inline. Polls every 5 s while a run is `running`.

- [ ] **Step 1: Write failing tests** for `syncForm.js` (round-trip of every field, pattern text parsing, each validation bound, custom interval 59 rejected).
- [ ] **Step 2: Run** `node --test src/pages/sync/syncForm.test.js` → FAIL.
- [ ] **Step 3: Implement** form helpers, the form component and the page; add the route; add a "Auto Sync" link from the project row on `src/pages/projects/ProjectsList.jsx` (one small link, no layout change).
- [ ] **Step 4: Run** tests and `npm run build` → PASS.
- [ ] **Step 5: Commit** — `feat: project automation page`.

---

### Task 7: Deploy and verify (controller task, not an implementer task)

- [ ] Merge `azeem-dev` into local `main` (`git fetch . azeem-dev:main`).
- [ ] Deploy per the standing procedure: back up touched server files and `dist`; **diff each modified server file against its committed baseline before overwriting** (server drifts: `src/App.jsx`, `ProjectsList.jsx`, `DashboardSidebar.jsx`, `mysql_tables.sql` are likely to differ — patch with `--binary` and a dry run instead of copying); upload new files; apply `ensureSyncCrawlTables` once and `SHOW CREATE TABLE`; `npm run build` with the nvm node 24 path; restart `seo-crawl.service`.
- [ ] Live verification on prod with one project: enable crawl via `PUT /api/sync`, run `scope:'crawl'` manually, confirm `project_crawl_pages` rows and `hasMore` resume across ticks until `idle`, a second run reports `unchangedPages` ≈ total and writes no new rows, the dashboard and project page render real data, a restart mid-run is reaped within one tick, and no existing page/route regressed (login, `/projects`, GSC pages). Leave automation **off** for all other projects.
