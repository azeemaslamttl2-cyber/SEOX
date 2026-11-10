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
import { catchUpNextRunAt, nextRunAt, validateSyncSettings } from './sync-schedule.js';

const DAY = 86400000;

/** Stage 1 source registry. Stage 2 appends more entries. */
export const SOURCES = [
  {
    key: 'gsc',
    enabled: (settings) => !!settings?.gscEnabled,
    run: ({ env, project, mode }) => syncSearchConsole({ env, project, mode })
  }
];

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
  if (errors.length === 0) return 'completed';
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
  const { userId, projectId, trigger, scope = 'all', token } = args;
  const store = { ...realStore, ...(deps.store || {}) };
  const sources = deps.sources || SOURCES;
  const loadProject = deps.loadProject || defaultLoadProject;
  const now = resolveNow(deps);

  let nextSlot = new Date(now.getTime() + DAY);
  let failed = false;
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
        results.push(await runOneSource(source, { env, project, settings, mode }, store, runId));
      }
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
            recordsProcessed: r.recordsProcessed, recordsChanged: r.recordsChanged
          })),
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
      await store.releaseLease(userId, projectId, token, { nextRunAt: nextSlot, failed }, now);
    } catch (error) {
      console.error('[sync-runner] releaseLease failed:', safeError(error));
    }
  }
}

export async function runSyncTick(env, { limit = 2 } = {}, deps = {}) {
  const store = { ...realStore, ...(deps.store || {}) };
  const heartbeat = deps.recordHeartbeat || realRecordHeartbeat;
  const started = Date.now();
  const token = randomUUID();
  const now = resolveNow(deps);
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
        { userId: item.userId, projectId: item.projectId, trigger: 'scheduled', token, settings: item.settings },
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
