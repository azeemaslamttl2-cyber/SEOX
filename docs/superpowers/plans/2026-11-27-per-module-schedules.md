# Per-Module Sync Schedules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every sync module of a website has its own on/off, frequency and start time.

**Architecture:** A new table holds one schedule row per website and module. The existing project row keeps the lease; its `next_run_at` becomes the earliest module time, so `claimDueProjects` is unchanged. A scheduled run executes only the due modules and reschedules each separately.

**Tech Stack:** Node (`node --test`), MySQL, React.

**Spec:** `docs/superpowers/specs/2026-11-27-per-module-schedules-design.md`

## Global Constraints
- Module keys: `crawl, gsc, pagespeed, eeat, semantic, crawlOptimization, w3c, gtmetrix`. Source `keywords` belongs to `gsc`.
- GTmetrix: minimum interval 1440 minutes.
- Additive schema only; delete no rows.
- UTC in the database (`toSqlUtc` / `fromSqlUtc`); never `NOW()`.
- Frequencies and `nextRunAt` / `catchUpNextRunAt` come from `functions/_lib/sync-schedule.js`.
- Preserve each file's line endings; the 3 known admin-settings test failures are the only accepted failures.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus
1. A run throws part-way: due modules are pushed back with backoff, not re-run every 5 minutes (Task 3).
2. The user saves while a run is in progress: the saved next time wins (Task 2).
3. More modules due than fit in 100 s: the rest run on the next tick, none is starved (Task 3).
4. Browser timezone differs from the website's: the picked wall-clock time is read in the website's (Task 5).
5. A website with no module rows and a half-finished resume chain: nothing runs early, the unfinished part is kept (Task 1).

---

### Task 1: Pure module-schedule rules

**Files:** Create `functions/_lib/sync-modules.js`; Test `tests/syncModules.test.js`

**Interfaces (Produces):**
- `MODULE_KEYS: string[]`, `RETRYING = ['crawl','gsc','pagespeed']`, `moduleOf(sourceKey) -> moduleKey`
- `seedModules(projectSettings) -> { [key]: Module }` where `Module = {enabled, frequency, customIntervalMinutes, startAt, nextRunAt, lastRunAt, lastStatus, lastError, consecutiveFailures, resumeSources: string[], normalNextRunAt}` (ISO strings or null)
- `validateModules(input) -> {ok, value} | {ok:false, errors}` (per module: `enabled, frequency, customIntervalMinutes, startAt`)
- `scheduleChanged(a, b) -> boolean` (frequency, interval, startAt, enabled)
- `dueModules(modules, now) -> string[]`
- `afterRun(module, key, results, {timezone, now}) -> patch` for `{nextRunAt, normalNextRunAt, resumeSources, consecutiveFailures, lastRunAt, lastStatus, lastError}`; `results` are this module's runner results.

