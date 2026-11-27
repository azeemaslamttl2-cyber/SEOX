/**
 * Orchestrates one project sync: runs each enabled source in isolation,
 * records run/source rows, and always releases the project lease.
 *
 * Dependencies (store, sources, clock, project loader, heartbeat) can be
 * injected through the last `deps` argument so tests need no DB or network.
 */
import { randomUUID } from 'node:crypto';
import * as realStore from './sync-store.js';
import { queryOne as mysqlQueryOne } from './mysql.js';
import { recordHeartbeat as realRecordHeartbeat } from './rate-limit.js';
import { syncSearchConsole, sanitizeMessage } from './sync-gsc.js';
import { crawlSource } from './sync-crawl.js';
import { keywordsSource } from './sync-keywords.js';
import { pagespeedSource } from './sync-pagespeed.js';
import { scheduledSpeedReport } from './speed-report-store.js';
import { auditSources, AUDIT_SOURCE_KEYS } from './sync-audits.js';
import { reapStaleRuns as realReap, pruneOldRuns as realPrune } from './sync-maintenance.js';
import { catchUpNextRunAt, nextRunAt, validateSyncSettings } from './sync-schedule.js';

const DAY = 86400000;

const gscSource = {
  key: 'gsc',
  enabled: (settings) => !!settings?.gscEnabled,
  run: ({ env, project, mode, options }) => syncSearchConsole({ env, project, mode, options })
};

// Project syncs also publish the homepage report to the Speed page and dashboard.
const speedSource = {
  ...pagespeedSource,
  run: (ctx) => pagespeedSource.run({ ...ctx, options: { report: scheduledSpeedReport, ...ctx.options } })
};

/** Source registry; sources run in this order. */
export const SOURCES = [gscSource, keywordsSource, crawlSource, speedSource, ...auditSources];
/** Valid manual scopes are 'all' plus these keys (API validation and UI). */
export const SYNC_SOURCE_KEYS = ['gsc', 'keywords', 'crawl', 'pagespeed', ...AUDIT_SOURCE_KEYS];

const MINUTE = 60000;
const AUXILIARY_SOURCES = ['keywords'];
// 4.5 min (not 5): a slice released at tick start + 4:30 is always due by the next */5 cron tick.
const RESUME_DELAY_MS = 4.5 * MINUTE;
const GRACE_MS = 5000;
/**
 * The scheduler's curl has a 120 s limit. A tick therefore has a 100 s deadline;
 * a source starts only if remaining (deadline - now - 10 s headroom) is at least its
 * minimum useful budget, and then gets budgetMs = min(its cap, remaining). A source
 * that cannot start is recorded as skipped:'deadline' and joins the resume set.
 * Exactly one project is claimed per tick (12 projects/hour with a 5-minute cron).
 *
 * Resume chain: sources that report hasMore / budgetExhausted or were skipped for the
 * deadline are stored in resume_scope with the regular slot in normal_next_run_at; the
 * next claim (<= 5 min later) runs ONLY those sources until the normal slot arrives.
 */
export const TICK_DEADLINE_MS = 100000;
const BUDGET_HEADROOM_MS = 10000;
/** A source is not started unless this much budget remains (it would be wasted work). */
export const SOURCE_MIN_BUDGET_MS = { gsc: 20000, keywords: 20000, crawl: 20000, pagespeed: 35000, eeat: 20000, semantic: 30000, crawlOptimization: 15000, w3c: 20000, gtmetrix: 10000 };
/** Per-source ceiling. */
export const SOURCE_MAX_BUDGET_MS = { gsc: 60000, keywords: 60000, crawl: 60000, pagespeed: 60000 };
const DEFAULT_MAX_BUDGET_MS = 60000;
const PRUNE_EVERY_MS = 3600000;
let lastPruneAt = 0;
export function __resetPruneTimerForTests() { lastPruneAt = 0; }

