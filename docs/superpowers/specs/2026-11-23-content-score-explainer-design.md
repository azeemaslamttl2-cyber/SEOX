# Content Score Explainer (Phase 1) - design

Status: awaiting approval. Date: 2026-11-23.

## Intent and why
Studio articles open in the Semantic Writer editor showing a bare "44/100". Users cannot tell why, or what to fix.
The score is already real: `functions/_lib/studio-scoring.js` (version `score-1`) computes it, and each article
version stores it in `studio_article_versions.score_json` (dimension scores, missing entities/concepts/n-grams,
recommendations, weights, methodology notes, partial flag). The editor never surfaces any of that. Phase 1 makes the
existing score explain itself. It is the first of three phases (2: Studio Overview score columns and per-article
stages; 3: crawl monitoring and competitor benchmarking). Phases 2 and 3 are out of scope here.

## Goals
- Clicking the score gauge opens a drawer explaining the score from the stored `score_json`.
- Per category: earned / maximum points, percentage, status, explanation, evidence, recommendation, priority.
- A "Why N/100" summary, strengths list and issues list; a high score still lists remaining opportunities.
- Show which version was scored, when, and whether the editor content has changed since (stale state).
- A Recalculate button using the existing rescore path, with in-progress / failed / last-calculated states and the
  delta versus the previous version's score.
- Replace the hard-coded "Avg 70 / Top 79" and the mislabeled "Target" tiles with real values or "Unavailable".

## Non-goals / anti-goals
- No new scoring algorithm, no weight changes, no change to any stored score.
- No new tables (spec section 9 tables duplicate `score_json` + versions; revisit in a later phase only if needed).
- No fabricated competitor scores, no AI-generated explanations, no dummy data.
- Must not break the editor, Guidelines/Outline/Brief tabs, or the Studio pipeline.
- Not a Google ranking score; the drawer says so (reuse `LABEL`).

## Constraints
- Explanations are deterministic, derived only from stored `score_json` (no extra AI call). When AI-judged dimensions
  are null (`partial`), say so rather than inventing them.
- Score labels (Excellent/Good/...) are configurable constants, defaulting to the ranges in the request.
- Only `/studio` articles (editor state has `studioArticleId`); non-Studio editor sessions keep today's behavior.
- Prod has teammate drift: deploy as patches after drift-check (see deploy procedure).

## Approaches considered
1. Read-only explainer from stored `score_json` - smallest, but goes stale after edits.
2. **Chosen (user picked):** 1 + Recalculate via the existing rescore action, stale indicator, delta.
3. New scoring service + four new tables - duplicates existing storage; rejected for now.

## Design
- **Explanation module** (pure, unit-tested): `explainScore(scoreJson, {weights})` -> `{ summary, categories[], strengths[],
  issues[], opportunities[] }`. Categories map the engine's real dimensions (intent, entities, semantic, supporting,
  completeness, structure, grammar, keywords, onpage) using `methodology.weights`; earned = dimension score x effective
  weight / 100, max = effective weight; a null dimension is shown "not measured", weight 0. Evidence comes from
  `missingEntities/Concepts/Ngrams`, the per-scorer issue strings, `aiAssessment`, word count, keyword density.
  Priority derives from lost points (weight x (100 - score)). Sum of earned points reconciles to `overall` (including
  the short-article cap, shown as its own line when it applies).
- **UI**: drawer opened from the existing gauge in `SemanticContentWriter.jsx` Guidelines tab; tabs stay intact.
  Loads the article via the existing studio article GET (score_json + version list), no new endpoint expected.
- **Recalculate**: sync editor content to a version (existing editor-bridge pull) then POST `rescore`; poll the
  article until `score_json` for the new version appears; show delta against the previous version.
- **Benchmarks**: Avg/Top replaced by competitor stats that actually exist (fetched competitor pages: average words /
  headings from stored research, e.g. `depthBenchmark`); no competitor score is computed today, so show
  "Unavailable". "Target" tiles show the article's current value next to a real target only when research provides one.
- **Stale**: compare the editor `studioContentHash` / version id with the scored version.

## Left to the builder
Exact drawer layout (follow existing `scw-*` styles), thresholds for status colors, wording of explanation strings,
and how best to trigger the editor->version sync for Recalculate (verify the existing pull endpoint first).

## Open checks before coding
- Confirm which code path overwrites the gauge value in the editor (`analyze` action, line ~4876) and make the Studio
  score authoritative for Studio articles.
- Confirm the studio article GET exposes `score_json` to the editor session's auth.
