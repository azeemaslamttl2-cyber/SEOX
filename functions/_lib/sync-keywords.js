/**
 * `keywords` sync source: keeps the keyword dataset (project_keywords + rollups + relevance) fresh
 * after the `gsc` source. One time-boxed slice per call; resume state is a small JSON object in
 * project_keyword_settings.kw_progress, and `summary.hasMore` joins the runner's resume chain.
 *
 * Phase order per pass: context -> register -> classify -> rollup.
 *  - register: rollup of the widest window; this upserts every keyword row (buildRollups registers
 *    keywords as it goes) so classification has rows to work on.
 *  - classify: rules first, DeepSeek for the uncertain rest within the per-run AI budget; A3 updates
 *    `visible` on the already written rollups when a keyword's relevance changes.
 *  - rollup: the remaining standard windows (visible is computed from the fresh classification).
 * Never throws; AI failure or a missing AI key is not a failure (keywords stay needs_review).
 */
import { defaultDb, toSqlUtc, fromSqlUtc } from './sync-store.js';
import { getKwSettings } from './kw-settings.js';
import { ensureContext } from './kw-context.js';
import { classifyProjectKeywords } from './kw-relevance-ai.js';
import { buildRollups, STANDARD_WINDOWS } from './kw-rollup.js';
import { buildBrandTerms } from './kw-brand.js';
import { ensureGscHistoryIndexes } from './kw-schema.js';
import { sanitizeMessage } from './sync-gsc.js';
import { getPool } from './mysql.js';

export const PHASES = Object.freeze(['context', 'register', 'classify', 'rollup']);
const REGISTER_WINDOW = STANDARD_WINDOWS[STANDARD_WINDOWS.length - 1];
export const ROLLUP_WINDOWS = Object.freeze(STANDARD_WINDOWS.filter((w) => w !== REGISTER_WINDOW));
const STALE_PASS_MS = 24 * 3600 * 1000;
const DEFAULT_BUDGET_MS = 60000;

const defaultDeps = {
  getKwSettings, ensureContext, classifyProjectKeywords, buildRollups, buildBrandTerms, ensureGscHistoryIndexes
};

const emptyTotals = () => ({ keywords: 0, classified: 0, byAi: 0, needsReview: 0 });

// ---------- progress persistence ----------

function parseProgress(raw, nowMs) {
  let p = raw;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { return null; } }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  if (!PHASES.includes(p.phase)) return null;
  const startedAt = Number(p.startedAt);
  if (!Number.isFinite(startedAt) || nowMs - startedAt > STALE_PASS_MS) return null;
  const windowIdx = Number.isInteger(p.windowIdx) && p.windowIdx >= 0 && p.windowIdx < ROLLUP_WINDOWS.length ? p.windowIdx : 0;
  const t = p.totals && typeof p.totals === 'object' ? p.totals : {};
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    phase: p.phase,
    windowIdx,
    cursor: p.cursor && typeof p.cursor === 'object' ? p.cursor : null,
    relevanceCursor: Number.isFinite(Number(p.relevanceCursor)) && p.relevanceCursor != null ? Number(p.relevanceCursor) : null,
    contextChanged: p.contextChanged === true,
    startedAt,
    totals: { keywords: num(t.keywords), classified: num(t.classified), byAi: num(t.byAi), needsReview: num(t.needsReview) }
  };
}

