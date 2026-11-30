import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runKeywords, keywordsSource, loadKwProgress, saveKwProgress, clearKwProgress, ROLLUP_WINDOWS } from '../functions/_lib/sync-keywords.js';
import { SOURCE_MIN_BUDGET_MS, SOURCE_MAX_BUDGET_MS } from '../functions/_lib/sync-runner.js';
import { STANDARD_WINDOWS } from '../functions/_lib/kw-rollup.js';
import { ensureKwProgressColumn } from '../functions/_lib/kw-schema.js';

const NOW = new Date('2026-06-01T10:00:00Z');
const project = { user_id: 1, project_id: 'p1' };

function fakeDb({ gsc = true, progress = null } = {}) {
  const state = { progress, queries: [], inserts: [], updates: [] };
  return {
    state,
    queryOne: async (sql, params) => {
      state.queries.push({ sql, params });
      if (/FROM gsc_history/.test(sql)) return gsc ? { n: 1 } : null;
      if (/SELECT kw_progress/.test(sql)) return state.progress ? { kw_progress: state.progress } : null;
      return null;
    },
    insert: async (sql, params) => { state.inserts.push({ sql, params }); state.progress = params[2]; return { affectedRows: 1 }; },
    update: async (sql, params) => { state.updates.push({ sql, params }); state.progress = null; return { affectedRows: 1 }; }
  };
}

function mkDeps({ clockRef, log = [], ctx = { context: { thin: false, name: 'Acme', domain: 'acme.com' }, changed: false }, rollup, classify } = {}) {
  return {
    getKwSettings: async () => ({ brandVariations: ['acme'], aiBatchesPerRun: 3 }),
    ensureContext: async () => { log.push('context'); return ctx; },
    buildBrandTerms: ({ brandVariations }) => { log.push('brand'); return ['acme', ...brandVariations]; },
    ensureGscHistoryIndexes: async () => { log.push('indexes'); return {}; },
    buildRollups: rollup || (async ({ windowDays }) => { log.push(`rollup:${windowDays}`); return { keywords: 10, rollups: 10, hasMore: false, nextCursor: null }; }),
    classifyProjectKeywords: classify || (async () => { log.push('classify'); return { classified: 7, byRules: 5, byAi: 2, needsReview: 3, aiStopped: null, hasMore: false, nextCursor: null }; })
  };
}

const run = (db, deps, extra = {}) => runKeywords({ project, now: NOW, options: { db, deps, budgetMs: 60000, ...extra } });

test('source shape, budgets and enabled flag', () => {
  assert.equal(keywordsSource.key, 'keywords');
  assert.equal(keywordsSource.enabled({ gscEnabled: true }), true);
  assert.equal(keywordsSource.enabled({ gscEnabled: false }), false);
  assert.equal(SOURCE_MIN_BUDGET_MS.keywords, 20000);
  assert.equal(SOURCE_MAX_BUDGET_MS.keywords, 60000);
});

test('phases run in order: indexes, context, register(widest rollup), classify, remaining windows', async () => {
  const log = [];
  const db = fakeDb();
  const r = await run(db, mkDeps({ log }));
  assert.equal(r.status, 'completed');
  const widest = STANDARD_WINDOWS[STANDARD_WINDOWS.length - 1];
  assert.deepEqual(log, ['indexes', 'context', 'brand', `rollup:${widest}`, 'classify', ...ROLLUP_WINDOWS.map((w) => `rollup:${w}`)]);
  assert.equal(r.summary.hasMore, false);
  assert.deepEqual(
    { keywords: r.summary.keywords, classified: r.summary.classified, byAi: r.summary.byAi, needsReview: r.summary.needsReview, windows: r.summary.windows, contextThin: r.summary.contextThin },
    { keywords: 10, classified: 7, byAi: 2, needsReview: 3, windows: STANDARD_WINDOWS.length, contextThin: false }
  );
  assert.equal(db.state.updates.length, 1); // progress cleared
});