- [ ] **Step 1: Failing tests**
```js
test('seed copies the project schedule and keeps an unfinished chain', () => {
  const m = seedModules({ crawlEnabled: false, gscEnabled: true, integrations: ['eeat','gtmetrix'], frequency: '6h', startAt: null,
    nextRunAt: '2026-06-01T10:04:00.000Z', resumeScope: ['keywords'], normalNextRunAt: '2026-06-01T16:00:00.000Z' });
  assert.deepEqual([m.gsc.enabled, m.crawl.enabled, m.eeat.enabled, m.semantic.enabled], [true, false, true, false]);
  assert.deepEqual([m.gsc.nextRunAt, m.gsc.resumeSources], ['2026-06-01T10:04:00.000Z', ['keywords']]);
  assert.equal(m.eeat.nextRunAt, '2026-06-01T16:00:00.000Z');
  assert.equal(m.eeat.startAt, '2026-06-01T16:00:00.000Z');
  assert.equal(m.gtmetrix.frequency, 'daily');
});
test('GTmetrix cannot run more than daily', () => {
  assert.equal(validateModules({ gtmetrix: { enabled: true, frequency: '12h' } }).ok, false);
  assert.equal(validateModules({ gtmetrix: { enabled: true, frequency: 'custom', customIntervalMinutes: 1439 } }).ok, false);
  assert.equal(validateModules({ gtmetrix: { enabled: true, frequency: 'daily' } }).ok, true);
  assert.equal(validateModules({ evil: {} }).ok, false);
});
test('afterRun', () => { /* now = 2026-06-01T10:00Z, daily, startAt 2026-05-01T09:00Z */
  // completed -> nextRunAt 2026-06-02T09:00Z, resumeSources [], failures 0
  // failed eeat -> nextRunAt 2026-06-02T09:00Z, failures 1
  // failed pagespeed with 0 earlier failures -> nextRunAt now+5min, normalNextRunAt 2026-06-02T09:00Z
  // summary.hasMore or skipped:'deadline' -> nextRunAt now+4.5min, resumeSources [source]
});
```
Write each comment line of `afterRun` as its own assertions.
- [ ] **Step 2:** `node --test tests/syncModules.test.js` → FAIL (module not found).
- [ ] **Step 3:** Implement. `afterRun` mirrors today's rules in `sync-runner.js`: backoff `backoffMinutes(n)`, resume delay 4.5 min, never later than the normal slot, a resume keeps the stored `normalNextRunAt`.
- [ ] **Step 4:** Tests PASS. **Step 5:** Commit.

### Task 2: Table and store

**Files:** Modify `functions/_lib/sync-schema.js`, `functions/_lib/sync-store.js`, `mysql_tables.sql`; Test `tests/syncStore.test.js`, `tests/syncSchema.test.js`

**Interfaces (Produces):**
- Table `project_sync_module_schedules` (`user_id, project_id, module_key, enabled, frequency, custom_interval_minutes, start_at, next_run_at, last_run_at, last_status, last_error, consecutive_failures, resume_sources, normal_next_run_at, created_at, updated_at`; unique `(user_id, project_id, module_key)`; FK to users; `utf8mb4_general_ci`).
- `getModuleSchedules(userId, projectId, settings, db) -> modules` (stored rows over `seedModules`, no write)
- `ensureModuleSchedules(userId, projectId, settings, db)` (`INSERT IGNORE` all 8)
- `recordModuleRun(userId, projectId, key, patch, {claimedAt, keepSchedule}, db)`
- `releaseModuleLease(userId, projectId, token, now, db)`
- `getSyncSettings(...)` also returns `modules`; `saveSyncSettings` accepts `modules`.

- [ ] **Step 1: Failing tests** (existing `fakeDb`):
  - saving one module's change recalculates only that row's `next_run_at`; the others keep theirs;
  - changing `timezone` recalculates all;
  - input without `modules` applies changed `frequency` / flags to the rows (old callers);
  - project columns written from modules: `crawl_enabled`, `gsc_enabled`, `integrations_enabled` (an existing `gbp` entry stays), `next_run_at` = earliest enabled, NULL when disabled or none enabled;
  - `recordModuleRun` only moves `next_run_at` with `next_run_at <= claimedAt` in the WHERE (a time saved during the run survives); with `keepSchedule` writes only last-run fields;
  - `releaseModuleLease` is token-guarded, takes `MIN(next_run_at)` (at least now + 1 min), and mirrors `resume_scope` and `consecutive_failures` (max);
  - pause keeps module settings; resume moves only past times to their next future slot.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `node --test tests/syncStore.test.js tests/syncSchema.test.js` PASS. **Step 5:** Commit.

### Task 3: Runner

**Files:** Modify `functions/_lib/sync-runner.js`; Test `tests/syncRunner.test.js`, `tests/syncAudits.test.js`

**Interfaces:** Consumes Tasks 1–2. `runProjectSync` args gain `withFollowers` (manual `gsc` also runs `keywords`).

