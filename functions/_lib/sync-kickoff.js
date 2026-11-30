/**
 * First-sync kickoff for new projects. The Auto Sync schedule used to be created only when a user saved
 * it on the Auto Sync page, with the first run in the next calendar slot (up to a week away), so the
 * dashboard Keyword Bucket (New / Low Hanging / Lost, fed by project_keywords + rollups) stayed at 0.
 *
 * kickoffInitialSync() seeds an enabled settings row (GSC on, crawl off) due immediately; the regular
 * 5-minute sync tick then runs gsc -> keywords with its own lease, retry/backoff and resume chain.
 * If Search Console is not connected the gsc source completes with `skipped: not_connected`
 * (not a failure) and the schedule keeps running, so connecting later just works.
 *
 * Never throws: project creation must not depend on it.
 */
import { randomUUID } from 'node:crypto';
import { defaultDb, ready, toSqlUtc, seedFromProject, claimProjectNow as realClaimProjectNow } from './sync-store.js';
import { DEFAULT_SYNC_SETTINGS } from './sync-schedule.js';
import { runProjectAuditChecks } from './project-audit-autorun.js';

// Checks a new project runs automatically. GTmetrix is left out: each test spends account credits.
const NEW_PROJECT_CHECKS = ['pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c'];

export async function kickoffInitialSync(userId, projectId, { now = new Date(), db = defaultDb, env = null, deps = {} } = {}) {
  try {
    await ready(db);
    const project = await db.queryOne(
      'SELECT schedule, url_limit FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
      [userId, projectId]
    );
    if (!project) return { started: false, reason: 'not_found' };
    const seed = seedFromProject(project);
    const nowSql = toSqlUtc(now);
    // INSERT IGNORE: an existing schedule (user-configured) is never overwritten.
    await db.insert(
      `INSERT IGNORE INTO project_sync_settings
         (user_id, project_id, enabled, crawl_enabled, gsc_enabled, integrations_enabled, frequency, options, next_run_at,
          consecutive_failures, created_at, updated_at)
       SELECT user_id, project_id, 1, 0, ?, ?, ?, ?, ?, 0, ?, ?
         FROM user_projects WHERE user_id = ? AND project_id = ?`,
      [
        DEFAULT_SYNC_SETTINGS.gscEnabled ? 1 : 0, JSON.stringify(NEW_PROJECT_CHECKS), seed.frequency, JSON.stringify({ maxUrls: seed.maxUrls }),
        nowSql, nowSql, nowSql, userId, projectId
      ]
    );
    // With an env the first run starts right now (same path as the manual "Run now"); without one the tick picks it up.
    if (!env) return { started: true };
    return await runFirstSyncNow(userId, projectId, { env, db, deps });
  } catch (error) {
    console.error('[sync-kickoff] could not start the first sync:', String(error?.code || error?.message || 'error').slice(0, 120));
    return { started: false, reason: 'error' };
  }
}

/** One-off: enabled schedules that never ran and are not due yet become due now. */
export async function backfillNeverSyncedProjects({ now = new Date(), db = defaultDb } = {}) {
  await ready(db);
  const nowSql = toSqlUtc(now);
  const res = await db.update(
    `UPDATE project_sync_settings
        SET next_run_at = ?, updated_at = ?
      WHERE enabled = 1 AND last_run_at IS NULL AND next_run_at > ?`,
    [nowSql, nowSql, nowSql]
  );
  return { updated: Number(res?.affectedRows) || 0 };
}

// Immediate first run: lease the project (a busy lease means a run is already going / the tick has it), then run.
async function runFirstSyncNow(userId, projectId, { env, db, deps }) {
  try {
    const claim = deps.claimProjectNow || ((u, p, t) => realClaimProjectNow(u, p, t, new Date(), db));
    const token = randomUUID();
    if (!(await claim(userId, projectId, token))) return { started: true };
    const run = deps.runProjectSync || (await import('./sync-runner.js')).runProjectSync;
    let result = await run(env, { userId, projectId, trigger: 'manual', scope: 'all', token });
    let passes = 1;
    // A manual run does not record a resume chain, so a source that ran out of its time budget would wait for
    // the 5-minute tick. Keep going right now (gsc before keywords) until nothing is pending, within a cap.
    const pendingOf = deps.pendingSources || ((runId) => pendingSourcesOf(db, runId));
    const started = Date.now();
    while (passes < MAX_PASSES && Date.now() - started < MAX_TOTAL_MS) {
      const pending = await pendingOf(result?.runId);
      if (!pending.length) break;
      const next = randomUUID();
      if (!(await claim(userId, projectId, next))) break; // someone else (the tick) has it now
      result = await run(env, { userId, projectId, trigger: 'manual', scope: pending[0], token: next });
      passes += 1;
    }
    return { started: true, immediate: true, passes };
  } catch (error) {
    // The scheduled tick (next_run_at = now) retries with backoff; nothing to surface to project creation.
    console.error('[sync-kickoff] immediate first sync failed:', String(error?.code || error?.message || 'error').slice(0, 120));
    return { started: true };
  }
}

