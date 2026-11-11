# AI Content Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a project is added, an autonomous, resumable, per-project workflow crawls the site, builds a business profile, derives topics, researches competitors via a real SERP provider, runs the 7 semantic tools per topic, has DeepSeek write one prompt per topic, generates/scores/optimizes one article per topic, and surfaces everything in a new **AI Content Studio** section (Overview, Topic Strategy, All Articles, Article Prompts, Content Calendar, Published Articles) with Semantic-Writer-Editor editing and WordPress draft/publish and GSC feedback.

**Architecture:** New `studio_*` tables (DDL ensured lazily like `kw-schema.js`, mirrored in `mysql_tables.sql`). A durable job queue `studio_jobs` (cloned from the `gbp_jobs` pattern: claim with lock token, retry/backoff, dead-letter, stale release, idempotency keys) is ticked by cron via `POST /api/studio/jobs` (`X-Studio-Scheduler-Token`). Each job handler is idempotent, persists its result, then enqueues the next stage; a `studio_runs`/`studio_run_stages` pair drives progress UI, pause/resume/cancel. All server logic is plain Node in `functions/_lib/studio-*.js` with injected `db`/`deps` for fake-db tests; HTTP in `functions/api/studio/*.js` (pattern of `functions/api/keywords/intel.js`), registered in `vite.config.js` (prod is `vite preview`). UI under `src/pages/studio/*` with a `StudioLayout` + secondary nav.

**Tech Stack:** React 18/Vite/Tailwind (dark), Node ESM, MySQL via `functions/_lib/mysql.js`, `node --test`, DeepSeek (`functions/_lib/keyword-ai/deepseek.js` pattern, key via `resolveDeepSeekApiKey`), DataForSEO SERP (admin_settings creds), `sync-crawl-fetch.js fetchPage`, `secret-crypto.js`.

**Spec:** `docs/superpowers/prompts/AI contant generating.md` (the master prompt; section numbers cited as §N). Recon facts: semantic tool logic = `src/lib/*Service.js` (isomorphic, take `{apiKey, fetchHtml}`); server Semantic Writer = `functions/api/content/semantic-writer/editor.js` (exports `buildMegaPrompt`, `analyzeArticleContent`, `markdownToHtml`, …; articles live in `content_writer_profiles.profile_data` keys `contentWriterArticles` / `contentWriterStates_<id>`, per user); WordPress publishing and SERP-organic do **not** exist; DeepSeek has no browsing/retries/usage tracking.

## Global Constraints

- Preserve every existing route/API/module; no second editor, no duplicate tools; reuse the 7 `src/lib` services, Semantic Writer Editor, keyword intelligence (`keyword-intelligence.js`, `kw-context.js`), sync crawler (`sync-crawl.js`, `sync-crawl-store.js`), `gsc_history`.
- Every Studio API: session auth (`requireUser`), project ownership via `user_projects (user_id, project_id)`, every query scoped by `user_id` + `project_id`. Cross-project/foreign access → 404.
- `user_id` columns are `BIGINT UNSIGNED` (same as kw tables); no cross-table string joins without `COLLATE utf8mb4_general_ci`; no `ORDER BY` over JSON/TEXT columns (256 KB sort buffer in prod); ONLY_FULL_GROUP_BY safe SQL; `CREATE INDEX … ALGORITHM=INPLACE LOCK=NONE` has no comma.
- All AI output is JSON-mode, schema-validated before storing; invalid → bounded retry then stage `failed` with error. AI prompts treat user/crawled text as data (JSON `DATA:` block after static instructions). Never log/return API keys.
- Never fabricate: a tool/SERP/CMS failure is recorded as failed with error; downstream stages that need it stay blocked, other topics continue. Missing integrations (GSC, SERP, CMS, DeepSeek key) surface a real `configuration status` and the stage is `awaiting_*`, not faked.
- Default publishing = Save as Draft; auto-publish only when the project owner enables it. "Published" only after CMS confirms (HTTP 2xx + returned id + link).
- Quality score is internal, labelled "internal score — not a Google ranking score".
- Time budgets: one tick ≤ 100 s (`TICK_DEADLINE_MS`); a DeepSeek call timeout 90 s; article generation is one job per call.
- Tests: `node --test` files in `tests/studio*.test.js` + `src/lib/studio*.test.js`; fake-db; no network.
- Uncommitted user edits exist in `functions/api/projects.js` (and others): never `git add -A`; stage own files by path; for `projects.js` commit only your own hunk (`git add -p` style via a patch) and leave the user's changes in the working tree.

## Review Focus

