/**
 * Stages "gsc" and "keywords". Reuses the existing keyword intelligence (relevance is the server's own
 * classification; Studio adds no classifier) and the existing sync sources. Nothing here is fabricated:
 * without Search Console data the keyword context is flagged source 'profile_only'.
 *
 * gsc: not connected -> awaiting (re-checked every 15 min, no failure) while a degraded keywords stage
 * proceeds; connected but first sync unfinished -> re-check up to 48 h; synced -> keywords refreshed
 * (idempotency suffix ':r<sync run id>').
 * Every function takes injectable `deps` (getGscStatus, keywordService, getSyncSettings, saveSyncSettings,
 * getProfile, now).
 */
import { defaultDb, ready, toSqlUtc, isoFromSql } from './studio-store.js';
import { registerHandler, HANDLERS } from './studio-jobs.js';
import { jobKey, enqueueStageJob } from './studio-workflow.js';
import { getProfile } from './studio-profile.js';
import { randomUUID } from 'node:crypto';
import { getSyncSettings, saveSyncSettings, claimProjectNow } from './sync-store.js';
import * as intel from './keyword-intelligence.js';
import { listCannibalization } from './kw-cannibalization.js';

export const GSC_RECHECK_MINUTES = 15;
export const GSC_SYNC_WAIT_HOURS = 48;
export const GSC_NOT_CONNECTED_MAX_DAYS = 7;
export const CONTEXT_TOP = 200;
export const CONTEXT_LIST = 20;
export const NOT_CONNECTED_MESSAGE = 'Google Search Console is not connected';

const PAGE = 100;
const RANGE = '3m';
const parseJson = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };
const permanent = (message) => Object.assign(new Error(message), { retryable: false });
const nowOf = (deps) => (typeof deps?.now === 'function' ? deps.now() : new Date());

const defaultKeywordService = {
  listKeywords: (u, p, kind, opts, role, db) => intel.listKeywords(u, p, kind, opts, role, db),
  keywordCounts: (u, p, opts, role, db) => intel.keywordCounts(u, p, opts, role, db),
  listCannibalization: (u, p, opts, o) => listCannibalization(u, p, opts, o)
};

/** { connected, synced, syncRunId, lastSyncedAt } from gsc_connections + the existing sync run tables. */
export async function defaultGscStatus(userId, projectId, db) {
  // Newest connection first: a reconnect inserts a new user-wide row (project_id NULL never conflicts in a unique key).
  const conn = await db.queryOne(
    'SELECT id, google_email, updated_at FROM gsc_connections WHERE user_id = ? AND (project_id = ? OR project_id IS NULL) ORDER BY project_id IS NULL, updated_at DESC, id DESC LIMIT 1', [userId, projectId]);
  if (!conn) return { connected: false, synced: false, syncRunId: null, lastSyncedAt: null };
  const rows = await db.query(
    `SELECT sr.run_id AS run_id, sr.finished_at AS finished_at, sr.summary AS summary
       FROM project_sync_source_runs sr JOIN project_sync_runs r ON r.id = sr.run_id
      WHERE r.user_id = ? AND r.project_id = ? AND sr.source = 'gsc' AND sr.status = 'completed'
      ORDER BY sr.id DESC LIMIT 10`, [userId, projectId]);
  for (const row of rows || []) {
    if (!parseJson(row.summary)?.skipped) {
      return { connected: true, synced: true, syncRunId: row.run_id, lastSyncedAt: isoFromSql(row.finished_at) };
    }
  }
  return {
    connected: true, synced: false, syncRunId: null, lastSyncedAt: null,
    email: conn.google_email || null, connectionUpdatedAt: isoFromSql(conn.updated_at),
    ...(await latestGscFailure(db, userId, projectId))
  };
}

