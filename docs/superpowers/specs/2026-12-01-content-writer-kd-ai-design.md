# Content Writer: Keyword Difficulty and AI article workflow

Status: draft, waiting for approval. Nothing here is built yet.

## Intent

In the Content Writer Workspace a user should be able to: enter a keyword, see how hard it is (calculated, no AI),
have the active AI write a research-based article prompt, review it, generate the article, and see an optimisation
report. Existing tabs, articles and data keep working.

Owner decisions:
- Paid APIs (DataForSEO, AI) are configured but currently unfunded. KD must still work without them.
- Whenever an API is available, data must come from the API. Free and manual sources are only fallbacks.

## Goals / non-goals / anti-goals

Goals: explainable KD with history; AI prompt with versions and approval; article generation that never loses work.
Non-goals: new AI provider settings; redesigning existing tabs; replacing AI Content Studio; non-English NLP.
Anti-goals (failure even if it "works"): a made-up or guessed number shown as measured; missing data counted as zero;
a template presented as AI output; silent provider switching; paid API calls the user did not ask for.

## Constraints and current facts

- Editor: `src/pages/content/SemanticContentWriter.jsx` (about 6,100 lines). Article state is one JSON key
  `contentWriterStates_<articleId>` in `content_writer_profiles.profile_data` (one row per user, not per project),
  saved through `PUT /api/content-writer-merge`.
- Production runs `vite preview`: a new API route must be mounted in `vite.config.js`. Production has server-only
  edits in `vite.config.js`, `src/index.css` and the Settings UI: patch, never overwrite.
- No real source exists today for domain strength, backlinks, search volume or keyword difficulty. The DA/PA tool
  and `keyword_bucket` / AI keyword-research volumes are generated numbers: KD must never read them.
- "Auto-Find Competitors" is an AI guess, not a search result.
- No existing data is deleted or altered. Only additive tables. Work happens on branch
  `feature/content-writer-kd-ai-generation`.

## Approaches

1. **Chosen: new server modules plus new panels inside the existing editor**, reusing Studio's pure helpers
   (`parseArticle`, `scoreArticle`, `checkDuplicateContent`, `callStudioAi`, `serpOrganic`). Keeps the current
   workflow; moderate new code.
2. Turn every writer article into a Studio record and use the Studio pipeline. Reuses more, but needs an approved
   topic per article and a JSON batch format, which changes how the writer works. Rejected.
3. Extend the unused `/api/content/semantic-writer/editor` API. Duplicates the prompt and rules again. Rejected.

The owner asked for outcomes, so the choice of approach is the builder's; it is stated here to be corrected.

## Delivery order

Each phase is planned, tested and deployed on its own.

### Phase 0: protect saved work
- `functions/api/content/semantic-writer/editor.js` (three save sites) must merge only its own keys instead of
  replacing `profile_data`. Test: saving one article leaves other articles intact.
- Editor autosave must include every field in `collectArticleState` (several are not watched today), flush the
  previous article's pending save on switch, and keep unknown keys such as the `studio*` fields.
- Before deploy: record commit hash, back up changed files and the database, verify the backup.

### Phase 1: Keyword Difficulty

**Sources, in priority order.** Every factor records which source was used, when, and why a better one was skipped
(for example "DataForSEO: insufficient balance").

| Factor | Weight | API (preferred) | Fallback |
|---|---:|---|---|
| Competitor list | - | DataForSEO live SERP top 10 | Competitor URLs entered by the user |
| Domain strength | 20 | DataForSEO domain rank | Open PageRank (free key) -> unavailable |
| Backlink strength | 20 | DataForSEO referring domains | Uploaded CSV (url or domain, referring domains) -> unavailable |
| Content quality | 15 | fetched competitor pages | pasted competitor content |
| Topical coverage | 15 | existing NLP service on those pages | built-in term extraction, labelled |
| On-page SEO | 15 | fetched competitor pages | unavailable |
| SERP competition | 15 | DataForSEO SERP | unavailable |
| External KD (separate) | - | DataForSEO keyword difficulty | typed in by the user with the tool's name |
| Volume, CPC (display only) | - | DataForSEO | unavailable |

DataForSEO endpoint names, response fields and whether Backlinks needs separate activation must be checked against
current documentation at build time. The same applies to the Open PageRank endpoint and limits.

API availability is checked on each Analyze or Refresh, so funding an account needs no code or settings change.
Results are saved and reused; paid calls happen only on those two buttons. Refresh creates a new history row.

**Factor scores (0-100, version `kd-1`, weights stored with each result):**
- Domain: median competitor rank scaled to 100. One source per calculation, never mixed.
- Backlinks: median of `min(100, 25 * log10(1 + referring domains))`.
- Content quality: per page, word count (full marks at 2,000), subheadings, lists/tables/images, readability.
- Topical coverage: terms and entities found on at least half the pages form the core set; score is the average
  share of that set each page covers.