- Duplicate kickoff (two project saves / double tick) must yield exactly one run and one job per stage+topic (idempotency keys).
- Interrupted job (process killed mid-stage) is reclaimed after lease expiry and never double-writes (unique keys + upserts).
- Missing SERP provider / GSC / WP connection: workflow completes the independent stages and shows an honest status; nothing marked successful.
- AI returns invalid/partial JSON or hallucinated URLs: rejected by validators (competitor URLs must come from SERP, not DeepSeek).
- A foreign user/project id on every endpoint returns 404 and never leaks data.

## File structure (new unless noted)

- `functions/_lib/studio-schema.js` — `ensureStudioTables(pool)`; `studio-store.js` — db helpers (`ready(db)` memoised); `studio-ai.js` — DeepSeek JSON client (retry, usage ledger, validators); `studio-jobs.js` + `studio-job-store.js` — queue + stage registry + `runDueJobs`; `studio-workflow.js` — runs, stage transitions, pause/resume/cancel; `studio-settings.js`; `studio-profile.js`; `studio-topics.js`; `studio-serp.js`; `studio-competitors.js`; `studio-semantic.js`; `studio-prompts.js`; `studio-articles.js`; `studio-scoring.js`; `studio-validate.js`; `studio-links.js`; `studio-publish.js` (+ `studio-wp.js`); `studio-performance.js`.
- `functions/api/studio/{jobs,overview,runs,settings,topics,competitors,semantic,prompts,articles,calendar,publish,performance,cms}.js`; `vite.config.js` (modify: imports, `STUDIO_ROUTES`, both server hooks).
- `src/lib/studioApi.js` (+ per-page models `studio*Model.js` with tests); `src/layouts/StudioLayout.jsx`; `src/components/studio/StudioSecondaryNav.jsx`; `src/pages/studio/*`; `src/App.jsx`, `src/components/auditor/IconRail.jsx` (modify).

---

# Phase 0 — Foundation (schema, AI client, job engine, shell, Overview)

### Task 0.1: Schema + store + settings
**Files:** Create `functions/_lib/studio-schema.js`, `studio-store.js`, `studio-settings.js`; modify `mysql_tables.sql`; Test `tests/studioSchema.test.js`, `tests/studioSettings.test.js`.
**Produces:** `ensureStudioTables(pool)` creating (all `CREATE TABLE IF NOT EXISTS`, utf8mb4, InnoDB): `studio_settings(user_id,project_id PK-ish unique, settings JSON, updated_at)`; `studio_runs(id, user_id, project_id, status ENUM(queued,running,paused,awaiting,completed,failed,cancelled), trigger_source, started_at, finished_at, last_error, created_at)` with unique active-run guard column `active_key` (= project_id while active, NULL otherwise, UNIQUE); `studio_run_stages(id, run_id, stage, topic_id NULL, status, attempts, result_ref, error, started_at, finished_at, UNIQUE(run_id,stage,topic_key))`; `studio_run_logs(id, run_id, level, stage, message, created_at)`; `studio_jobs(id, user_id, project_id, run_id, topic_id, article_id, job_type, payload JSON, status ENUM(pending,running,done,failed,dead,cancelled), attempts, max_attempts, run_after, lock_token, locked_at, last_error, idempotency_key UNIQUE, created_at, updated_at)`; `studio_business_profiles(user_id,project_id UNIQUE, profile JSON, source_hash, version, status, built_at)`; `studio_topics(id, user_id, project_id, parent_id NULL, kind ENUM(main,supporting), name, slug, description, primary_keyword, secondary_keywords JSON, related_queries JSON, intent, audience, business_relevance, opportunity JSON, coverage JSON, content_type, priority INT, recommended_action ENUM(create,optimize,refresh,consolidate,review_cannibalization), approval ENUM(proposed,approved,rejected), dedupe_key, planned_date DATE NULL, created_at, updated_at, UNIQUE(project_id,dedupe_key))`; `studio_competitor_pages(id, user_id, project_id, topic_id, domain, url, url_hash, title, meta_description, headings JSON, content_text MEDIUMTEXT, word_count, entities JSON, nlp_terms JSON, ngrams JSON, faqs JSON, serp_rank, source JSON, researched_at, status, error, UNIQUE(topic_id,url_hash))`; `studio_topic_research(topic_id PK, serp JSON, summary JSON, gaps JSON, status, error, researched_at)`; `studio_semantic_results(id, topic_id, tool ENUM(entities_extractor,entities_generator,ngrams,nlp,grammar,unique_ngrams,skip_gram), status ENUM(pending,done,failed), result JSON, error, tool_version, analyzed_at, UNIQUE(topic_id,tool))`; `studio_prompts(id, user_id, project_id, topic_id, version INT, prompt_text MEDIUMTEXT, structured JSON, research_hash, status ENUM(generated,approved,superseded), approval_by, approved_at, created_at, UNIQUE(topic_id,version))`; `studio_articles(id CHAR(36) PK, user_id, project_id, topic_id, prompt_id, status ENUM(pending,researching,analyzing,prompt_generated,generating,optimizing,needs_review,draft,ready_to_publish,publishing,published,failed), current_version_id, title, seo_title, meta_description, slug, h1, primary_keyword, article_type, score, score_json JSON, validation JSON, internal_links JSON, editor_article_id VARCHAR(80) NULL, last_error, created_at, updated_at, UNIQUE(topic_id))`; `studio_article_versions(id, article_id, version INT, source ENUM(generated,optimized,manual,editor), content_html MEDIUMTEXT, meta JSON, score, score_json JSON, change_summary, prompt_id, tokens_in, tokens_out, created_at, UNIQUE(article_id,version))`; `studio_publications(id, article_id, user_id, project_id, connection_id, cms ENUM(wordpress), action, status ENUM(pending,draft_saved,published,error), cms_post_id, remote_url, cms_response JSON, error_json, attempt, created_at)`; `studio_article_performance(id, article_id, period_start, period_end, clicks, impressions, ctr, position, queries JSON, synced_at, UNIQUE(article_id,period_start,period_end))`. Plus `studio_cms_connections(id, user_id, project_id UNIQUE, cms, site_url, credentials TEXT (encrypted), status, last_error, updated_at)` (do not reuse empty `wordpress_connections`: Ruling — id/BLOB shape unsuitable). All FKs by index only (no FK constraints), indexes on `(project_id,status)` etc. Indexed lookup columns avoid collation traps (use `utf8mb4_general_ci` explicitly on string columns).
`getStudioSettings(userId,projectId,{db})` → defaults (all stages enabled; `requirePromptApproval:false`; `requireArticleApproval:true`; `autoPublish:false`; `targetScore:95`; `maxIterations:3`; `minImprovement:1`; `maxArticlesPerRun:20`; `maxMainTopics:8`; `maxSupportingPerMain:6`; `geo:''`; `syncFrequencyDays:7`; `scoreWeights` = §10 table; `model:'deepseek-chat'`) merged with stored, validated/clamped; `saveStudioSettings`.
- [ ] Tests: schema creates all tables idempotently (fake pool records statements; DDL contains each table; no `ENGINE` typos); settings defaults, clamping (targetScore 50–100, maxIterations 0–10), weights must sum 100 else rejected, unknown keys dropped.
- [ ] Implement, run `node --test tests/studio*.test.js`, commit.

