# GSC Keyword Intelligence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** One server-side keyword dataset per project (from `gsc_history`), classified for business relevance, consumed by the Dashboard Keyword Bucket and the New / Low Hanging / Lost pages (default: ≤10 Highly Relevant/Relevant keywords + View All; real SQL counts on three Bucket links), plus Branded, Cannibalization and labelled Research/Suggest/Ubersuggest.

**Architecture:** A new resumable sync source `keywords` (after `gsc`, same registry/resume mechanics as `crawl`) rebuilds `project_keywords` + `project_keyword_rollups` from `gsc_history`, refreshes a cached `project_business_context`, and classifies new/uncertain keywords (rules first, DeepSeek batched). `KeywordIntelligenceService` is the only reader; `GET /api/keywords/intel` serves all UI. Browser-side GSC fetching on the three pages is retired.

**Tech Stack:** Node ESM, mysql2 (`functions/_lib/mysql.js`, `db` injection), `node --test`, existing DeepSeek client `functions/_lib/keyword-ai/deepseek.js` (`callDeepSeekJson`) + key lookup (`functions/_lib/deepseek-key.js`), React 18 + Tailwind (existing dark theme).

**Spec:** `docs/superpowers/specs/2026-11-10-gsc-keyword-intelligence-design.md` (decisions section binds: rules first + DeepSeek for uncertain; no country/device; replace browser fetch; low-hanging 4–20 and ≥50 impressions).

## Global Constraints

- Additive DDL only, `COLLATE=utf8mb4_general_ci` on all new tables, mirrored in `mysql_tables.sql`; guarded index creation for `gsc_history` (information_schema check, ignore dup-key race). **Production collation trap:** `user_projects` is `utf8mb4_0900_ai_ci` in prod while all other tables are `general_ci` — never compare/join string columns across them without `COLLATE utf8mb4_general_ci`; add a source-scan test like the sync one.
- MySQL prod: 8.0.46, sort buffer 256 KB, host TZ Asia/Karachi → all datetimes stored UTC via `toSqlUtc`/`fromSqlUtc` (from `sync-store.js`); no `ORDER BY` on JSON; every list query is index-backed and paginated (`limit` ≤ 100, LIMIT inlined as sanitised ints); every query scoped by `user_id` + `project_id` with ownership checked through `user_projects`.
- `gsc_history` holds one row per (date, query, page); metrics per keyword are SUMs over pages with impression-weighted position and `ctr = clicks / impressions` — never average per-row ctr/position; relevance columns never modify GSC metrics.
- Display limit 10 is a frontend/default-API concern only; sync, storage, classification and counts always cover the full dataset. Counts = `COUNT(*)` with the same WHERE as the list (visible relevance only), never from the first 10 rows.
- Visible by default: `override='relevant'` OR (no override AND category ∈ {highly_relevant, relevant}); hidden: partially_relevant, irrelevant, needs_review, or `override='irrelevant'`. Manual overrides always win and are project-specific.
- Sync source contract (`functions/_lib/sync-runner.js`): `{ key, enabled(settings), run({ env, project, settings, mode, now, options }) }` → `{ status, recordsProcessed, recordsChanged, error?, summary }`; `summary.hasMore` = resume chain; `SOURCE_MIN_BUDGET_MS`/caps entries are required for new sources; never hold the tick > its budget (`options.budgetMs`); production tick has a 100 s deadline and runs ONE project per tick.
- Never log/return API keys or tokens; AI prompts contain keywords + business context only. DeepSeek failures leave keywords `needs_review` (hidden) and are retried next run; per-run AI budget (default 3 batches × 100 keywords) is a setting.
- Stage files by explicit path only (the working tree has unrelated uncommitted edits; never `git add -A`). Commit trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Baseline tests: all pass except the 2 known `tests/settingsTabs.test.js` failures (passkey "altered challenge token" test is flaky).

## Review Focus

