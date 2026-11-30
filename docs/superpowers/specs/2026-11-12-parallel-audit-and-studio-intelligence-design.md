# Parallel Website Audit + AI Content Studio Keyword/Competitor Intelligence — Design

Date: 2026-11-12 · Status: design approved in chat (written spec awaiting review) · Path: architectural

## 1. Goal and non-goals

After Step 1 (project creation → website understanding → GSC keywords categorized and shown on the dashboard; **unchanged**),
two independent background processes run in parallel with no user action:

- **Process A — website SEO audit** (existing Auditor/crawl/PageSpeed functionality, started independently of Studio).
- **Process B — AI Content Studio intelligence**: keyword suggestions → per-keyword website analysis (8 modules) →
  competitor discovery **without a Google SERP API** → per-competitor-page analysis (8 modules) → two separate datasets →
  DeepSeek comparison and gaps → automatic **draft** articles.

Non-goals / hard rules: no Google SERP API dependency; no fabricated competitors, URLs, headings, positions, volume, difficulty
or CPC; no automatic publishing or overwriting of existing content; existing Step 1, GSC, Ubersuggest, the eight modules, the
Auditor, the Studio editor and all existing APIs/tables keep working (additive changes only).

## 2. Verified facts about the current system (drive the design)

1. DeepSeek is used through the plain chat API (`https://api.deepseek.com/chat/completions`, `functions/_lib/studio-ai.js`). It has
   **no web search/browsing**. It can suggest candidate competitors from training knowledge only; those are unverified until fetched.
2. "Ubersuggest" in this app = Google Autocomplete expansion (`functions/api/keywords/ubersuggest*.js`,
   `keyword-ubersuggest-store.js`): suggestions/questions only, **no volume/difficulty/CPC**. DataForSEO (the only metrics provider
   wired in) is paused. Those fields stay NULL until a provider is configured.
3. The Studio pipeline already exists: `init → crawl → profile → gsc → keywords → topics → competitors(+topic_research) → semantic →
   prompt → article/score/optimize/validate → publish`, on `studio_jobs` (idempotent, retried, chained per tick). It already has the
   AI baseline fallback (`sources.basis = 'ai_baseline'`).
4. `studio.semantic` (`studio-semantic.js`) analyses **one pooled corpus** (own pages + competitor texts) per topic into
   `studio_semantic_results (topic_id, tool)`. This violates the required dataset separation and stays only for backward compatibility.
5. Process A currently runs only because Studio's `crawl` stage starts the crawl; PageSpeed starts from a hook on that stage.
6. The brief's "eight modules" are **seven services** in code (`studio-semantic.js` `TOOLS`): "N-Grams" and "N-Grams Extractor" are the
   same `ngramsService`. Three **analyse text they are given**: `entities_extractor`, `ngrams` (incl. unique n-grams over the text), `nlp`.
   Four are **keyword-driven DeepSeek generators** that receive only the keyword: `entities_generator`, `grammar`, `unique_ngrams`,
   `skip_gram`. Running a generator "against a competitor article" would return the same output for every article, so it is not repeated
   per competitor (see B2).

## 3. Scope decision (approved): tiered keyword treatment

- **Primary keyword of each topic** (≈46 on thetowertech.com): full treatment — website analysis with all 7 modules, competitor
  discovery, analysis of up to 5 **verified** competitor pages with the 3 text-analysis modules, comparison, article draft.
- **Other relevant keywords** (up to 7 more per topic: supporting/secondary, later suggestions): website-side analysis only — the 3
  text modules for all of them; the 4 generators for the top 3 keywords per topic by GSC impressions (the primary counts as one).
  They feed their topic's comparison and article.
- Relevance filter (existing `kw-relevance`) is applied to suggestions as well; only relevant keywords proceed.

## 4. Components

### B0. Suggestions (existing Ubersuggest/Autocomplete integration, reused)
For each topic keyword set, call the existing suggestion service; store results with `source = 'suggestion'` separate from
`source = 'gsc'` (new column on the new tables, existing `keyword_ubersuggest_*` tables untouched). Metrics columns remain NULL.

### B1. Competitor discovery (replaces SERP; `studio-competitors.js` extended, not rewritten)
Candidate sources, in order: manual URLs (existing) → DataForSEO if configured (existing; never required) → **DeepSeek suggestions** →
AI baseline (existing last resort).
DeepSeek call (JSON schema-validated, `callStudioAi`, feature `studio.competitor_discovery`): input = keyword, intent, business
profile, geo; output = up to 8 `{ domain, url?, why }`. Treated as untrusted data.
Verification (existing `fetchPage` + robots + SSRF guards): a candidate is **verified** only when it returns HTTP 200 with readable
article text and passes an on-topic check (keyword/title/H1 token overlap; optional cheap DeepSeek yes/no). Statuses:
`verified | unverified | unreachable | blocked_robots | off_topic`, each stored with reason and `discovery_source`
(`manual | dataforseo | deepseek_suggestion`). URLs are never constructed or "repaired". Own domain and aggregators excluded
(existing rules). Competitor rows keep their relationship to the original keyword.

