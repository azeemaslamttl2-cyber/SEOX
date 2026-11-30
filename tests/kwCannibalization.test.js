import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyCannibalization, listCannibalization, normalizeUrl, __clearCannibalizationCache, CANNIBALIZATION_MIN_IMPRESSIONS, normalizeCannibalizationOptions,
  CANDIDATE_CAP, CACHE_MAX_ENTRIES, IN_CHUNK, MIN_PAGE_IMPRESSIONS, DOMINANT_SHARE, POSSIBLE_SHARE, LIKELY_SHARE, LIKELY_POSITION_GAP
} from '../functions/_lib/kw-cannibalization.js';
import { keywordHash } from '../functions/_lib/kw-relevance.js';

beforeEach(() => __clearCannibalizationCache());

const NOW = new Date('2026-11-11T10:00:00Z');
const flat = (s) => s.replace(/\s+/g, ' ').trim();
const A = 'https://x.com/a';
const B = 'https://x.com/b';
const C = 'https://x.com/c/deep';

function fakeDb(rules = [], { owned = true } = {}) {
  const calls = [];
  const run = (kind, dflt) => async (sql, params = []) => {
    const text = flat(sql);
    calls.push({ kind, sql: text, params });
    if (/FROM user_projects/.test(text)) return kind === 'queryOne' ? (owned ? { project_id: 'p1' } : null) : [];
    for (const [re, res] of rules) if (re.test(text)) return typeof res === 'function' ? res(text, params) : res;
    return dflt;
  };
  return { calls, query: run('query', []), queryOne: run('queryOne', null), insert: run('insert', { insertId: 1 }), update: run('update', { affectedRows: 1 }) };
}

const cand = (q, imp, pages = 2) => ({ q, imp, pages });
const kwRow = (q, over = {}) => ({ id: 10, keyword_hash: keywordHash(q), keyword: q, relevance_score: 85, relevance_category: 'highly_relevant', relevance_reason: 'secret', override_state: null, ...over });
const pageRow = (q, page, c, p = {}) => ({ q, page, c_clicks: c.clicks ?? 0, c_imp: c.imp, c_pw: (c.pos ?? 5) * c.imp, p_clicks: p.clicks ?? 0, p_imp: p.imp ?? 0, p_pw: (p.pos ?? 5) * (p.imp ?? 0) });

const rules = ({ cands = [], kws = [], pages = [], visible = 1 } = {}) => [
  [/\) t GROUP BY q HAVING/, cands],
  [/FROM project_keywords WHERE user_id/, kws],
  [/AS vis FROM project_keyword_rollups r JOIN/, { n: visible, vis: visible }],
  [/FROM gsc_history WHERE project_id = \? AND user_id = \? AND snapshot_date BETWEEN \? AND \? AND page_url IS NOT NULL/, pages]
];

// ---------- classification ----------

const pg = (url, impressions, position = 5, clicks = 0) => ({ url, impressions, position, clicks });

test('constants are the documented thresholds', () => {
  assert.deepEqual([MIN_PAGE_IMPRESSIONS, DOMINANT_SHARE, POSSIBLE_SHARE, LIKELY_SHARE, LIKELY_POSITION_GAP], [5, 0.8, 0.2, 0.3, 3]);
});

test('classify: fewer than 2 eligible pages is not a candidate', () => {
  assert.equal(classifyCannibalization([pg(A, 100)], []).candidate, false);
  assert.equal(classifyCannibalization([pg(A, 100), pg(B, 4)], []).candidate, false);
  assert.equal(classifyCannibalization([pg(A, 100), pg(B, 5)], []).candidate, true);
  assert.equal(classifyCannibalization([], []).candidate, false);
});

test('classify: dominant page (>= 80%) is normal', () => {
  const r = classifyCannibalization([pg(A, 80, 3), pg(B, 20, 3.5)], []);
  assert.equal(r.status, 'normal');
  assert.match(r.reason, /80%/);
  assert.equal(classifyCannibalization([pg(A, 79, 3), pg(B, 21, 3.5)], []).status, 'possible'); // 79/21, positions within 3 but second < 30%
});

test('classify: different URL depth with leader >= 70% is normal; same depth is not', () => {
  assert.equal(classifyCannibalization([pg(A, 75, 3), pg(C, 25, 3)], []).status, 'normal');
  assert.equal(classifyCannibalization([pg(A, 75, 3), pg(B, 25, 3)], []).status, 'possible');
  // leader below 70% at different depth is still judged on shares
  assert.equal(classifyCannibalization([pg(A, 60, 3), pg(C, 40, 3)], []).status, 'likely');
});