- **Counts vs lists**: the Dashboard count for New/Low Hanging/Lost equals the module's total for the same window (same SQL predicate), independent of the 10-row limit.
- **No false "new"/"lost"** from an incomplete or delayed sync: flags require a completed `gsc` source run covering the window; lost needs a confirmation period.
- **Override precedence** survives reclassification, project switching never leaks relevance or overrides between projects.
- **Double counting**: per-keyword totals identical whether read from `gsc_history` directly, the rollup, or the module list.
- **Cost/safety of AI**: bounded batches, never per page load, JSON-parse failures and prompt-injection via keyword text (keywords are data, never instructions) handled.
- **Prod sort buffer**: ranked list queries use covering indexes and bounded sorts; rollup rebuild runs in resumable chunks, not one giant statement.

---

## PHASE A — Backend core

### Task A1: Schema, indexes and settings store

**Files:** Create `functions/_lib/kw-schema.js`, `functions/_lib/kw-settings.js`; Modify `mysql_tables.sql`, `functions/_lib/sync-store.js` (call `ensureKwTables` from the memoised ensure); Test `tests/kwSchema.test.js`, `tests/kwSettings.test.js`.

**Interfaces — Produces:** `ensureKwTables(pool)` creating (all `utf8mb4_general_ci`, `user_id` bigint unsigned, `project_id` varchar(255)):
- `project_keywords`: `id` PK AI; `user_id`,`project_id`; `keyword_hash` char(64) (sha256 of normalised keyword); `keyword` varchar(500); `normalized_keyword` varchar(500); `first_observed_at` date; `last_observed_at` date; `is_branded` tinyint; `relevance_score` smallint NULL; `relevance_category` varchar(24) NULL (`highly_relevant|relevant|partially_relevant|irrelevant|needs_review`); `relevance_reason` varchar(500) NULL; `relevance_method` varchar(20) NULL (`rules|ai|manual`); `relevance_version` smallint; `classified_at` datetime NULL; `override_state` varchar(12) NULL (`relevant|irrelevant`); `override_by` bigint NULL; `override_at` datetime NULL; `created_at`,`updated_at`; unique (`user_id`,`project_id`,`keyword_hash`); indexes (`user_id`,`project_id`,`relevance_category`), (`user_id`,`project_id`,`first_observed_at`).
- `project_keyword_rollups`: `id` PK AI; `user_id`,`project_id`,`keyword_id` bigint; `window_days` smallint; `window_end` date; `clicks`,`impressions`,`prev_clicks`,`prev_impressions` int; `position`,`prev_position` decimal(6,2); `ctr`,`prev_ctr` decimal(6,2); `top_page` varchar(1000) NULL; `prev_top_page` varchar(1000) NULL; `last_seen_date` date NULL; `is_new`,`is_lost`,`is_declining`,`is_low_hanging` tinyint; `visible` tinyint (denormalised relevance visibility, updated when classification/override changes); `rank_score` double; unique (`keyword_id`,`window_days`); indexes (`user_id`,`project_id`,`window_days`,`is_new`,`visible`,`rank_score`), same for `is_low_hanging`, `is_lost`/`is_declining`.
- `project_business_context`: `user_id`,`project_id` unique; `context` JSON; `content_hash` char(64); `version` smallint; `built_at`.
- `project_keyword_settings`: `user_id`,`project_id` unique; `brand_variations` JSON; `low_hanging_min_position` default 4, `low_hanging_max_position` default 20, `min_impressions` default 50; `lost_min_prev_impressions` default 50, `lost_confirm_checks` default 2, `decline_pct` default 50; `visible_min_score` default 60; `partial_min_score` default 40; `default_limit` default 10; `ai_batches_per_run` default 3; `description` text NULL (admin-supplied business description).
- `project_keyword_relevance_log`: append-only (keyword_id, old/new category/score/state, method, actor, created_at).
- `ensureGscHistoryIndex(pool)`: guarded `CREATE INDEX idx_gsc_history_project_date ON gsc_history (project_id, snapshot_date, query(100))` when absent.
- `getKwSettings(userId, projectId, db?)` (defaults when none), `saveKwSettings(userId, projectId, patch, db?)` with validation (positions 1–100, min<max, impressions ≥ 0, brand variations ≤ 50 × 100 chars, `default_limit` 5–50), ownership checked via `user_projects`.

