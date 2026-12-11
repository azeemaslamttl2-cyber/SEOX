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
import { refreshProjectVitals } from './crux-service.js';
import { CRUX_ENABLED } from '../../src/lib/cruxMetrics.js';
import { auditSources, AUDIT_SOURCE_KEYS } from './sync-audits.js';
import { reapStaleRuns as realReap, pruneOldRuns as realPrune } from './sync-maintenance.js';
import { backoffMinutes } from './sync-schedule.js';
import { RETRYING, afterRun, dueModules, isResuming, moduleOf, nextSlot } from './sync-modules.js';

const DAY = 86400000;

const gscSource = {
  key: 'gsc',
  enabled: (settings) => !!settings?.gscEnabled,
  run: ({ env, project, mode, options }) => syncSearchConsole({ env, project, mode, options })
};

// Project syncs also publish the homepage report to the Speed page and dashboard.
const speedSource = {
  ...pagespeedSource,
  run: (ctx) => pagespeedSource.run({ ...ctx, options: { report: scheduledSpeedReport, ...(CRUX_ENABLED ? { crux: refreshProjectVitals } : {}), ...ctx.options } })
};

/** Source registry; sources run in this order. */
export const SOURCES = [gscSource, keywordsSource, crawlSource, speedSource, ...auditSources];
/** Valid manual scopes are 'all' plus these keys (API validation and UI). */
export const SYNC_SOURCE_KEYS = ['gsc', 'keywords', 'crawl', 'pagespeed', ...AUDIT_SOURCE_KEYS];

const MINUTE = 60000;
const GRACE_MS = 5000;
/**
 * The scheduler's curl has a 120 s limit. A tick therefore has a 100 s deadline;
 * a source starts only if remaining (deadline - now - 10 s headroom) is at least its
 * minimum useful budget, and then gets budgetMs = min(its cap, remaining). A source
 * that cannot start is recorded as skipped:'deadline' and joins the resume set.
 * Exactly one project is claimed per tick (12 projects/hour with a 5-minute cron).
 *
 * Each module has its own schedule: a scheduled run executes only the due modules and reschedules each one
 * separately. A module whose source reports hasMore / budgetExhausted, or had no time to start, is due again in
 * 4.5 minutes and runs only the unfinished sources until its regular slot (see sync-modules.js).
 */
export const TICK_DEADLINE_MS = 100000;
const BUDGET_HEADROOM_MS = 10000;
/** A source is not started unless this much budget remains (it would be wasted work). */
export const SOURCE_MIN_BUDGET_MS = { gsc: 20000, keywords: 20000, crawl: 20000, pagespeed: 35000, eeat: 20000, semantic: 30000, crawlOptimization: 15000, w3c: 20000, gtmetrix: 10000, malware: 10000 };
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

/**
 * Sources a manual run would execute (or, for scheduled callers, the enabled ones). A manual run of an explicit source
 * ignores its enabled flag; `withFollowers` adds the sources that belong to it (keywords with Search Console).
 */
export function applicableSources(settings, scope = 'all', trigger = 'scheduled', sources = SOURCES, withFollowers = false) {
  const explicitManual = trigger === 'manual' && scope !== 'all';
  const inScope = (s) => scope === 'all' || s.key === scope || (withFollowers && moduleOf(s.key) === scope);
  return sources.filter((s) => inScope(s) && (explicitManual || s.enabled(settings || {})));
}

/**
 * The sources of the due modules. Unfinished work goes first, longest-waiting module first, so none is starved;
 * keywords then go last.
 */
function scheduledSources(modules, due, sources, now) {
  const resumed = (s) => isResuming(modules[moduleOf(s.key)], now);
  const waitingSince = (s) => Date.parse(modules[moduleOf(s.key)].lastRunAt || '') || 0;
  const wanted = sources.filter((s) => {
    const key = moduleOf(s.key);
    return due.includes(key) && (!resumed(s) || modules[key].resumeSources.includes(s.key));
  });
  if (!wanted.some(resumed)) return wanted;
  const rest = wanted.filter((s) => s.key !== 'keywords');
  return [
    ...[...rest.filter((s) => s.key === 'pagespeed' && resumed(s)), ...rest.filter((s) => s.key !== 'pagespeed' && resumed(s))]
      .sort((a, b) => waitingSince(a) - waitingSince(b)),
    ...rest.filter((s) => !resumed(s)),
    ...wanted.filter((s) => s.key === 'keywords')
  ];
}

/** After a crash: move a due module on, so it is not re-run on every tick. Paid or public checks wait a full period. */
function afterCrash(module, key, timezone, now, error) {
  const normal = module.normalNextRunAt && Date.parse(module.normalNextRunAt) > now.getTime()
    ? new Date(module.normalNextRunAt) : nextSlot(module, timezone, now);
  const failures = module.consecutiveFailures || 0;
  const next = RETRYING.includes(key) ? new Date(Math.min(normal.getTime(), now.getTime() + backoffMinutes(failures) * MINUTE)) : normal;
  return {
    nextRunAt: next.toISOString(),
    normalNextRunAt: module.resumeSources?.length ? normal.toISOString() : null,
    resumeSources: module.resumeSources || [],
    consecutiveFailures: failures + 1,
    lastRunAt: now.toISOString(),
    lastStatus: 'failed',
    lastError: error
  };
}

