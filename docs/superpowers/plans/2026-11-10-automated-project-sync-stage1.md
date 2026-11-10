# Automated Project Sync — Stage 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A cron-driven scheduler that, per project with automation enabled, refreshes Search Console data into MySQL without duplicates, records every run and per-source result, and exposes settings/history/manual-run APIs.

**Architecture:** DB-backed settings + lease (survives restarts). A secret-protected tick endpoint (`POST /api/sync/jobs`, called by system cron exactly like `/api/gbp/jobs`) finds due projects, leases one, runs the source adapters (Stage 1: Search Console only) each in its own try/catch, writes run + source-run rows, and advances `next_run_at`. A user-authenticated API reads/writes settings and enqueues manual runs.

**Tech Stack:** Node ESM, mysql2 via `functions/_lib/mysql.js` (`query/queryOne/insert/update`), `node --test`, existing `googleFetch`, existing `gsc-server.js` token logic.

**Spec:** `docs/superpowers/prompts/2026-11-10-automated-project-sync-prompt.md` (sections 2–4, 8, 10). Stage 2 (server crawler, PageSpeed/GBP adapters, dashboard UI) is **out of scope** here.

## Global Constraints

- Additive-only DDL (`CREATE TABLE IF NOT EXISTS`), mirrored in `mysql_tables.sql`; no drops/alters of existing tables.
- Every Google call uses `googleFetch()`; never log or return OAuth tokens or the scheduler token.
- New env var `SYNC_SCHEDULER_TOKEN`; compare with a constant-time check (copy `timingSafeEqual` pattern from `functions/api/gbp/jobs.js`); header `X-Sync-Scheduler-Token`.
- Settings defaults: automation OFF; timezone `Asia/Karachi`; frequencies `1h,3h,6h,12h,daily,2d,weekly,monthly,custom`; custom interval minimum **60** minutes; GSC full window **90** days, incremental overlap **3** days, reporting lag **3** days.
- MySQL prod sort buffer is 256 KB: no `ORDER BY` on JSON columns; list queries paginate and select only needed columns.
- Do not change existing GSC behaviour (`resolveGscData`, 24 h freshness, `tool_results` keys) — only add exports.
- IDs: `project_id` is a string (`proj_…`), `user_id` is a bigint.
- Files in the repo are CRLF/LF mixed; keep each edited file's existing line endings. Stage only the files you touch (`git add <paths>`, never `-A`); the tree has unrelated uncommitted edits.
- Tests run with `node --test <files>`; baseline is 599/601 passing (2 known failures in `tests/settingsTabs.test.js`).

## Review Focus

- **Overlapping ticks / manual run during a scheduled run** must never run one project twice (lease is atomic, in SQL).
- **Server down for days**: one catch-up run, not one run per missed slot; `next_run_at` lands in the future.
- **DST / month-end / timezone** in `nextRunAt` (monthly on the 31st; Asia/Karachi has no DST but other zones do).
- **Re-syncing an already-stored date range** must not duplicate `gsc_history` rows.
- **Revoked/expired Google authorisation** must end the source as `needs_reauth` with no retry loop, while other sources (none yet, but the contract) still run.
- **Stale lease** (process killed mid-run) is reclaimed after expiry; a live lease is not stolen.
- **Authorisation:** users can only read/modify their own project's settings and runs; tick endpoint rejects missing/wrong token and is disabled when the env var is unset.

---

### Task 1: Schedule math and settings validation

**Files:**
- Create: `functions/_lib/sync-schedule.js`
- Test: `tests/syncSchedule.test.js`

**Interfaces:**
- Produces:
  - `FREQUENCIES: Record<string, number|null>` — minutes per option (`'1h':60 … 'monthly':null`, `custom:null`).
  - `nextRunAt(settings: { frequency, customIntervalMinutes?, startAt?: string|Date, timezone }, from: Date): Date` — next slot strictly after `from`; for fixed-minute frequencies the slot grid is anchored on `startAt` (falls back to `from`); `monthly` = same local day/time next month, clamped to month end, computed in `settings.timezone` via `Intl`.
  - `catchUpNextRunAt(settings, lastRunAt: Date|null, now: Date): Date` — if more than one slot was missed, returns the first slot after `now` (never in the past).
  - `validateSyncSettings(input: object): { ok: true, value: NormalizedSettings } | { ok: false, errors: string[] }` — whitelists frequency; custom interval integer ≥ 60 and ≤ 525600; `mode` in `full|incremental`; booleans coerced; `timezone` must be a valid IANA zone (`Intl.DateTimeFormat` throws otherwise); crawl option caps (`maxUrls` 1–100000, `maxDepth` 1–20, `concurrency` 1–10, `delayMs` 0–10000, `timeoutMs` 1000–60000); include/exclude patterns are an array of ≤ 50 strings, each ≤ 200 chars (glob-style, no regex).
  - `DEFAULT_SYNC_SETTINGS` (automation off, `daily`, `incremental`, `Asia/Karachi`).