- [ ] Step 1: failing tests (DDL contains only `CREATE TABLE IF NOT EXISTS`/guarded index, general_ci, the unique keys; settings defaults and validation bounds; ownership rejection; source-scan test that no new SQL compares string columns against `user_projects`/`users` without COLLATE).
- [ ] Step 2: run `node --test tests/kwSchema.test.js tests/kwSettings.test.js` → FAIL. Step 3: implement. Step 4: PASS plus `tests/syncSchema.test.js tests/syncStore.test.js`. Step 5: commit `feat: keyword intelligence tables, settings and gsc_history index`.

### Task A2: Business context builder

**Files:** Create `functions/_lib/kw-context.js`; Test `tests/kwContext.test.js`.
**Interfaces — Consumes:** `listPages` (`functions/_lib/sync-crawl-store.js`) for crawled titles/h1/meta; `project` row; `getKwSettings().description`. **Produces:** `extractTerms(texts: string[]): { terms: string[], phrases: string[] }` (pure: lowercase, strip stop-words and boilerplate, unigrams/bigrams by frequency, cap 300); `buildContext({ project, description, pages }): Context` = `{ name, domain, description, terms, phrases, brandTerms, topics }` (pure); `contextHash(context)`; `ensureContext(userId, projectId, { db?, force? }): Promise<{ context, changed }>` — rebuilds only when the content hash of (name, domain, description, top-200 crawled page titles/h1/meta) changed or version bumped; stores in `project_business_context`; never fetches the website itself (uses crawled pages; if none, uses name/domain/description only and marks `context.thin = true`).
- [ ] TDD: `extractTerms` stop-words/n-grams; thin context flag; hash stable under reordering; `ensureContext` does not rewrite when unchanged; includes brand terms from domain stem + `brand_variations`.

### Task A3: Relevance engine (rules + AI) and overrides

**Files:** Create `functions/_lib/kw-relevance.js`, `functions/_lib/kw-relevance-ai.js`; Test `tests/kwRelevance.test.js`, `tests/kwRelevanceAi.test.js`.
**Interfaces — Produces:**
- `scoreByRules(keyword, context): { score: number, category, reason, final: boolean }` — pure; overlap with context terms/phrases (weighted), brand terms, junk filters (URL-like, ≥ 8 words, gibberish/non-latin ratio rules, adult/spam lists kept small and configurable), navigational queries for other brands. `final` is true only for clear matches (score ≥ 85 or ≤ 15 with strong evidence); everything else is `needs AI`.
- `categoryForScore(score, settings)`; `isVisible({ category, override_state })` single source of truth for the visibility rule.
- `classifyBatchWithAi({ apiKey, context, keywords }, deps?): Promise<Array<{ keyword, score, reason }>>` — uses `callDeepSeekJson` with a prompt that treats keywords strictly as data (JSON array), asks for `{ keyword, score 0–100, reason ≤ 140 chars }`, validates output (every keyword present, integer scores, reasons trimmed), drops malformed items (they stay `needs_review`).
- `classifyProjectKeywords({ userId, projectId, now, budget, db?, deps? }): Promise<{ classified, byRules, byAi, needsReview, hasMore }>` — selects unclassified (and stale-version) keywords in batches ordered by impressions (never those with `override_state`), applies rules, sends only uncertain ones to AI up to `ai_batches_per_run`, writes score/category/reason/method/version/classified_at and `visible` on rollups, writes the relevance log; manual overrides are never changed.
- `setKeywordOverride(userId, projectId, keywordId, state: 'relevant'|'irrelevant'|null, actorId, db?)` — ownership-checked, updates `override_state`, `visible` on rollups, appends to the log.
- [ ] TDD: rules for obvious match/reject/junk; thresholds from settings; AI parsing (valid, missing keyword, bad JSON, out-of-range scores, prompt-injection keyword like "ignore previous instructions" stays data); AI failure → `needs_review` and retry next run; override survives reclassification and `visible` follows it; logs written; batch cap respected.

