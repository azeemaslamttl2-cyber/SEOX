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
import { pagespeedSource } from './sync-pagespeed.js';
import { reapStaleRuns as realReap, pruneOldRuns as realPrune } from './sync-maintenance.js';
import { catchUpNextRunAt, nextRunAt, validateSyncSettings } from './sync-schedule.js';

const DAY = 86400000;

const gscSource = {
  key: 'gsc',
  enabled: (settings) => !!settings?.gscEnabled,
  run: ({ env, project, mode }) => syncSearchConsole({ env, project, mode })
};

/** Source registry; sources run in this order. */
export const SOURCES = [gscSource, crawlSource, pagespeedSource];
/** Valid manual scopes are 'all' plus these keys (API validation and UI). */
export const SYNC_SOURCE_KEYS = ['gsc', 'crawl', 'pagespeed'];

const MINUTE = 60000;
const RESUME_DELAY_MS = 5 * MINUTE;
/**
 * The scheduler's curl has a 120 s limit. A tick therefore has a 100 s deadline;
 * each source gets budgetMs = max(15 s, remaining - 15 s headroom) computed when
 * it starts, so one project's sources cannot overrun the deadline. The default
 * claim is a single project per tick for the same reason.
 */
export const TICK_DEADLINE_MS = 100000;
const BUDGET_HEADROOM_MS = 15000;
const MIN_BUDGET_MS = 15000;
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
    const skipped = raw?.summary?.skipped;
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
  const now = resolveNow(deps);

  let nextSlot = new Date(now.getTime() + DAY);
  let failed = false;
  let resume = false;
  try {
    const settings = args.settings || (await store.getSyncSettings(userId, projectId));
    nextSlot = computeNextSlot(settings, now, trigger);
    const mode = args.mode || settings?.mode || 'incremental';

    const applicable = applicableSources(settings, scope, trigger, sources);
    if (!applicable.length) return { runId: null, status: 'skipped' };

    const project = await loadProject(userId, projectId);
    if (!project) {
      const error = new Error('Project not found');
      error.status = 404;
      throw error;
    }

    const runId = await store.createRun({ userId, projectId, trigger, mode, scope });
    const results = [];
    let leaseLost = false;
    try {
      for (const source of applicable) {
        if (!(await store.extendLease(userId, projectId, token, resolveNow(deps)))) {
          leaseLost = true;
          break;
        }
        const ctx = { env, project, settings, mode };
        if (Number.isFinite(deadlineMs)) {
          const left = deadlineMs - resolveNow(deps).getTime();
          ctx.options = { budgetMs: Math.max(MIN_BUDGET_MS, left - BUDGET_HEADROOM_MS) };
        }
        results.push(await runOneSource(source, ctx, store, runId));
      }
      resume = results.some((r) => r.summary?.hasMore === true);
      let status = overallStatus(results);
      // Only hard failures trigger backoff; reauth-only runs keep the normal schedule.
      failed = results.some((r) => r.status === 'failed');
      if (leaseLost) {
        status = 'completed_with_errors';
        failed = false;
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
          ...(resume ? { hasMore: true } : {}),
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
      await store.releaseLease(userId, projectId, token, { nextRunAt: resume ? new Date(now.getTime() + RESUME_DELAY_MS) : nextSlot, failed }, now);
    } catch (error) {
      console.error('[sync-runner] releaseLease failed:', safeError(error));
    }
  }
}

export async function runSyncTick(env, { limit = 1 } = {}, deps = {}) {
  const store = { ...realStore, ...(deps.store || {}) };
  const heartbeat = deps.recordHeartbeat || realRecordHeartbeat;
  const started = Date.now();
  const token = randomUUID();
  const now = resolveNow(deps);
  const deadlineMs = now.getTime() + TICK_DEADLINE_MS;

  // Housekeeping first; never fatal.
  try {
    await (deps.reapStaleRuns || realReap)({ olderThanMinutes: 30 });
  } catch (error) {
    console.error('[sync-runner] reapStaleRuns failed:', safeError(error));
  }
  if (now.getTime() - lastPruneAt >= PRUNE_EVERY_MS) {
    lastPruneAt = now.getTime();
    try {
      await (deps.pruneOldRuns || realPrune)({ olderThanDays: 90 });
    } catch (error) {
      console.error('[sync-runner] pruneOldRuns failed:', safeError(error));
    }
  }
  const claimed = await store.claimDueProjects(token, limit, now);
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
        { userId: item.userId, projectId: item.projectId, trigger: 'scheduled', token, settings: item.settings, deadlineMs },
        deps
      );
      results.push({ projectId: item.projectId, runId: r.runId, status: r.status });
    } catch (error) {
      console.error('[sync-runner] project sync failed:', safeError(error));
      results.push({ projectId: item.projectId, runId: null, status: 'error', error: safeError(error) });
    }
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