### Task 0.2: DeepSeek client for Studio
**Files:** Create `functions/_lib/studio-ai.js`; Test `tests/studioAi.test.js`.
**Produces:** `callStudioAi({db, env, user, projectId, feature, system, data, schema, model, maxTokens, timeoutMs=90000, retries=2, deps})` → `{json, usage, model}`; builds messages with static `system` first then `DATA:` + JSON; `response_format json_object`; retries on network/5xx/429 (backoff 2s,6s) and on invalid JSON/schema (≤1 repair retry that appends validation errors); writes `usage_ledger` row (`feature`, tokens as `units`, provider `deepseek`, `metadata` {in,out,model,cost estimate}); throws `StudioAiError{code:'no_key'|'invalid_output'|'upstream'|'timeout', retryable}`; `validate(schema, json)` tiny validator (types/required/enum/array limits) exported. Key from `resolveDeepSeekApiKey`. Never includes key in errors.
- [ ] Tests: fake `fetch` — success, 429 retry then success, invalid JSON then repaired, schema failure → `invalid_output`, no key → `no_key`, ledger written, key never in error text.

### Task 0.3: Job engine + tick endpoint + routes
**Files:** Create `functions/_lib/studio-job-store.js`, `studio-jobs.js`, `studio-workflow.js`, `functions/api/studio/jobs.js`, `functions/api/studio/runs.js`; modify `vite.config.js`; Test `tests/studioJobs.test.js`, `tests/studioWorkflow.test.js`, `tests/studioApi.test.js`.
**Interfaces (Produces):**
- `enqueueJob({db}, {userId,projectId,runId,topicId,articleId,jobType,payload,idempotencyKey,runAfter,maxAttempts=3})` → `{id,created}` (INSERT … ON DUPLICATE KEY on idempotency key; never duplicates).
- `claimJobs({db}, lockToken, limit)` (write token then read; skips jobs whose run is paused/cancelled; `run_after<=NOW`); `completeJob`, `retryJob(id,delaySec,msg)`, `deadLetterJob`, `releaseStaleJobs(minutes=15)`.
- `HANDLERS` registry `{[jobType]: async (job, ctx) => {outcome:'done'|'retry'|'blocked'|'awaiting', next?:[jobSpec], message}}`; `registerHandler(type, fn)`; backoff `[60,300,1800]`; permanent errors (`retryable:false`) dead-letter and mark the stage `failed` without blocking other topics.
- `runDueJobs({env,db,lockToken,limit=3,deadlineMs=100000,deps})`.
- `startRun({db},{userId,projectId,trigger})` → creates run (unique active guard, returns existing active run instead of duplicating) + enqueues `studio.init`; `pauseRun`, `resumeRun` (re-enqueues pending stages), `cancelRun` (cancels pending jobs; running job finishes current call then sees cancelled and stops), `retryStage(runId,stage,topicId)`, `getRun(runId)` with stages/logs.
- `POST /api/studio/jobs` token auth (`STUDIO_SCHEDULER_TOKEN`, timing-safe, 503 if unset) → `runDueJobs`. `GET/POST /api/studio/runs?projectId=` (session auth + ownership): GET latest run+stages+logs; POST `{action:'start'|'pause'|'resume'|'cancel'|'retry', stage?, topicId?}`.
- [ ] Tests (fake db): enqueue idempotent; two concurrent claims never return the same job; stale lease released; retry/backoff/dead-letter; paused run's jobs are not claimed; cancel stops; starting a run twice returns the same run; API auth/ownership 401/404; `jobs` endpoint 401 bad token / 503 unset.
- [ ] Register `/api/studio/jobs` and `/api/studio/runs` (and a `STUDIO_ROUTES` map for all later endpoints) in `vite.config.js` for dev + preview servers.