// A failed sync whose cause only the user can fix (token lacks the Search Console scope, property not accessible,
// token revoked). Transient failures (network, quota, 5xx) are NOT matched: those keep the normal wait.
const AUTH_FAILURE = /no google search console property|property matched|site[_ ]not[_ ]found|insufficient authentication scopes|insufficient permission|permission|forbidden|unauthori[sz]ed|invalid_grant|token (has been )?(expired|revoked)|not (a )?verified|does not have (sufficient )?access|reconnect/i;

/** { syncFailed, syncError } when the project's most recent Search Console sync failed for an authorization reason. */
export async function latestGscFailure(db, userId, projectId) {
  try {
    const row = await db.queryOne(
      `SELECT sr.status AS status, sr.error AS error, sr.finished_at AS finished_at
         FROM project_sync_source_runs sr JOIN project_sync_runs r ON r.id = sr.run_id
        WHERE r.user_id = ? AND r.project_id = ? AND sr.source = 'gsc'
        ORDER BY sr.id DESC LIMIT 1`, [userId, projectId]);
    if (row?.status === 'failed' && AUTH_FAILURE.test(String(row.error || ''))) {
      return { syncFailed: true, syncError: String(row.error).replace(/\s+/g, ' ').replace(/\.+$/, '').slice(0, 300), syncFailedAt: isoFromSql(row.finished_at) };
    }
  } catch { /* table/column missing: keep waiting as before */ }
  return {};
}

