import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  resolveWindow, buildPredicate, escapeLike, listKeywords, keywordCounts, dashboardSummary,
  relevanceDetail, setOverride, getSettings, saveSettings, deriveSyncState, dateStr, VISIBLE_SQL, LOST_SQL
} from '../functions/_lib/keyword-intelligence.js';
import { keywordHash } from '../functions/_lib/kw-relevance.js';

const NOW = new Date('2026-11-11T10:00:00Z');
const flat = (s) => s.replace(/\s+/g, ' ').trim();

/** rules: [[regex, result | (sql, params) => result]] matched in order against the flattened SQL. */
function fakeDb(rules = [], { owned = true } = {}) {
  const calls = [];
  const run = (kind, dflt) => async (sql, params = []) => {
    const text = flat(sql);
    calls.push({ kind, sql: text, params });
    if (/FROM user_projects/.test(text)) return kind === 'queryOne' ? (owned ? { project_id: 'p1' } : null) : [];
    for (const [re, res] of rules) {
      if (re.test(text)) return typeof res === 'function' ? res(text, params) : res;
    }
    return dflt;
  };
  return { calls, query: run('query', []), queryOne: run('queryOne', null), insert: run('insert', { insertId: 1 }), update: run('update', { affectedRows: 1 }) };
}

const detailRow = (id, over = {}) => ({
  keyword_id: id, keyword: `kw ${id}`, clicks: 5, impressions: 100, ctr: 5, position: 8, prev_clicks: 0, prev_impressions: 0,
  prev_ctr: 0, prev_position: 0, top_page: '/a', prev_top_page: null, last_seen_date: '2026-11-01', is_new: 1, is_lost: 0,
  is_declining: 0, is_low_hanging: 0, visible: 1, rank_score: 90 - id, is_branded: 0, relevance_score: 85,
  relevance_category: 'highly_relevant', relevance_reason: 'secret reason', override_state: null, first_observed: '2026-10-20', ...over
});

const listRules = (ids, total, extra = []) => [
  [/^SELECT COUNT\(\*\) AS n FROM project_keyword_rollups r/, { n: total }],
  [/^SELECT r\.keyword_id AS keyword_id FROM/, ids.map((id) => ({ keyword_id: id }))],
  [/^SELECT r\.keyword_id AS keyword_id, r\.clicks/, ids.map((id) => detailRow(id))],
  [/AS vis FROM project_keyword_rollups r JOIN/, { n: total, vis: total }],
  ...extra
];

test('resolveWindow: standard ranges map to windowFor', () => {
  const w = resolveWindow({ range: '28d' }, NOW);
  assert.equal(w.kind, 'standard');
  assert.equal(w.windowDays, 28);
  assert.equal(w.end, '2026-11-08');
  assert.equal(resolveWindow({}, NOW).windowDays, 28);
  assert.equal(resolveWindow({ range: '3m' }, NOW).windowDays, 90);
  assert.equal(resolveWindow({ range: '6m' }, NOW).windowDays, 180);
  assert.equal(resolveWindow({ range: '12m' }, NOW).windowDays, 365);
  assert.equal(resolveWindow({ range: '7d' }, NOW).windowDays, 7);
});

test('resolveWindow: custom range validation', () => {
  const ok = resolveWindow({ range: 'custom', from: '2026-10-01', to: '2026-10-10' }, NOW);
  assert.equal(ok.kind, 'custom');
  assert.equal(ok.prevEnd, '2026-09-30');
  assert.equal(ok.prevStart, '2026-09-21');
  assert.equal(resolveWindow({ from: '2026-10-01', to: '2026-10-10' }, NOW).kind, 'custom');
  const bad = (o) => assert.throws(() => resolveWindow(o, NOW), (e) => e.status === 400);
  bad({ range: 'custom' });
  bad({ range: 'custom', from: '2026-10-10', to: '2026-10-01' });
  bad({ range: 'custom', from: '2025-01-01', to: '2026-10-01' }); // > 400 days
  bad({ range: 'custom', from: '2026-10-01', to: '2026-11-10' }); // inside the 3-day lag
  bad({ range: 'custom', from: '2026-02-30', to: '2026-03-02' });
  bad({ range: 'custom', from: 'yesterday', to: 'today' });
  bad({ range: '5y' });
});

test('buildPredicate: stale exclusion, default visibility, scope, escaping', () => {
  const p = buildPredicate({ kind: 'new', windowDays: 28, userId: 7, projectId: 'p1', q: '50%_off!' });
  assert.match(p.where, /\(r\.impressions > 0 OR r\.prev_impressions > 0\)/);
  assert.match(p.where, /r\.visible = 1/);
  assert.match(p.where, /r\.is_new = 1/);
  assert.match(p.where, /r\.user_id = \? AND r\.project_id = \? AND r\.window_days = \?/);
  assert.deepEqual(p.params.slice(0, 5), [7, 'p1', 28, 7, 'p1']);
  assert.equal(p.params.at(-1), '%50!%!_off!!%');
  assert.equal(escapeLike('a_b%c!'), 'a!_b!%c!!');
  assert.match(buildPredicate({ kind: 'lost', windowDays: 28, userId: 1, projectId: 'p' }).where, /\(r\.is_lost = 1 AND r\.impressions = 0\) OR \(r\.is_declining = 1 AND r\.impressions > 0\)/);
  assert.doesNotMatch(buildPredicate({ kind: 'all', relevance: 'all', windowDays: 28, userId: 1, projectId: 'p' }).where, /visible/);
  assert.throws(() => buildPredicate({ kind: 'nope' }), (e) => e.status === 400);
});

test('listKeywords: list and count use the identical WHERE text and params', async () => {
  const db = fakeDb(listRules([1, 2], 2));
  await listKeywords(7, 'p1', 'low-hanging', { now: NOW, brand: 'branded', q: 'shoes' }, 'user', db);
  const count = db.calls.find((c) => /^SELECT COUNT\(\*\) AS n FROM project_keyword_rollups r/.test(c.sql));
  const ids = db.calls.find((c) => /^SELECT r\.keyword_id AS keyword_id FROM/.test(c.sql));
  const where = (s) => s.slice(s.indexOf(' WHERE ') + 7).replace(/ ORDER BY.*$/, '');
  assert.equal(where(count.sql), where(ids.sql));
  assert.deepEqual(count.params, ids.params);
  assert.match(where(count.sql), /r\.is_low_hanging = 1/);
  assert.match(where(count.sql), /k\.is_branded = 1/);
});