const MAX_PASSES = 8;
const MAX_TOTAL_MS = 12 * 60 * 1000;
const PENDING_ORDER = ['gsc', 'keywords'];

/** Sources of a run that stopped early (more data to fetch / time budget used up), gsc before keywords. */
async function pendingSourcesOf(db, runId, order = PENDING_ORDER) {
  if (!runId) return [];
  const rows = (await db.query('SELECT source, summary FROM project_sync_source_runs WHERE run_id = ?', [runId])) || [];
  const pending = new Set();
  for (const row of rows) {
    let summary = row.summary;
    if (typeof summary === 'string') { try { summary = JSON.parse(summary); } catch { summary = null; } }
    if (summary && (summary.hasMore === true || summary.budgetExhausted === true) && order.includes(row.source)) pending.add(row.source);
  }
  return order.filter((s) => pending.has(s));
}

const PSI_MAX_PASSES = 4;
const PSI_MAX_TOTAL_MS = 8 * 60 * 1000;
const LEASE_WAIT_ATTEMPTS = 6;
const LEASE_WAIT_MS = 10000;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The "audit" half of a new project, started when the Studio crawl finishes (runs in parallel with the Studio
 * pipeline): PageSpeed over the crawled pages, a few passes right away (each pass analyses the changed pages
 * within its time budget), the rest follows on the recurring sync (the schedule includes the pagespeed
 * integration). Waits briefly for a busy lease (the first keyword sync may still be finishing). Never throws.
 * Without a configured PageSpeed key the source completes with skipped: not_configured and nothing is faked.
 */
export async function runPostCrawlPagespeed({ userId, projectId, env, db = defaultDb, deps = {} } = {}) {
  try {
    if (!deps.runProjectSync && !env?.MYSQL_HOST) return { started: false, reason: 'no_env' };
    const claim = deps.claimProjectNow || ((u, p, t) => realClaimProjectNow(u, p, t, new Date(), db));
    const sleep = deps.sleep || defaultSleep;
    const pendingOf = deps.pendingSources || ((runId) => pendingSourcesOf(db, runId, ['pagespeed']));
    // Second chance for the Speed / W3C audit (skips what is already saved; the first attempt ran at project creation).
    if (deps.runAuditChecks || !deps.runProjectSync) void Promise.resolve((deps.runAuditChecks || runProjectAuditChecks)({ userId, projectId, env, db })).catch(() => {});
    const run = deps.runProjectSync || (await import('./sync-runner.js')).runProjectSync;
    const started = Date.now();
    let passes = 0;
    let result = null;
    for (;;) {
      let token = null;
      for (let attempt = 0; attempt < LEASE_WAIT_ATTEMPTS && !token; attempt += 1) {
        const candidate = randomUUID();
        if (await claim(userId, projectId, candidate)) token = candidate;
        else if (attempt < LEASE_WAIT_ATTEMPTS - 1) await sleep(LEASE_WAIT_MS);
      }
      if (!token) return passes ? { started: true, passes } : { started: false, reason: 'lease_busy' };
      result = await run(env, { userId, projectId, trigger: 'manual', scope: 'pagespeed', token });
      passes += 1;
      if (passes >= PSI_MAX_PASSES || Date.now() - started >= PSI_MAX_TOTAL_MS) break;
      if (!(await pendingOf(result?.runId)).length) break;
    }
    return { started: true, passes };
  } catch (error) {
    console.error('[sync-kickoff] post-crawl pagespeed failed:', String(error?.code || error?.message || 'error').slice(0, 120));
    return { started: false, reason: 'error' };
  }
}