async function owns(db, userId, projectId) {
  return !!(await db.queryOne('SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]));
}

// ---------------------------------------------------------------- context store

export async function getKeywordContext(userId, projectId, { db = defaultDb } = {}) {
  await ready(db);
  const row = await db.queryOne(
    'SELECT context, source, built_at FROM studio_keyword_context WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);
  if (!row) return null;
  return { context: parseJson(row.context) || {}, source: row.source, builtAt: row.built_at ?? null };
}

async function saveContext(db, userId, projectId, context, now) {
  await db.insert(
    `INSERT INTO studio_keyword_context (user_id, project_id, context, source, built_at) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE context = VALUES(context), source = VALUES(source), built_at = VALUES(built_at)`,
    [userId, projectId, JSON.stringify(context), context.source, toSqlUtc(now)]
  );
}

// ---------------------------------------------------------------- context build

const slim = (r) => ({
  keyword: r.keyword, clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, position: r.position ?? null,
  ctr: r.ctr ?? null, isBranded: !!r.isBranded, kinds: r.kinds || []
});

async function pageThrough(fetchPage, total) {
  const out = [];
  for (let offset = 0; out.length < total; offset += PAGE) {
    const res = await fetchPage(Math.min(PAGE, total - out.length), offset);
    const rows = res?.rows || [];
    out.push(...rows);
    if (rows.length < PAGE || out.length >= (res?.total ?? Infinity)) break;
  }
  return out.slice(0, total);
}

async function profileSeeds(userId, projectId, db, deps) {
  const stored = await (deps.getProfile || getProfile)(userId, projectId, { db });
  const p = stored?.profile || {};
  return {
    products_services: p.products_services || [], categories: p.categories || [],
    existing_topics: p.existing_topics || [], brand_variations: p.brand_variations || [], geo_targeting: p.geo_targeting || ''
  };
}

/** Context from the profile only; always flagged so downstream stages know there is no search data. */
export async function buildDegradedContext(userId, projectId, { db = defaultDb, deps = {}, reason = 'gsc_unavailable' } = {}) {
  return {
    source: 'profile_only', reason, keywords: [], new: [], lowHanging: [], lost: [], cannibalization: [],
    brandedCount: 0, counts: { relevant: 0, new: 0, lowHanging: 0, lost: 0, branded: 0, nonBranded: 0, cannibalization: 0 },
    seeds: await profileSeeds(userId, projectId, db, deps)
  };
}

/** Relevant-only keyword context from the existing service (default relevance = visible/relevant only). */
export async function buildGscContext(userId, projectId, { db = defaultDb, deps = {} } = {}) {
  const svc = deps.keywordService || defaultKeywordService;
  const base = { range: RANGE, sort: 'rank' };
  const list = (kind, total) => pageThrough((limit, offset) => svc.listKeywords(userId, projectId, kind, { ...base, limit, offset }, 'user', db), total);
  const [all, news, low, lost, counts] = await Promise.all([
    list('all', CONTEXT_TOP), list('new', CONTEXT_LIST), list('low-hanging', CONTEXT_LIST), list('lost', CONTEXT_LIST),
    svc.keywordCounts(userId, projectId, { range: RANGE }, 'user', db)
  ]);
  let cannibal = [];
  try {
    const res = await svc.listCannibalization(userId, projectId, { range: RANGE, status: 'likely', limit: CONTEXT_LIST, sort: 'severity' }, { isAdmin: false, db });
    cannibal = (res?.rows || []).slice(0, CONTEXT_LIST);
  } catch { cannibal = []; } // cheap extra only; never blocks the context
  const c = counts?.counts || counts || {};
  const keywords = all.map(slim);
  return {
    source: 'gsc', range: RANGE,
    keywords, new: news.map(slim), lowHanging: low.map(slim), lost: lost.map(slim), cannibalization: cannibal,
    brandedCount: keywords.filter((k) => k.isBranded).length,
    counts: {
      relevant: c.totalRelevant ?? keywords.length, new: c.new ?? news.length, lowHanging: c.lowHanging ?? low.length,
      lost: c.lostTotal ?? c.lost ?? lost.length, branded: c.branded ?? 0, nonBranded: c.nonBranded ?? 0, cannibalization: cannibal.length
    },
    seeds: await profileSeeds(userId, projectId, db, deps)
  };
}

// ---------------------------------------------------------------- handlers

const runRow = (db, job) => (job.run_id ? db.queryOne('SELECT * FROM studio_runs WHERE id = ? LIMIT 1', [job.run_id]) : null);
const topicsNext = () => (typeof HANDLERS['studio.topics'] === 'function' ? [{ jobType: 'studio.topics', stage: 'topics' }] : []);

async function ensureSyncSources(job, ctx) {
  const deps = ctx.deps || {};
  const current = await (deps.getSyncSettings || getSyncSettings)(job.user_id, job.project_id);
  if (!current) throw permanent('Project not found.');
  if (current.enabled && current.gscEnabled) return; // cadence untouched
  // Without `modules`, so the switch below is applied to the module schedules.
  const { modules, ...projectWide } = current;
  const saved = await (deps.saveSyncSettings || saveSyncSettings)(job.user_id, job.project_id, { ...projectWide, enabled: true, gscEnabled: true });
  if (!saved?.ok) throw new Error(`Could not enable Search Console sync: ${(saved?.errors || []).join('; ') || 'unknown error'}`);
}

export const RETRY_FAILED_SYNC_MINUTES = 15;

/**
 * Whether to try the Search Console sync again now: the Google connection was renewed after the failure, or the failure
 * is old enough (the user may have added the site as a property without reconnecting, which changes no timestamp).
 */
export function shouldRetryFailedSync(status, now = new Date()) {
  if (reconnectedSinceFailure(status)) return true;
  const failed = Date.parse(status?.syncFailedAt || '');
  return Number.isFinite(failed) && now.getTime() - failed >= RETRY_FAILED_SYNC_MINUTES * 60000;
}

/** True when the Google connection was (re)written after the last failed sync, so a retry can now succeed. */
export function reconnectedSinceFailure(status) {
  const conn = Date.parse(status?.connectionUpdatedAt || '');
  const failed = Date.parse(status?.syncFailedAt || '');
  return Number.isFinite(conn) && Number.isFinite(failed) && conn > failed;
}

/** Runs one Search Console sync for the project right now (same lease + runner as the manual / first sync). Never throws. */
async function defaultRunGscSync(job, ctx) {
  try {
    const { runProjectSync } = await import('./sync-runner.js');
    // gsc fetches the raw rows; keywords turns them into the per-keyword rollups Studio reads (same order as the first sync).
    for (const scope of ['gsc', 'keywords']) {
      const token = randomUUID();
      if (!(await claimProjectNow(job.user_id, job.project_id, token, new Date(), ctx.db))) return false; // a sync is already running
      await runProjectSync(ctx.env, { userId: job.user_id, projectId: job.project_id, trigger: 'manual', scope, token });
    }
    return true;
  } catch (error) {
    console.error('[studio-gsc] sync retry failed:', String(error?.code || error?.message || 'error').slice(0, 160));
    return false;
  }
}

const GSC_RECHECK_STOPPED ='GSC re-check stopped; click Start/Refresh to resume.';

async function gscHandler(job, ctx) {
  const deps = ctx.deps || {};
  const db = ctx.db;
  if (!(await owns(db, job.user_id, job.project_id))) throw permanent('Project not found.');
  const now = nowOf(deps);
  const n = Number(job.payload?.n) || 0;
  const since = job.payload?.since ? new Date(job.payload.since) : now;
  const degradedSent = !!job.payload?.degradedSent;
  const run = await runRow(db, job);
  const getStatus = () => (deps.getGscStatus || ((u, p) => defaultGscStatus(u, p, db)))(job.user_id, job.project_id);
  let status = await getStatus();
  const recheck = () => ({
    jobType: 'studio.gsc', stage: 'gsc', runAfter: new Date(now.getTime() + GSC_RECHECK_MINUTES * 60000),
    idempotencyKey: `${jobKey(job.run_id, 'gsc', 0)}:c${n + 1}`,
    payload: { n: n + 1, since: since.toISOString(), degradedSent: true }
  });
  const degradedKeywords = { jobType: 'studio.keywords', stage: 'keywords' };

  if (!status?.connected) {
    // PARKED: after GSC_NOT_CONNECTED_MAX_DAYS the automatic re-check chain stops (no endless polling). Pressing
    // Start / Refresh on the Overview re-enqueues studio.gsc with a fresh key (see resumeAwaitingGsc in
    // studio-workflow.js), so connecting Search Console later is still picked up.
    const tooLong = now.getTime() - since.getTime() > GSC_NOT_CONNECTED_MAX_DAYS * 86400000;
    if (run) {
      if (!degradedSent) await enqueueStageJob({ db }, run, degradedKeywords);
      if (!tooLong) await enqueueStageJob({ db }, run, recheck());
    }
    return { outcome: 'awaiting', message: tooLong ? `${NOT_CONNECTED_MESSAGE} ${GSC_RECHECK_STOPPED}` : NOT_CONNECTED_MESSAGE, resultRef: { connected: false } };
  }

  await ensureSyncSources(job, ctx);

  // The last sync failed on authorization and the user has since reconnected: retry the sync now (no Start needed).
  if (!status.synced && status.syncFailed && shouldRetryFailedSync(status, now)) {
    await (deps.runGscSync || defaultRunGscSync)(job, ctx);
    status = await getStatus();
  }

  if (!status.synced) {
    if (run && !degradedSent) await enqueueStageJob({ db }, run, degradedKeywords);
    if (status.syncFailed) {
      // Only the user can fix this (reconnect with the right Google account / grant the permission). Show what to do
      // and keep checking slowly: the moment the connection is renewed the sync is retried and the stage completes.
      const tooLong = now.getTime() - since.getTime() > GSC_NOT_CONNECTED_MAX_DAYS * 86400000;
      if (run && !tooLong) await enqueueStageJob({ db }, run, recheck());
      const as = status.email ? ` (connected as ${status.email})` : '';
      return {
        outcome: 'awaiting',
        message: `Action needed: Search Console sync failed${as}: ${status.syncError || 'authorization error'}. Add this site as a property in Google Search Console, or reconnect with the Google account that owns it and grant the Search Console permission. Studio continues automatically once this is fixed.${tooLong ? ' Automatic re-check stopped; click Start after reconnecting.' : ''}`,
        resultRef: { connected: true, synced: false, syncFailed: true, actionRequired: 'reconnect_gsc' }
      };
    }
    if (now.getTime() - since.getTime() > GSC_SYNC_WAIT_HOURS * 3600000) {
      return { outcome: 'awaiting', message: `Search Console is connected but the first sync has not finished after ${GSC_SYNC_WAIT_HOURS} h.`, resultRef: { connected: true, synced: false } };
    }
    return {
      outcome: 'continue', message: 'Search Console is connected; waiting for the first sync to finish.',
      resultRef: { connected: true, synced: false }, next: [recheck()]
    };
  }

  const key = degradedSent
    ? `${jobKey(job.run_id, 'keywords', 0)}:r${status.syncRunId ?? 'x'}`
    : jobKey(job.run_id, 'keywords', 0);
  return {
    outcome: 'done', message: 'Search Console data is available.',
    resultRef: { connected: true, synced: true, syncRunId: status.syncRunId ?? null },
    next: [{ jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: key }]
  };
}

async function keywordsHandler(job, ctx) {
  const deps = ctx.deps || {};
  const db = ctx.db;
  const userId = job.user_id;
  const projectId = job.project_id;
  if (!(await owns(db, userId, projectId))) throw permanent('Project not found.');
  const now = nowOf(deps);
  const status = await (deps.getGscStatus || ((u, p) => defaultGscStatus(u, p, db)))(userId, projectId);
  const useGsc = !!(status?.connected && status?.synced);

  const context = useGsc
    ? await buildGscContext(userId, projectId, { db, deps })
    : await buildDegradedContext(userId, projectId, { db, deps, reason: status?.connected ? 'gsc_sync_pending' : 'gsc_not_connected' });

  // A late degraded run must never overwrite a context built from real Search Console data.
  const existing = await getKeywordContext(userId, projectId, { db });
  const keepExisting = existing?.source === 'gsc' && context.source !== 'gsc';
  if (!keepExisting) await saveContext(db, userId, projectId, context, now);
  const used = keepExisting ? existing.context : context;
  const c = used.counts || {};
  // Context upgraded profile_only -> gsc after the workflow already ran on the degraded context: identify
  // new topics against the real data. The key carries the context version (sync run id), so it runs once per
  // version; the topics upsert preserves approvals and the competitor / research jobs of unchanged approved
  // topics keep their idempotency keys, so nothing is re-researched.
  let next = topicsNext();
  const run = job.run_id ? await runRow(db, job) : null;
  // "Gained real keywords": profile_only -> gsc, or a gsc context that was still empty (sync done, rollups not built yet).
  const hadRealKeywords = existing?.source === 'gsc' && (existing.context?.keywords?.length || 0) > 0;
  if (run && existing && !hadRealKeywords && context.source === 'gsc' && (context.keywords?.length || 0) > 0 && typeof HANDLERS['studio.topics'] === 'function') {
    const gen = `k${status.syncRunId ?? 'x'}`;
    await enqueueStageJob({ db }, run, {
      jobType: 'studio.topics', stage: 'topics', payload: { gen },
      idempotencyKey: `${jobKey(run.id, 'topics', 0)}:${gen}:s0`
    });
    await db.update("UPDATE studio_run_stages SET status = 'pending', error = NULL, finished_at = NULL WHERE run_id = ? AND stage = ? AND topic_key = ?", [run.id, 'topics', 0]);
    next = [];
  }
  return {
    outcome: 'done',
    message: used.source === 'gsc'
      ? `Keyword context built from Search Console: ${used.keywords.length} relevant keywords.`
      : 'Keyword context built from the business profile only (no Search Console data yet).',
    resultRef: { source: used.source, keywords: used.keywords.length, new: c.new ?? 0, lowHanging: c.lowHanging ?? 0, lost: c.lost ?? 0 },
    next
  };
}

registerHandler('studio.gsc', gscHandler);
registerHandler('studio.keywords', keywordsHandler);