test('listKeywords: returns only available rows when fewer than 8 are relevant, no admin fields for users', async () => {
  const db = fakeDb(listRules([1, 2, 3], 3));
  const res = await listKeywords(7, 'p1', 'new', { now: NOW }, 'user', db);
  assert.equal(res.rows.length, 3);
  assert.equal(res.total, 3);
  assert.equal(res.limit, 10);
  assert.equal(res.syncState, 'ready');
  for (const r of res.rows) {
    assert.ok(!('relevanceReason' in r));
    assert.ok(!('overrideState' in r));
    assert.ok(!('flags' in r));
    assert.equal(r.lostStatus, null);
  }
  assert.deepEqual(res.rows.map((r) => r.keywordId), [1, 2, 3]);
  assert.equal(res.rows[0].firstObserved, '2026-10-20');
});

test('listKeywords: admin sees reason + override state', async () => {
  const db = fakeDb(listRules([1], 1));
  const res = await listKeywords(7, 'p1', 'new', { now: NOW }, 'admin', db);
  assert.equal(res.rows[0].relevanceReason, 'secret reason');
  assert.equal(res.rows[0].overrideState, null);
});

test('hidden relevance categories: non-admin 403, admin allowed', async () => {
  const db = fakeDb(listRules([], 0));
  for (const rel of ['all', 'irrelevant', 'needs_review', 'overridden', 'partially_relevant']) {
    await assert.rejects(listKeywords(7, 'p1', 'all', { now: NOW, relevance: rel }, 'user', db), (e) => e.status === 403);
    await assert.rejects(keywordCounts(7, 'p1', { now: NOW, relevance: rel }, 'user', db), (e) => e.status === 403);
  }
  await assert.rejects(listKeywords(7, 'p1', 'all', { now: NOW, relevance: 'bogus' }, 'admin', db), (e) => e.status === 400);
  const res = await listKeywords(7, 'p1', 'all', { now: NOW, relevance: 'needs_review' }, 'admin', db);
  assert.equal(res.total, 0);
  const sql = db.calls.find((c) => /^SELECT COUNT\(\*\) AS n FROM/.test(c.sql)).sql;
  assert.doesNotMatch(sql, /r\.visible = 1/);
  assert.match(sql, /k\.relevance_category IS NULL/);
});

test('sort whitelist, direction and tiebreak', async () => {
  const db = fakeDb(listRules([1], 1));
  await listKeywords(7, 'p1', 'new', { now: NOW }, 'user', db);
  assert.match(db.calls.find((c) => /^SELECT r\.keyword_id AS keyword_id FROM/.test(c.sql)).sql, /ORDER BY r\.rank_score DESC, k\.id ASC LIMIT 10 OFFSET 0$/);
  const db2 = fakeDb(listRules([1], 1));
  await listKeywords(7, 'p1', 'new', { now: NOW, sort: 'position', dir: 'desc' }, 'user', db2);
  assert.match(db2.calls.find((c) => /^SELECT r\.keyword_id AS keyword_id FROM/.test(c.sql)).sql, /ORDER BY r\.impressions = 0 ASC, r\.position DESC, k\.id ASC/);
  for (const sort of ['rank_score; DROP TABLE x', 'first_observed_at', 'top_page']) {
    await assert.rejects(listKeywords(7, 'p1', 'new', { now: NOW, sort }, 'user', fakeDb(listRules([], 0))), (e) => e.status === 400);
  }
  // first_observed is not offered for low-hanging
  await assert.rejects(listKeywords(7, 'p1', 'low-hanging', { now: NOW, sort: 'first_observed' }, 'user', fakeDb(listRules([], 0))), (e) => e.status === 400);
  await assert.rejects(listKeywords(7, 'p1', 'new', { now: NOW, dir: 'sideways' }, 'user', fakeDb(listRules([], 0))), (e) => e.status === 400);
});

test('limit/offset: default from settings, clamps, validation', async () => {
  const lim = async (opts) => {
    const db = fakeDb(listRules([1], 100));
    const res = await listKeywords(7, 'p1', 'new', { now: NOW, ...opts }, 'user', db);
    return { res, sql: db.calls.find((c) => /^SELECT r\.keyword_id AS keyword_id FROM/.test(c.sql))?.sql };
  };
  assert.equal((await lim({})).res.limit, 10);
  assert.equal((await lim({ limit: '500' })).res.limit, 100);
  assert.equal((await lim({ limit: '0' })).res.limit, 1);
  assert.match((await lim({ limit: '25', offset: '5' })).sql, /LIMIT 25 OFFSET 5$/);
  await assert.rejects(lim({ limit: 'abc' }), (e) => e.status === 400);
  await assert.rejects(lim({ offset: '-1' }), (e) => e.status === 400);
  await assert.rejects(lim({ offset: '9007199254740993' }), (e) => e.status === 400);
  await assert.rejects(lim({ offset: '1.5' }), (e) => e.status === 400);
  await assert.rejects(lim({ q: 'x'.repeat(81) }), (e) => e.status === 400);
  await assert.rejects(lim({ brand: 'maybe' }), (e) => e.status === 400);
  // an offset beyond the total skips the page query entirely
  const db = fakeDb(listRules([1], 3));
  const res = await listKeywords(7, 'p1', 'new', { now: NOW, offset: '50' }, 'user', db);
  assert.equal(res.rows.length, 0);
  assert.equal(res.total, 3);
});

test('every page stays reachable past 10,000 keywords', async () => {
  const db = fakeDb(listRules([1], 25000));
  const res = await listKeywords(7, 'p1', 'new', { now: NOW, limit: '100', offset: '24900' }, 'user', db);
  assert.equal(res.total, 25000);
  assert.equal(res.rows.length, 1);
  assert.match(db.calls.find((c) => /^SELECT r\.keyword_id AS keyword_id FROM/.test(c.sql)).sql, /LIMIT 100 OFFSET 24900$/);
});