const defaultLoadProject = (userId, projectId) =>
  mysqlQueryOne('SELECT user_id, project_id, domain, full_url, project_name FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);

function resolveNow(deps) {
  const n = typeof deps.now === 'function' ? deps.now() : deps.now;
  return n instanceof Date ? n : new Date();
}

const safeError = (error) => sanitizeMessage(error?.message || 'Sync failed.');

const isValidDate = (d) => d instanceof Date && !Number.isNaN(d.getTime());

/** Always returns a valid Date: the next slot, or now + 1 day as a last resort. */
function computeNextSlot(settings, now, trigger) {
  const fallback = new Date(now.getTime() + DAY);
  try {
    if (!settings) return fallback;
    const v = validateSyncSettings(settings);
    if (!v.ok) return fallback;
    let sched = v.value;
    let base = settings.lastRunAt ? new Date(settings.lastRunAt) : null;
    if (trigger !== 'manual') {
      // Anchor on the claimed slot so a late start does not shift the grid.
      const claimed = settings.nextRunAt ? new Date(settings.nextRunAt) : null;
      if (isValidDate(claimed) && claimed.getTime() <= now.getTime()) {
        base = claimed;
        if (!sched.startAt) sched = { ...sched, startAt: claimed.toISOString() };
      }
    }
    const lastRunAt = isValidDate(base) ? base : null;
    let next = settings.enabled ? catchUpNextRunAt(sched, lastRunAt, now) : null;
    if (!isValidDate(next)) next = nextRunAt(sched, now);
    return isValidDate(next) ? next : fallback;
  } catch {
    return fallback;
  }
}

function overallStatus(results) {
  const counted = results.filter((r) => r.status !== 'skipped');
  const errors = counted.filter((r) => r.status === 'failed' || r.status === 'needs_reauth');
  if (errors.length === 0) return counted.some((r) => r.warnings?.length) ? 'completed_with_errors' : 'completed';
  return errors.length === counted.length ? 'failed' : 'completed_with_errors';
}

async function runOneSource(source, ctx, store, runId) {
  const sourceRunId = await store.createSourceRun(runId, source.key);
  let result;
  try {
    const raw = await source.run(ctx);
    // Only a string reason (not_connected, deadline, ...) marks a skip; PageSpeed's skippedPages is an array.
    const skipped = typeof raw?.summary?.skipped === 'string' && raw.summary.skipped;
    const status = skipped ? 'skipped' : (['completed', 'failed', 'needs_reauth'].includes(raw?.status) ? raw.status : 'failed');
    result = {
      source: source.key,
      status,
      recordsProcessed: raw?.recordsProcessed || 0,
      recordsChanged: raw?.recordsChanged || 0,
      error: raw?.error ? sanitizeMessage(raw.error) : undefined,
      summary: raw?.summary
    };
    if (status !== 'skipped' && raw?.summary?.robotsUnavailable === true) {
      result.warnings = ['robots_unavailable'];
      result.summary = { ...raw.summary, warnings: ['robots_unavailable'] };
    }
  } catch (error) {
    result = { source: source.key, status: 'failed', recordsProcessed: 0, recordsChanged: 0, error: safeError(error), summary: undefined };
  }
  await store.finishSourceRun(sourceRunId, {
    status: result.status,
    recordsProcessed: result.recordsProcessed,
    recordsChanged: result.recordsChanged,
    error: result.error,
    summary: result.summary
  });
  return result;
}

/** Sources a run would execute. A manual run of an explicit source ignores its enabled flag. */
export function applicableSources(settings, scope = 'all', trigger = 'scheduled', sources = SOURCES) {
  const explicitManual = trigger === 'manual' && scope !== 'all';
  return sources.filter((s) => (scope === 'all' || s.key === scope) && (explicitManual || s.enabled(settings || {})));
}

export async function runProjectSync(env, args, deps = {}) {
  const { userId, projectId, trigger, scope = 'all', token, deadlineMs } = args;
  const store = { ...realStore, ...(deps.store || {}) };
  const sources = deps.sources || SOURCES;
  const loadProject = deps.loadProject || defaultLoadProject;
  // The tick passes its start time so a resume slice is due on the next cron tick.
  const now = args.now instanceof Date ? args.now : resolveNow(deps);

  let nextSlot = new Date(now.getTime() + DAY);
  let failed = false;
  let resumeState; // undefined: leave saved state; null: clear; object: store
  let resumeNext = null;
  let keepFailures = false;
  const manual = trigger === 'manual';
  try {
    const settings = args.settings || (await store.getSyncSettings(userId, projectId));
    const savedNormal = settings?.normalNextRunAt ? new Date(settings.normalNextRunAt) : null;
    const savedScope = Array.isArray(settings?.resumeScope) ? settings.resumeScope : [];
    const chainActive = isValidDate(savedNormal) && savedNormal.getTime() > now.getTime();
    const resumeSlice = trigger !== 'manual' && savedScope.length > 0 && chainActive;
    // Resume slices never move the normal grid: the stored slot stays the target.
    // A full run that arrives after the chain's normal slot anchors on that slot, not on
    // the (earlier) resume slot it was claimed at, so the grid never drifts.
    const anchored = settings && isValidDate(savedNormal) && savedScope.length && !chainActive && trigger !== 'manual'
      ? { ...settings, nextRunAt: savedNormal.toISOString() } : settings;
    const normalSlot = chainActive ? savedNormal : computeNextSlot(anchored, now, trigger);
    nextSlot = normalSlot;
    // Only the first (full) slice honours 'full'; resume slices are always incremental.
    const mode = resumeSlice ? 'incremental' : (args.mode || settings?.mode || 'incremental');

    let applicable = applicableSources(settings, scope, trigger, sources);
    if (resumeSlice) {
      applicable = applicable.filter((s) => savedScope.includes(s.key));
      // Pending PageSpeed goes first so the crawl cannot starve it slice after slice; keywords go last
      // (lowest priority) so they can never starve the crawl.
      const rest = (s) => s.key !== 'pagespeed' && s.key !== 'keywords';
      applicable = [...applicable.filter((s) => s.key === 'pagespeed'), ...applicable.filter(rest), ...applicable.filter((s) => s.key === 'keywords')];
    }
    keepFailures = resumeSlice;
    if (!applicable.length) {
      if (settings?.resumeScope?.length) resumeState = null;
      return { runId: null, status: 'skipped' };
    }

    const project = await loadProject(userId, projectId);
    if (!project) {
      const error = new Error('Project not found');
      error.status = 404;
      throw error;
    }

    const runId = await store.createRun({ userId, projectId, trigger, mode, scope: resumeSlice ? savedScope.join(',') : scope });
    const results = [];
    let leaseLost = false;
    try {
      for (let idx = 0; idx < applicable.length; idx += 1) {
        const source = applicable[idx];
        if (!(await store.extendLease(userId, projectId, token, resolveNow(deps)))) {
          leaseLost = true;
          break;
        }
        const cap = SOURCE_MAX_BUDGET_MS[source.key] ?? DEFAULT_MAX_BUDGET_MS;
        let budgetMs = cap;
        if (Number.isFinite(deadlineMs)) {
          let remaining = deadlineMs - resolveNow(deps).getTime() - BUDGET_HEADROOM_MS;
          // While PageSpeed is still pending behind the crawl, keep its minimum budget free.
          if (source.key === 'crawl' && applicable.slice(idx + 1).some((s) => s.key === 'pagespeed')) {
            remaining -= SOURCE_MIN_BUDGET_MS.pagespeed + GRACE_MS + 5000;
          }
          // Keywords yield to the crawl and PageSpeed that still follow in a full run.
          if (source.key === 'keywords') {
            const later = applicable.slice(idx + 1);
            if (later.some((s) => s.key === 'crawl')) remaining -= SOURCE_MIN_BUDGET_MS.crawl;
            if (later.some((s) => s.key === 'pagespeed')) remaining -= SOURCE_MIN_BUDGET_MS.pagespeed + GRACE_MS + 5000;
          }
          if (remaining < (SOURCE_MIN_BUDGET_MS[source.key] ?? 0)) {
            // Not enough time to do useful work: skip (not a failure) and resume later.
            const skip = { key: source.key, run: async () => ({ status: 'completed', summary: { skipped: 'deadline' } }) };
            results.push(await runOneSource(skip, {}, store, runId));
            continue;
          }
          budgetMs = Math.min(cap, remaining);
        }
        results.push(await runOneSource(source, { env, project, settings, mode, options: { budgetMs } }, store, runId));
      }
      // Only hard failures trigger backoff; reauth-only runs keep the normal schedule. A failed module check waits for
      // its next scheduled run: it must not slow the other sources, hammer a public validator or spend more credits.
      const audit = (r) => AUDIT_SOURCE_KEYS.includes(r.source);
      failed = results.some((r) => r.status === 'failed' && !audit(r));
      if (leaseLost) failed = false;
      let status = overallStatus(results);
      if (leaseLost) status = 'completed_with_errors';
      if (!leaseLost && !manual) {
        const pending = results.filter((r) =>
          r.summary?.hasMore === true || r.summary?.budgetExhausted === true || r.summary?.skipped === 'deadline').map((r) => r.source);
        // Failed sources retry on the chain (under backoff) instead of hiding behind later resume slices.
        // Auxiliary sources (keywords) retry alone on the chain even when nothing else is pending.
        const failedKeys = results.filter((r) => r.status === 'failed' && !audit(r) && (resumeSlice || pending.length || AUXILIARY_SOURCES.includes(r.source))).map((r) => r.source);
        const wanted = new Set([...pending, ...failedKeys]);
        const resumeKeys = results.map((r) => r.source).filter((k) => wanted.has(k));
        if (resumeKeys.length) {
          // A failed release must use the normal slot so SQL applies LEAST(slot, now + backoff).
          resumeNext = failed ? normalSlot : new Date(Math.min(now.getTime() + RESUME_DELAY_MS, normalSlot.getTime()));
          resumeState = { scope: resumeKeys, normalNextRunAt: normalSlot };
        } else {
          resumeState = null;
        }
      }
      const errors = results.filter((r) => r.error).map((r) => `${r.source}: ${r.error}`).join('; ');
      await store.finishRun(runId, {
        status,
        summary: {
          sources: results.map((r) => ({
            source: r.source, status: r.status,
            recordsProcessed: r.recordsProcessed, recordsChanged: r.recordsChanged,
            ...(r.warnings ? { warnings: r.warnings } : {})
          })),
          ...(resumeState ? { resume: resumeState.scope } : {}),
          ...(leaseLost ? { leaseLost: true } : {})
        },
        error: errors || undefined
      });
      return { runId, status };
    } catch (error) {
      failed = true;
      try {
        await store.finishRun(runId, { status: 'failed', summary: { sources: results }, error: safeError(error) });
      } catch (inner) {
        console.error('[sync-runner] finishRun failed:', safeError(inner));
      }
      throw error;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await store.releaseLease(userId, projectId, token, { nextRunAt: resumeNext || nextSlot, failed, resume: resumeState, ...(manual ? { keepSchedule: true } : {}), ...(keepFailures ? { keepFailures: true } : {}) }, now);
    } catch (error) {
      console.error('[sync-runner] releaseLease failed:', safeError(error));
    }
  }
}

export async function runSyncTick(env, _opts = {}, deps = {}) {
  const store = { ...realStore, ...(deps.store || {}) };
  const heartbeat = deps.recordHeartbeat || realRecordHeartbeat;
  const started = Date.now();
  const token = randomUUID();
  const now = resolveNow(deps);
  const deadlineMs = now.getTime() + TICK_DEADLINE_MS;

  // Housekeeping first; never fatal.
  try {
    await (deps.reapStaleRuns || realReap)({ olderThanMinutes: 30, now });
  } catch (error) {
    console.error('[sync-runner] reapStaleRuns failed:', safeError(error));
  }
  if (now.getTime() - lastPruneAt >= PRUNE_EVERY_MS) {
    lastPruneAt = now.getTime();
    try {
      await (deps.pruneOldRuns || realPrune)({ olderThanDays: 90, now });
    } catch (error) {
      console.error('[sync-runner] pruneOldRuns failed:', safeError(error));
    }
  }
  const claimed = await store.claimDueProjects(token, 1, now);
  const results = [];

  for (let i = 0; i < claimed.length; i += 1) {
    const item = claimed[i];
    try {
      if (i > 0 && !(await store.extendLease(item.userId, item.projectId, token, resolveNow(deps)))) {
        console.error('[sync-runner] lease lost before start; skipping project');
        results.push({ projectId: item.projectId, runId: null, status: 'skipped_lease_lost' });
        continue;
      }
      const r = await runProjectSync(
        env,
        { userId: item.userId, projectId: item.projectId, trigger: 'scheduled', token, settings: item.settings, deadlineMs, now },
        deps
      );
      results.push({ projectId: item.projectId, runId: r.runId, status: r.status });
    } catch (error) {
      console.error('[sync-runner] project sync failed:', safeError(error));
      results.push({ projectId: item.projectId, runId: null, status: 'error', error: safeError(error) });
    }
  }

  // Finish sync work that stopped early (time budget) but was started outside the scheduled chain (manual run, Studio retry).
  // One project, one pass per tick; fire-and-forget so it never holds up the tick.
  if (deps.continueSyncs || (!deps.store && env?.MYSQL_HOST)) {
    void Promise.resolve((deps.continueSyncs || (async () => (await import('./sync-continue.js')).continueIncompleteSyncs({ env })))())
      .catch((error) => console.error('[sync-runner] continue incomplete failed:', safeError(error)));
  }
  // Background self-heal for the Speed / W3C audit of recent projects (one project per tick, hourly per project).
  // Fire-and-forget: it must never hold up or fail the sync tick.
  if (deps.auditBackfill || (!deps.store && env?.MYSQL_HOST)) {
    void Promise.resolve((deps.auditBackfill || (async () => (await import('./project-audit-autorun.js')).backfillMissingAuditChecks({ env })))())
      .catch((error) => console.error('[sync-runner] audit backfill failed:', safeError(error)));
  }

  const hadError = results.some((r) => r.status === 'failed' || r.status === 'error');
  try {
    await heartbeat('sync', {
      status: hadError ? 'degraded' : 'ok',
      durationMs: Date.now() - started,
      summary: { claimed: claimed.length, failed: results.filter((r) => r.status === 'failed' || r.status === 'error').length }
    });
  } catch (error) {
    console.error('[sync-runner] heartbeat failed:', safeError(error));
  }
  return { claimed: claimed.length, results };
}