- [ ] **Step 1: Write failing tests** in `tests/syncSchedule.test.js`: `1h` from `2026-11-10T10:30Z` → `11:30Z` on the startAt grid; `daily` in `Asia/Karachi` with startAt `2026-11-01 03:00 PKT` → next is `03:00 PKT`; `monthly` from Jan 31 → Feb 28 (and Feb 29 in a leap year) at the same local time; a zone with DST (`America/New_York`, `daily` 02:30 across spring-forward) never returns a past or non-existent time; `catchUpNextRunAt` with `lastRunAt` 5 days ago and `daily` returns the next future slot (one result, not a list); `custom` with 59 → validation error, with 60 → ok; `frequency: 'every-minute'` rejected; invalid timezone rejected; `maxUrls: 0` rejected; 51 patterns rejected.
- [ ] **Step 2: Run to verify failure** — `node --test tests/syncSchedule.test.js` → FAIL (module not found).
- [ ] **Step 3: Implement** the functions above. Use `Intl.DateTimeFormat(..., { timeZone, hourCycle: 'h23', ... }).formatToParts` to convert between UTC and the zone's wall-clock; no new dependencies.
- [ ] **Step 4: Run to verify pass** — same command → PASS.
- [ ] **Step 5: Commit** — `git add functions/_lib/sync-schedule.js tests/syncSchedule.test.js && git commit -m "feat: sync schedule math and settings validation"`.

---

### Task 2: Sync tables

**Files:**
- Create: `functions/_lib/sync-schema.js`
- Modify: `mysql_tables.sql` (append the three tables)
- Test: `tests/syncSchema.test.js`

**Interfaces:**
- Consumes: pattern of `functions/_lib/auth-schema.js` (`ensurePasskeysTable(pool)`) and its test `tests/authSchema.test.js` (fake `pool.query`).
- Produces: `ensureSyncTables(pool): Promise<void>` creating, with `CREATE TABLE IF NOT EXISTS`:
  - `project_sync_settings` — PK `id`; `user_id` bigint unsigned, `project_id` varchar(255); unique (`user_id`,`project_id`); columns: `enabled` tinyint, `crawl_enabled`, `gsc_enabled`, `integrations_enabled` JSON, `mode` varchar(20), `frequency` varchar(20), `custom_interval_minutes` int NULL, `start_at` datetime NULL, `timezone` varchar(64), `options` JSON (crawl options), `next_run_at` datetime NULL (indexed with `enabled`), `last_run_at` datetime NULL, `consecutive_failures` int default 0, `lease_token` varchar(64) NULL, `lease_expires_at` datetime NULL, `paused_reason` varchar(255) NULL, `created_at`, `updated_at`.
  - `project_sync_runs` — `id` bigint PK AI, `user_id`, `project_id`, `trigger_type` (`schedule|manual`), `mode`, `scope`, `status` (`running|completed|completed_with_errors|failed`), `started_at`, `finished_at` NULL, `summary` JSON NULL, `error` varchar(1000) NULL; index (`user_id`,`project_id`,`started_at`).
  - `project_sync_source_runs` — `id` PK AI, `run_id` bigint (FK → runs, ON DELETE CASCADE), `source` varchar(50), `status` (`running|completed|failed|needs_reauth|skipped`), `records_processed` int, `records_changed` int, `error` varchar(1000) NULL, `summary` JSON NULL, `started_at`, `finished_at` NULL.
- Called once per process from the store (Task 3), memoised so it does not DDL on every request.