### Task 0.4: Project ownership service + Overview API
**Files:** Create `functions/_lib/studio-access.js`, `functions/api/studio/overview.js`; Test `tests/studioOverview.test.js`.
**Produces:** `assertProjectAccess(db,userId,projectId)` (throws 404 `StudioError`); `getOverview(userId,projectId,{db})` → counts computed by SQL: main topics, supporting topics, opportunities (= proposed+approved topics), prompts, articles by status bucket (generating, optimizing, needs_review, ready_to_publish, published, failed), run + stages (done/pending/failed), recent activity (last 15 `studio_run_logs`), last processing date, `status` of integrations: `gsc` (connected? last sync from `project_sync_*`), `serp` (configured?), `deepseek` (key present?), `cms` (connection?), competitor/semantic research status counts.
- [ ] Tests: counts equal seeded rows; foreign project 404; integrations report `not_configured` honestly.

### Task 0.5: Studio shell UI + Overview page + Settings page
**Files:** Create `src/lib/studioApi.js`, `src/layouts/StudioLayout.jsx`, `src/components/studio/StudioSecondaryNav.jsx`, `src/pages/studio/StudioOverview.jsx`, `StudioSettings.jsx`, `src/lib/studioOverviewModel.js(+test)`; modify `src/App.jsx` (lazy routes `/studio`, `/studio/overview|topics|articles|articles/:id|prompts|calendar|published|settings`, redirect `/studio`→overview; unbuilt pages render a `Coming in a later phase` stub only until their phase), `src/components/auditor/IconRail.jsx` (add "AI Content Studio" icon + prefix `/studio` in active allow-list), `DashboardSidebar` (add "AI Content Studio" link in a section). `api/studio/settings.js` GET/PUT (owner or admin; zod-style validation from 0.1).
**Notes:** pages use the global selected project (`useProjects()` current project) — no local copy; project switch refetches. Overview shows: counts, workflow progress with stage list, Start / Pause / Resume / Cancel / Retry buttons wired to `/api/studio/runs`, integration status chips, recent activity. Settings page edits §23 settings.
- [ ] Model tests (pure): stage grouping, status chip tones, empty states. `npm run build` passes. Commit.

# Phase 1 — Website intelligence (§3, Phase 1 of §26)

### Task 1.1: Kickoff hook + `studio.init` + crawl stage
**Files:** Create `functions/_lib/studio-stages-init.js`; modify `functions/api/projects.js` (new-project hook only; commit just this hunk), `functions/_lib/studio-workflow.js`; Test `tests/studioInit.test.js`.
`startRun` is called (fire-and-forget, non-throwing) next to the existing `isNewProject` processing hook when `settings.workflowEnabled`; also exposed by the Start button for existing projects. `studio.init` validates/normalizes the URL, ensures `project_sync_settings` crawl enabled, enqueues `studio.crawl`. `studio.crawl` reuses `crawlProject`/`crawlSource` (time-boxed, resumable): re-enqueues itself with `run_after=now` until the crawl state reports complete; stage result = page counts; failure → retry/backoff then failed. Sitemap/robots discovery is done by the crawler (verify; otherwise log the limitation).
- [ ] Tests: project save enqueues exactly one run; double save no duplicate; crawl stage resumes until done; crawl failure recorded, run continues to independent stages.