export async function runProjectSync(env, args, deps = {}) {
  const { userId, projectId, trigger, scope = 'all', token, deadlineMs, withFollowers = false } = args;
  const store = { ...realStore, ...(deps.store || {}) };
  const sources = deps.sources || SOURCES;
  const loadProject = deps.loadProject || defaultLoadProject;
  // The tick passes its start time so unfinished work is due on the next cron tick.
  const now = args.now instanceof Date ? args.now : resolveNow(deps);
  const manual = trigger === 'manual';

  let modules = null;
  let due = [];
  let timezone = 'Asia/Karachi';
  let crash = null;
  const recorded = new Set();
  const record = async (key, patch) => {
    await store.recordModuleRun(userId, projectId, key, patch, { claimedAt: now, keepSchedule: manual });
    recorded.add(key);
  };
  try {
    const settings = args.settings || (await store.getSyncSettings(userId, projectId));
    timezone = settings?.timezone || timezone;
    if (settings) modules = await store.ensureModuleSchedules(userId, projectId, settings);
    due = manual || !modules ? [] : dueModules(modules, now);

    const applicable = manual
      ? applicableSources(settings, scope, trigger, sources, withFollowers)
      : scheduledSources(modules || {}, due, sources, now);
    // A due module with no source to run is moved on; left due it would be claimed again every tick.
    for (const key of due.filter((k) => !applicable.some((s) => moduleOf(s.key) === k))) {
      const m = modules[key];
      await record(key, { ...m, nextRunAt: nextSlot(m, timezone, now).toISOString(), resumeSources: [], normalNextRunAt: null });
    }
    if (!applicable.length) return { runId: null, status: 'skipped' };

    const project = await loadProject(userId, projectId);
    if (!project) {
      const error = new Error('Project not found');
      error.status = 404;
      throw error;
    }

    const isResume = (key) => !manual && isResuming(modules[moduleOf(key)], now);
    const baseMode = args.mode || settings?.mode || 'incremental';
    const mode = applicable.every((s) => isResume(s.key)) ? 'incremental' : baseMode;
    const scopeText = manual ? scope : applicable.map((s) => s.key).join(',');
    const runId = await store.createRun({ userId, projectId, trigger, mode, scope: scopeText.length > 50 ? 'all' : scopeText });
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
        const sourceMode = isResume(source.key) ? 'incremental' : baseMode;
        results.push(await runOneSource(source, { env, project, settings, mode: sourceMode, options: { budgetMs } }, store, runId));
      }

      const byModule = new Map();
      for (const r of results) {
        const key = moduleOf(r.source);
        byModule.set(key, [...(byModule.get(key) || []), r]);
      }
      const pending = [];
      for (const [key, own] of byModule) {
        if (!modules?.[key]) continue;
        const patch = afterRun(modules[key], key, own, { timezone, now });
        // A manual run reports its result only; a module that never started has none.
        if (manual && own.every((r) => r.summary?.skipped === 'deadline')) continue;
        if (!manual) pending.push(...patch.resumeSources);
        await record(key, patch);
      }

      let status = overallStatus(results);
      if (leaseLost) status = 'completed_with_errors';
      const errors = results.filter((r) => r.error).map((r) => `${r.source}: ${r.error}`).join('; ');
      await store.finishRun(runId, {
        status,
        summary: {
          sources: results.map((r) => ({
            source: r.source, status: r.status,
            recordsProcessed: r.recordsProcessed, recordsChanged: r.recordsChanged,
            ...(r.warnings ? { warnings: r.warnings } : {})
          })),
          ...(pending.length ? { resume: pending } : {}),
          ...(leaseLost ? { leaseLost: true } : {})
        },
        error: errors || undefined
      });
      return { runId, status };
    } catch (error) {
      try {
        await store.finishRun(runId, { status: 'failed', summary: { sources: results }, error: safeError(error) });
      } catch (inner) {
        console.error('[sync-runner] finishRun failed:', safeError(inner));
      }
      throw error;
    }
  } catch (error) {
    crash = error;
    throw error;
  } finally {
    try {
      if (crash && !manual) {
        for (const key of due.filter((k) => !recorded.has(k))) await record(key, afterCrash(modules[key], key, timezone, now, safeError(crash)));
      }
    } catch (error) {
      console.error('[sync-runner] could not reschedule after a failure:', safeError(error));
    }
    try {
      if (manual) {
        await store.releaseLease(userId, projectId, token, { failed: Boolean(crash), keepSchedule: true }, now);
      } else if (modules) {
        await store.releaseModuleLease(userId, projectId, token, now);
      } else {
        // The module schedules could not be read: back off the whole project.
        await store.releaseLease(userId, projectId, token, { nextRunAt: new Date(now.getTime() + DAY), failed: true }, now);
      }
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
