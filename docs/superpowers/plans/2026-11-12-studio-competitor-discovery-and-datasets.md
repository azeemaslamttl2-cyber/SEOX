# Studio Competitor Discovery (no SERP API) + Separated Datasets — Implementation Plan (Plan 1 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Google-SERP dependency in competitor discovery with DeepSeek suggestions that are verified by fetching, and store our-website analysis and competitor-page analysis as two separate, keyword-level datasets.

**Architecture:** Extend the existing Studio pipeline (`studio_jobs` handlers, `studio-competitors.js`, `studio-semantic.js`) additively. New files hold new logic (`studio-competitor-discovery.js`, `studio-keyword-analysis.js`, `studio-competitor-analysis.js`); existing files change only to export helpers, add one discovery branch and enqueue two new per-topic stages after research is ready. The existing pooled `studio.semantic` stage, prompts and articles keep working unchanged.

**Tech Stack:** Node ESM, MySQL (`functions/_lib/mysql.js`), `node --test`, fake DB `tests/helpers/studio-fake-db.js`, DeepSeek via `callStudioAi`, existing `fetchPage`/robots/SSRF guards.

**Spec:** `docs/superpowers/specs/2026-11-12-parallel-audit-and-studio-intelligence-design.md` (Plans 2–4 = B0+B3+B4, B5, A1; not in this plan).

## Global Constraints