### B2. Separated datasets (new additive tables, `CREATE TABLE IF NOT EXISTS`, mirrored in `mysql_tables.sql`)
- `studio_keyword_analysis`: `id, user_id, project_id, topic_id, keyword, keyword_hash, source ('gsc'|'suggestion'), landing_page_url,
  module, status, result JSON, error, analyzed_at`; UNIQUE `(user_id, project_id, keyword_hash, module)`.
- `studio_competitor_analysis`: `id, user_id, project_id, topic_id, keyword_hash, competitor_page_id (→ studio_competitor_pages.id),
  url, module, status, result JSON, error, analyzed_at`; UNIQUE `(competitor_page_id, module)`.
- `studio_comparisons`: `id, user_id, project_id, topic_id, input_hash, status, result JSON, error, created_at`; UNIQUE `(topic_id)`.
- Website analysis input = the project's own relevant crawled text for that keyword (never competitor text). Competitor analysis
  input = that single competitor page's text (never pooled); only the 3 text-analysis modules run per page (generators are keyword-only
  and are stored once per keyword on the website side). Module code is the existing services via `studio-semantic.js` runners
  (reused, unchanged); only the corpus assembly differs.
- No cross-table string joins without `COLLATE utf8mb4_general_ci`; no ORDER BY over JSON/TEXT (256 KB sort buffer in prod).

### B3. Comparison and gaps
New stage `compare` (per topic) runs when the topic's website analysis (primary keyword, all 8 modules) and ≥1 verified competitor
analysis are complete — or, if no competitor is verifiable after discovery, with `competitor_data = unavailable` and the AI-baseline
fallback (clearly labelled; nothing invented). One DeepSeek call, two clearly separated inputs (`ourWebsite`, `competitors`),
schema-validated output: missing entities, n-grams, unique n-grams, NLP concepts, supporting topics, sections, intent gaps, coverage
gaps, existing-page improvements, recommended article structure. Result in `studio_comparisons`. Existing `studio_topic_research`
remains populated (summary derived) so the prompt stage keeps working.

### B4. Article drafts
The existing `prompt` and `article` stages consume the comparison (added to `buildPromptData`). Existing-page vs new: if the keyword
maps to an existing landing page, the topic's `recommended_action` selects an improvement draft/recommendations; otherwise a new
draft. Output saved as a Studio article version (draft); `autoPublish` stays off; nothing overwrites site content.
Auto-generation uses existing settings; with defaults, topics are auto-approved and drafts are produced without clicks.

### B5. Visibility
Studio Overview shows the 13 stages from the brief mapped onto the real stages/sub-stages. Each opens a panel listing the stored rows:
keyword analyses (per module), competitor candidates with verification status and source, competitor analyses, comparison, outline,
article status. Read-only APIs `GET /api/studio/intelligence?projectId=&topicId=&view=` (session auth, ownership 404s). Management
controls (regenerate, edit) reuse existing Studio actions.

### A1. Process A independence
After Step 1 completes, start the audit from its own kickoff: sync `crawl` source (existing `crawlProject`, same resumable state as
Studio's crawl stage, so the two never double-crawl: whichever holds the lease crawls; the other waits/reuses) then PageSpeed
(existing `runPostCrawlPagespeed`). A Studio failure cannot stop the audit and vice versa. Audit pages keep reading the existing
tables; no audit logic is rebuilt.

## 5. Reliability
Idempotent job keys: `studio:{run}:{stage}:{topic}[:{keywordHash}|:{competitorPageId}]:{module}`. Intermediate results saved per row.
Honest statuses (`pending|running|done|failed|blocked|awaiting|unavailable`); a failed row never blocks independent rows. Retries
via the existing backoff; DeepSeek key missing → `awaiting`. Time budgets per tick unchanged (chained ticks, 100 s deadline).

## 6. Testing
Fake-db unit tests per stage (existing `tests/helpers/studio-fake-db.js`): discovery verification (200/404/robots/off-topic/non-HTML,
no URL repair, own-domain exclusion, source order), tiered module selection, dataset separation (own text never in competitor
analysis and vice versa), idempotency/resume, comparison gating and `unavailable` path, prompt consumption, API ownership 404s,
UI model tests. Full suite must show no new failures (3 known unrelated failures today).

## 7. Delivery order (separate plans/deploys, each independently shippable)
1. B1 discovery + B2 datasets (Plan 1) · 2. B0 suggestions + B3 comparison + B4 articles (Plan 2) · 3. B5 visibility (Plan 3) ·
4. A1 audit independence (Plan 4).
Each deploys with the standing procedure (backup, drift check against prod, build/restart, live verification) and is verified on a
re-added project before the next starts.

## 8. Known limits (stated to users)
- Verified competitor yield depends on DeepSeek's recall of real URLs; manual competitor URLs remain the reliable source.
- Search volume, keyword difficulty and CPC are unavailable until a real keyword-data provider is configured (shown as "—").
- Cost: the tiered scope bounds DeepSeek usage; per-run caps live in Studio settings.