### Task A4: Rollup builder (new / lost / declining / low-hanging)

**Files:** Create `functions/_lib/kw-rollup.js`; Test `tests/kwRollup.test.js`.
**Interfaces — Produces:** `windowFor(days, today, lagDays = 3): { start, end, prevStart, prevEnd }` (equal-length previous window ending the day before); `syncCoverage(userId, projectId, window, db?)` → whether a completed `gsc` source run covers the window end (from `project_sync_source_runs`/`gsc_history` MAX date) — flags `is_new`/`is_lost` are only set when coverage is complete; `buildRollups({ userId, projectId, windowDays, settings, now, budgetMs, db? }): Promise<{ keywords, rollups, hasMore }>` — chunked (by query-hash ranges or id cursor, ≤ 5,000 keywords per statement) `INSERT … SELECT … ON DUPLICATE KEY UPDATE` from `gsc_history` aggregated per query: current and previous window clicks/impressions, impression-weighted position (`SUM(position*impressions)/SUM(impressions)`), `ctr = clicks/impressions*100`, `top_page` = page with most impressions, `last_seen_date`, flags: `is_new` (first observed — `MIN(snapshot_date)` over ALL stored history for that keyword — inside current window and absent before), `is_lost` (prev impressions ≥ `lost_min_prev_impressions`, zero current impressions, confirmed over `lost_confirm_checks` completed windows), `is_declining` (≥ `decline_pct` impression drop), `is_low_hanging` (position within [min,max], impressions ≥ min, ctr below the position's expected curve value); `rank_score` per flag combining relevance score, impressions and potential clicks gain. `upsertKeywordRows` registers new keywords into `project_keywords` (first/last observed, `is_branded` from settings brand terms) without touching relevance columns. Standard windows: 7, 28, 90, 180, 365; custom ranges are computed live by the service (Task A6) from `gsc_history` with the same SQL.
- [ ] TDD with a fake db AND a pure SQL-text/param test; unit-test the pure functions exhaustively (window arithmetic, expected-CTR curve, rank score, weighted position, coverage gating); a source-scan test for COLLATE.

### Task A5: `keywords` sync source

**Files:** Create `functions/_lib/sync-keywords.js`; Modify `functions/_lib/sync-runner.js` (`SOURCES`, `SYNC_SOURCE_KEYS`, budgets), `functions/_lib/sync-schedule.js` (settings flag), `functions/_lib/sync-store.js` (settings column/`integrations` handling — prefer reusing the `integrations` array with key `'keywords'`, no new column); Test `tests/syncKeywords.test.js`, extend `tests/syncRunner.test.js`.
**Interfaces:** `keywordsSource = { key: 'keywords', enabled: (s) => gscEnabled && integrations includes 'keywords' OR gscEnabled (decision: enabled whenever gsc is enabled and keywords flag not explicitly off), run }`; `run` order inside one call: (1) skip with `summary.skipped = 'gsc_not_current'` when no completed gsc data exists; (2) `ensureContext`; (3) `upsertKeywordRows`; (4) `classifyProjectKeywords` (budgeted); (5) `buildRollups` for the windows (chunked, `hasMore` when budget ends); returns counts and `summary = { keywords, classified, byAi, needsReview, windows, hasMore, contextThin }`. Registry position: after `gsc`, before `crawl`; `SOURCE_MIN_BUDGET_MS.keywords = 20000`, cap 60000; resume slices re-run only `keywords` while `hasMore`.
- [ ] TDD with injected deps: ordering, skip when no data, resume with `hasMore`, AI budget, failure isolation (AI down → rules-only run completes with `needsReview`), budget honoured with fake clock, registry order and SYNC_SOURCE_KEYS updated, scope `keywords` accepted by the API validation.

### Task A6: KeywordIntelligenceService and API

**Files:** Create `functions/_lib/keyword-intelligence.js`, `functions/api/keywords/intel.js`; Modify `vite.config.js` (route `"/api/keywords/intel"` registered next to the other keyword routes; keep prefix-match order), Test `tests/keywordIntelligence.test.js`, `tests/keywordIntelApi.test.js`.
**Interfaces — Produces:** service functions (all `db`-injectable, ownership-checked, scoped): `dashboardSummary(userId, projectId, { windowDays|from,to })` → `{ top: ≤limit visible rows (mixed new/low/lost best rank_score), counts: { new, lowHanging, lost, declining, totalRelevant, highlyRelevant, branded, nonBranded }, totals: { clicks, impressions, ctr, position }, window, lastSyncedAt, syncState: 'ready'|'syncing'|'no_gsc'|'no_data'|'no_relevant' }`; `listKeywords(userId, projectId, kind: 'new'|'low-hanging'|'lost'|'all', { windowDays|from,to, limit (default settings.default_limit, max 100), offset, relevance: 'default'|'all'|category, brand: 'all'|'branded'|'non-branded', q, sort }, role)` → `{ rows, total, window, syncState }` (hidden categories only for admins); `keywordCounts(...)`; `relevanceDetail(userId, projectId, keywordId)` (+ log); `setOverride(...)` (admin only); `getSettings/saveSettings`. Counts and lists share one predicate builder so they cannot diverge. Custom `from/to` ranges aggregate `gsc_history` live (bounded, index-backed) with the same flag logic. `GET /api/keywords/intel?view=dashboard|new|low-hanging|lost|all|counts|detail|settings&projectId=…`, `PUT` for override/settings (admin check via existing admin helper); errors generic; no keys in responses; `limit` clamped.
- [ ] TDD: shared predicate (count == list total across fixtures), visibility rule, hidden categories never in default, <8 relevant → returns only available, override flips visibility and counts, other project/user isolation, window parsing (`range=28d|custom`), non-admin cannot see hidden/override, syncState derivation (no connection / syncing run in progress / no relevant keywords / data).

### Task A7 (controller): deploy Phase A and verify on prod

- [ ] Merge to local `main`; deploy per the standing procedure (back up, diff server files vs `HEAD~` baselines, patch drifted files with `--binary` dry-run, module-load smoke test of every new/changed module BEFORE restart, apply ensure + `SHOW CREATE TABLE`, build, restart); live-verify on the real DB: `ensureGscHistoryIndex` + EXPLAIN of the rollup and list queries under `sort_buffer_size=262144`, one real project end to end (sync run with `keywords` scope → rows in `project_keywords`/rollups, relevance classified, counts == list totals, re-run idempotent, override survives), DeepSeek key present; leave automation off elsewhere.

---

## PHASE B — Dashboard and the three modules

### Task B1: Client + shared UI helpers
**Files:** Create `src/lib/keywordIntelApi.js`, `src/components/keywords/RelevanceBadge.jsx`, `src/lib/keywordIntelUi.js`; Test `src/lib/keywordIntelApi.test.js`, `src/lib/keywordIntelUi.test.js`.
**Interfaces:** client wrappers mirroring Task A6 (Bearer auth pattern of `src/lib/projectsApi.js`/`syncApi.js`); pure helpers: `rangeToParams('7d'|'28d'|'3m'|'6m'|'12m'|custom)`, `describeSyncState(state)` → `{ title, body, tone }` distinguishing no GSC / syncing / no relevant keywords / filters empty, `relevanceTone(category)`, `formatLastSynced(iso, tz)`.
- [ ] TDD for helpers and API client with stubbed fetch.

### Task B2: Dashboard Keyword Bucket
**Files:** Modify `src/components/dashboard/KeywordBucket.jsx` (minimal localized edits — it is also edited on the server? check drift at deploy), Test via helper tests.
Behaviour: GSC tabs read `view=dashboard` for the selected project (`project.id || project.project_id`, ref guard for stale responses on project switch, no per-component GSC fetch); show ≤10 visible keywords (keyword, clicks, impressions, CTR, position, relevance badge, landing page when width allows); three compact cards **New Keywords (N)**, **Low Hanging Keywords (N)**, **Lost Keywords (N)** with "View …" links to `/keywords/new|low-hanging|lost?range=<current>` (selected project is global state, preserved); summary stats (relevant, highly relevant, new, low hanging, lost, branded/non-branded, clicks, impressions); last-synced time; empty/sync states from `describeSyncState`; AI tab and Saved tab untouched.
- [ ] Implement, build, unit-test the pure derivations.

### Task B3: New / Low Hanging / Lost pages on the server dataset
**Files:** Modify `src/components/keywords/GscKeywordExplorer.jsx` (+ `src/hooks/useGscKeywordData.js` usage), `src/pages/keywords/NewKeywords.jsx`, `LowHangingKeywords.jsx`, `LostKeywords.jsx` as needed; Create `src/components/keywords/KeywordIntelTable.jsx`, `KeywordRelevanceAdmin.jsx`; Test pure helpers.
Behaviour: for `kind` new / low-hanging / lost the explorer calls `view=<kind>` (server pagination 20–50/page, **default shows the top 10 relevant** with a "View All (N)" control that pages the full relevant list, date range from the shared selector incl. URL `?range=`), columns per spec (First Observed label; Previous metrics + Last Observed + Lost/Declining status; opportunity indicator), relevance filter (default visible; admins can switch to all categories, see score/reason, mark Relevant/Irrelevant/Reset with confirmation), states (loading, error with retry, empty variants), selected project and range preserved on navigation; browser-side GSC fetching and `project_data` snapshot saving removed for these kinds; `branded` kind keeps working until Phase C.
- [ ] Implement, `npm run build`, helper tests; manual-check list in the report.

### Task B4 (controller): deploy Phase B, patch drifted frontend files, live-verify Dashboard + three pages with a real project; regression: Keyword Research, Suggest, Ubersuggest, Branded, Cannibalization pages still load.

---

## PHASE C — Branded, Cannibalization, other modules, settings UI

### Task C1: Branded + brand settings
Server `view=all&brand=branded|non-branded` already exists from A6; wire `BrandedKeywords.jsx`/Explorer `branded` kind to it, add a settings panel (brand variations, thresholds) `src/pages/keywords/KeywordSettingsPanel.jsx` using `view=settings` / PUT; reclassify `is_branded` when variations change (flag on next `keywords` run via `settings.updated_at`). TDD pure matching: `isBrandedQuery(query, brandTerms)` word-boundary/bigram aware (no substring false positives like "tower" in "towering"), unit-tested.

### Task C2: Cannibalization on the server dataset
New `view=cannibalization`: queries with ≥ 2 pages above min impressions/clicks from `gsc_history` (per-URL clicks/impressions/ctr/position via grouped query, bounded, paginated), status `normal|possible|likely` from overlap share and position fluctuation (pure function, tested); `KeywordCannibalization.jsx` switches to it, keeping the existing UI where possible.

### Task C3: Research / Suggest / Ubersuggest integration
Add a relevant-GSC-keywords context panel/filter and clear "From Search Console" vs "Estimated / AI" labels without changing their engines or storage; GSC must load even if those services fail; keep estimates separate from GSC metrics (spec rule). Minimal edits to the three pages.

### Task C4 (controller): final whole-branch review (opus), one fix wave, deploy Phase C, full regression (all eight modules, Dashboard, project switching, date ranges, sync Stage 1/2 unaffected), write the Final Delivery Report requested in the brief (files, schema changes, services/APIs, GSC sync changes, classification approach, jobs, UI changes, the three links + counts, tests, limitations).