test('classify: likely boundaries (30% each, 3 positions apart)', () => {
  assert.equal(classifyCannibalization([pg(A, 70, 3), pg(B, 30, 6)], []).status, 'likely'); // 30% and gap exactly 3
  assert.equal(classifyCannibalization([pg(A, 71, 3), pg(B, 29, 4)], []).status, 'possible'); // second just under 30%
  assert.equal(classifyCannibalization([pg(A, 60, 3), pg(B, 40, 6.1)], []).status, 'possible'); // gap 3.1, no flip
  assert.equal(classifyCannibalization([pg(A, 50, 3), pg(B, 50, 4)], []).status, 'likely');
});

test('classify: possible boundary at 20% each', () => {
  assert.equal(classifyCannibalization([pg(A, 80, 3), pg(B, 20, 3)], []).status, 'normal'); // leader 80%
  assert.equal(classifyCannibalization([pg(A, 60, 3), pg(B, 20, 30), pg(C, 20, 30)], []).status, 'possible');
  assert.equal(classifyCannibalization([pg(A, 62, 3), pg(B, 19, 3), pg(C, 19, 3)], []).status, 'normal'); // second 19%
});

test('classify: leader flip makes far-apart positions likely', () => {
  const cur = [pg(A, 55, 3), pg(B, 45, 12)];
  assert.equal(classifyCannibalization(cur, []).status, 'possible');
  assert.equal(classifyCannibalization(cur, [pg(A, 90), pg(B, 10)]).status, 'possible'); // same leader
  const flip = classifyCannibalization(cur, [pg(B, 90), pg(A, 10)]);
  assert.equal(flip.status, 'likely');
  assert.equal(flip.flipped, true);
  assert.equal(flip.prevLeaderUrl, B);
  assert.match(flip.reason, /changed/);
  // previous leader below the per-page minimum does not count as a flip
  assert.equal(classifyCannibalization(cur, [pg(B, 4)]).status, 'possible');
});

test('classify: never flags every multi-URL query', () => {
  const statuses = [
    [pg(A, 95), pg(B, 5)], [pg(A, 85), pg(B, 15)], [pg(A, 60), pg(B, 40)], [pg(A, 70), pg(B, 30)]
  ].map((p) => classifyCannibalization(p, []).status);
  assert.ok(statuses.includes('normal'));
  assert.ok(statuses.includes('likely') || statuses.includes('possible'));
});

test('classify: tiny incidental pages dilute shares of the total', () => {
  // A 60, B 30, 10 noise pages of 1 -> total 100; B has 30% -> likely only with close positions
  const noise = Array.from({ length: 10 }, (_, i) => pg(`https://x.com/n${i}`, 1, 40));
  assert.equal(classifyCannibalization([pg(A, 60, 3), pg(B, 30, 4), ...noise], []).status, 'likely');
});

// ---------- options ----------

test('normalizeCannibalizationOptions: whitelist, clamp, admin gating', () => {
  const o = normalizeCannibalizationOptions({}, { isAdmin: false });
  assert.deepEqual([o.limit, o.offset, o.status, o.sort, o.relevance, o.minImpressions], [10, 0, 'all', 'severity', 'default', CANNIBALIZATION_MIN_IMPRESSIONS]);
  assert.equal(CANNIBALIZATION_MIN_IMPRESSIONS, 20);
  assert.equal(normalizeCannibalizationOptions({ limit: '9999' }).limit, 100);
  assert.equal(normalizeCannibalizationOptions({ limit: '0' }).limit, 1);
  assert.throws(() => normalizeCannibalizationOptions({ limit: 'x' }), (e) => e.status === 400);
  assert.throws(() => normalizeCannibalizationOptions({ offset: -1 }), (e) => e.status === 400);
  assert.throws(() => normalizeCannibalizationOptions({ status: 'bad' }), (e) => e.status === 400);
  assert.throws(() => normalizeCannibalizationOptions({ sort: 'rank; DROP' }), (e) => e.status === 400);
  assert.throws(() => normalizeCannibalizationOptions({ q: 'x'.repeat(81) }), (e) => e.status === 400);
  assert.throws(() => normalizeCannibalizationOptions({ relevance: 'all' }, { isAdmin: false }), (e) => e.status === 403);
  assert.throws(() => normalizeCannibalizationOptions({ relevance: 'bogus' }, { isAdmin: true }), (e) => e.status === 400);
  assert.equal(normalizeCannibalizationOptions({ relevance: 'all' }, { isAdmin: true }).relevance, 'all');
  assert.equal(normalizeCannibalizationOptions({ minImpressions: '5' }).minImpressions, 5);
});