### Task 1.2: Page content snapshots + `studio.profile`
**Files:** Create `functions/_lib/studio-profile.js`; Test `tests/studioProfile.test.js`.
`snapshotKeyPages(project, {limit:25})` picks homepage + nav/important pages (depth ≤1, by internal-link frequency, existing blog urls), fetches with `fetchPage` (SSRF-safe, robots-aware), stores `content_text` (trimmed 12k chars) in a new table `studio_page_snapshots(project_id,url_hash,url,title,h1,headings JSON,text,fetched_at)`. `buildBusinessProfile` calls `callStudioAi` with schema: name, domain, description, industry/niche, products_services[], audience[], geo_targeting, categories[], brand_variations[], important_pages[{url,why}], existing_topics[], commercial_objectives[], search_intents[], known_competitors[]. Merges with `kw-context.js` brand terms; hash of inputs (skip rebuild if unchanged); stored in `studio_business_profiles`; `getProfile`. API `GET /api/studio/profile` + manual edit `PUT` (user can correct profile; edits flagged `user_edited` and preserved).
- [ ] Tests: no DeepSeek key → stage `awaiting` (config status), crawl only; invalid AI JSON rejected; unchanged hash skips AI; prompt puts crawled text in the DATA block.

# Phase 2 — Search intelligence and Topic Strategy (§4, §5, §20)

### Task 2.1: GSC + keyword stages
`studio.gsc`: if the project has GSC connected (`gsc_connections`) ensure the existing `gsc`/`keywords` sync sources are enabled and wait (`awaiting` with a re-check `run_after` 15 min, max 48 h) for the first completed run; not connected → stage `awaiting_gsc`, independent stages continue, auto-resumes on a later tick when connected. `studio.keywords`: pulls `listKeywords(… 'all', {relevance default})`, `new`, `low-hanging`, `lost`, branded flags and cannibalization via the existing service (reuse only; no new keyword module) into a `keywordContext` object for topic stages; plus DataForSEO volume if configured (never required). Keyword relevance is the existing server classification (rules + DeepSeek, already built); Studio adds no second classifier. Output stored in `studio_run_stages.result_ref` JSON summary.
- [ ] Tests with fake keyword service: awaiting-GSC path; resumes when connected; irrelevant keywords excluded from `keywordContext`.

### Task 2.2: Topic identification
**Files:** `functions/_lib/studio-topics.js`, `functions/api/studio/topics.js`; Test `tests/studioTopics.test.js`.
`identifyMainTopics` (DeepSeek JSON, inputs: profile, relevant keywords with metrics, existing page titles; limit `maxMainTopics`) then per main topic `identifySupportingTopics` (limit `maxSupportingPerMain`); schemas carry every §5 field. Post-processing: normalised `dedupe_key` (lowercased stemmed primary keyword), rejects duplicates / near-duplicate intent (token Jaccard ≥0.8 against existing topics+drafts+pages), drops topics whose primary keyword is classified irrelevant, validates parent links, computes `priority` from relevance×opportunity×gap (deterministic formula, stored with its inputs), sets `recommended_action` by comparing against existing site pages/keyword→page map (optimize/refresh/consolidate/review_cannibalization instead of create). Upsert preserves user approval/priority edits on re-run. `GET /api/studio/topics?projectId&tree=1`, `PUT {id, approval, priority, plannedDate, name…}`, `POST {action:'bulk'}`, project-scoped. Approved topics trigger `studio.competitors` per topic (auto approval when `autoApproveTopics` default true; otherwise wait).
- [ ] Tests: hierarchy parents; duplicate detection; irrelevant filtered; user approval survives re-run; limits enforced; foreign access 404.

### Task 2.3: Topic Strategy page
`src/pages/studio/TopicStrategy.jsx` + `studioTopicsModel.js(+test)`: expandable tree, columns per §14.3 (keyword, intent, priority, statuses for competitor/semantic/prompt/article, score, publishing), approve/reject/priority, topic detail drawer (keywords, research, semantic, prompt link, article link). Statuses derived from real rows.

# Phase 3 — Competitor intelligence (§6)