export async function loadKwProgress(userId, projectId, nowMs = Date.now(), db = defaultDb) {
  const row = await db.queryOne(
    'SELECT kw_progress FROM project_keyword_settings WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
  return row ? parseProgress(row.kw_progress, nowMs) : null;
}

export async function saveKwProgress(userId, projectId, progress, now = new Date(), db = defaultDb) {
  await db.insert(
    `INSERT INTO project_keyword_settings (user_id, project_id, kw_progress, updated_at) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE kw_progress = VALUES(kw_progress)`,
    [userId, projectId, JSON.stringify(progress), toSqlUtc(now)]
  );
}

export async function clearKwProgress(userId, projectId, db = defaultDb) {
  await db.update(
    'UPDATE project_keyword_settings SET kw_progress = NULL WHERE user_id = ? AND project_id = ? AND kw_progress IS NOT NULL',
    [userId, projectId]
  );
}

async function hasGscData(db, userId, projectId) {
  // gsc_history.user_id is VARCHAR: bind as a string (no cross-table string comparison).
  const row = await db.queryOne('SELECT 1 AS n FROM gsc_history WHERE project_id = ? AND user_id = ? LIMIT 1', [projectId, String(userId)]);
  return Boolean(row);
}

/** finished_at (Date) of the latest completed gsc source run, or null when unknown/unavailable. */
export async function latestGscFinishedAt(userId, projectId, db = defaultDb) {
  try {
    const row = await db.queryOne(
      `SELECT sr.finished_at AS finished_at
         FROM project_sync_source_runs sr
         JOIN project_sync_runs r ON r.id = sr.run_id
        WHERE r.user_id = ? AND r.project_id = ? AND sr.source = 'gsc' AND sr.status = 'completed'
        ORDER BY sr.id DESC LIMIT 1`,
      [Number(userId), projectId]
    );
    return row?.finished_at ? fromSqlUtc(row.finished_at) : null;
  } catch {
    return null;
  }
}

// ---------- the source ----------

export async function runKeywords({ env = {}, project, now, options = {} } = {}) {
  const d = { ...defaultDeps, ...(options.deps || {}) };
  const db = options.db || defaultDb;
  const clock = options.clock || Date.now;
  const budgetMs = Number.isFinite(options.budgetMs) ? options.budgetMs : DEFAULT_BUDGET_MS;
  const nowDate = now instanceof Date ? now : (options.now instanceof Date ? options.now : new Date(clock()));
  const t0 = clock();
  const remaining = () => budgetMs - (clock() - t0);
  const load = options.loadProgress || loadKwProgress;
  const save = options.saveProgress || saveKwProgress;
  const clear = options.clearProgress || clearKwProgress;
  const userId = project?.user_id;
  const projectId = project?.project_id;

  let progress = null;
  let slice = { processed: 0, changed: 0 };
  let extra = { aiStopped: null, contextThin: false };
  try {
    if (userId == null || !projectId) throw new Error('Project not found');
    const checkData = options.hasGscData || ((u, p) => hasGscData(db, u, p));
    if (!(await checkData(userId, projectId))) {
      return { status: 'completed', recordsProcessed: 0, recordsChanged: 0, summary: { skipped: 'no_gsc_data' } };
    }
    const settings = await d.getKwSettings(userId, projectId, db);
    if (!settings) throw new Error('Project not found');

    progress = await load(userId, projectId, nowDate.getTime(), db);
    if (progress && (progress.phase === 'context' || progress.phase === 'register')) {
      // New GSC data landed since this pass began and nothing was registered from it yet: restart.
      const gscAt = await (options.latestGscFinishedAt || latestGscFinishedAt)(userId, projectId, db);
      if (gscAt && gscAt.getTime() > progress.startedAt) progress = null;
    }
    if (!progress) {
      progress = { phase: 'context', windowIdx: 0, cursor: null, relevanceCursor: null, contextChanged: false, startedAt: nowDate.getTime(), totals: emptyTotals() };
      try {
        await d.ensureGscHistoryIndexes(options.pool || getPool());
      } catch (error) {
        console.error('[sync-keywords] ensureGscHistoryIndexes:', sanitizeMessage(error?.message));
      }
    }

    const persist = async (fn) => {
      try { await fn(); return true; } catch (error) {
        console.error('[sync-keywords] progress persistence failed:', sanitizeMessage(error?.message));
        return false;
      }
    };
    const finish = async (hasMore) => {
      const t = progress.totals;
      let progressSaveFailed = false;
      const summary = {
        hasMore, phase: progress.phase, windowDays: progress.phase === 'rollup' ? ROLLUP_WINDOWS[progress.windowIdx] ?? null : (progress.phase === 'register' ? REGISTER_WINDOW : null),
        keywords: t.keywords, classified: t.classified, byAi: t.byAi, needsReview: t.needsReview,
        aiStopped: extra.aiStopped, windows: hasMore ? undefined : STANDARD_WINDOWS.length, contextThin: extra.contextThin
      };
      if (hasMore) {
        if (await persist(() => save(userId, projectId, progress, nowDate, db))) delete summary.windows;
        else { progressSaveFailed = true; summary.hasMore = false; delete summary.phase; delete summary.windowDays; }
      } else {
        if (!(await persist(() => clear(userId, projectId, db)))) progressSaveFailed = true;
        delete summary.phase; delete summary.windowDays;
      }
      if (progressSaveFailed) summary.progressSaveFailed = true;
      return { status: 'completed', recordsProcessed: slice.processed, recordsChanged: slice.changed, summary };
    };

    // Context is (re)loaded every slice (cheap, hash-checked); a change mid-pass re-opens classification.
    const ctxRes = await d.ensureContext(userId, projectId, { db, now: nowDate });
    if (!ctxRes?.context) throw new Error('Project not found');
    const context = ctxRes.context;
    extra.contextThin = Boolean(context.thin);
    if (ctxRes.changed) {
      progress.contextChanged = true;
      if (progress.phase === 'classify') progress.relevanceCursor = null;
    }
    if (progress.phase === 'context') progress.phase = 'register';
    const brandTerms = d.buildBrandTerms({ context, brandVariations: settings.brandVariations || [] });

    const runRollup = async (windowDays) => {
      const r = await d.buildRollups({
        userId, projectId, windowDays, settings, brandTerms, now: nowDate, clock,
        budgetMs: Math.max(1, remaining()), cursor: progress.cursor, db
      });
      slice.processed += Number(r.rollups) || 0;
      if (windowDays === REGISTER_WINDOW) progress.totals.keywords += Number(r.keywords) || 0;
      progress.cursor = r.hasMore ? r.nextCursor || null : null;
      return r;
    };

    for (;;) {
      if (progress.phase === 'rollup' && progress.windowIdx >= ROLLUP_WINDOWS.length) return await finish(false);
      if (remaining() <= 0) return await finish(true);
      if (progress.phase === 'register') {
        const r = await runRollup(REGISTER_WINDOW);
        if (r.hasMore) return await finish(true);
        progress.phase = 'classify';
        progress.relevanceCursor = null;
      } else if (progress.phase === 'classify') {
        const c = await d.classifyProjectKeywords({
          userId, projectId, env, now: nowDate, budgetMs: Math.max(1, remaining()), db,
          deps: { clock, ...(options.classifyDeps || {}) },
          cursor: progress.relevanceCursor || 0, contextChanged: progress.contextChanged
        });
        const t = progress.totals;
        t.classified += Number(c.classified) || 0;
        t.byAi += Number(c.byAi) || 0;
        t.needsReview += Number(c.needsReview) || 0;
        slice.changed += Number(c.classified) || 0;
        if (c.aiStopped) extra.aiStopped = String(c.aiStopped);
        // Only an exhausted time budget continues the chain; leftover AI work waits for the next run.
        if (c.hasMore && c.nextCursor != null) {
          progress.relevanceCursor = Number(c.nextCursor) || 0;
          return await finish(true);
        }
        progress.relevanceCursor = null;
        progress.contextChanged = false;
        progress.phase = 'rollup';
        progress.windowIdx = 0;
        progress.cursor = null;
      } else {
        if (progress.windowIdx >= ROLLUP_WINDOWS.length) return await finish(false);
        const r = await runRollup(ROLLUP_WINDOWS[progress.windowIdx]);
        if (r.hasMore) return await finish(true);
        progress.windowIdx += 1;
      }
    }
  } catch (error) {
    // Cursor state already saved is left as is, so the next run resumes (or restarts) safely.
    return { status: 'failed', recordsProcessed: slice.processed, recordsChanged: slice.changed, error: sanitizeMessage(error?.message || 'Keyword sync failed.'), summary: {} };
  }
}

export const keywordsSource = {
  key: 'keywords',
  enabled: (settings) => Boolean(settings?.gscEnabled),
  run: (args) => runKeywords(args)
};