test('custom range reads every query, in bounded IN-list batches', async () => {
  const names = Array.from({ length: 1203 }, (_, i) => `shoe model ${i}`);
  const kwByHash = new Map(names.map((q, i) => [keywordHash(q), { id: i + 1, keyword: q }]));
  const db = fakeDb([
    [/^SELECT query COLLATE utf8mb4_bin AS q, SUM\(impressions\) AS imp/, names.map((q) => ({ q, imp: 100 }))],
    [/SUM\(CASE WHEN snapshot_date BETWEEN \? AND \? THEN clicks/, (sql, params) => params.slice(16).map((q) => ({ q, c_clicks: 1, c_imp: 100, c_pw: 600, p_clicks: 0, p_imp: 0, p_pw: 0 }))],
    [/GROUP BY query COLLATE utf8mb4_bin, page_url/, []],
    [/AS first_date/, (sql, params) => params.slice(3).map((q) => ({ q, first_date: '2026-10-05', last_date: '2026-10-09' }))],
    [/FROM project_keywords WHERE user_id = \? AND project_id = \? AND keyword_hash IN/, (sql, params) => params.slice(2).map((h) => ({
      ...kwByHash.get(h), keyword_hash: h, relevance_score: 90, relevance_category: 'highly_relevant', override_state: null, is_branded: 0, first_observed: '2026-10-05'
    }))],
    [/ORDER BY snapshot_date (ASC|DESC) LIMIT 1/, { d: '2026-10-09' }]
  ]);
  const res = await listKeywords(7, 'p1', 'all', { now: NOW, range: 'custom', from: '2026-10-01', to: '2026-10-10', limit: '100', offset: '1200' }, 'user', db);
  assert.equal(res.total, 1203);
  assert.equal(res.rows.length, 3);
  assert.equal(res.window.capped, false);
  assert.doesNotMatch(db.calls.find((c) => /SUM\(impressions\) AS imp/.test(c.sql)).sql, /LIMIT/);
  const inLists = db.calls.map((c) => (c.sql.match(/ IN \(([?, ]+)\)/) || [])[1]).filter(Boolean).map((list) => list.split(',').length);
  assert.ok(inLists.length && Math.max(...inLists) <= 500, `IN lists: ${inLists}`);
});

test('q is passed as a bound, escaped LIKE param', async () => {
  const db = fakeDb(listRules([1], 1));
  await listKeywords(7, 'p1', 'all', { now: NOW, q: "100%_o'ff" }, 'user', db);
  const c = db.calls.find((x) => /^SELECT COUNT\(\*\) AS n FROM/.test(x.sql));
  assert.match(c.sql, /k\.keyword LIKE \? ESCAPE '!'/);
  assert.equal(c.params.at(-1), "%100!%!_o'ff%");
  assert.ok(!c.sql.includes("o'ff"));
});

test('counts: one conditional-aggregate query, no LIMIT, same predicate pieces, independent of limit', async () => {
  const db = fakeDb([
    [/^SELECT SUM\(r\.is_new\)/, { n_new: 12, n_low: 30, n_lost: 4, n_decl: 6, n_lost_total: 10, n_total: 80, n_high: 20, n_branded: 5, n_nonbranded: 75 }],
    [/SUM\(r\.position \* r\.impressions\) AS pw/, { clicks: 100, impressions: 5000, pw: 40000, v_clicks: 80, v_impressions: 3000, v_pw: 21000 }],
    [/AS vis FROM project_keyword_rollups r JOIN/, { n: 80, vis: 80 }]
  ]);
  const res = await keywordCounts(7, 'p1', { now: NOW, limit: '5', offset: '9999' }, 'user', db);
  assert.deepEqual(res.counts, { new: 12, lowHanging: 30, lost: 4, declining: 6, lostTotal: 10, totalRelevant: 80, highlyRelevant: 20, branded: 5, nonBranded: 75 });
  const agg = db.calls.find((c) => /^SELECT SUM\(r\.is_new\)/.test(c.sql));
  assert.doesNotMatch(agg.sql, /LIMIT/);
  const pred = buildPredicate({ kind: 'all', windowDays: 28, userId: 7, projectId: 'p1' });
  assert.ok(agg.sql.endsWith(`WHERE ${pred.where}`));
  assert.deepEqual(agg.params, pred.params);
  assert.equal(res.totals.scope, 'all_keywords');
  assert.equal(res.totals.impressions, 5000);
  assert.equal(res.totals.position, 8); // impression-weighted: 40000 / 5000
  assert.equal(res.totals.ctr, 2);
  assert.equal(res.relevantTotals.scope, 'visible_keywords');
  assert.equal(res.relevantTotals.impressions, 3000);
});

test('dashboardSummary: top uses the dashboard predicate, <= default limit, rows carry kinds, user-safe', async () => {
  const db = fakeDb([
    [/^SELECT r\.keyword_id AS keyword_id FROM/, [{ keyword_id: 2 }, { keyword_id: 1 }]],
    [/^SELECT r\.keyword_id AS keyword_id, r\.clicks/, [detailRow(1, { is_new: 0, is_low_hanging: 1 }), detailRow(2, { is_new: 0, is_lost: 1, impressions: 0, prev_impressions: 200 })]],
    [/^SELECT SUM\(r\.is_new\)/, { n_new: 0, n_low: 1, n_lost: 1, n_decl: 0, n_lost_total: 1, n_total: 2, n_high: 2, n_branded: 0, n_nonbranded: 2 }],
    [/AS vis FROM project_keyword_rollups r JOIN/, { n: 2, vis: 2 }]
  ]);
  const res = await dashboardSummary(7, 'p1', { now: NOW }, db);
  assert.deepEqual(res.top.map((r) => r.keywordId), [2, 1]);
  assert.deepEqual(res.top[0].kinds, ['lost']);
  assert.deepEqual(res.top[1].kinds, ['low-hanging']);
  assert.equal(res.top[0].lostStatus, 'lost');
  assert.ok(!('relevanceReason' in res.top[0]));
  const q = db.calls.find((c) => /^SELECT r\.keyword_id AS keyword_id FROM/.test(c.sql));
  assert.ok(q.sql.includes(`(r.is_new = 1 OR r.is_low_hanging = 1 OR ${LOST_SQL})`));
  assert.match(q.sql, /LIMIT 10$/);
  assert.equal(res.counts.lowHanging, 1);
  assert.equal(res.syncState, 'ready');
});

test('lost list exposes lostStatus lost|declining', async () => {
  const db = fakeDb(listRules([1, 2], 2).map(([re, r]) => (String(re).includes('r\\.clicks')
    ? [re, [detailRow(1, { is_new: 0, is_lost: 1, impressions: 0, prev_impressions: 300 }), detailRow(2, { is_new: 0, is_declining: 1, impressions: 40, prev_impressions: 300 })]] : [re, r])));
  const res = await listKeywords(7, 'p1', 'lost', { now: NOW }, 'user', db);
  assert.deepEqual(res.rows.map((r) => r.lostStatus), ['lost', 'declining']);
});

test('ownership: a project the user does not own is a 404 everywhere and no data query runs', async () => {
  const db = fakeDb([], { owned: false });
  await assert.rejects(listKeywords(7, 'other', 'new', { now: NOW }, 'user', db), (e) => e.status === 404);
  await assert.rejects(keywordCounts(7, 'other', { now: NOW }, 'user', db), (e) => e.status === 404);
  await assert.rejects(dashboardSummary(7, 'other', { now: NOW }, db), (e) => e.status === 404);
  await assert.rejects(getSettings(7, 'other', 'user', db), (e) => e.status === 404);
  await assert.rejects(relevanceDetail(7, 'other', 1, 'admin', db), (e) => e.status === 404);
  await assert.rejects(setOverride(7, 'other', 1, 'relevant', { role: 'admin', actorId: 7 }, db), (e) => e.status === 404);
  assert.ok(!db.calls.some((c) => /project_keyword_rollups|project_keywords/.test(c.sql)));
  assert.ok(db.calls.some((c) => /FROM user_projects WHERE user_id = \? AND project_id = \?/.test(c.sql)));
});

test('syncState derivation table', async () => {
  let resumeAt = '2026-11-11 09:00:00';
  const mk = ({ conn = { id: 1 }, lastRun = null, running = null, resume = null, hist = null, pendingCounts = { total: 10, pending: 0 } }) => fakeDb([
    [/FROM gsc_connections/, conn],
    [/ORDER BY sr\.id DESC LIMIT 1$/, lastRun],
    [/FROM project_sync_runs WHERE/, running],
    [/FROM project_sync_settings/, resume ? { resume_scope: resume, updated_at: resumeAt } : null],
    [/FROM gsc_history/, hist],
    [/AS pending/, pendingCounts]
  ]);
  const st = async (stats, over) => (await deriveSyncState(mk(over), 7, 'p1', stats, NOW)).syncState;
  assert.equal(await st({ rollupRows: 0, visibleRows: 0 }, { conn: null }), 'no_gsc');
  assert.equal(await st({ rollupRows: 0, visibleRows: 0 }, { lastRun: { summary: JSON.stringify({ skipped: 'not_connected' }) } }), 'no_gsc');
  assert.equal(await st({ rollupRows: 0, visibleRows: 0 }, { running: { id: 9 } }), 'syncing');
  assert.equal(await st({ rollupRows: 0, visibleRows: 0 }, { resume: 'crawl,keywords' }), 'syncing');
  assert.equal(await st({ rollupRows: 0, visibleRows: 0 }, { hist: { n: 1 } }), 'syncing');
  assert.equal(await st({ rollupRows: 0, visibleRows: 0 }, {}), 'no_data');
  assert.equal(await st({ rollupRows: 5, visibleRows: 3 }, {}), 'ready');
  const withRun = await deriveSyncState(mk({ running: { id: 1 } }), 7, 'p1', { rollupRows: 5, visibleRows: 3 }, NOW);
  assert.deepEqual(withRun, { syncState: 'ready', syncing: true });
  assert.equal(await st({ rollupRows: 5, visibleRows: 0 }, { running: { id: 9 } }), 'syncing'); // never "no relevant" while syncing
  // any unclassified keyword in the window keeps the empty state transient; none -> no_relevant
  assert.equal(await st({ rollupRows: 5, visibleRows: 0 }, { pendingCounts: { total: 10, pending: 6 } }), 'pending_classification');
  assert.equal(await st({ rollupRows: 5, visibleRows: 0 }, { pendingCounts: { total: 10, pending: 1 } }), 'pending_classification');
  assert.equal(await st({ rollupRows: 5, visibleRows: 0 }, { pendingCounts: { total: 10, pending: 0 } }), 'no_relevant');
  // stale resume_scope (> 24 h old) must not keep the project syncing
  resumeAt = '2026-11-09 09:00:00';
  assert.equal(await st({ rollupRows: 0, visibleRows: 0 }, { resume: 'keywords' }), 'no_data');
  assert.equal(await st({ rollupRows: 5, visibleRows: 0 }, { resume: 'gsc' }), 'no_relevant');
});

test('syncState: a queued first sync (enabled schedule, never ran) reads as syncing, not "no data yet"', async () => {
  const mk = (settings) => fakeDb([
    [/FROM gsc_connections/, { id: 1 }],
    [/ORDER BY sr.id DESC LIMIT 1$/, null],
    [/FROM project_sync_runs WHERE/, null],
    [/FROM project_sync_settings/, settings],
    [/FROM gsc_history/, null]
  ]);
  const stats = { rollupRows: 0, visibleRows: 0 };
  assert.deepEqual(await deriveSyncState(mk({ enabled: 1, last_run_at: null, resume_scope: null }), 7, 'p1', stats, NOW), { syncState: 'syncing', syncing: true });
  // a schedule that already ran once, or a disabled one, keeps the plain empty state
  assert.equal((await deriveSyncState(mk({ enabled: 1, last_run_at: '2026-11-10 00:00:00' }), 7, 'p1', stats, NOW)).syncState, 'no_data');
  assert.equal((await deriveSyncState(mk({ enabled: 0, last_run_at: null }), 7, 'p1', stats, NOW)).syncState, 'no_data');
  assert.equal((await deriveSyncState(mk(null), 7, 'p1', stats, NOW)).syncState, 'no_data');
});

test('syncing run lookup is bound (stale cutoff) and lastSyncedAt is the latest completed gsc run as ISO', async () => {
  const db = fakeDb([
    ...listRules([1], 1).filter(([re]) => !String(re).includes('project_sync_source_runs')),
    [/sr\.status = 'completed'/, [{ finished_at: '2026-11-11 09:00:00', summary: '{"skipped":"not_connected"}' }, { finished_at: '2026-11-11 08:00:00', summary: '{}' }]]
  ]);
  const res = await listKeywords(7, 'p1', 'new', { now: NOW }, 'user', db);
  assert.equal(res.lastSyncedAt, '2026-11-11T08:00:00.000Z');
});

test('custom range: window validation surfaces as 400 and a valid one reads gsc_history bounded', async () => {
  const db = fakeDb([]);
  await assert.rejects(listKeywords(7, 'p1', 'new', { now: NOW, range: 'custom', from: '2026-10-10', to: '2026-10-01' }, 'user', db), (e) => e.status === 400);
  const db2 = fakeDb([
    [/^SELECT query COLLATE utf8mb4_bin AS q, SUM\(impressions\) AS imp/, []],
    [/FROM project_keyword_rollups\s+WHERE user_id/, { n: 0, vis: 0 }]
  ]);
  const res = await listKeywords(7, 'p1', 'new', { now: NOW, range: 'custom', from: '2026-10-01', to: '2026-10-10' }, 'user', db2);
  assert.equal(res.window.kind, 'custom');
  assert.equal(res.total, 0);
  const cand = db2.calls.find((c) => /SUM\(impressions\) AS imp/.test(c.sql));
  assert.doesNotMatch(cand.sql, /LIMIT/);
  assert.equal(cand.params[2], '2026-09-21'); // candidates span the previous + current window
});

test('custom range: flags/visibility decided in JS with the shared predicate; hidden rows excluded', async () => {
  const gh = (clicks, imp) => ({ c_clicks: clicks, c_imp: imp, c_pw: imp * 6, p_clicks: 0, p_imp: 0, p_pw: 0 });
  const mkDb = () => fakeDb([
    [/^SELECT query COLLATE utf8mb4_bin AS q, SUM\(impressions\) AS imp/, [{ q: 'blue shoes', imp: 500 }, { q: 'spam thing', imp: 400 }]],
    [/SUM\(CASE WHEN snapshot_date BETWEEN \? AND \? THEN clicks/, [{ q: 'blue shoes', ...gh(10, 500) }, { q: 'spam thing', ...gh(1, 400) }]],
    [/GROUP BY query COLLATE utf8mb4_bin, page_url/, [{ q: 'blue shoes', page: '/shoes', c_imp: 500, p_imp: 0 }]],
    [/MIN\(snapshot_date\), '%Y-%m-%d'\) AS first_date/, [{ q: 'blue shoes', first_date: '2026-10-05', last_date: '2026-10-09' }, { q: 'spam thing', first_date: '2026-10-05', last_date: '2026-10-09' }]],
    [/FROM project_keywords WHERE user_id = \? AND project_id = \? AND keyword_hash IN/, (sql, params) => params.slice(2).map((h, i) => ({
      id: i + 1, keyword_hash: h, keyword: i === 0 ? 'blue shoes' : 'spam thing', relevance_score: i === 0 ? 90 : 10,
      relevance_category: i === 0 ? 'highly_relevant' : 'irrelevant', relevance_reason: 'r', override_state: null, is_branded: 0, first_observed: '2026-10-05'
    }))],
    [/ORDER BY snapshot_date (ASC|DESC) LIMIT 1/, { d: '2026-10-09' }],
    [/FROM project_keyword_rollups\s+WHERE user_id/, { n: 1, vis: 1 }]
  ]);
  const opts = { now: NOW, range: 'custom', from: '2026-10-01', to: '2026-10-10' };
  const res = await listKeywords(7, 'p1', 'all', opts, 'user', mkDb());
  assert.equal(res.total, 1);
  assert.equal(res.rows[0].keyword, 'blue shoes');
  assert.equal(res.rows[0].position, 6);
  assert.equal(res.rows[0].topPage, '/shoes');
  const admin = await listKeywords(7, 'p1', 'all', { ...opts, relevance: 'all' }, 'admin', mkDb());
  assert.equal(admin.total, 2);
  const counts = await keywordCounts(7, 'p1', opts, 'user', mkDb());
  assert.equal(counts.counts.totalRelevant, 1);
});

test('override flow: admin only, numeric actor, delegates to the scoped override writer', async () => {
  const kw = { id: 5, keyword: 'k', relevance_score: 30, relevance_category: 'irrelevant', override_state: null };
  const db = fakeDb([[/FROM project_keywords WHERE id = \? AND user_id = \? AND project_id = \? LIMIT 1/, kw]]);
  await assert.rejects(setOverride(7, 'p1', 5, 'relevant', { role: 'user', actorId: 7 }, db), (e) => e.status === 403);
  await assert.rejects(setOverride(7, 'p1', 5, 'relevant', { role: 'admin', actorId: 'abc' }, db), (e) => e.status === 403);
  await assert.rejects(setOverride(7, 'p1', 5, 'maybe', { role: 'admin', actorId: 7 }, db), (e) => e.status === 400);
  await assert.rejects(setOverride(7, 'p1', 'x', 'relevant', { role: 'admin', actorId: 7 }, db), (e) => e.status === 400);
  assert.ok(!db.calls.some((c) => c.kind === 'update'));
  const res = await setOverride(7, 'p1', 5, 'relevant', { role: 'admin', actorId: 7 }, db);
  assert.equal(res.override_state, 'relevant');
  assert.equal(res.visible, true);
  const upd = db.calls.find((c) => /UPDATE project_keywords SET override_state/.test(c.sql));
  assert.equal(upd.params[0], 'relevant');
  assert.equal(upd.params[1], 7);
  assert.ok(db.calls.some((c) => /UPDATE project_keyword_rollups SET visible/.test(c.sql)));
  const cleared = await setOverride(7, 'p1', 5, null, { role: 'admin', actorId: 7 }, db);
  assert.equal(cleared.visible, false);
});

test('relevanceDetail: admin only, returns <= 20 log rows', async () => {
  const db = fakeDb([
    [/FROM project_keywords WHERE id = \?/, { id: 5, keyword: 'k', relevance_score: 55, relevance_category: 'partially_relevant', relevance_reason: 'why', relevance_method: 'ai', relevance_version: 2, classified_at: '2026-11-01 00:00:00', override_state: null, is_branded: 0 }],
    [/FROM project_keyword_relevance_log/, Array.from({ length: 25 }, (_, i) => ({ old_category: null, new_category: 'x', method: 'ai', actor: null, created_at: '2026-11-01 00:00:00', old_score: null, new_score: i }))]
  ]);
  await assert.rejects(relevanceDetail(7, 'p1', 5, 'user', db), (e) => e.status === 403);
  const d = await relevanceDetail(7, 'p1', 5, 'admin', db);
  assert.equal(d.reason, 'why');
  assert.equal(d.category, 'partially_relevant');
  assert.equal(d.visible, false);
  assert.equal(d.log.length, 20);
  assert.match(db.calls.find((c) => /relevance_log/.test(c.sql)).sql, /LIMIT 20$/);
  await assert.rejects(relevanceDetail(7, 'p1', 0, 'admin', db), (e) => e.status === 400);
  const miss = fakeDb([]);
  await assert.rejects(relevanceDetail(7, 'p1', 99, 'admin', miss), (e) => e.status === 404);
});

test('settings: read for owners (users get only defaultLimit), save is admin only with 400 on invalid', async () => {
  const db = fakeDb([]);
  const s = await getSettings(7, 'p1', 'admin', db);
  assert.equal(s.defaultLimit, 10);
  assert.ok('brandVariations' in s);
  assert.deepEqual(await getSettings(7, 'p1', 'user', db), { defaultLimit: 10 });
  await assert.rejects(saveSettings(7, 'p1', { defaultLimit: 20 }, 'user', db), (e) => e.status === 403);
  await assert.rejects(saveSettings(7, 'p1', { defaultLimit: 999 }, 'admin', db), (e) => e.status === 400);
  const saved = await saveSettings(7, 'p1', { defaultLimit: 20 }, 'admin', db);
  assert.equal(saved.defaultLimit, 20);
  await assert.rejects(saveSettings(7, 'p1', { defaultLimit: 20 }, 'admin', fakeDb([], { owned: false })), (e) => e.status === 404);
});

test('source scan: service SQL never compares user_projects strings across tables and binds user_projects only by params', () => {
  const src = fs.readFileSync(new URL('../functions/_lib/keyword-intelligence.js', import.meta.url), 'utf8');
  const mentions = src.match(/[^\n]*user_projects[^\n]*/g) || [];
  for (const m of mentions) {
    if (/^\s*(\*|\/\/)/.test(m)) continue;
    assert.match(m, /FROM user_projects WHERE user_id = \? AND project_id = \? LIMIT 1/);
  }
  assert.ok(!/JOIN user_projects/i.test(src));
});

// ---------- review fixes (I1-I4, M1-M8) ----------

/**
 * Custom-range fake. rows: [{ q, c: {clicks, imp}, p: {clicks, imp}, first, last, cat, score, override, branded }]
 * `last` is what the (window-end bounded) observed query returns.
 */
function customFake(rows, { minDate = '2026-06-01', maxDate = '2026-11-08', runStatus = 'completed', extra = [] } = {}) {
  return fakeDb([
    [/^SELECT query COLLATE utf8mb4_bin AS q, SUM\(impressions\) AS imp/, rows.map((r) => ({ q: r.q, imp: r.c.imp + r.p.imp }))],
    [/SUM\(CASE WHEN snapshot_date BETWEEN \? AND \? THEN clicks/, rows.map((r) => ({
      q: r.q, c_clicks: r.c.clicks, c_imp: r.c.imp, c_pw: r.c.imp * (r.pos ?? 6), p_clicks: r.p.clicks, p_imp: r.p.imp, p_pw: r.p.imp * 6
    }))],
    [/GROUP BY query COLLATE utf8mb4_bin, page_url/, []],
    [/AS first_date/, rows.map((r) => ({ q: r.q, first_date: r.first, last_date: r.last }))],
    [/FROM project_keywords WHERE user_id = \? AND project_id = \? AND keyword_hash IN/, (sql, params) => params.slice(2).map((h, i) => ({
      id: i + 1, keyword_hash: h, keyword: rows[i].q, relevance_score: rows[i].score ?? 90, relevance_category: rows[i].cat === undefined ? 'highly_relevant' : rows[i].cat,
      relevance_reason: 'why', override_state: rows[i].override ?? null, is_branded: rows[i].branded ? 1 : 0, first_observed: rows[i].first
    }))],
    [/ORDER BY snapshot_date ASC LIMIT 1/, { d: minDate }],
    [/ORDER BY snapshot_date DESC LIMIT 1/, { d: maxDate }],
    [/SELECT sr\.status AS status, sr\.summary AS summary/, { status: runStatus, summary: '{}' }],
    [/AS vis FROM project_keyword_rollups r JOIN/, { n: rows.length, vis: rows.length }],
    [/SUM\(clicks\) AS clicks, SUM\(impressions\) AS impressions, SUM\(position \* impressions\) AS pw\s*FROM gsc_history/, { clicks: 10, impressions: 1000, pw: 6000 }],
    ...extra
  ]);
}
const HIST = { range: 'custom', from: '2026-10-01', to: '2026-10-10' };
const kwRow = (q, o = {}) => ({ q, c: { clicks: 0, imp: 0 }, p: { clicks: 0, imp: 0 }, first: '2026-06-02', last: '2026-10-05', ...o });

test('I1: DATETIME values go through fromSqlUtc (a LOCAL-built Date maps to the same UTC wall clock)', async () => {
  const local = (y, mo, d, h, mi, s) => new Date(y, mo, d, h, mi, s); // what mysql2 builds in the process zone
  const db = fakeDb([
    ...listRules([1], 1),
    [/sr\.status = 'completed'/, [{ finished_at: local(2026, 10, 11, 8, 0, 0), summary: '{}' }]]
  ]);
  const res = await listKeywords(7, 'p1', 'new', { now: NOW }, 'user', db);
  assert.equal(res.lastSyncedAt, '2026-11-11T08:00:00.000Z');
  const det = fakeDb([
    [/FROM project_keywords WHERE id = \?/, { id: 5, keyword: 'k', relevance_score: 55, relevance_category: 'relevant', relevance_reason: 'why', relevance_method: 'ai', relevance_version: 2,
      classified_at: local(2026, 10, 1, 3, 4, 5), override_state: 'relevant', override_by: 1, override_at: local(2026, 10, 2, 23, 30, 0), is_branded: 0 }],
    [/FROM project_keyword_relevance_log/, [{ created_at: local(2026, 9, 31, 0, 0, 1), method: 'manual' }]]
  ]);
  const d = await relevanceDetail(7, 'p1', 5, 'admin', det);
  assert.equal(d.classifiedAt, '2026-11-01T03:04:05.000Z');
  assert.equal(d.override.at, '2026-11-02T23:30:00.000Z');
  assert.equal(d.log[0].at, '2026-10-31T00:00:01.000Z');
  assert.equal(d.override.by, 1);
});

test('I1: DATE columns stay YYYY-MM-DD for strings and for mysql2 Date objects', async () => {
  assert.equal(dateStr('2026-10-20'), '2026-10-20');
  assert.equal(dateStr('2026-10-20T00:00:00.000Z'), '2026-10-20');
  assert.equal(dateStr(new Date(2026, 9, 20)), '2026-10-20'); // local midnight
  assert.equal(dateStr(null), null);
  assert.equal(dateStr(new Date('nope')), null);
  const db = fakeDb(listRules([1], 1).map(([re, r]) => (String(re).includes('r\\.clicks')
    ? [re, [detailRow(1, { last_seen_date: new Date(2026, 10, 1), first_observed: new Date(2026, 9, 20) })]] : [re, r])));
  const res = await listKeywords(7, 'p1', 'new', { now: NOW }, 'user', db);
  assert.equal(res.rows[0].lastSeenDate, '2026-11-01');
  assert.equal(res.rows[0].firstObserved, '2026-10-20');
});

test('I2: custom range lastSeen is bounded by the window end - a keyword that returned later is still lost in the old range', async () => {
  const db = customFake([kwRow('blue shoes', { p: { clicks: 20, imp: 500 }, last: '2026-09-30' })]); // back in Nov, but not by Oct 10
  const res = await listKeywords(7, 'p1', 'lost', { now: NOW, ...HIST }, 'user', db);
  assert.equal(res.total, 1);
  assert.equal(res.rows[0].lostStatus, 'lost');
  assert.equal(res.rows[0].lastSeenDate, '2026-09-30');
  const obs = db.calls.find((c) => /AS first_date/.test(c.sql));
  assert.match(obs.sql, /MAX\(CASE WHEN snapshot_date <= \? THEN snapshot_date END\)/);
  assert.equal(obs.params[0], '2026-10-10');
  // historical range: the run-coverage check is not consulted (history is final)
  assert.ok(!db.calls.some((c) => /SELECT sr\.status AS status/.test(c.sql)));
});

test('I2: a recent custom range requires a completed gsc run before new/lost flags are produced', async () => {
  const recent = { range: 'custom', from: '2026-11-01', to: '2026-11-08' };
  const newKw = kwRow('fresh kw', { c: { clicks: 5, imp: 300 }, first: '2026-11-02', last: '2026-11-08' });
  const failed = customFake([newKw], { runStatus: 'failed' });
  assert.equal((await listKeywords(7, 'p1', 'new', { now: NOW, ...recent }, 'user', failed)).total, 0);
  assert.ok(failed.calls.some((c) => /SELECT sr\.status AS status/.test(c.sql)));
  const ok = customFake([newKw], { runStatus: 'completed' });
  assert.equal((await listKeywords(7, 'p1', 'new', { now: NOW, ...recent }, 'user', ok)).total, 1);
});

test('I3: every visible-only query carries the fail-closed visibility predicate', async () => {
  const db = fakeDb([
    ...listRules([1], 1),
    [/^SELECT SUM\(r\.is_new\)/, { n_new: 1, n_low: 0, n_lost: 0, n_decl: 0, n_lost_total: 0, n_total: 1, n_high: 1, n_branded: 0, n_nonbranded: 1 }],
    [/AS pw/, { clicks: 1, impressions: 10, pw: 50, v_clicks: 1, v_impressions: 10, v_pw: 50 }]
  ]);
  await listKeywords(7, 'p1', 'new', { now: NOW }, 'user', db);
  await keywordCounts(7, 'p1', { now: NOW }, 'user', db);
  await dashboardSummary(7, 'p1', { now: NOW }, db);
  const isRollupQuery = (c) => /FROM project_keyword_rollups r JOIN/.test(c.sql);
  const rollupQueries = db.calls.filter(isRollupQuery);
  assert.ok(rollupQueries.length >= 8);
  for (const c of rollupQueries) {
    if (/^SELECT r\.keyword_id AS keyword_id, r\.clicks/.test(c.sql)) continue; // keyed detail read (ids already filtered)
    assert.ok(c.sql.includes(VISIBLE_SQL), `missing visibility predicate: ${c.sql.slice(0, 80)}`);
  }
  assert.ok(VISIBLE_SQL.includes("k.override_state = 'relevant'") && VISIBLE_SQL.includes("IN ('highly_relevant', 'relevant', 'needs_review')"));
  // admin "all" view is the only way to drop it
  const adminDb = fakeDb(listRules([1], 1));
  await listKeywords(7, 'p1', 'all', { now: NOW, relevance: 'all' }, 'admin', adminDb);
  assert.ok(!adminDb.calls.find((c) => /^SELECT COUNT\(\*\) AS n FROM/.test(c.sql)).sql.includes(VISIBLE_SQL));
});

test('I3/M2: custom range visibility is override-first; non-admins only see effective relevance', async () => {
  const rows = [
    kwRow('ov relevant', { c: { clicks: 1, imp: 100 }, cat: 'irrelevant', score: 20, override: 'relevant' }),
    kwRow('ov irrelevant', { c: { clicks: 1, imp: 100 }, cat: 'relevant', score: 90, override: 'irrelevant' }),
    kwRow('hidden cat', { c: { clicks: 1, imp: 100 }, cat: 'irrelevant', score: 10 }),
    kwRow('partial', { c: { clicks: 1, imp: 100 }, cat: 'partially_relevant', score: 50 }),
    kwRow('plain', { c: { clicks: 1, imp: 100 }, cat: 'highly_relevant', score: 95 })
  ];
  const res = await listKeywords(7, 'p1', 'all', { now: NOW, ...HIST, sort: 'keyword' }, 'user', customFake(rows));
  assert.deepEqual(res.rows.map((r) => r.keyword), ['ov relevant', 'plain']);
  const ov = res.rows[0];
  assert.equal(ov.relevanceCategory, 'relevant');
  assert.equal(ov.relevanceScore, 20);
  assert.ok(!('relevanceReason' in ov) && !('overrideState' in ov));
  assert.equal(res.rows[1].relevanceCategory, 'highly_relevant');
  const counts = await keywordCounts(7, 'p1', { now: NOW, ...HIST }, 'user', customFake(rows));
  assert.equal(counts.counts.totalRelevant, 2);
  assert.equal(counts.relevantTotals.impressions, 200);
  const admin = await listKeywords(7, 'p1', 'all', { now: NOW, ...HIST, relevance: 'all' }, 'admin', customFake(rows));
  assert.equal(admin.total, 5);
});

test('I4: counts equal the list totals for the same data and window (new, low-hanging, lost = lost + declining)', async () => {
  const rows = [
    kwRow('new one', { c: { clicks: 30, imp: 300 }, first: '2026-10-03', last: '2026-10-09', pos: 2 }),
    kwRow('low one', { c: { clicks: 0, imp: 200 }, p: { clicks: 0, imp: 200 }, first: '2026-07-01', last: '2026-10-09', pos: 6 }),
    kwRow('gone', { p: { clicks: 9, imp: 300 }, last: '2026-09-28' }),
    kwRow('fading', { c: { clicks: 1, imp: 40 }, p: { clicks: 9, imp: 300 }, last: '2026-10-09', pos: 2 })
  ];
  const opts = { now: NOW, ...HIST };
  const mk = () => customFake(rows);
  const counts = await keywordCounts(7, 'p1', opts, 'user', mk());
  const total = async (kind) => (await listKeywords(7, 'p1', kind, opts, 'user', mk())).total;
  assert.equal(counts.counts.new, 1);
  assert.equal(await total('new'), counts.counts.new);
  assert.equal(counts.counts.lowHanging, 1);
  assert.equal(await total('low-hanging'), counts.counts.lowHanging);
  assert.equal(counts.counts.lost, 1);
  assert.equal(counts.counts.declining, 1);
  assert.equal(counts.counts.lostTotal, 2);
  assert.equal(await total('lost'), counts.counts.lostTotal);
  const lost = await listKeywords(7, 'p1', 'lost', opts, 'user', mk());
  assert.deepEqual(lost.rows.map((r) => r.lostStatus).sort(), ['declining', 'lost']);
  // standard path: the count expression is the very same LOST_SQL the list predicate uses
  const sdb = fakeDb([
    [/^SELECT SUM\(r\.is_new\)/, { n_new: 0 }],
    [/AS pw/, {}],
    [/AS vis FROM/, { n: 1, vis: 1 }]
  ]);
  await keywordCounts(7, 'p1', { now: NOW }, 'user', sdb);
  const agg = sdb.calls.find((c) => /^SELECT SUM\(r\.is_new\)/.test(c.sql));
  assert.ok(agg.sql.includes(`SUM(CASE WHEN ${LOST_SQL} THEN 1 ELSE 0 END) AS n_lost_total`));
  assert.ok(buildPredicate({ kind: 'lost', windowDays: 28, userId: 7, projectId: 'p1' }).where.includes(LOST_SQL));
});

test('I4: dashboardSummary loads context and the custom aggregation once, top and counts derive from it', async () => {
  const rows = [
    kwRow('new one', { c: { clicks: 30, imp: 300 }, first: '2026-10-03', last: '2026-10-09', pos: 2 }),
    kwRow('gone', { p: { clicks: 9, imp: 300 }, last: '2026-09-28' })
  ];
  const db = customFake(rows);
  const res = await dashboardSummary(7, 'p1', { now: NOW, ...HIST }, db);
  const single = customFake(rows);
  await keywordCounts(7, 'p1', { now: NOW, ...HIST }, 'user', single);
  const ownership = (d) => d.calls.filter((c) => /FROM user_projects/.test(c.sql)).length;
  assert.equal(ownership(db), ownership(single)); // one context load, same as a single call
  assert.equal(db.calls.filter((c) => /AS imp FROM gsc_history/.test(c.sql)).length, 1);
  assert.equal(db.calls.filter((c) => /AS first_date/.test(c.sql)).length, 1);
  assert.deepEqual(res.top.map((r) => r.keyword).sort(), ['gone', 'new one']);
  assert.equal(res.counts.new, 1);
  assert.equal(res.counts.lostTotal, 1);
  assert.deepEqual(res.top.find((r) => r.keyword === 'gone').kinds, ['lost']);
  assert.equal(res.window.kind, 'custom');
});

test('M6: position sort puts rows without impressions last, in SQL and for custom ranges', async () => {
  const db = fakeDb(listRules([1], 1));
  await listKeywords(7, 'p1', 'lost', { now: NOW, sort: 'position', dir: 'asc' }, 'user', db);
  assert.match(db.calls.find((c) => /^SELECT r\.keyword_id AS keyword_id FROM/.test(c.sql)).sql, /ORDER BY r\.impressions = 0 ASC, r\.position ASC, k\.id ASC/);
  const rows = [kwRow('zero', { p: { clicks: 1, imp: 100 }, last: '2026-09-28' }), kwRow('six', { c: { clicks: 1, imp: 100 }, pos: 6 }), kwRow('two', { c: { clicks: 1, imp: 100 }, pos: 2 })];
  for (const dir of ['asc', 'desc']) {
    const res = await listKeywords(7, 'p1', 'all', { now: NOW, ...HIST, sort: 'position', dir }, 'user', customFake(rows));
    assert.equal(res.rows.at(-1).keyword, 'zero');
  }
});

test('M7: both window shapes expose windowDays, days and capped', async () => {
  const std = resolveWindow({ range: '3m' }, NOW);
  assert.deepEqual([std.windowDays, std.days, std.capped], [90, 90, false]);
  const cus = resolveWindow(HIST, NOW);
  assert.deepEqual([cus.windowDays, cus.days, cus.capped], [null, 10, false]);
  const res = await keywordCounts(7, 'p1', { now: NOW, ...HIST }, 'user', customFake([kwRow('a', { c: { clicks: 1, imp: 10 } })]));
  assert.equal(res.window.capped, false);
  assert.equal(res.window.days, 10);
});

test('syncState: a site missing from Search Console is "no_property"; a just-added project with no sync attempt yet is "syncing"', async () => {
  const mk = ({ lastRun = null, age = null, settings = { enabled: 0, last_run_at: '2026-11-10 00:00:00' } } = {}) => {
    const db = fakeDb([
      [/FROM gsc_connections/, { id: 1 }],
      [/ORDER BY sr\.id DESC LIMIT 1$/, lastRun],
      [/FROM project_sync_runs WHERE/, null],
      [/FROM project_sync_settings/, settings],
      [/FROM gsc_history/, null]
    ]);
    const base = db.queryOne;
    db.queryOne = (sql, params) => (/TIMESTAMPDIFF/.test(String(sql)) ? Promise.resolve(age === null ? null : { age }) : base(sql, params));
    return db;
  };
  const stats = { rollupRows: 0, visibleRows: 0 };
  const noProperty = { summary: JSON.stringify({ code: 'GSC_SITE_NOT_FOUND' }) };
  assert.deepEqual(await deriveSyncState(mk({ lastRun: noProperty }), 7, 'p1', stats, NOW), { syncState: 'no_property', syncing: false });
  // another kind of earlier failure stays the plain empty state
  assert.equal((await deriveSyncState(mk({ lastRun: { summary: JSON.stringify({ code: 'GSC_API_ERROR' }) } }), 7, 'p1', stats, NOW)).syncState, 'no_data');
  // created 3 minutes ago, nothing attempted yet (settings row not seeded yet): loading, so the page keeps polling
  assert.deepEqual(await deriveSyncState(mk({ age: 3, settings: null }), 7, 'p1', stats, NOW), { syncState: 'syncing', syncing: true });
  // an old project with no sync attempt keeps the plain empty state; so does an unknown age
  assert.equal((await deriveSyncState(mk({ age: 600, settings: null }), 7, 'p1', stats, NOW)).syncState, 'no_data');
  assert.equal((await deriveSyncState(mk({ settings: null }), 7, 'p1', stats, NOW)).syncState, 'no_data');
  // a running sync always wins over "no property" is covered above; real data wins over everything
  assert.equal((await deriveSyncState(mk({ lastRun: noProperty }), 7, 'p1', { rollupRows: 5, visibleRows: 3 }, NOW)).syncState, 'ready');
});