### Task 3.1: SERP provider
`functions/_lib/studio-serp.js`: `serpOrganic({keyword, location, language, depth=10}, {env, deps})` using DataForSEO `v3/serp/google/organic/live/advanced` with admin_settings creds (reuse `callDataForSEO` extracted/exported from `_handlers/proxy.js` or a small shared copy — prefer exporting), returns normalised `[{rank,url,domain,title,description}]`, filters aggregator/social/own-domain/non-article hosts via configurable blocklist; `getSerpStatus(env)` → configured/not. Not configured → typed `NotConfigured` error → stage `awaiting_config`. Add a `serp_organic` action to proxy for completeness.
- [ ] Tests: normalisation, own-domain exclusion, not-configured error, error codes 40501 no-results handled.

### Task 3.2: Competitor discovery + article research
**Files:** `functions/_lib/studio-competitors.js`; jobs `studio.competitors` (per topic). Test `tests/studioCompetitors.test.js`.
For each topic: SERP for primary keyword (+1–2 secondary) → pick up to N (default 5) distinct domains → fetch each via `fetchPage` (robots respected; failures recorded per page) → extract title, meta, headings, text, word count, FAQs (headings ending in `?`) → store in `studio_competitor_pages` (text capped; research record only, never reproduced). Then `studio.topic_research` (DeepSeek JSON over headings/summaries, **never** raw URLs invented: URLs only from SERP rows) → covered subtopics, common structure, FAQs, depth benchmark, content gaps vs the project's existing pages → `studio_topic_research`. Competitor info also updates profile `known_competitors`. Partial results allowed (≥2 pages fetched) else stage failed/awaiting with reason.
- [ ] Tests: hallucinated URL in AI output ignored; robots-blocked page recorded `skipped`; zero SERP → failed, topic blocked, others continue; idempotent re-run upserts.

### Task 3.3: Competitor research UI
Topic detail → "Competitor research" tab; `GET /api/studio/competitors?topicId` ; shows domain/url/rank/title/headings/word count/status/error and the summary+gaps.

# Phase 4 — Semantic SEO analysis (§7)

### Task 4.1: Seven tools per topic
**Files:** `functions/_lib/studio-semantic.js`, job `studio.semantic` (one job, sub-steps persisted per tool); Test `tests/studioSemantic.test.js`.
Runs in order using the existing services with injected `apiKey` and pre-fetched competitor texts (no HTTP self-calls): `extractContentEntities` (mode text, on concatenated competitor + own page text), `generateEntityGroups`, `extractContentNgrams` (sizes 1–3 incl. unique), `extractContentNlpKeywords`, `generateGrammarRelationships`/writing requirements (Grammar), `generateUniqueNgramPhrases`, `generateSkipGramDominantWords`. Each result stored per `(topic_id, tool)` with status/error/`tool_version` (service version constant) /timestamp; a failed tool does not erase siblings and `retryStage` re-runs only failed tools; results validated non-empty (empty result from a tool that requires input = failed, not "done"). Requires `studio_topic_research` done; otherwise blocked.
- [ ] Tests: all seven stored individually; one tool failing leaves others; retry only failed; empty extraction not accepted as success; no network (fake services).

### Task 4.2: Semantic UI
Topic detail → "Semantic analysis" tab, `GET /api/studio/semantic?topicId`.

# Phase 5 — Prompts (§8)

