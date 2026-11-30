# Content Score Explainer (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clicking the Content Score gauge in the Semantic Writer editor opens a drawer that explains the stored Studio score category by category, with evidence, recommendations, a stale indicator and a Recalculate button.

**Architecture:** The score already exists (`studio-scoring.js` -> `score_json` per article version). Add additive per-scorer `details` to `score_json` so evidence is attributable, expose it on the existing article-detail GET, build a pure explanation module in `src/lib`, and render it in a drawer opened from the editor gauge. Recalculate = existing `POST /api/studio/editor {action:'pull'}` then existing `POST /api/studio/articles {action:'rescore'}`, then poll the detail GET. No new endpoint, table or AI call.

**Tech Stack:** Node ESM, `node --test` (`npm test`), React (Vite), existing `studioRequest` in `src/lib/studioApi.js`.

**Spec:** `docs/superpowers/specs/2026-11-23-content-score-explainer-design.md`

## Global Constraints

- Do not change any computed score, weight or the `SCORING_VERSION` value (`score-1`); only ADD fields to the object `scoreArticle` returns.
- No new DB tables, no new API routes, no extra AI call for explanations; explanations derive only from stored `score_json`.
- Never show a fabricated number: unmeasured dimension => "Not measured"; no competitor score exists => "Unavailable".
- Label every score view with `Internal content-quality score — not a Google ranking score`.
- Studio articles only (editor URL param `article=studio_<id>`); other editor sessions keep current behavior.
- Existing editor tabs (Guidelines / Outline / Brief) and editing must keep working.
- Prod deploy: drift-check each file, patch only (see memory prod-deploy-mechanics); `src/**` changes need `npx vite build` on prod.

## Review Focus

- Old article versions whose `score_json` has no `details`: drawer must still render (dimension bars, no evidence) and say detail was not recorded; never throw.
- `partial` score (AI dimensions null): drawer says partial, shows those as "Not measured", earned points still reconcile to overall.
- Short article cap (`overall` limited by words/300): reconciliation shows the cap as its own line, so category sums never silently disagree with the gauge.
- Article with `score == null` (not scored yet) or status failed: gauge click shows an empty/pending state, not a crash or a 0/100 explanation.
- Editor content edited after the scored version: stale banner shown and the score is not presented as current.

---

### Task 1: Record per-scorer details in score_json (additive)

**Files:**
- Modify: `functions/_lib/studio-scoring.js` (`scoreArticle` return object, ~line 560)
- Create: `functions/_lib/studio-scoring.test.js`

**Interfaces:**
- Produces: `score.details = { entities, nlp, ngrams, uniqueNgrams, skipGrams, supporting: {covered:string[], missing:string[], total:number}, structure: {issues:string[]}, onPage: {issues:string[]}, keywords: {issues:string[], density:number|null}, grammar: {issues:string[], flesch:number|null, avgSentenceWords:number|null}, wordCount:number, capApplied:boolean }`. Term-coverage entries keep `{total, covered, missing, stuffed}`. All arrays capped at 30 items.

- [ ] **Step 1: Write failing tests** in `studio-scoring.test.js` (`node:test`). `scoreArticle` on a small fixed HTML plus a `semantic` map, with `deps.callStudioAi` returning `{json:null}` (no AI). Assert: `details.entities.missing` equals the expected missing entity list; `details.structure.issues` is an array; `details.wordCount === methodology.wordCount`; `capApplied === true` for a <300-word article and `false` for a >=300-word one. Add a regression test pinning `overall`, `breakdown` and `dimensions` to literal values captured from the current code BEFORE editing.
- [ ] **Step 2:** Run `node --test functions/_lib/studio-scoring.test.js`; expect FAIL (`details` undefined).
- [ ] **Step 3:** In `scoreArticle`, build and return `details` from the already-computed `entity`, `nlp`, `ngram`, `unique`, `skip`, `supporting`, `structure`, `onpage`, `keywords`, `grammar` results. `capApplied` is true when the words cap (`100*words/MIN_FULL_SCORE_WORDS`) is below the uncapped weighted average.
- [ ] **Step 4:** Run the test file and `npm test`; expect all PASS (the regression test proves scores did not move).
- [ ] **Step 5:** Commit `feat(studio-scoring): record per-scorer details in score_json (additive)`.

### Task 2: Expose details and scored-version info on the article-detail GET

**Files:**
- Modify: `functions/api/studio/articles.js` (`quality` object, ~line 363)
- Test: the existing articles API test file (find with `Glob functions/api/studio/articles*.test.js`)