// ---------- service ----------

test('listCannibalization: candidate SQL and per-page SQL shape and params', async () => {
  const db = fakeDb(rules({
    cands: [cand('running shoes', 500)],
    kws: [kwRow('running shoes')],
    pages: [pageRow('running shoes', A, { imp: 300, clicks: 9, pos: 4 }), pageRow('running shoes', B, { imp: 200, clicks: 3, pos: 5 })]
  }));
  const res = await listCannibalization(7, 'p1', { range: '28d', q: 'run_%' }, { isAdmin: false, db, now: NOW });
  const c = db.calls.find((x) => /HAVING/.test(x.sql));
  assert.match(c.sql, /GROUP BY query COLLATE utf8mb4_bin, page_url HAVING SUM\(impressions\) >= \?\) t GROUP BY q HAVING COUNT\(\*\) >= 2 AND SUM\(imp\) >= \? ORDER BY imp DESC LIMIT 300$/);
  assert.match(c.sql, /page_url IS NOT NULL AND query LIKE \? ESCAPE '!' GROUP BY/);
  assert.match(c.sql, /project_id = \? AND user_id = \? AND snapshot_date BETWEEN \? AND \?/);
  assert.match(c.sql, /query LIKE \? ESCAPE '!'/);
  assert.deepEqual(c.params, ['p1', '7', '2026-10-12', '2026-11-08', '%run!_!%%', 5, 20]);
  assert.ok(!/ORDER BY.*JSON/i.test(c.sql));
  const p = db.calls.find((x) => /AS c_clicks/.test(x.sql));
  assert.match(p.sql, /SUM\(position \* impressions\)|SUM\(CASE WHEN snapshot_date BETWEEN \? AND \? THEN position \* impressions ELSE 0 END\)/);
  assert.match(p.sql, /GROUP BY query COLLATE utf8mb4_bin, page_url$/);
  assert.deepEqual(p.params.slice(0, 6), ['2026-10-12', '2026-11-08', '2026-10-12', '2026-11-08', '2026-10-12', '2026-11-08']);
  assert.deepEqual(p.params.slice(6, 12), ['2026-09-14', '2026-10-11', '2026-09-14', '2026-10-11', '2026-09-14', '2026-10-11']);
  assert.deepEqual(p.params.slice(12), ['p1', '7', '2026-09-14', '2026-11-08', 'running shoes']);
  assert.equal(res.rows.length, 1);
  assert.equal(res.total, 1);
});

test('listCannibalization: row shape, shares, weighted position, previous window', async () => {
  const db = fakeDb(rules({
    cands: [cand('shoes', 500)],
    kws: [kwRow('shoes')],
    pages: [
      pageRow('shoes', A, { imp: 300, clicks: 9, pos: 4 }, { imp: 100, clicks: 2, pos: 6 }),
      pageRow('shoes', B, { imp: 200, clicks: 3, pos: 6 }, { imp: 400, clicks: 5, pos: 5 })
    ]
  }));
  const { rows, syncState, window } = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  const r = rows[0];
  assert.equal(r.keyword, 'shoes');
  assert.equal(r.keywordId, 10);
  assert.equal(r.totalImpressions, 500);
  assert.equal(r.totalClicks, 12);
  assert.equal(r.pageCount, 2);
  assert.deepEqual(r.pages.map((p) => p.url), [A, B]);
  assert.equal(r.pages[0].impressionShare, 60);
  assert.equal(r.pages[0].ctr, 3); // 9 / 300 * 100
  assert.equal(r.pages[0].position, 4);
  assert.equal(r.position, 4.8); // (300*4 + 200*6) / 500
  assert.equal(r.previous.totalImpressions, 500);
  assert.equal(r.previous.totalClicks, 7);
  assert.equal(r.previous.position, 5.2); // (100*6 + 400*5) / 500
  assert.equal(r.previous.positionChange, -0.4);
  assert.equal(r.previous.leaderUrl, B);
  assert.equal(r.previous.leaderChanged, true);
  assert.equal(r.status, 'likely'); // 60/40, gap 2
  assert.ok(r.reason);
  assert.equal(syncState, 'ready');
  assert.equal(window.capped, false);
});