- [ ] **Step 1: Write failing test** asserting `ensureSyncTables` issues exactly three `CREATE TABLE IF NOT EXISTS` statements naming the tables above, contains no `DROP`/`ALTER`, and that the settings table declares the unique key on (`user_id`,`project_id`) and the `lease_*` columns.
- [ ] **Step 2: Run** `node --test tests/syncSchema.test.js` → FAIL.
- [ ] **Step 3: Implement** `ensureSyncTables`; append the same DDL to `mysql_tables.sql`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — add the three files; message `feat: sync settings, runs and source-run tables`.

---

### Task 3: Sync store (settings, lease, runs)

**Files:**
- Create: `functions/_lib/sync-store.js`
- Test: `tests/syncStore.test.js`

**Interfaces:**
- Consumes: Task 1 (`validateSyncSettings`, `nextRunAt`, `catchUpNextRunAt`, `DEFAULT_SYNC_SETTINGS`), Task 2 (`ensureSyncTables`), `functions/_lib/mysql.js` (`getPool`, `query`, `queryOne`, `insert`, `update`).
- Produces (all async; every query scoped by `user_id` + `project_id`):
  - `getSyncSettings(userId, projectId): Promise<Settings|null>` — returns defaults row-shape when none saved, seeding `frequency` from `user_projects.schedule` (`weekly`→`weekly`, `daily`→`daily`, `monthly`→`monthly`, otherwise `daily`), `maxUrls` from `user_projects.url_limit`; never persists the seed.
  - `saveSyncSettings(userId, projectId, input): Promise<{ok, settings}|{ok:false, errors}>` — validates (Task 1), verifies the project belongs to the user (`user_projects`), upserts, recomputes `next_run_at` (null when disabled).
  - `claimDueProjects(token: string, limit: number, now?: Date): Promise<Array<{ userId, projectId, settings }>>` — atomically leases rows where `enabled=1 AND next_run_at <= now AND (lease_expires_at IS NULL OR lease_expires_at < now)` using a single `UPDATE … SET lease_token=?, lease_expires_at=now+15min … WHERE … LIMIT ?` followed by `SELECT … WHERE lease_token = ?`.
  - `claimProjectNow(userId, projectId, token): Promise<boolean>` — same lease for a manual run; `false` if a live lease exists.
  - `releaseLease(userId, projectId, token, { nextRunAt, failed }): Promise<void>` — clears lease only if `lease_token` matches; sets `last_run_at=NOW()`, `next_run_at`, and `consecutive_failures` (reset on success, +1 on failure; failure backoff = `min(5 * 2^n, 360)` minutes before the normal slot, never later than the normal slot).
  - `createRun({userId, projectId, trigger, mode, scope}): Promise<number>`; `finishRun(runId, {status, summary, error})`; `createSourceRun(runId, source): Promise<number>`; `finishSourceRun(id, {status, recordsProcessed, recordsChanged, error, summary})`.
  - `listRuns(userId, projectId, { limit = 20, offset = 0 }): Promise<{runs, sources}>` — newest first by `started_at`, selects explicit columns only (no JSON ordering).
  - `listOverview(userId, { limit, offset }): Promise<Array<…>>` for Stage 2 UI; implement the query now, simple join of settings + last run per project.