**Interfaces:**
- Consumes: Task 1 `score_json.details`.
- Produces: `detail.quality.details` (object|null), `detail.quality.scoredVersionId` (number|null = `row.current_version_id`), `detail.quality.scoredAt` (ISO|null = that version's `created_at`), `detail.quality.capApplied` (boolean|null).

- [ ] **Step 1:** Add tests: detail for an article whose `score_json` includes `details` returns `quality.details` and `scoredVersionId`; one without `details` returns `quality.details === null` and still 200.
- [ ] **Step 2:** Run that test file; expect FAIL.
- [ ] **Step 3:** Add the four fields next to `methodology` in `quality`, defaulting to null.
- [ ] **Step 4:** Run the file and `npm test`; PASS.
- [ ] **Step 5:** Commit `feat(studio-api): expose score details and scored version on article detail`.

### Task 3: Pure explanation module

**Files:**
- Create: `src/lib/studioScoreExplain.js`, `src/lib/studioScoreExplain.test.js`

**Interfaces:**
- Consumes: `detail.quality` (shape above plus existing `breakdown`, `dimensions`, `missingEntities/Concepts/Ngrams`, `recommendations`, `methodology {weights, notMeasured, wordCount}`, `partial`, `aiAssessment`, `score`).
- Produces:
  - `SCORE_BANDS = [{min:90,label:'Excellent'},{min:80,label:'Very good'},{min:70,label:'Good'},{min:50,label:'Needs improvement'},{min:0,label:'Poor'}]` and `bandFor(score:number): string`.
  - `explainScore(quality): null | { score, band, partial, capApplied, capPoints, categories: Category[], strengths: string[], issues: Issue[], opportunities: string[], hasDetails: boolean, label: string }`
  - `Category = { key, label, measured, scorePct, weight, earned, max, status: 'strong'|'ok'|'weak'|'not_measured', explanation, evidence: string[], recommendation: string|null, priority: 'high'|'medium'|'low'|null, pointsLost }`
  - `Issue = { key, label, priority, pointsLost, evidence: string[], recommendation }`

- [ ] **Step 1: Write failing tests:** (a) categories cover dimension keys `intent, entities, semantic, supporting, completeness, structure, grammar, keywords, onpage` using `methodology.weights`; `earned = dimensions[k] * weight / 100`, `max = weight`. (b) sum of `earned` minus `capPoints` equals `score` within 0.1 for a normal fixture, a capped fixture and a partial fixture (AI dims null => `status 'not_measured'`, `earned null`, weight 0). (c) priority `high` when `pointsLost >= 8`, `medium` when `>= 3`, else `low`; status strong when pct >= 80, weak when < 60. (d) a fixture with `details:null` returns categories with empty `evidence` and `hasDetails:false`, no throw. (e) `explainScore(null)` and `explainScore({score:null})` return null. (f) a 95-score fixture still returns non-empty `opportunities` when any category is below 100. (g) entities evidence lists up to 8 entries of `missingEntities` and a "N of M covered" statement when `details.entities` exists. (h) `bandFor` boundaries at 89.9/90 and 49.9/50.
- [ ] **Step 2:** Run `node --test src/lib/studioScoreExplain.test.js`; expect FAIL (module missing).
- [ ] **Step 3:** Implement per the Interfaces. Explanation strings are templated from numbers and evidence only (e.g. "7 of 12 research entities appear in natural sentences"); recommendation text reuses the engine's own wording from `recommendations` where it matches. Reuse `BAR_PARTS`/labels from `studioArticleDetailModel.js` instead of duplicating them.
- [ ] **Step 4:** Run the file and `npm test`; PASS.
- [ ] **Step 5:** Commit `feat(studio): pure score explanation model`.

### Task 4: Real competitor benchmarks (or Unavailable)

**Files:**
- Modify: `src/lib/studioScoreExplain.js`; Test: `src/lib/studioScoreExplain.test.js`

**Interfaces:**
- Consumes: `detail.research` and competitor data as returned by the detail GET (inspect the real payload keys first; use only fields that exist, e.g. depth benchmark averages and the count of fetched competitor pages).
- Produces: `competitorBenchmarks(detail): { available:boolean, competitorsAnalyzed:number, avgWords:number|null, avgHeadings:number|null, targets:{words:number|null, headings:number|null}, note:string }`. Never returns a competitor score.

- [ ] **Step 1:** Tests: fixture with a depth benchmark => numbers returned; fixture with no research => `available:false`, all numbers null, note says the benchmark is unavailable.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Run; PASS.
- [ ] **Step 5:** Commit `feat(studio): competitor benchmark view-model with unavailable state`.

### Task 5: Score drawer UI and gauge wiring

**Files:**
- Create: `src/components/studio/ContentScoreDrawer.jsx`
- Modify: `src/pages/content/SemanticContentWriter.jsx` (gauge block ~5393-5421; Content Structure tiles ~5423-5450; the `setContentScore(Math.min(95, 60 + ...))` formula ~4876)
- Modify: `src/lib/studioApi.js` (add `fetchStudioArticle(projectId, articleId, {signal})`, copying the exact GET the Studio article page already uses)

**Interfaces:**
- Consumes: `explainScore`, `competitorBenchmarks`, `fetchStudioArticle`, existing `scw-*` classes.
- Produces: `studioArticleIdFromParam(param): string|null` in `studioScoreExplain.js` (`'studio_abc'` -> `'abc'`; `'abc'`, `''`, null -> null; prefix is `studio_`, see `EDITOR_ID_PREFIX`). `<ContentScoreDrawer open onClose projectId articleId currentContentHash />`; `projectId` comes from the project context the editor page already uses.

- [ ] **Step 1:** Test `studioArticleIdFromParam` cases above; run (FAIL), implement, run (PASS).
- [ ] **Step 2:** Build the drawer: header (score, band, internal-score label, scored-at, version, partial notice), a "Why N/100" summary line, category rows (bar, earned/max, status, explanation, evidence, recommendation, priority), Strengths, Issues to fix, Remaining opportunities, Benchmarks card (real values or "Unavailable"), a cap line when `capApplied`, a "details not recorded for this version" notice when `!hasDetails`, plus loading/error/empty (unscored) states. Match the existing dark `scw-*` styling.
- [ ] **Step 3:** In `SemanticContentWriter.jsx`: make the gauge open the drawer only when a Studio article id is present; replace the hard-coded `Avg ↓ 70` / `Top ↗ 79` with benchmark values or "Avg/Top: unavailable"; relabel the four tiles from "Target" to "Current", showing a real target only when `competitorBenchmarks` provides one; for Studio articles stop the ~4876 formula and any `analyze` response from overwriting `contentScore` (gate on Studio article presence; non-Studio behavior unchanged).
- [ ] **Step 4: Verify:** `npm run build` has no errors; run the dev server (`run` skill), open a Studio article in the editor, click the gauge, confirm the drawer renders, category totals reconcile to the gauge value, tabs still work, and a non-Studio Semantic Writer session is unchanged.
- [ ] **Step 5:** Commit `feat(editor): content score explainer drawer`.

### Task 6: Recalculate with stale / progress / failed states and delta

**Files:**
- Modify: `src/components/studio/ContentScoreDrawer.jsx`, `src/lib/studioApi.js`, `src/lib/studioScoreExplain.js`; Test: `src/lib/studioScoreExplain.test.js`

**Interfaces:**
- Produces in `studioScoreExplain.js`: `scoreFreshness({scoredHash, currentHash}): 'current'|'stale'|'unknown'` and `scoreDelta(history): {previous:number|null, current:number|null, delta:number|null}` (last two history rows with a non-null score, delta rounded to 1 decimal).
- Produces in `studioApi.js`: `pullStudioEditor(projectId, articleId)` (POST `editor` `{projectId, articleId, action:'pull'}`) and `rescoreStudioArticle(projectId, articleId)` (POST `articles` `{id, action:'rescore'}`).

- [ ] **Step 1:** Tests for `scoreFreshness` (same hash => current, different => stale, either missing => unknown) and `scoreDelta` (two scored versions => delta; one => nulls; null scores ignored). Run (FAIL), implement, run (PASS).
- [ ] **Step 2:** Recalculate flow: pull -> rescore -> poll `fetchStudioArticle` every 3s (max 60s) until `scoredVersionId` or the score changes. States: idle / in progress / failed (show server `error`, keep the previous score labeled "last calculated", not current) / done with delta and categories improved or declined versus the previous version when available. Disable the button while running; stop polling on unmount.
- [ ] **Step 3: Verify manually:** edit text, stale banner appears, Recalculate, new score and delta appear; with the API unreachable the failed state shows and the old score stays labeled as last calculated.
- [ ] **Step 4:** `npm test` and `npm run build`; commit `feat(editor): recalculate score from drawer with stale and delta states`.

### Task 7: Merge and deploy

- [ ] **Step 1:** `npm test` and `npm run build` green; fast-forward `main` with `git fetch . azeem-dev:main`.
- [ ] **Step 2:** Deploy per memory `prod-deploy-mechanics` and `prod-drift-teammate-edits`: drift-check each changed file (CR-stripped md5 of prod vs previous commit), back up files and `dist`, `patch --binary --dry-run` then apply, `npx vite build` with the node 24 path, restart `seo-crawl.service`, confirm the site returns 200.
- [ ] **Step 3:** Verify on prod with a real Studio article (drawer opens; articles scored before this change show "details not recorded" until rescored). Report results, including anything not verified.