test('listCannibalization: leader flip with far-apart positions is likely', async () => {
  const db = fakeDb(rules({
    cands: [cand('k', 500)], kws: [kwRow('k')],
    pages: [pageRow('k', A, { imp: 300, pos: 3 }, { imp: 50, pos: 9 }), pageRow('k', B, { imp: 250, pos: 15 }, { imp: 400, pos: 4 })]
  }));
  const { rows } = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.equal(rows[0].status, 'likely');
  assert.equal(rows[0].previous.leaderChanged, true);
});

test('listCannibalization: single-page-with-impressions queries are excluded; sorted by severity then impressions', async () => {
  const db = fakeDb(rules({
    cands: [cand('big normal', 9000), cand('likely small', 100), cand('possible mid', 400), cand('one page', 800)],
    kws: ['big normal', 'likely small', 'possible mid', 'one page'].map((q, i) => kwRow(q, { id: i + 1 })),
    pages: [
      pageRow('big normal', A, { imp: 8500, pos: 2 }), pageRow('big normal', B, { imp: 500, pos: 9 }),
      pageRow('likely small', A, { imp: 50, pos: 4 }), pageRow('likely small', B, { imp: 50, pos: 5 }),
      pageRow('possible mid', A, { imp: 300, pos: 3 }), pageRow('possible mid', B, { imp: 100, pos: 20 }),
      pageRow('one page', A, { imp: 800, pos: 3 }), pageRow('one page', B, { imp: 2, pos: 30 })
    ]
  }));
  const { rows, total } = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.deepEqual(rows.map((r) => r.keyword), ['likely small', 'possible mid', 'big normal']);
  assert.deepEqual(rows.map((r) => r.status), ['likely', 'possible', 'normal']);
  assert.equal(total, 3);
  const f = await listCannibalization(7, 'p1', { status: 'normal' }, { db, now: NOW });
  assert.deepEqual(f.rows.map((r) => r.keyword), ['big normal']);
  assert.equal(f.total, 1);
  const s = await listCannibalization(7, 'p1', { sort: 'impressions' }, { db, now: NOW });
  assert.equal(s.rows[0].keyword, 'big normal');
});

test('listCannibalization: paging uses limit/offset over the filtered set', async () => {
  const qs = Array.from({ length: 12 }, (_, i) => `kw ${i}`);
  const db = fakeDb(rules({
    cands: qs.map((q, i) => cand(q, 1000 - i)), kws: qs.map((q, i) => kwRow(q, { id: i + 1 })),
    pages: qs.flatMap((q, i) => [pageRow(q, A, { imp: 500 - i, pos: 3 }), pageRow(q, B, { imp: 400, pos: 4 })])
  }));
  const a = await listCannibalization(7, 'p1', { limit: 5, offset: 10 }, { db, now: NOW });
  assert.equal(a.total, 12);
  assert.equal(a.rows.length, 2);
  assert.equal(a.limit, 5);
  assert.equal(a.offset, 10);
  assert.equal((await listCannibalization(7, 'p1', { limit: 500 }, { db, now: NOW })).limit, 100);
  assert.equal((await listCannibalization(7, 'p1', {}, { db, now: NOW })).rows.length, 10);
});

test('listCannibalization: default shows visible keywords only; unclassified and hidden are dropped before the page read', async () => {
  const db = fakeDb(rules({
    cands: [cand('vis', 900), cand('hidden', 800), cand('overridden ok', 700), cand('unclassified', 600), cand('overridden bad', 500)],
    kws: [
      kwRow('vis', { id: 1 }), kwRow('hidden', { id: 2, relevance_category: 'irrelevant' }),
      kwRow('overridden ok', { id: 3, relevance_category: 'irrelevant', override_state: 'relevant' }),
      kwRow('overridden bad', { id: 5, override_state: 'irrelevant' })
    ],
    pages: ['vis', 'overridden ok'].flatMap((q) => [pageRow(q, A, { imp: 100, pos: 3 }), pageRow(q, B, { imp: 90, pos: 4 })])
  }));
  const { rows } = await listCannibalization(7, 'p1', {}, { isAdmin: false, db, now: NOW });
  assert.deepEqual(rows.map((r) => r.keyword).sort(), ['overridden ok', 'vis']);
  const pageCall = db.calls.find((c) => /AS c_clicks/.test(c.sql));
  assert.deepEqual(pageCall.params.slice(16).sort(), ['overridden ok', 'vis']);
  for (const r of rows) {
    assert.ok(!('relevanceReason' in r));
    assert.ok(!('overrideState' in r));
    assert.ok(['relevant', 'highly_relevant'].includes(r.relevanceCategory));
  }
});

