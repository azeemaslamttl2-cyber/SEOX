# Speed Test Schedule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** show test progress, report time and next automatic test; automatic tests update the page and dashboard.

**Architecture:** the existing sync PageSpeed step gains an injected `report` writer; the page polls a small
`GET /api/sync?view=schedule` stamp and reloads the full result only when it changes.

**Tech Stack:** React, node:test, MySQL JSON_SET.

**Spec:** docs/superpowers/specs/2026-11-27-speed-test-schedule-design.md

## Global Constraints
- No second scheduler; no deletes of any row; no schema change; existing sync tests unchanged.
- Copy: "Page Speed Test in Progress...", "Last Tested", "Testing Frequency", "Next Automatic Test", "Automatic Testing Disabled".

## Review Focus
- Desktop or mobile PageSpeed fails on a scheduled run: old report kept, failure recorded.
- Paused / disabled / pagespeed not selected: "Automatic Testing Disabled".
- Next run already past: "Due now", not a past date.
- Resume slice without pagespeed: show the normal slot.
- User switches project mid-test: loader and result stay with the project that started it.

### Task 1: Scheduled run saves the full report
**Files:** Create `functions/_lib/speed-report-store.js`, `tests/speedReport.test.js`; Modify `functions/_lib/sync-pagespeed.js`, `functions/_lib/sync-runner.js`.
**Interfaces:** `scheduledSpeedReport = { crawl(url), save(project, {url,mobile,desktop,crawl}), fail(project, message) }`; `speedStamp(userId, projectId, db) -> {analyzedAt, failedAt}`; `options.report` on `pagespeedSource.run`.
- [ ] Failing tests: both strategies ok -> save once; desktop fails -> fail(), no save; no `options.report` -> unchanged request count.
- [ ] Implement, run `node --test tests/speedReport.test.js tests/syncPagespeed.test.js tests/syncRunner.test.js`, commit.

### Task 2: Schedule view and wording
**Files:** Modify `functions/api/sync/index.js`; Create `src/lib/speedSchedule.js`, `tests/speedSchedule.test.js`.
**Interfaces:** GET `?view=schedule&projectId=` -> `{ settings, speed: {analyzedAt, failedAt} }`; `describeSpeedSchedule(settings, now) -> {enabled, reason, frequency, nextAt, due}`; `formatReportTime(iso, timeZone?)`; `isNewerStamp(stamp, shown)`.
- [ ] Failing tests for each Review Focus schedule case, implement, run, commit.

### Task 3: Page and dashboard
**Files:** Create `src/lib/speedRun.js`, `src/hooks/useSpeedWatch.js`; Modify `src/hooks/useTechSeoToolResult.js` (`reload()`), `src/pages/techseo/SpeedOptimization.jsx`, `src/hooks/useProjectToolChecks.js`.
**Interfaces:** `startSpeedRun(key, task)` (one per key), `useSpeedRun(key) -> {running, error, finished}`; `useSpeedWatch(projectId, onStamp)`.
- [ ] Failing test: second start returns the running promise. Implement, browser-style check of loader and labels, build, full tests, commit.
- [ ] Merge into main, deploy with drift check and backup, verify.