- No Google SERP API dependency introduced; DataForSEO stays optional and is never required.
- Never fabricate competitors, URLs, headings, positions, volume, difficulty or CPC. URLs are never constructed or "repaired". Unverifiable candidates are stored with a status and reason.
- Additive only: new tables `CREATE TABLE IF NOT EXISTS` (also in `mysql_tables.sql`); existing tables/APIs/stages unchanged; no destructive changes; nothing is published.
- Seven services exist (the brief's "eight" = `ngramsService` counted twice). Text-analysis modules: `entities_extractor`, `ngrams`, `nlp`. Keyword generators (DeepSeek, keyword-only input): `entities_generator`, `grammar`, `unique_ngrams`, `skip_gram` — stored once per keyword on the website side, never repeated per competitor.
- Tiers: per topic, primary keyword gets all 7 modules; up to 7 more relevant keywords get the 3 text modules; the 4 generators run for the top 3 keywords per topic by GSC impressions (primary counts as one). Constants: `KEYWORDS_PER_TOPIC = 8`, `AI_KEYWORDS_PER_TOPIC = 3`, `MAX_CANDIDATES = 8`, `COMPETITOR_ANALYSIS_MAX = 5`.
- Dataset separation: website-side input never contains competitor text; competitor-side input is one page's text only.
- Prod collation rules: no string cross-table joins without `COLLATE utf8mb4_general_ci`; never `ORDER BY` JSON/TEXT columns.
- Tests: `node --test`, fake DB only, no network. The 3 known unrelated failures (admin validation, 2 settings-tab tests) must stay the only failures.
- Deploy per standing procedure (backup, drift-check each file against prod before overwrite, rebuild/restart, live verify). Prod has teammate edits (see memory `prod-drift-teammate-edits`).

## Review Focus

- DeepSeek returns junk URLs (`javascript:`, `http://localhost`, private IPs, our own domain, duplicates, 40 candidates): rejected before any fetch; only ≤`MAX_CANDIDATES` public http(s) URLs survive. (Task 2)
- A suggested URL redirects to another domain, a login/paywall page, or returns an empty JS shell: stored as `unverified`/`unreachable` with reason, never `verified`. (Task 3)
- Fewer than `MIN_PAGES` verified competitors after DeepSeek discovery: topic continues on the AI baseline, not a failed stage. (Task 3)
- Keyword set with case/whitespace duplicates, empty strings, or a topic with zero own-page text: one row per normalized keyword; own-text-less keywords get `failed` rows with a clear reason, never invented analysis. (Task 4)
- Re-run after a partial failure or a duplicate enqueue: no duplicate rows, `done` rows are never erased by a failed re-run, DeepSeek key missing = `awaiting` not `failed`. (Tasks 4–6)

---

### Task 1: Dataset tables + fake-DB support

**Files:**
- Modify: `functions/_lib/studio-schema.js` (add to `STUDIO_TABLES` and `STUDIO_TABLE_STATEMENTS`), `mysql_tables.sql`, `tests/helpers/studio-fake-db.js`
- Test: `tests/studioSchema.test.js` (extend)

**Interfaces:**
- Produces tables `studio_keyword_analysis(id, user_id, project_id, topic_id, keyword VARCHAR(500), keyword_hash CHAR(64), source ENUM('gsc','topic','suggestion'), landing_page_url VARCHAR(2000) NULL, module ENUM(<the 7 tools>), status ENUM('pending','done','failed','awaiting'), result JSON NULL, error TEXT NULL, analyzed_at DATETIME NULL)` UNIQUE `(user_id, project_id, keyword_hash, module)`; and `studio_competitor_analysis(id, user_id, project_id, topic_id, keyword_hash, competitor_page_id BIGINT, url VARCHAR(2000), module ENUM(<entities_extractor|ngrams|nlp>), status same enum, result JSON NULL, error TEXT NULL, analyzed_at DATETIME NULL)` UNIQUE `(competitor_page_id, module)`.
- Fake DB (`createFakeStudioDb`) gains `t.kwAnalysis`, `t.compAnalysis` with upsert-on-unique-key for `INSERT INTO studio_keyword_analysis ...` / `INSERT INTO studio_competitor_analysis ...` and read support for `SELECT * FROM studio_keyword_analysis WHERE user_id = ? AND project_id = ? AND topic_id = ?` (same shape for competitor).

- [ ] **Step 1: Write failing tests** in `tests/studioSchema.test.js`: `ensureStudioTables creates studio_keyword_analysis and studio_competitor_analysis idempotently` (statements include both table names, run twice, no error) and `fake db upserts keyword analysis on (user, project, keyword_hash, module)` (insert same key twice → one row, second values win) plus the same for competitor analysis on `(competitor_page_id, module)`.
- [ ] **Step 2: Run** `node --test tests/studioSchema.test.js` — expect FAIL (tables unknown).
- [ ] **Step 3: Implement** the DDL in `studio-schema.js` (follow the `table(name, body)` helper and column style of `studio_semantic_results`), mirror in `mysql_tables.sql`, and add the fake-DB handlers next to the existing `studio_semantic_results` ones.
- [ ] **Step 4: Run** the schema test — expect PASS; run `node --test tests/studio*.test.js` — expect no new failures.
- [ ] **Step 5: Commit** `feat(studio): dataset tables for keyword and competitor analysis`.

### Task 2: DeepSeek competitor suggestions + on-topic check

**Files:**
- Create: `functions/_lib/studio-competitor-discovery.js`
- Test: `tests/studioCompetitorDiscovery.test.js`

**Interfaces:**
- Consumes: `callStudioAi` and `StudioAiError` (`studio-ai.js`), `parsePublicHttpUrl` (`url-security.js`), `normalizeDomain`, `hostMatches`, `SERP_BLOCKLIST` (`studio-serp.js`).
- Produces:
  - `DISCOVERY_FEATURE = 'studio.competitor_discovery'`, `MAX_CANDIDATES = 8`.
  - `suggestCompetitors({ db, env, userId, projectId, topic, profile, geo, ownDomain, deps }) → Promise<{ candidates: Array<{ domain: string, url: string | null, why: string }>, unavailable?: 'no_key' }>`.
  - `isOnTopic({ title, h1, text }, keywords: string[]) → { ok: boolean, score: number }` (pure).

- [ ] **Step 1: Write failing tests** (fake `deps.callAi`):
  - `keeps valid candidates, dedupes by domain, caps at MAX_CANDIDATES` (input 20 → 8).
  - `rejects javascript:, file:, localhost, 10.0.0.1, 169.254.x, and the own domain and blocklisted aggregators; a domain-only candidate has url null`.
  - `no key → { candidates: [], unavailable: 'no_key' }` (AI throws `StudioAiError('no_key', ...)`).
  - `AI output with extra fields or non-string values is scrubbed by schema validation` (invalid_output → one retry is `callStudioAi`'s job; here an invalid result propagates as thrown error with `retryable`).
  - `isOnTopic`: title+h1+first 3000 chars of text share ≥ 50% of the keyword's ≥3-char tokens → ok; unrelated page → not ok; empty text → not ok, score 0.
- [ ] **Step 2: Run** `node --test tests/studioCompetitorDiscovery.test.js` — FAIL (module missing).
- [ ] **Step 3: Implement** both functions. Prompt: system text states DeepSeek has no web access and must only list real, well-known competitors it is confident exist, returning at most `MAX_CANDIDATES` `{domain, url?, why}` and **leaving `url` out when unsure** (never guess paths); `data` = keyword, intent, business profile summary, geo (untrusted-data block, per existing studio prompts convention). Filtering uses `parsePublicHttpUrl` + `normalizeDomain` + `hostMatches(..., SERP_BLOCKLIST)`.
- [ ] **Step 4: Run** the new test file — PASS.
- [ ] **Step 5: Commit** `feat(studio): DeepSeek competitor suggestions and on-topic check`.

### Task 3: Verify suggestions by fetching; wire into the competitors stage

**Files:**
- Modify: `functions/_lib/studio-competitors.js` (`discoverCompetitors`, `runCompetitors`, `fetchCompetitors`, `savePage`)
- Test: `tests/studioCompetitors.test.js` (extend)

**Interfaces:**
- Consumes: `suggestCompetitors`, `isOnTopic` (Task 2); existing `fetchCompetitors`, `extractPage`, `MIN_PAGES`.
- Produces: competitor page rows with `source.provider ∈ {'manual','dataforseo','deepseek_suggestion'}` and `status ∈ {'fetched','unverified','unreachable','blocked_robots','off_topic','skipped','failed'}` (existing `fetched|skipped|failed` unchanged; only `fetched` rows are consumed downstream, as today). `fetched` from a DeepSeek suggestion means verified: HTTP 200, readable text, passes `isOnTopic`, and the final URL's registrable domain equals the suggested domain.

- [ ] **Step 1: Write failing tests** in `tests/studioCompetitors.test.js` (SERP throws `NotConfiguredError`, `deps.callAi` returns suggestions, `deps.fetchPage` scripted):
  - `DeepSeek suggestion that loads and is on-topic is stored fetched with provider deepseek_suggestion`.
  - `404 → unreachable with reason; robots-disallowed → blocked_robots; redirect to another domain → unverified; empty text → unreachable; off-topic page → off_topic`; none of these reach `loadCompetitorPages(...).filter(fetched)`.
  - `domain-only suggestion is stored unverified with the reason "no article URL suggested" and is never fetched as an article`.
  - `≥ MIN_PAGES verified → normal research continues (topic_research enqueued without baseline payload)`.
  - `< MIN_PAGES verified → hands off to the AI baseline (same as the provider-unavailable path); candidate rows stay stored for inspection; stage not failed`.
  - `source order: manual URLs win; DataForSEO is only tried when configured; DeepSeek only when neither yields rows; the SERP API is never called when its credentials are missing`.
  - `no DeepSeek key → falls back to baseline hand-off with the no-key message in the research row`, stage not failed.
- [ ] **Step 2: Run** `node --test tests/studioCompetitors.test.js` — new tests FAIL, old ones PASS.
- [ ] **Step 3: Implement** in `runCompetitors`: after `discoverCompetitors` reports provider unavailable and there are no manual rows, call `suggestCompetitors`; turn candidates into SERP-shaped rows (`source: 'deepseek_suggestion'`, `rank: null`); store domain-only candidates as `unverified` pages without fetching; pass URL candidates to the existing `fetchCompetitors`, extended so a fetched page for a `deepseek_suggestion` row additionally requires `isOnTopic` and same-domain final URL (else status `off_topic` / `unverified`; non-200 → `unreachable`; robots → `blocked_robots`); `savePage` writes `source.provider` from the row. Keep the baseline hand-off helper used by the existing provider-unavailable path for the `< MIN_PAGES` case.
- [ ] **Step 4: Run** `node --test tests/studio*.test.js` — PASS (existing baseline tests included).
- [ ] **Step 5: Commit** `feat(studio): verified DeepSeek competitor discovery without a SERP API`.

### Task 4: Website-side keyword analysis stage

**Files:**
- Modify: `functions/_lib/studio-semantic.js` (export `runners`, `DEFAULT_SERVICES`, `ownTexts`, `AI_REQUIRED`, `withTimeout`, `TOOL_TIMEOUT_MS`), `functions/_lib/studio-prompts.js` (export `relevantGsc`)
- Create: `functions/_lib/studio-keyword-analysis.js`
- Test: `tests/studioKeywordAnalysis.test.js`

**Interfaces:**
- Consumes: `loadTopic`, `getKeywordContext` (`studio-keywords.js`), `relevantGsc`, `runners`, `ownTexts`, `resolveDeepSeekApiKey`.
- Produces:
  - `KEYWORDS_PER_TOPIC = 8`, `AI_KEYWORDS_PER_TOPIC = 3`, `TEXT_MODULES = ['entities_extractor','ngrams','nlp']`, `GENERATOR_MODULES = ['entities_generator','grammar','unique_ngrams','skip_gram']`.
  - `keywordHash(keyword: string) → string` (sha256 of lowercased, whitespace-collapsed keyword).
  - `selectTopicKeywords({ topic, gscRows }) → Array<{ keyword, keywordHash, source: 'gsc'|'topic', landingPage: string|null, impressions: number, primary: boolean, generators: boolean }>` (pure; primary first; ≤ `KEYWORDS_PER_TOPIC`; deduped; `generators` true for primary + top (`AI_KEYWORDS_PER_TOPIC`−1) others by impressions).
  - `loadKeywordAnalysis(db, userId, projectId, topicId) → Promise<Array<row>>`.
  - Handler `studio.keyword_analysis` (stage `keyword_analysis`, per topic), time-boxed with `continue` slices like `runSemantic`.

- [ ] **Step 1: Write failing tests:**
  - `selectTopicKeywords`: primary first, dedupe by hash across case/whitespace, empty strings dropped, cap 8, `generators` exactly for primary + the 2 highest-impression others, `source 'gsc'` only for keywords present in `gscRows`, landing page taken from the row's page field when present.
  - Handler: `primary gets all 7 module rows, others get 3 text rows, top-3 get 7` (fake `semanticServices`, own text present).
  - `own text only: the corpus passed to text modules never contains competitor page text` (seed `compPages` with a marker string, assert absent from service input).
  - `keyword without any own-page text → text modules stored failed with "No own page text for this keyword"; generators still run`.
  - `no DeepSeek key → generator rows pending/awaiting, stage outcome awaiting, text rows done`.
  - `re-run is idempotent: second run makes no new rows and does not touch done rows; a failing forced re-run keeps the earlier done row`.
  - `time budget exhausted → outcome continue with idempotency key ...:s<n>`.
- [ ] **Step 2: Run** the new test file — FAIL.
- [ ] **Step 3: Implement** the module. Keyword set comes from the topic (primary, secondary_keywords) enriched with `relevantGsc(kwContext, topic).rows` (impressions, page); own text per keyword via `ownTexts(db, userId, projectId, { name: kw, primary_keyword: kw, secondary_keywords: [] })`; modules via `runners(...)`; upsert each row `INSERT INTO studio_keyword_analysis ... ON DUPLICATE KEY UPDATE`; register `registerHandler('studio.keyword_analysis', ...)`; add the import to `studio-handlers.js`.
- [ ] **Step 4: Run** `node --test tests/studio*.test.js` — PASS.
- [ ] **Step 5: Commit** `feat(studio): per-keyword website analysis dataset`.

### Task 5: Competitor-page analysis stage

**Files:**
- Create: `functions/_lib/studio-competitor-analysis.js`
- Test: `tests/studioCompetitorAnalysis.test.js`

**Interfaces:**
- Consumes: `loadCompetitorPages`, `loadTopic`, `keywordHash`, `TEXT_MODULES`, `runners`, `DEFAULT_SERVICES`.
- Produces: `COMPETITOR_ANALYSIS_MAX = 5`; `loadCompetitorAnalysis(db, userId, projectId, topicId) → Promise<Array<row>>`; handler `studio.competitor_analysis` (stage `competitor_analysis`, per topic).

- [ ] **Step 1: Write failing tests:**
  - `analyses at most 5 fetched pages, 3 text modules each, rows keyed (competitor_page_id, module) with url and keyword_hash of the topic's primary keyword`.
  - `each module's input is that single page's content_text (page A's marker never appears in page B's input; own-site text never appears)`.
  - `unverified/unreachable/off_topic pages are never analysed`.
  - `no verified pages (AI baseline topic) → stage done with message "No verified competitor pages; nothing to analyse", zero rows` (not failed).
  - `idempotent re-run; failed module on one page doesn't block other pages; outcome retry only when failures exist`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**, mirroring Task 4's slice/continue and upsert pattern; register the handler and add the import to `studio-handlers.js`.
- [ ] **Step 4: Run** `node --test tests/studio*.test.js` — PASS.
- [ ] **Step 5: Commit** `feat(studio): per-competitor-page analysis dataset`.

### Task 6: Wire the two stages into the pipeline

**Files:**
- Modify: `functions/_lib/studio-competitors.js` (`runTopicResearch` `next` list), `src/lib/studioOverviewModel.js` (`STAGE_ORDER`, `STAGE_LABELS`)
- Test: `tests/studioCompetitors.test.js`, `src/lib/studioOverviewModel.test.js` (extend)

**Interfaces:**
- Consumes: handlers from Tasks 4–5 (enqueue only when `HANDLERS['studio.keyword_analysis']` / `['studio.competitor_analysis']` are registered, same guard style as `studio.semantic`).
- Produces: after research is `ready`, `next` contains `studio.semantic` (unchanged) plus `studio.keyword_analysis` and `studio.competitor_analysis` jobs for the topic, honouring `settings.stages.intelligence !== false`. Stage order: `... competitors, keyword_analysis, competitor_analysis, semantic, prompts ...` with labels "Website keyword analysis" and "Competitor analysis".

- [ ] **Step 1: Write failing tests:** `after research ready, three jobs are enqueued for the topic (semantic, keyword_analysis, competitor_analysis) exactly once, also on baseline research`; `stages.intelligence=false skips the two new jobs only`; `a failed new stage never blocks studio.prompt` (prompt job still enqueued by semantic); overview model lists the new stages in order with labels.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the `next` additions and model entries.
- [ ] **Step 4: Run** `node --test` (full suite) — only the 3 known unrelated failures remain; `npx vite build` passes.
- [ ] **Step 5: Commit** `feat(studio): run keyword and competitor analysis after research`.

### Task 7: Deploy and verify live (no TDD)

- [ ] **Step 1:** Fast-forward `main` (`git fetch . azeem-dev:main`), then deploy the changed files with the standing procedure: backup, per-file drift check against prod (stop on DRIFT; patch onto prod's copy), upload with CRLF, `npm run build`, restart only when no Studio job is running.
- [ ] **Step 2:** Re-add thetowertech.com (user action). Expected within ~10 minutes with no clicks: topics, then per topic `competitors` showing candidate rows with statuses (`fetched` = verified, others with reasons, `provider = deepseek_suggestion`), `keyword_analysis` and `competitor_analysis` stages `done` (or honest `awaiting`/`failed` with reasons).
- [ ] **Step 3:** Read-only SQL on prod to report: candidates per status, verified rows per topic, `studio_keyword_analysis` rows per status, `studio_competitor_analysis` rows per status, any `failed` reasons; confirm no row mixes the two datasets.
- [ ] **Step 4:** Report the verified-competitor yield honestly (may be low); update memory with findings.