test('skips with no_gsc_data when gsc_history is empty (bound params, no work)', async () => {
  const log = [];
  const db = fakeDb({ gsc: false });
  const r = await run(db, mkDeps({ log }));
  assert.deepEqual(r, { status: 'completed', recordsProcessed: 0, recordsChanged: 0, summary: { skipped: 'no_gsc_data' } });
  assert.deepEqual(log, []);
  const q = db.state.queries.find((x) => /gsc_history/.test(x.sql));
  assert.deepEqual(q.params, ['p1', '1']);
  assert.ok(!/\$\{|' \+/.test(q.sql));
});

test('resume across 3 slices reaches completion; progress persists and clears', async () => {
  const db = fakeDb();
  let clockMs = 0;
  const clock = () => clockMs;
  const log = [];
  let classifyCalls = 0;
  const deps = mkDeps({
    log,
    rollup: async ({ windowDays, cursor }) => {
      log.push(`rollup:${windowDays}:${cursor ? cursor.query : 'start'}`);
      if (windowDays === 365 && !cursor) { clockMs += 45000; return { keywords: 5, rollups: 5, hasMore: true, nextCursor: { windowEnd: 'x', query: 'q500' } }; }
      return { keywords: 5, rollups: 5, hasMore: false, nextCursor: null };
    },
    classify: async ({ cursor, contextChanged }) => {
      classifyCalls += 1;
      log.push(`classify:${cursor}:${contextChanged}`);
      if (classifyCalls === 1) { clockMs += 45000; return { classified: 4, byRules: 4, byAi: 0, needsReview: 1, aiStopped: null, hasMore: true, nextCursor: 900 }; }
      return { classified: 2, byRules: 2, byAi: 0, needsReview: 0, aiStopped: null, hasMore: false, nextCursor: null };
    }
  });
  const slices = [];
  for (let i = 0; i < 10; i += 1) {
    clockMs = 0;
    const r = await run(db, deps, { budgetMs: 40000, clock });
    slices.push(r);
    assert.equal(r.status, 'completed');
    if (!r.summary.hasMore) break;
    assert.ok(db.state.progress, 'progress saved between slices');
  }
  assert.equal(slices.length, 3);
  assert.equal(slices[0].summary.hasMore, true);
  assert.equal(slices[0].summary.phase, 'register');
  assert.equal(slices[1].summary.hasMore, true);
  assert.equal(slices[1].summary.phase, 'classify');
  assert.equal(slices[2].summary.hasMore, false);
  assert.ok(log.includes('classify:900:false'));
  assert.equal(slices[2].summary.classified, 6);
  assert.equal(slices[2].summary.needsReview, 1);
  assert.equal(db.state.progress, null);
});

test('budget honoured: a fake clock that runs out stops before the next phase and passes remaining budget down', async () => {
  const db = fakeDb();
  let clockMs = 0;
  const budgets = [];
  const deps = mkDeps({
    rollup: async ({ budgetMs }) => { budgets.push(budgetMs); clockMs += 45000; return { keywords: 1, rollups: 1, hasMore: false, nextCursor: null }; },
    classify: async () => { throw new Error('must not run: budget spent'); }
  });
  const r = await run(db, deps, { budgetMs: 40000, clock: () => clockMs });
  assert.equal(r.summary.hasMore, true);
  assert.equal(r.summary.phase, 'classify');
  assert.deepEqual(budgets, [40000]);
  const saved = JSON.parse(db.state.progress);
  assert.equal(saved.phase, 'classify');
});

test('AI down: rules-only run completes with needsReview and aiStopped, not failed', async () => {
  const db = fakeDb();
  const r = await run(db, mkDeps({
    classify: async () => ({ classified: 3, byRules: 3, byAi: 0, needsReview: 9, aiStopped: 'error', hasMore: true, nextCursor: null })
  }));
  assert.equal(r.status, 'completed');
  assert.equal(r.summary.hasMore, false); // leftover AI work is retried next run, not chained
  assert.equal(r.summary.needsReview, 9);
  assert.equal(r.summary.aiStopped, 'error');
  assert.equal(r.error, undefined);
});

test('context change is forwarded to classification; thin context reported', async () => {
  const db = fakeDb();
  let seen;
  const r = await run(db, mkDeps({
    ctx: { context: { thin: true }, changed: true },
    classify: async (a) => { seen = a.contextChanged; return { classified: 0, byRules: 0, byAi: 0, needsReview: 0, aiStopped: null, hasMore: false, nextCursor: null }; }
  }));
  assert.equal(seen, true);
  assert.equal(r.summary.contextThin, true);
});

test('failures map to status failed with a sanitised message; never throws', async () => {
  const db = fakeDb();
  const r = await run(db, mkDeps({ rollup: async () => { throw new Error('db down Bearer abc123secret'); } }));
  assert.equal(r.status, 'failed');
  assert.ok(!r.error.includes('abc123secret'));
  assert.deepEqual(r.summary, {});
  const r2 = await runKeywords({ project, now: NOW, options: { db: { queryOne: async () => { throw new Error('nope'); } }, deps: mkDeps() } });
  assert.equal(r2.status, 'failed');
});

test('index creation failure is logged and ignored', async () => {
  const orig = console.error; const logs = []; console.error = (...a) => logs.push(a.join(' '));
  try {
    const deps = mkDeps();
    deps.ensureGscHistoryIndexes = async () => { throw new Error('ddl locked'); };
    const r = await run(fakeDb(), deps);
    assert.equal(r.status, 'completed');
    assert.ok(logs.some((l) => /ddl locked/.test(l)));
  } finally { console.error = orig; }
});

test('progress round trip, stale or malformed progress is discarded', async () => {
  const db = fakeDb();
  const p = { phase: 'rollup', windowIdx: 2, cursor: { windowEnd: '2026-05-29', query: 'abc' }, relevanceCursor: null, contextChanged: true, startedAt: NOW.getTime(), totals: { keywords: 3, classified: 2, byAi: 1, needsReview: 0 } };
  await saveKwProgress(1, 'p1', p, NOW, db);
  assert.match(db.state.inserts[0].sql, /ON DUPLICATE KEY UPDATE kw_progress/);
  assert.deepEqual(await loadKwProgress(1, 'p1', NOW.getTime(), db), p);
  assert.equal(await loadKwProgress(1, 'p1', NOW.getTime() + 25 * 3600 * 1000, db), null);
  db.state.progress = '{not json';
  assert.equal(await loadKwProgress(1, 'p1', NOW.getTime(), db), null);
  db.state.progress = JSON.stringify({ ...p, phase: 'bogus' });
  assert.equal(await loadKwProgress(1, 'p1', NOW.getTime(), db), null);
  await clearKwProgress(1, 'p1', db);
  assert.equal(db.state.progress, null);
});

test('resumes from saved progress without re-creating indexes', async () => {
  const log = [];
  const saved = { phase: 'rollup', windowIdx: ROLLUP_WINDOWS.length - 1, cursor: null, relevanceCursor: null, contextChanged: false, startedAt: NOW.getTime(), totals: { keywords: 9, classified: 1, byAi: 0, needsReview: 0 } };
  const db = fakeDb({ progress: JSON.stringify(saved) });
  const r = await run(db, mkDeps({ log }));
  assert.ok(!log.includes('indexes'));
  assert.ok(!log.includes('classify'));
  assert.deepEqual(log.filter((l) => l.startsWith('rollup')), [`rollup:${ROLLUP_WINDOWS[ROLLUP_WINDOWS.length - 1]}`]);
  assert.equal(r.summary.hasMore, false);
  assert.equal(r.summary.keywords, 9);
});

test('summary never contains secrets', async () => {
  const FAKE_KEY = 'sk-fake-deepseek-0123456789';
  const deps = mkDeps({ classify: async ({ env }) => ({ classified: 1, byRules: 1, byAi: 0, needsReview: 0, aiStopped: 'error', hasMore: false, nextCursor: null, leaked: env.DEEPSEEK_API_KEY }) });
  const r = await runKeywords({ env: { DEEPSEEK_API_KEY: FAKE_KEY }, project, now: NOW, options: { db: fakeDb(), deps, budgetMs: 60000 } });
  const s = JSON.stringify(r);
  for (const bad of [FAKE_KEY, 'Bearer', 'apiKey', 'api_key']) assert.ok(!s.includes(bad), bad);
  const f = await runKeywords({ env: { DEEPSEEK_API_KEY: FAKE_KEY }, project, now: NOW, options: { db: fakeDb(), budgetMs: 1000, deps: mkDeps({ rollup: async () => { throw new Error(`bad Bearer abc ${FAKE_KEY}`); } }) } });
  assert.ok(!JSON.stringify(f).includes('Bearer abc'));
});

test('contract: real classifyProjectKeywords and buildRollups accept the arguments the source passes', async () => {
  const db = {
    queryOne: async (sql) => (/FROM gsc_history/.test(sql) && !/snapshot_date/.test(sql) ? { n: 1 } : null),
    query: async () => [],
    insert: async () => ({ affectedRows: 1 }),
    update: async () => ({ affectedRows: 0 })
  };
  const real = {
    getKwSettings: async () => ({ brandVariations: [], aiBatchesPerRun: 3, visibleMinScore: 60, partialMinScore: 40 }),
    ensureContext: async () => ({ context: { name: 'Acme', domain: 'acme.com', terms: [], phrases: [], brandTerms: [], thin: false }, changed: false }),
    ensureGscHistoryIndexes: async () => ({})
  };
  const r = await runKeywords({ project, now: NOW, options: {
    db, budgetMs: 60000, deps: real,
    classifyDeps: { getKwSettings: real.getKwSettings, ensureContext: real.ensureContext, resolveApiKey: async () => '' }
  } });
  assert.equal(r.status, 'completed', r.error);
  assert.equal(r.summary.hasMore, false);
  assert.equal(r.summary.windows, STANDARD_WINDOWS.length);
  const rollupSrc = readFileSync(new URL('../functions/_lib/kw-rollup.js', import.meta.url), 'utf8');
  assert.ok(rollupSrc.split(/\s+/).join(" ").includes('export async function buildRollups({ userId, projectId, windowDays, settings, context, brandTerms, now, budgetMs, cursor = null, clock'));
  const classSrc = readFileSync(new URL('../functions/_lib/kw-relevance-ai.js', import.meta.url), 'utf8');
  assert.ok(classSrc.split(/\s+/).join(" ").includes('export async function classifyProjectKeywords({ userId, projectId, env = {}, now = new Date(), budgetMs = 60000, cursor = 0, contextChanged = false, db = defaultDb, deps = {}'));
});

test('stale pass restart: progress in context/register older than the latest completed gsc run is discarded', async () => {
  const saved = { phase: 'register', windowIdx: 0, cursor: { windowEnd: 'x', query: 'q' }, relevanceCursor: null, contextChanged: false, startedAt: NOW.getTime() - 60000, totals: { keywords: 99, classified: 0, byAi: 0, needsReview: 0 } };
  const log = [];
  let cursorSeen;
  const deps = mkDeps({ log, rollup: async ({ windowDays, cursor }) => { if (windowDays === 365) cursorSeen = cursor; return { keywords: 1, rollups: 1, hasMore: false, nextCursor: null }; } });
  await run(fakeDb({ progress: JSON.stringify(saved) }), deps, { latestGscFinishedAt: async () => new Date(NOW.getTime() - 1000) });
  assert.equal(cursorSeen, null);
  assert.ok(log.includes('indexes')); // treated as a new pass
  // older gsc run: keep resuming; classify-phase progress is never discarded
  const log2 = [];
  let cursor2;
  await run(fakeDb({ progress: JSON.stringify(saved) }), mkDeps({ log: log2, rollup: async ({ windowDays, cursor }) => { if (windowDays === 365) cursor2 = cursor; return { keywords: 1, rollups: 1, hasMore: false, nextCursor: null }; } }),
    { latestGscFinishedAt: async () => new Date(NOW.getTime() - 120000) });
  assert.deepEqual(cursor2, saved.cursor);
  const log3 = [];
  await run(fakeDb({ progress: JSON.stringify({ ...saved, phase: 'classify', cursor: null }) }), mkDeps({ log: log3 }), { latestGscFinishedAt: async () => new Date(NOW.getTime() - 1000) });
  assert.ok(!log3.includes('indexes'));
});

test('progress persistence failures never fail the source', async () => {
  const orig = console.error; const logs = []; console.error = (...a) => logs.push(a.join(' '));
  try {
    const db = fakeDb();
    const r = await run(db, mkDeps(), { clearProgress: async () => { throw new Error('clear boom Bearer zzz'); } });
    assert.equal(r.status, 'completed');
    assert.equal(r.summary.hasMore, false);
    assert.equal(r.summary.progressSaveFailed, true);
    assert.ok(!logs.join(' ').includes('zzz'));
    let clockMs = 0;
    const slow = mkDeps({ rollup: async () => { clockMs += 50000; return { keywords: 1, rollups: 1, hasMore: false, nextCursor: null }; } });
    const r2 = await run(fakeDb(), slow, { budgetMs: 40000, clock: () => clockMs, saveProgress: async () => { throw new Error('save boom'); } });
    assert.equal(r2.status, 'completed');
    assert.equal(r2.summary.hasMore, false);
    assert.equal(r2.summary.progressSaveFailed, true);
  } finally { console.error = orig; }
});

test('ensureKwProgressColumn adds only when missing, tolerates 1060, rethrows others', async () => {
  const mk = (rows, alterErr) => { const calls = []; return { calls, query: async (sql) => { calls.push(sql); if (/ALTER/.test(sql) && alterErr) throw alterErr; return [rows, []]; } }; };
  let pool = mk([]);
  await ensureKwProgressColumn(pool);
  assert.ok(pool.calls.some((s) => /ALTER TABLE project_keyword_settings ADD COLUMN kw_progress JSON NULL/.test(s)));
  pool = mk([{ COLUMN_NAME: 'kw_progress' }]);
  await ensureKwProgressColumn(pool);
  assert.ok(!pool.calls.some((s) => /ALTER/.test(s)));
  await assert.doesNotReject(ensureKwProgressColumn(mk([], Object.assign(new Error('dup'), { errno: 1060 }))));
  await assert.rejects(ensureKwProgressColumn(mk([], Object.assign(new Error('denied'), { code: 'X' }))), /denied/);
  await assert.doesNotReject(ensureKwProgressColumn(null));
});

test('kw_progress is not exposed by the settings getter and is mirrored in mysql_tables.sql', async () => {
  const { getKwSettings } = await import('../functions/_lib/kw-settings.js');
  const db = { query: async () => [], insert: async () => ({}), update: async () => ({}),
    queryOne: async (sql) => (/FROM project_keyword_settings/.test(sql)
      ? { brand_variations: '[]', decline_pct: 40, kw_progress: '{"secret":1}', kwProgress: 'x' } : { project_id: 'p1' }) };
  const out = await getKwSettings(1, 'p1', db);
  assert.equal(out.declinePct, 40);
  assert.ok(!('kw_progress' in out) && !('kwProgress' in out));
  assert.ok(!JSON.stringify(out).includes('secret'));
  const sql = readFileSync(new URL('../mysql_tables.sql', import.meta.url), 'utf8');
  assert.match(sql, /`kw_progress` json DEFAULT NULL/);
});