- [ ] **Step 1: Failing tests** (fake store gains the Task 2 functions):
  - scheduled run executes only due modules' sources; `keywords` runs with `gsc`; a resume runs only `resumeSources`;
  - each executed module gets its own `afterRun` patch; modules not due get none;
  - deadline: with 8 due and a 100 s clock, skipped ones stay pending and run first-come on the next call, completed ones do not rerun;
  - a source or loader throwing leaves every due module with a future `nextRunAt` (backoff), lease released;
  - manual run records last-run fields only; `withFollowers` adds `keywords`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Replace the project-wide resume/backoff block with per-module `ensureModuleSchedules` → `dueModules` → run → `recordModuleRun` → `releaseModuleLease` (in `finally`). Keep source order, budgets and the "PageSpeed resume first, keywords last" rule. Rewrite old resume-chain assertions to the per-module form without weakening them.
- [ ] **Step 4:** `node --test` PASS. **Step 5:** Commit.

### Task 4: API

**Files:** Modify `functions/api/sync/index.js`; Test `tests/syncApi.test.js`

- [ ] **Step 1: Failing tests:** GET and `view=schedule` return `settings.modules`; PUT `{settings:{modules:{eeat:{frequency:'weekly'}}}}` merges that module only (other fields kept); GTmetrix `1h` → 400 with message; POST run `scope:'gsc'` passes `withFollowers: true`.
- [ ] **Step 2–5:** fail, implement (deep-merge `modules` per key before save), pass, commit.

### Task 5: Settings page

**Files:** Create `src/lib/zonedTime.js`, `src/pages/sync/ModuleScheduleTable.jsx`; Modify `src/pages/sync/syncForm.js`, `SyncSettingsForm.jsx`, `ProjectSync.jsx`; Test `src/pages/sync/syncForm.test.js`

**Interfaces (Produces):** `isoToZonedInput(iso, tz) -> 'YYYY-MM-DDTHH:mm' | ''`, `zonedInputToIso(value, tz) -> iso | null`; `form.modules[key] = {enabled, frequency, customIntervalMinutes, start}`; `applyToAll(form, key) -> form`.

- [ ] **Step 1: Failing tests:** `zonedInputToIso('2026-12-01T09:00','Asia/Karachi') === '2026-12-01T04:00:00.000Z'` and the round trip, with `process.env.TZ='America/New_York'`; `formToSettings` emits `modules`; `applyToAll` with hourly leaves GTmetrix `daily`; custom below 60 (GTmetrix 1440) is an error naming the module.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Table columns: Module, On, Frequency, Next run starts from (`datetime-local`), Last run + result, Next run, Run now (disabled while there are unsaved changes). Stacks on narrow screens. Replaces the Frequency / Start at fields and the Sources box; Automation enabled, mode, timezone, crawl limits stay. Overview tab "Frequency" reads "Set per module" when they differ.
- [ ] **Step 4:** Tests and `npx vite build` pass; render the page in the jsdom harness: change one row, save, check the payload. **Step 5:** Commit.

### Task 6: Other places that show a schedule

**Files:** Modify `src/lib/speedSchedule.js`, `functions/_lib/sync-store.js` (`listOverview` adds `module_frequencies`), `src/pages/sync/SyncDashboard.jsx`, `syncStatus.js`; Test `tests/speedSchedule.test.js`, `syncStatus.test.js`

- [ ] **Step 1: Failing tests:** with `settings.modules.eeat = {enabled:true, frequency:'monthly', nextRunAt:X}`, `describeSpeedSchedule` returns `Every month` and X while `semantic` returns its own; a switched-off module gives "not selected"; without `modules` behaviour is as before; dashboard frequency is "Per module" when they differ.
- [ ] **Step 2–5:** fail, implement, pass, commit.

### Task 7: Verify and deploy

- [ ] `node --test` (only the 3 known failures), `npx vite build`.
- [ ] Fast-forward local `main`; drift-check every touched file against the server; back up files, `dist` and `project_sync_settings`.
- [ ] Record every website's `next_run_at` before; deploy; open the settings API for each and confirm module times equal the recorded ones.
- [ ] Watch one cron-driven run and confirm only due modules ran; report anything not verified.