### Task 5.1: Prompt generation
**Files:** `functions/_lib/studio-prompts.js`, job `studio.prompt`; Test `tests/studioPrompts.test.js`.
Preconditions enforced in code: topic approved + `studio_topic_research` done + all 7 semantic tools done (else `blocked`). Assembles the §8.1 inputs (profile, topic, parent, keywords, relevant GSC rows for the topic's keywords, research, structures, gaps, all semantic results, existing pages and internal-link candidates from crawl data, depth recommendation, quality requirements). DeepSeek structured output → schema with sections A–G of §8.2 (topic info, SEO block incl. seo_title ≤60/meta ≤160/slug, competitor intelligence, semantic requirements, outline H1/H2/H3 + FAQ/CTA/links, quality rules, writing instructions) **plus** `prompt_text` (the full final prompt to feed article generation). Validator rejects missing sections, prompt_text < min length, and missing mandatory quality rules; versioned (`version`+1, previous `superseded`, `research_hash`). Auto-approval unless `requirePromptApproval`.
`api/studio/prompts.js`: GET list/detail, PUT edit (creates new version `source=user`), POST approve/regenerate/compare (word diff between versions), `generate-article`.
- [ ] Tests: cannot run without research/semantic (blocked); validator; versioning/supersede; edit creates version; approve gate flag; foreign 404.

### Task 5.2: Article Prompts page
`src/pages/studio/ArticlePrompts.jsx` + model: table per §14.7, full prompt viewer, edit, approve, regenerate, compare versions (diff view), Generate Article, open article.

# Phase 6 — Articles, scoring, optimization (§9–§13)

### Task 6.1: Scoring engine
`functions/_lib/studio-scoring.js`: `scoreArticle({html, meta, topic, semantic, research, settings, ai})` → `{overall, breakdown{searchIntent, topicRelevance, entityCoverage, nlpCoverage, ngramCoverage, uniqueNgramCoverage, skipGramContextual, supportingCoverage, completeness, structure, grammar, keywordOptimization, onPageSeo}, missingEntities, missingConcepts, recommendations, methodVersion}`. Deterministic parts: coverage measured by natural-usage checks (entity present in a sentence not in a keyword-stuffed list; density caps penalise stuffing; irrelevant-entity absence not penalised), structure (heading hierarchy, section counts), on-page (title/meta lengths, slug, H1), readability (Flesch-like via existing `grammarService`/`word-counter` logic or own), keyword optimization (density band). AI judgement parts (intent, completeness, factual risk flags) via `callStudioAi` with strict schema, clamped 0–100; if AI unavailable these dimensions are `null` and weights renormalise (flagged `partial:true`) — never defaulted to high. Weights from settings (§10 table default). Reuse `analyzeArticleContent` signals from `editor.js` where applicable.
- [ ] Tests: stuffing scores lower than natural usage; irrelevant entity absence not penalised; weights configurable and renormalised; AI-missing → partial; breakdown keys complete; deterministic.

### Task 6.2: Article generation job
`studio.article`: precondition approved prompt (+ `requirePromptApproval` honoured) and duplicate check (§20: same-intent existing article/page → mark topic action instead). DeepSeek call with prompt_text; output JSON `{seo_title, meta_description, slug, h1, html, faqs, internal_link_suggestions, external_references}`; html sanitised (allow-list tags), `markdownToHtml` if markdown returned; saves `studio_articles` (status `generating`→`optimizing`), version 1 `source=generated`; relationship rules: supporting links to parent, parent links to supporting where those articles exist (post-step `studio-links.js` using crawl pages + sibling articles, anchor text contextual, max N per article, broken target URL detection via HEAD/GET with `fetchPage`). Unique per topic (idempotent upsert; regenerate creates a new version).
- [ ] Tests: no approved prompt → blocked; idempotent; sanitisation; duplicate-intent guard; links max count + parent link.

### Task 6.3: Optimization loop + validation
`studio.score`, `studio.optimize`, `studio.validate`: score → if `< targetScore` and iterations `< maxIterations`: DeepSeek gets article + prompt + semantic summary + breakdown → returns revised html + change summary (schema) → new version, re-score; stop at target, max iterations, or improvement `< minImprovement`; keep best version as current (never a lower-scoring revision as current unless user chooses); record token usage per version. `validate` checks §12 list (relevance, intent, completeness, semantic coverage, grammar, readability, metadata, heading hierarchy, internal links, external refs, duplicate-content risk via shingle similarity vs competitor texts and own pages, factual-claim flags, broken links); originality statement only `"not independently checked"` unless a real checker is configured. Result → `ready_to_publish` or `needs_review`, then `draft`. Manual endpoints: improve, regenerate, recalc score.
- [ ] Tests: stops at target / max iterations / no improvement; versions preserved; best version current; never inflates (score comes from engine only); validation flags duplicates and broken links.

### Task 6.4: Articles API + All Articles page + Article Detail
`api/studio/articles.js`: GET list (search title/keyword/topic, filters topic/type/status, pagination ≤100), GET detail (everything in §14.5: content, research, semantic, prompt, score history, versions with diff, internal links, publishing), POST actions (improve, regenerate, rescore, approve, draft). UI `AllArticles.jsx`, `ArticleDetail.jsx` + models/tests: formatted article render (sanitised), tabs for each §14.5 block, version compare, actions wired. Statuses never contradictory (single source `studio_articles.status`, derived chips test).

# Phase 7 — Editor integration, approval, calendar (§14.6, §14.8, §15)

### Task 7.1: Semantic Writer Editor bridge
`functions/_lib/studio-editor-bridge.js`: `openInEditor(articleId)` writes `contentWriterStates_<editorId>` (shape per recon: `mainKeyword`, `competitors` from research, `keywordData` from semantic results mapped to the editor shape, `selectedRules`, `masterPrompt`=approved prompt, `articleTitle`, `content`, `contentScore`, `writerMode:'express'`, `currentStep:13`) and `contentWriterArticles` entry via `patchMySqlDocument` for the owning user; stores `editor_article_id`; returns `/content/semantic-writer/editor?article=<id>&studioArticle=<studioId>&project=<projectId>`. `pullFromEditor(articleId)` (called on article detail open and on a "Sync from editor" button): if editor state content hash ≠ current version hash → new version `source=editor`, rescore job enqueued. Minimal edit to `SemanticContentWriter.jsx`: when `studioArticle` query param exists show a "Back to AI Content Studio" link and call `POST /api/studio/articles` sync on save success (pull model already covers correctness). Do not otherwise change the 5.9k-line file.
- [ ] Tests: state written with correct shape; hash-based pull creates one version only; idempotent.

### Task 7.2: Content calendar
`api/studio/calendar.js` (`GET ?from&to`, `PUT {topicId|articleId, plannedDate}`); `ContentCalendar.jsx` month view from real topic/article rows, reschedule, priority, status colours, duplicate-task guard (one task per topic). Tests for model.

# Phase 8 — Publishing and performance (§16, §21)

### Task 8.1: WordPress connector
`functions/_lib/studio-wp.js`, `studio-publish.js`, `api/studio/cms.js`, `api/studio/publish.js`: connection = site URL + username + application password, encrypted via `encryptWithKey(env,'GBP_TOKEN_ENCRYPTION_KEY'|dedicated,…)` into `studio_cms_connections`; `testConnection` (GET `/wp-json/wp/v2/users/me`) via `fetchPublicHttpUrl`; `publishArticle(articleId, {mode:'draft'|'publish'})` → `POST /wp-json/wp/v2/posts` (status draft default, title, content, slug, excerpt/meta, categories optional); success only if 2xx **and** response has `id` and `link`; stores `cms_post_id`, `remote_url`, sanitized `cms_response`, retry history; pre-publish validation (§16 list, duplicate publication check by `studio_publications`); approval gate (`requireArticleApproval`), auto-publish only when enabled by owner; credentials never returned or logged.
- [ ] Tests with fake fetch: draft success, 401 error recorded not success, missing `link` not success, double publish prevented, approval gate, creds redaction.

### Task 8.2: Published page + connection UI
`PublishedArticles.jsx` (§14.9) and Settings → CMS connect form (status, test button). Publish / Save-as-draft buttons on Article Detail.

### Task 8.3: GSC performance feedback
`studio-performance.js`, job `studio.performance` (recurring per project via the sync cadence setting): for published articles aggregate `gsc_history` rows by `page_url` (normalised URL match) for current vs equivalent previous period, store `studio_article_performance`, mark insufficient data (`<14 days live`) as "not enough data", detect declining visibility / new queries, produce refresh recommendations stored on the article and fed into the next prompt/optimization (`performanceContext`). Request Content Refresh action → regenerates prompt version with performance context.
- [ ] Tests: URL matching, equivalent periods, insufficient-data guard, declining detection.

# Phase 9 — Hardening, end-to-end, deploy

### Task 9.1: End-to-end workflow test + resume/isolation tests
`tests/studioE2E.test.js` with fakes for AI/SERP/fetch/WP: project add → run → profile → topics → competitors → semantic → prompts → articles → score/optimize → draft; assert tables, idempotent second tick, interrupted job resumed, one failing topic doesn't block others, two projects isolated, SERP missing → completes independent stages honestly.

### Task 9.2: Deploy
Merge to local `main`; backup; deploy functions + src + `vite.config.js` patch (`patch --binary`, server file differs); add `STUDIO_SCHEDULER_TOKEN` to server env and cron `* * * * * curl -s -m 110 -X POST -H "X-Studio-Scheduler-Token: …" http://127.0.0.1:4173/api/studio/jobs`; build; restart; live verification: schema ensured, overview API, start a run on a test project, observe stages progress, no ER_* errors. Final report per §28 (honest limitations: needs DataForSEO creds for competitor research; WordPress only CMS; originality check not integrated).

## Self-review notes
- Spec coverage: §3→P1, §4–5,§20→P2, §6→P3, §7→P4, §8→P5, §9–13→P6, §14→P0/2/5/6/7/8 pages, §15→7.1, §16→8, §17→0.3 (26 logical jobs collapse into ~14 job types: init, crawl, profile, gsc, keywords, topics, competitors, topic_research, semantic, prompt, article, score, optimize, validate, publish, performance), §18→0.2, §19→0.1, §21→8.3, §23→0.1/0.5, §24/25→tests per task + 9.1.
- Rulings: new `studio_*` tables rather than the unused `articles`/`wordpress_*` tables (their shapes lack topic/prompt/version links and have no code); competitor URLs come only from SERP; pull-model editor sync to avoid editing the 5.9k-line editor; relevance classification reuses the keyword-intelligence server pipeline; country/device dimensions not added (decided earlier for keyword work).
