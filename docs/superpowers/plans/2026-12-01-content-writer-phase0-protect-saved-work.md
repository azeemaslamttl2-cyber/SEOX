# Content Writer Phase 0: Protect Saved Work Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No save path in the Content Writer can erase another article or silently drop edits.

**Architecture:** The editor API writes through the existing locked key-merge (`mergeMySqlProfile`). The editor's two single debounce timers for article state are replaced by a small per-article save queue in a pure module.

**Tech Stack:** React, Node `node --test`, MySQL.

**Spec:** [docs/superpowers/specs/2026-12-01-content-writer-kd-ai-design.md](../specs/2026-12-01-content-writer-kd-ai-design.md), Phase 0.

## Global Constraints
- No existing data deleted or altered; no schema change in this phase.
- Existing behaviour and screens stay the same.
- `.js`/`.jsx` files keep their current line endings. `vite.config.js` is not touched.
- Branch `feature/content-writer-kd-ai-generation`.

## Review Focus
1. Article deleted while its save is waiting: it must not come back.
2. Two articles edited within 3 seconds: both are saved.
3. A save fails: the text is kept and Retry sends the newest version.
4. Article opened and not changed: nothing is written.
5. Editor API cannot read the profile: nothing is written.

### Task 1: Editor API merges only its own keys

**Files:** Modify `functions/api/content/semantic-writer/editor.js`; test `functions/api/content/semantic-writer/editor.save.test.js`.

**Interfaces:** `onRequest({ request, env }, deps = {})` with `deps.authenticate(request, body, env)`, `deps.getProfile(env, userId)`, `deps.merge(env, userId, fields)`; defaults are the current functions and `mergeMySqlProfile`.

- [ ] Write failing tests with an in-memory profile of two articles, `merge` = `applyProfileFields`:
  - `save` on article_a leaves `contentWriterStates_article_b` deep-equal and keeps both list entries.
  - `discover_competitors` is covered by the same `merge` seam (no `patchMySqlDocument` left in the file: `assert.doesNotMatch(source, /patchMySqlDocument/)`).
  - `getProfile` throwing makes `save` answer 503 and `merge` is never called.
- [ ] Run `node --test functions/api/content/semantic-writer/editor.save.test.js`; expect failure.
- [ ] Replace the three `patchMySqlDocument` calls with `merge`; for `save`, `generate`, `optimize` and discovery with `save`, a failed profile read is a 503 before any AI call.
- [ ] Run both editor test files; expect pass. Commit.

### Task 2: Per-article save queue

**Files:** Create `src/lib/writerAutosave.js`; test `src/lib/writerAutosave.test.js`.

**Interfaces (produces):**
- `STATE_KEYS: string[]` - the keys `collectArticleState` returns.
- `extraStateFields(stored): object` - stored keys not in `STATE_KEYS` (the `studio*` fields), without `currentArticleId`.
- `createArticleSaveQueue({ save(id, state): Promise, delay = 3000, onStatus({ id, state: 'saving'|'saved'|'error', error }), timers = { setTimeout, clearTimeout } })` returning
  `markClean(id, state)`, `schedule(id, state)`, `flush(id): Promise` (rejects if the save fails), `cancel(id): Promise` (drops pending, resolves after any save in progress).

- [ ] Write failing tests (fake timers passed in): other article's pending save survives; newest state wins; unchanged-from-clean state is not saved, and reverting to clean cancels a pending save; failed save stays pending and `flush` retries it; `cancel` prevents a later write; saves for one id never overlap; `extraStateFields` returns only `studio*`-style keys.
- [ ] Run `node --test src/lib/writerAutosave.test.js`; expect failure.
- [ ] Implement (compare states by `JSON.stringify`; one promise chain per id).
- [ ] Run; expect pass. Commit.

### Task 3: Editor uses the queue

**Files:** Modify `src/pages/content/SemanticContentWriter.jsx`; test `tests/writerAutosaveWiring.test.js`.

**Interfaces:** consumes Task 2.

- [ ] Write failing source tests: every `STATE_KEYS` name appears in the `collectArticleState` object and in the autosave effect's dependency list (so a new field cannot be forgotten); `articleStateSaveTimerRef` no longer exists; `deleteArticle` calls `.cancel(`.
- [ ] Wire the editor:
  - `collectArticleState` = `{ ...extrasRef.current, ...currentFields, ...overrides }`; `loadArticle` sets `extrasRef` from the stored state; new/reset clear it; the sessionStorage snapshot carries the extras so a reload keeps them.
  - `saveArticleState`, `flushStudioEditorSave` (also Retry) and `finishArticle` go through the queue; `startNewArticle`, `loadArticle` (before switching) and `goToLanding` flush the article being left.
  - The autosave effect depends on every field. With `?article=` it does nothing until that article has loaded; right after a load it calls `markClean` instead of saving.
  - `deleteArticle` awaits `cancel(id)` before sending the delete.
  - Footer status follows `onStatus` for the current article; Studio `pullFromEditor` still runs after a successful save.
- [ ] Run `node --test tests/writerAutosaveWiring.test.js` and `npx vite build`; expect pass.
- [ ] Browser check with stubbed API (Playwright): type then switch article within 3 s (both PUTs sent); open and touch nothing (no state PUT); change only an SEO rule (PUT sent); delete with a pending save (only the null PUT after it). Commit.

### Task 4: Verify and ship

- [ ] `npm test`: only the 3 known failures (settings tabs x2, W3C admin validation).
- [ ] One fresh reviewer checks the branch diff; fix real findings.
- [ ] Merge into local `main`. On the server: drift check, back up changed files, `dist` and the database (verify "Dump completed"), patch, build, import check, restart, roll back if not 200.

## Not in this phase
The Studio bridge also rewrites the whole profile when opening an article (short read-then-write window).