test('listCannibalization: admin relevance=all includes hidden and exposes admin fields; non-admin gets 403', async () => {
  const mk = () => fakeDb(rules({
    cands: [cand('hidden', 800), cand('unclassified', 600)],
    kws: [kwRow('hidden', { id: 2, relevance_category: 'irrelevant' })],
    pages: ['hidden', 'unclassified'].flatMap((q) => [pageRow(q, A, { imp: 100, pos: 3 }), pageRow(q, B, { imp: 90, pos: 4 })])
  }));
  const db = mk();
  await assert.rejects(listCannibalization(7, 'p1', { relevance: 'all' }, { isAdmin: false, db, now: NOW }), (e) => e.status === 403);
  assert.ok(!db.calls.some((c) => /HAVING/.test(c.sql)), 'rejected before the heavy reads');
  const admin = await listCannibalization(7, 'p1', { relevance: 'all' }, { isAdmin: true, db: mk(), now: NOW });
  assert.equal(admin.rows.length, 2);
  const hidden = admin.rows.find((r) => r.keyword === 'hidden');
  assert.equal(hidden.relevanceCategory, 'irrelevant');
  assert.equal(hidden.relevanceReason, 'secret');
  const irr = await listCannibalization(7, 'p1', { relevance: 'irrelevant' }, { isAdmin: true, db: mk(), now: NOW });
  assert.deepEqual(irr.rows.map((r) => r.keyword), ['hidden']);
});

test('listCannibalization: ownership - unknown project is 404 and no gsc_history is read', async () => {
  const db = fakeDb(rules(), { owned: false });
  await assert.rejects(listCannibalization(7, 'p1', {}, { db, now: NOW }), (e) => e.status === 404);
  assert.ok(!db.calls.some((c) => /gsc_history/.test(c.sql)));
  const own = db.calls.find((c) => /FROM user_projects/.test(c.sql));
  assert.deepEqual(own.params, [7, 'p1']);
  await assert.rejects(listCannibalization('abc', 'p1', {}, { db: fakeDb(rules()), now: NOW }), (e) => e.status === 401);
  await assert.rejects(listCannibalization(7, '', {}, { db: fakeDb(rules()), now: NOW }), (e) => e.status === 400);
});

test('listCannibalization: every statement is scoped by project and user (String for gsc_history, Number for kw tables)', async () => {
  const db = fakeDb(rules({ cands: [cand('k', 500)], kws: [kwRow('k')], pages: [pageRow('k', A, { imp: 100 }), pageRow('k', B, { imp: 100 })] }));
  await listCannibalization(7, 'p1', {}, { db, now: NOW });
  for (const c of db.calls.filter((x) => /FROM gsc_history/.test(x.sql))) {
    assert.match(c.sql, /project_id = \? AND user_id = \?/);
    assert.ok(c.params.includes('p1') && c.params.includes('7'));
    assert.ok(!c.params.includes(7));
  }
  const kw = db.calls.find((x) => /FROM project_keywords WHERE/.test(x.sql));
  assert.deepEqual(kw.params.slice(0, 2), [7, 'p1']);
  assert.equal(kw.params[2], keywordHash('k'));
});

test('listCannibalization: window - custom range, cap flag, minImpressions override', async () => {
  const many = Array.from({ length: CANDIDATE_CAP }, (_, i) => cand(`q${i}`, 1000 - i));
  const db = fakeDb(rules({ cands: many, kws: [], pages: [] }));
  const res = await listCannibalization(7, 'p1', { range: 'custom', from: '2026-10-01', to: '2026-10-10', minImpressions: 5 }, { db, now: NOW });
  assert.equal(res.window.capped, true);
  assert.equal(res.window.kind, 'custom');
  const c = db.calls.find((x) => /HAVING/.test(x.sql));
  assert.deepEqual(c.params, ['p1', '7', '2026-10-01', '2026-10-10', 5, 5]);
  const rollup = db.calls.find((x) => /AS vis FROM project_keyword_rollups/.test(x.sql));
  assert.equal(rollup.params[2], 365);
  await assert.rejects(listCannibalization(7, 'p1', { range: 'custom', from: '2026-10-01', to: '2026-11-10' }, { db: fakeDb(rules()), now: NOW }), (e) => e.status === 400);
});