- [ ] **Step 1: Write failing tests** with a fake `query` module (inject via parameter or by mocking `mysql.js` the way `tests/profileStore.test.js` does): saving settings for a project the user does not own returns an error and runs no INSERT; `claimDueProjects` SQL contains the lease `WHERE` guard and `LIMIT`; `releaseLease` with a non-matching token updates 0 rows and does not change `next_run_at`; failure backoff values for n=0,1,2,10 (5,10,20,360 minutes, capped at the normal slot); `getSyncSettings` seeds `frequency: 'weekly'` from `schedule='weekly'`; `listRuns` query has no `ORDER BY` on a JSON column.
- [ ] **Step 2: Run** `node --test tests/syncStore.test.js` → FAIL.
- [ ] **Step 3: Implement.** Memoise `ensureSyncTables` per process; catch and `console.error` DDL failures without crashing callers unrelated to sync.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat: sync store with atomic project lease`.

---

### Task 4: Search Console sync (duplicate-free)

**Files:**
- Modify: `functions/_lib/gsc-server.js` — **add exports only**: `getAccessToken`, `googleJson`, `loadMatchedSite({ env, project })` (token → sites list → `findMatchingSiteForProject`; throws the existing coded errors). No behaviour change to existing functions.
- Create: `functions/_lib/sync-gsc.js`
- Test: `tests/syncGsc.test.js`

**Interfaces:**
- Consumes: Task 3 store not required; `gsc-server.js` exports above; `mysql.js` (`query`, `update`); `user_projects` row shape `{ user_id, project_id, domain, full_url }`.
- Produces:
  - `computeGscWindow({ mode, lastStoredDate: string|null, today: Date, fullDays = 90, overlapDays = 3, lagDays = 3 }): { startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD' }` — `endDate = today − lagDays`; full = `endDate − fullDays + 1`; incremental = `lastStoredDate − overlapDays` (falls back to full when null); `startDate` never after `endDate`.
  - `gscRowId({ projectId, siteUrl, date, query, page }): string` — deterministic 36-char id (SHA-1 hex of the joined key, formatted 8-4-4-4-12) so `INSERT … ON DUPLICATE KEY UPDATE` on the existing `id` primary key is idempotent.
  - `fetchSearchAnalytics({ request, site, startDate, endDate, dimensions: ['date','query','page'], rowLimit = 25000, maxRows = 100000 }): Promise<Row[]>` — paginates with `startRow` until a short page or `maxRows`.
  - `syncSearchConsole({ env, project, mode, now? }): Promise<{ status: 'completed'|'needs_reauth'|'failed', recordsProcessed, recordsChanged, latestDate, error?, summary }>` — never throws; maps `GSC_NOT_CONNECTED` → `status: 'skipped'`-equivalent (`completed` with `recordsProcessed: 0` and `summary.skipped: 'not_connected'`), `GSC_TOKEN_INVALID`/`GSC_TOKEN_EXPIRED` → `needs_reauth`, other errors → `failed`. Upserts rows into `gsc_history` in batches of 500 (`user_id` stored as string of the user id, `snapshot_date` = the row's date, `clicks/impressions/position/ctr` mapped from the API, CTR as percent with 2 decimals) and also lists sitemaps (`…/sites/{site}/sitemaps`) into `summary.sitemaps` (count + errors/warnings totals). URL Inspection is **not** included in Stage 1.

- [ ] **Step 1: Write failing tests:** `computeGscWindow` — full: today 2026-11-10 → `2026-08-10..2026-11-07`; incremental with last `2026-11-05` → start `2026-11-02`; null last → full; `gscRowId` stable across calls and different for a different query/page/date; pagination test with a fake `request` returning 25000 then 7 rows → 2 calls, 25007 rows (use `rowLimit` 3 in the test to keep it small); `syncSearchConsole` called twice with the same fake rows issues the same row ids both times (idempotent) and the SQL contains `ON DUPLICATE KEY UPDATE`; `GSC_TOKEN_INVALID` from `loadMatchedSite` → `needs_reauth`; `GSC_NOT_CONNECTED` → completed with `summary.skipped`; a thrown unexpected error → `failed` with a message and no secret/token text in it.
- [ ] **Step 2: Run** `node --test tests/syncGsc.test.js` → FAIL.
- [ ] **Step 3: Implement.** Inject `request`/DB writers as optional parameters so tests need no network or MySQL. Rows with zero impressions are skipped.
- [ ] **Step 4: Run** → PASS; also run `node --test tests/*.test.js functions/_lib/gsc-server.test.js` and confirm existing GSC tests still pass.
- [ ] **Step 5: Commit** — `feat: duplicate-free Search Console sync`.

---

### Task 5: Runner, tick endpoint, and user API

**Files:**
- Create: `functions/_lib/sync-runner.js`, `functions/api/sync/jobs.js`, `functions/api/sync/index.js`
- Modify: `vite.config.js` (register `"/api/sync/jobs"` and `"/api/sync"` next to the `/api/gbp/jobs` entries at the top import block and the route map near line 499)
- Test: `tests/syncRunner.test.js`, `tests/syncApi.test.js`

**Interfaces:**
- Consumes: Tasks 1–4; `functions/_lib/http.js` (`corsHeaders`, `jsonResponse`, `errorResponse`, `readJson`, `emptyResponse`); `functions/_lib/rate-limit.js` (`recordHeartbeat`); `verifyAccessToken` pattern from `functions/api/gbp/jobs.js`.
- Produces:
  - `SOURCES: Array<{ key: 'gsc', enabled(settings): boolean, run({ env, project, settings, mode }): Promise<SourceResult> }>` — Stage 1 registry with only `gsc`; Stage 2 adds more entries.
  - `runProjectSync(env, { userId, projectId, trigger, scope = 'all', mode, token }): Promise<{ runId, status }>` — loads the `user_projects` row, `createRun`, iterates enabled sources (filtered by `scope`) each in its own try/catch with its own source-run row, computes overall status (`completed` | `completed_with_errors` | `failed` when every source failed), `finishRun`, `releaseLease` with `nextRunAt` from `catchUpNextRunAt`. Always releases the lease (`finally`).
  - `runSyncTick(env, { limit = 2 }): Promise<{ claimed, results }>` — generates a lock token, `claimDueProjects`, runs each sequentially, `recordHeartbeat('sync')`.
  - `POST /api/sync/jobs` — requires `X-Sync-Scheduler-Token` (or Bearer) equal to `env.SYNC_SCHEDULER_TOKEN` (constant-time); 503 with a generic message if the env var is unset; returns tick summary.
  - `GET /api/sync?projectId=` → `{ settings, runs, sources }`; `PUT /api/sync` `{ projectId, settings }` → validated save; `POST /api/sync` `{ projectId, action: 'run', scope, mode }` → `claimProjectNow`; 409 `{error:'A sync is already running for this project.'}` if leased, else starts `runProjectSync` **without awaiting** (returns 202 `{ queued: true }`). All require a valid session (same helper as other `functions/api` routes) and operate only on the caller's own projects; error bodies never include stack traces.

- [ ] **Step 1: Write failing tests:** runner — with a fake `SOURCES` (one that throws, one that succeeds) the run status is `completed_with_errors` and both source rows exist; all sources failing → `failed`; `needs_reauth` source marks the run `completed_with_errors` and is **not** retried within the run; lease released in `finally` even when `createRun` throws; `scope: 'gsc'` runs only that source. API — tick rejects missing/wrong token (401), returns 503 when env token unset, accepts the right token; `PUT` with `frequency:'custom', customIntervalMinutes: 30` → 400; `POST run` while leased → 409; user B cannot read user A's project (404/403); response bodies contain no token strings.
- [ ] **Step 2: Run** `node --test tests/syncRunner.test.js tests/syncApi.test.js` → FAIL.
- [ ] **Step 3: Implement** the runner and the two route files; register routes in `vite.config.js`.
- [ ] **Step 4: Run** the full suite `node --test tests/*.test.js src/lib/*.test.js functions/_lib/*.test.js` → only the 2 known failures; run `npm run build` → passes.
- [ ] **Step 5: Commit** — `feat: sync runner, tick endpoint and settings/run API`.

---

### Task 6: Merge, deploy and verify (controller task, not an implementer task)

- [ ] Merge `azeem-dev` into local `main` (`git fetch . azeem-dev:main`).
- [ ] Deploy per the standing procedure and `server-credentials` memory: back up touched server files and `dist`; **diff each modified server file (`vite.config.js`, `gsc-server.js`, `mysql_tables.sql`) against the committed baseline before overwriting** (the server drifts from `main` — patch with `--binary` and a dry run if it differs); upload new files; `npm run build` with the nvm node 24 path; add `SYNC_SCHEDULER_TOKEN=<openssl rand -hex 32>` to the server `.env`; apply `ensureSyncTables` once via a node script (as done for the passkey tables) and `SHOW CREATE TABLE` to verify; restart `seo-crawl.service`.
- [ ] Add the crontab line: `*/5 * * * * curl -fsS -m 120 -X POST -H "X-Sync-Scheduler-Token: <token>" http://127.0.0.1:4173/api/sync/jobs >/dev/null 2>&1`.
- [ ] Verify end-to-end on prod with one real project that has Search Console connected: enable automation via `PUT /api/sync`, trigger `POST /api/sync` run, confirm a `project_sync_runs` row, a `gsc` source run `completed`, `gsc_history` rows present, a second run adds **0** new rows (same ids), and `next_run_at` advanced. Leave automation **off** for every other project.