- On-page: keyword in title, H1, URL, meta description, first paragraph, a subheading.
- SERP competition: 60% share of top results with the keyword in the title, 40% share that are inner pages
  rather than home pages.

A factor needs data for at least 3 competitors, otherwise it is unavailable. Unavailable factors are dropped and
the remaining weights rescaled; nothing counts as zero.
- Content Difficulty = content quality + topical coverage + on-page.
- Competitor Difficulty = domain + backlinks.
- SERP Competition = SERP factor.
- Overall = all available factors. Bands: 0-20 Very Easy, 21-40 Easy, 41-60 Medium, 61-80 Hard, 81-100 Very Hard.
- **Provisional** whenever domain, backlinks or SERP is missing.
- Confidence: High (>= 85% of weight and >= 7 pages), Medium (>= 60% and >= 5), otherwise Low.
- Fewer than 3 readable competitor pages: no score, with the reason and the pages that failed.
GSC clicks, impressions and position are shown as context only.

**Screen.** A "Keyword Difficulty Analysis" section after Main Keyword and Competitor URLs: the scores, band,
provisional flag, coverage %, confidence, sources, supporting keywords, entities, last updated, a plain-language
explanation built from the factor values, and Analyze, Refresh, History and Scoring Breakdown. When the competitor
list came from the user, say so and warn that AI-suggested URLs may not be the pages that actually rank.

**Parts.** `src/lib/kdScore.js` (pure scoring), `functions/_lib/kd-sources.js` (adapters),
`functions/_lib/kd-store.js` (table `writer_kd_analyses`: user, project, article, keyword, location, scores,
factors and sources JSON, weights, version, created), route `/api/content/writer-kd`, the panel component, and an
Open PageRank key field beside the DataForSEO fields in Settings. Pages are fetched with `fetchPageHtml`
(SSRF guard, size and time limits).

### Phase 2: AI prompt
- Step 12 gains "AI-Generated SEO Article Prompt": Generate, Regenerate, Edit, Save, restore earlier version,
  Generate Article. The current local builder stays, labelled "built from research, no AI".
- The server assembles only real research (project, keyword, KD, GSC, competitors, NLP terms, SEO rules, AI
  instructions, real site URLs for internal links), trimmed to fit limits; missing items are omitted, not filled.
- Active provider only, through `ai-client`. Errors keep their kind (quota, auth, rate limit, model, permission,
  network, timeout, outage). Retry only transient ones. Failure changes nothing.
- Table `writer_prompt_versions`. A manually edited prompt is never replaced without confirmation.

### Phase 3: article and optimisation
- Generate Article uses the approved prompt, runs as a background job (long articles exceed the current 60 s,
  8,192-token path), detects truncated output, and never creates a second article on retry.
- Existing content is saved as a version and replaced only after confirmation. Table `writer_article_versions`.
- Optimisation report reuses `scoreArticle` and the writer NLP coverage action. It is separate from KD and never
  changes the saved KD.
- Needs a funded or free-tier AI provider to test for real; until then tested with stubbed responses and reported
  as not verified live.

## Testing and rollback
Unit tests for scoring (complete, partial, no APIs, reproducible), source fallback, provider error kinds, and
scratch-MySQL tests for stores (separation by user, project, article). Existing tests and each tab re-checked in
a browser. Rollback: restore backed-up files and previous `dist`, restart. New tables are left in place (unused);
a drop script is provided but run only with approval.

## Builder's calls after review (correct any that are wrong)
These override anything above that differs.

1. **Country and language:** each article has a Country field, defaulted from the site's domain ending
   (`.pk` -> Pakistan), otherwise United States, and saved with every KD result. Language is English only.
   History rows show the country so different markets are not compared by mistake.
2. **Project:** an article is bound to the project selected at its first KD analysis (saved in its state; existing
   articles bind then too). If the selected project later differs, KD and prompt actions are blocked with a
   message, so one site's data never enters another site's article.
3. **Fallback competitors:** without a live SERP, only page URLs the user entered or ticked as "this page ranks"
   are scored. Auto-found home pages are not counted unless ticked.
4. **Pasted content:** not used for KD, because it is one combined field. This replaces the "pasted competitor
   content" fallback in the table: a page that cannot be fetched is listed as unreadable.
5. **Supporting keywords:** Search Console queries, Google autocomplete and terms from competitor pages, each
   labelled with its source. DataForSEO related keywords are not part of this version.
6. **Existing choices in the prompt:** the user's outline, word targets, excluded terms and selected keywords are
   binding when present; otherwise the AI proposes them. AI-generated entity and n-gram lists may be sent,
   labelled "AI suggested", never as research data.

## Left to the builder
Panel layout in the existing design language, exact table columns, trimming rules for the prompt payload.

## Needed from the owner
An Open PageRank key (free signup) for the domain fallback; balance on DataForSEO and an AI provider (or a
free-tier Gemini key) to verify the API paths.