test('listCannibalization: IN lists are chunked to <= 100 params per statement', async () => {
  const qs = Array.from({ length: 250 }, (_, i) => `kw ${i}`);
  const db = fakeDb(rules({ cands: qs.map((q) => cand(q, 500)), kws: qs.map((q, i) => kwRow(q, { id: i + 1 })), pages: [] }));
  await listCannibalization(7, 'p1', {}, { db, now: NOW });
  const kwCalls = db.calls.filter((x) => /FROM project_keywords WHERE/.test(x.sql));
  const pageCalls = db.calls.filter((x) => /AS c_clicks/.test(x.sql));
  assert.equal(kwCalls.length, 3);
  assert.equal(pageCalls.length, 3);
  for (const c of kwCalls) assert.ok(c.params.length - 2 <= IN_CHUNK);
  for (const c of pageCalls) assert.ok(c.params.length - 16 <= IN_CHUNK);
});

test('listCannibalization: no candidates -> empty rows; sync state comes from the shared derivation', async () => {
  const db = fakeDb(rules({ cands: [], visible: 0 }));
  const res = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.deepEqual(res.rows, []);
  assert.equal(res.total, 0);
  assert.ok(['no_gsc', 'syncing', 'no_data', 'pending_classification', 'no_relevant'].includes(res.syncState));
  assert.ok(!db.calls.some((c) => /AS c_clicks/.test(c.sql)));
});

test('source scan: kw-cannibalization never joins user_projects/users on string columns and never orders JSON', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'functions/_lib/kw-cannibalization.js'), 'utf8');
  assert.ok(!/JOIN\s+user_projects|JOIN\s+users\b|FROM\s+user_projects|,\s*user_projects/i.test(src));
  assert.ok(!/ORDER BY[^`'"]*(summary|json|data)\b/i.test(src));
  const sqls = src.match(/`[^`]*(SELECT|FROM)[^`]*`/g) || [];
  assert.ok(sqls.length >= 3);
  for (const s of sqls) if (/GROUP BY query\b/.test(s)) assert.match(s, /GROUP BY query COLLATE utf8mb4_bin/);
});

// ---------- I1: per-page minimum inside the candidate SQL ----------

test('candidate SQL: inner HAVING carries MIN_PAGE_IMPRESSIONS and params are ordered scope, (like), page min, total min', async () => {
  const db = fakeDb(rules());
  await listCannibalization(7, 'p1', {}, { db, now: NOW });
  const c = db.calls.find((x) => /\) t GROUP BY q HAVING/.test(x.sql));
  assert.deepEqual(c.params, ['p1', '7', '2026-10-12', '2026-11-08', MIN_PAGE_IMPRESSIONS, 20]);
  assert.equal(c.sql.match(/\?/g).length, c.params.length);
  assert.match(c.sql, /^SELECT q, SUM\(imp\) AS imp, COUNT\(\*\) AS pages FROM \(SELECT query COLLATE utf8mb4_bin AS q, page_url, SUM\(impressions\) AS imp FROM gsc_history/);
  const db2 = fakeDb(rules());
  await listCannibalization(7, 'p1', { q: 'abc', minImpressions: 100 }, { db: db2, now: NOW });
  const c2 = db2.calls.find((x) => /\) t GROUP BY q HAVING/.test(x.sql));
  assert.deepEqual(c2.params.slice(4), ['%abc%', MIN_PAGE_IMPRESSIONS, 100]);
});

test('noise pages (1-4 impressions) of head queries no longer crowd out mid-volume cases', async () => {
  // Emulates the SQL semantics of CANDIDATE_SQL over a small dataset (inner per-page HAVING, outer HAVING, cap).
  const data = [];
  for (let h = 0; h < 400; h++) { // 400 head queries: one big page + many noise pages
    data.push({ q: `head ${h}`, page: A, imp: 5000 - h });
    for (let n = 0; n < 40; n++) data.push({ q: `head ${h}`, page: `https://x.com/n${n}`, imp: 2 });
  }
  data.push({ q: 'mid case', page: A, imp: 40 }, { q: 'mid case', page: B, imp: 30 });
  const emulate = (_sql, params) => {
    const [pageMin, totalMin] = params.slice(-2);
    const by = new Map();
    for (const r of data) if (r.imp >= pageMin) { const g = by.get(r.q) || { q: r.q, imp: 0, pages: 0 }; g.imp += r.imp; g.pages += 1; by.set(r.q, g); }
    return [...by.values()].filter((g) => g.pages >= 2 && g.imp >= totalMin).sort((a, b) => b.imp - a.imp).slice(0, CANDIDATE_CAP);
  };
  const db = fakeDb([
    [/\) t GROUP BY q HAVING/, emulate],
    [/FROM project_keywords WHERE user_id/, [kwRow('mid case')]],
    [/AS vis FROM project_keyword_rollups r JOIN/, { n: 1, vis: 1 }],
    [/AS c_clicks/, [pageRow('mid case', A, { imp: 40, pos: 3 }), pageRow('mid case', B, { imp: 30, pos: 4 })]]
  ]);
  const res = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.deepEqual(res.rows.map((r) => r.keyword), ['mid case']);
  assert.equal(res.window.capped, false);
});

// ---------- I2: URL normalisation and flip rules ----------

test('normalizeUrl: scheme, www, case, fragment, tracking params, trailing slash, param order', () => {
  const base = 'https://example.com/shoes';
  assert.equal(normalizeUrl('http://example.com/shoes'), base);
  assert.equal(normalizeUrl('https://www.Example.COM/shoes'), base);
  assert.equal(normalizeUrl('https://example.com/shoes/'), base);
  assert.equal(normalizeUrl('https://example.com/shoes#reviews'), base);
  assert.equal(normalizeUrl('https://example.com/shoes?utm_source=a&utm_medium=b&gclid=1&fbclid=2&msclkid=3&mc_cid=4&mc_eid=5'), base);
  assert.equal(normalizeUrl('https://example.com/shoes?b=2&a=1&utm_campaign=x'), 'https://example.com/shoes?a=1&b=2');
  assert.equal(normalizeUrl('https://example.com/'), 'https://example.com/');
  assert.equal(normalizeUrl('https://example.com'), 'https://example.com/');
  assert.equal(normalizeUrl('https://example.com/Shoes'), 'https://example.com/Shoes'); // path stays case-sensitive
  assert.equal(normalizeUrl('https://example.com/shoes?ref=home'), 'https://example.com/shoes?ref=home'); // only listed params
  assert.equal(normalizeUrl('not a url#frag'), 'not a url');
});

test('classify: flip needs the previous leader to still be a live eligible page; vanished leader is a replacement', () => {
  const cur = [pg(A, 55, 3), pg(B, 45, 12)];
  const swap = classifyCannibalization(cur, [pg(B, 90), pg(A, 10)]);
  assert.equal(swap.status, 'likely');
  assert.equal(swap.flipped, true);
  assert.equal(swap.replaced, false);
  const moved = classifyCannibalization(cur, [pg(C, 90), pg(A, 10)]); // old URL gone
  assert.equal(moved.status, 'possible');
  assert.equal(moved.flipped, false);
  assert.equal(moved.replaced, true);
  assert.match(moved.reason, /URL replaced/);
  // previous window too small to trust (needs >= max(10, 2 * page minimum) impressions)
  assert.equal(classifyCannibalization(cur, [pg(B, 9)]).flipped, false);
  assert.equal(classifyCannibalization(cur, [pg(B, 9)]).replaced, false);
  assert.equal(classifyCannibalization(cur, [pg(B, 10)]).flipped, true);
  // previous leader still present now but no longer eligible: neither a flip nor "replaced" noise on a competing pair
  assert.equal(classifyCannibalization([pg(A, 60, 3), pg(B, 40, 12), pg(C, 3, 4)], [pg(C, 50), pg(A, 5)]).flipped, false);
});

test('listCannibalization: URL variants of one page are merged across both windows; display is the busiest raw URL', async () => {
  const db = fakeDb(rules({
    cands: [cand('k', 500)], kws: [kwRow('k')],
    pages: [
      pageRow('k', 'http://example.com/shoes', { imp: 100, pos: 4 }, { imp: 100, pos: 4 }),
      pageRow('k', 'https://www.example.com/shoes/', { imp: 150, pos: 4 }, { imp: 150, pos: 4 }),
      pageRow('k', 'https://example.com/shoes?utm_source=x', { imp: 50, pos: 4 }, { imp: 50, pos: 4 }),
      pageRow('k', 'https://example.com/boots', { imp: 200, pos: 5 }, { imp: 200, pos: 5 })
    ]
  }));
  const { rows } = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.equal(rows[0].pageCount, 2);
  assert.equal(rows[0].pages.length, 2);
  const shoes = rows[0].pages.find((p) => /shoes/.test(p.url));
  assert.equal(shoes.impressions, 300);
  assert.equal(shoes.url, 'https://www.example.com/shoes/'); // highest-impression raw variant
  assert.equal(rows[0].previous.leaderChanged, false); // same leader once normalised
});

test('listCannibalization: slug-change migration is not likely on flip grounds', async () => {
  const OLD = 'https://x.com/old-slug';
  const db = fakeDb(rules({
    cands: [cand('k', 500)], kws: [kwRow('k')],
    pages: [
      pageRow('k', A, { imp: 300, pos: 3 }, { imp: 40, pos: 3 }),
      pageRow('k', B, { imp: 250, pos: 15 }, { imp: 60, pos: 15 }),
      pageRow('k', OLD, { imp: 0 }, { imp: 400, pos: 3 })
    ]
  }));
  const { rows } = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.equal(rows[0].status, 'possible');
  assert.equal(rows[0].previous.leaderReplaced, true);
  assert.equal(rows[0].previous.leaderChanged, false);
  assert.match(rows[0].reason, /URL replaced/);
});

// ---------- I3: cache ----------

const cacheDb = () => fakeDb(rules({
  cands: [cand('a', 900), cand('b', 800), cand('c', 700)],
  kws: [kwRow('a', { id: 1 }), kwRow('b', { id: 2 }), kwRow('c', { id: 3 })],
  pages: [
    pageRow('a', A, { imp: 100, pos: 3 }), pageRow('a', B, { imp: 90, pos: 4 }), // likely
    pageRow('b', A, { imp: 100, pos: 3 }), pageRow('b', B, { imp: 30, pos: 30 }), // possible (23%)
    pageRow('c', A, { imp: 500, pos: 3 }), pageRow('c', B, { imp: 20, pos: 4 }) // normal
  ]
}));
const heavy = (db) => db.calls.filter((c) => /FROM gsc_history|FROM project_keywords/.test(c.sql)).length;

test('cache: status, sort, offset and limit are served from the cached list without new SQL', async () => {
  const db = cacheDb();
  const first = await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.deepEqual(first.statusCounts, { all: 3, likely: 1, possible: 1, normal: 1 });
  const n = heavy(db);
  assert.ok(n >= 3);
  const likely = await listCannibalization(7, 'p1', { status: 'likely' }, { db, now: NOW });
  assert.deepEqual(likely.rows.map((r) => r.keyword), ['a']);
  assert.equal(likely.total, 1);
  assert.deepEqual(likely.statusCounts, first.statusCounts);
  const paged = await listCannibalization(7, 'p1', { offset: 2, limit: 1, sort: 'keyword' }, { db, now: NOW });
  assert.deepEqual(paged.rows.map((r) => r.keyword), ['c']);
  assert.equal(heavy(db), n, 'no further gsc_history / project_keywords reads');
});

test('cache: never served across users, projects, ranges, search, relevance or admin-ness', async () => {
  const db = cacheDb();
  await listCannibalization(7, 'p1', {}, { db, now: NOW });
  let n = heavy(db);
  const expectMore = async (opts, ctx, uid = 7, pid = 'p1') => {
    await listCannibalization(uid, pid, opts, { db, now: NOW, ...ctx });
    assert.ok(heavy(db) > n, `expected fresh reads for ${JSON.stringify(opts)} ${JSON.stringify(ctx)} user ${uid} ${pid}`);
    n = heavy(db);
  };
  await expectMore({}, {}, 8);
  await expectMore({}, {}, 7, 'p2');
  await expectMore({ range: '7d' }, {});
  await expectMore({ q: 'a' }, {});
  await expectMore({ minImpressions: 1 }, {});
  await expectMore({ relevance: 'all' }, { isAdmin: true });
  await expectMore({}, { isAdmin: true }); // admin view of the default filter is a separate entry
});

test('cache: ownership is still checked on a hit; clear works; entries are bounded', async () => {
  const db = cacheDb();
  await listCannibalization(7, 'p1', {}, { db, now: NOW });
  const stranger = fakeDb(rules(), { owned: false });
  await assert.rejects(listCannibalization(7, 'p1', {}, { db: stranger, now: NOW }), (e) => e.status === 404);
  const n = heavy(db);
  __clearCannibalizationCache();
  await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.ok(heavy(db) > n);
  // oldest entries are evicted beyond CACHE_MAX_ENTRIES: the first key must be re-read after 50 other keys
  for (let i = 0; i < CACHE_MAX_ENTRIES; i++) await listCannibalization(7, 'p1', { minImpressions: 100 + i }, { db, now: NOW });
  const before = heavy(db);
  await listCannibalization(7, 'p1', {}, { db, now: NOW });
  assert.ok(heavy(db) > before, 'evicted entry is recomputed');
});
