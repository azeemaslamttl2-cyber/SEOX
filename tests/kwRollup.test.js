import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  windowFor, expectedCtr, rankScore, computeFlags, combinedRank, metricsFromSums, syncCoverage,
  buildRollups, upsertKeywordRows, rollupUpsertSql, CHUNK_QUERIES, BATCH_ROWS
} from '../functions/_lib/kw-rollup.js';
import { keywordHash } from '../functions/_lib/kw-relevance.js';

const S = { lowHangingMinPosition: 4, lowHangingMaxPosition: 20, minImpressions: 50, lostMinPrevImpressions: 50, lostConfirmChecks: 2, declinePct: 50 };

// ---------- windows ----------
test('windowFor: basic arithmetic with 3 day lag', () => {
  const w = windowFor(7, '2026-11-11');
  assert.deepEqual(w, { start: '2026-11-02', end: '2026-11-08', prevStart: '2026-10-26', prevEnd: '2026-11-01' });
});
test('windowFor: month ends, leap year, Date input in UTC', () => {
  const w = windowFor(28, '2026-03-02');
  assert.equal(w.end, '2026-02-27');
  assert.equal(w.start, '2026-01-31');
  assert.equal(w.prevEnd, '2026-01-30');
  assert.equal(w.prevStart, '2026-01-03');
  const leap = windowFor(7, '2028-03-03');
  assert.equal(leap.end, '2028-02-29');
  assert.equal(leap.start, '2028-02-23');
  assert.equal(windowFor(1, new Date('2026-01-02T23:59:59Z')).end, '2025-12-30');
  assert.equal(windowFor(365, '2026-11-11').start, '2025-11-09');
  assert.equal(windowFor(7, '2026-11-11', 0).end, '2026-11-11');
});
test('windowFor: previous window is equal length and adjacent', () => {
  for (const d of [7, 28, 90, 180, 365]) {
    const w = windowFor(d, '2026-11-11');
    const len = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
    assert.equal(len(w.start, w.end), d);
    assert.equal(len(w.prevStart, w.prevEnd), d);
    assert.equal(Math.round((Date.parse(w.start) - Date.parse(w.prevEnd)) / 86400000), 1);
  }
});

// ---------- expected ctr ----------
test('expectedCtr curve', () => {
  assert.equal(expectedCtr(1), 28);
  assert.equal(expectedCtr(0.5), 28);
  assert.equal(expectedCtr(4), 8);
  assert.equal(expectedCtr(10), 2.3);
  assert.ok(Math.abs(expectedCtr(4.5) - 7.25) < 1e-9);
  assert.ok(Math.abs(expectedCtr(11) - 2.3 * 0.85) < 1e-9);
  assert.equal(expectedCtr(100), 0.2);
  assert.equal(expectedCtr(NaN), 28);
  let prev = Infinity;
  for (let p = 1; p <= 60; p += 0.5) { const v = expectedCtr(p); assert.ok(v <= prev + 1e-12); prev = v; }
});

// ---------- metrics ----------
test('weighted position beats naive average; ctr recomputed', () => {
  // row A: pos 2, 900 imp, 90 clicks (ctr 10%); row B: pos 50, 100 imp, 0 clicks
  const m = metricsFromSums({ clicks: 90, impressions: 1000, posWeighted: 2 * 900 + 50 * 100 });
  assert.ok(Math.abs(m.position - 6.8) < 1e-9);
  assert.notEqual(m.position, (2 + 50) / 2);
  assert.equal(m.ctr, 9); // not (10 + 0) / 2
  const z = metricsFromSums({ clicks: 0, impressions: 0, posWeighted: 0 });
  assert.equal(z.position, null);
  assert.equal(z.ctr, 0);
});

// ---------- flags ----------
const W = windowFor(28, '2026-11-11'); // 2026-10-15..2026-11-08, prev 2026-09-17..2026-10-14
const fullCtx = { window: W, coverageComplete: true, projectMinDate: '2026-01-01', projectMaxDate: W.end };
const base = { clicks: 0, impressions: 0, prevClicks: 0, prevImpressions: 0, position: null, ctr: 0, firstObserved: '2026-01-05', lastSeen: W.end };

test('coverage gating: incomplete leaves new/lost/declining null, low-hanging still decided', () => {
  const f = computeFlags({ ...base, impressions: 100, clicks: 0, position: 8, ctr: 0, firstObserved: W.start }, S, { ...fullCtx, coverageComplete: false });
  assert.deepEqual(f, { isNew: null, isLost: null, isDeclining: null, isLowHanging: true });
});
test('is_new: first observed in window, none before, history long enough', () => {
  const f = computeFlags({ ...base, impressions: 10, firstObserved: '2026-10-20' }, S, fullCtx);
  assert.equal(f.isNew, true);
  assert.equal(computeFlags({ ...base, impressions: 10, firstObserved: '2026-10-20', prevImpressions: 3 }, S, fullCtx).isNew, false);
  assert.equal(computeFlags({ ...base, impressions: 10, firstObserved: W.prevEnd }, S, fullCtx).isNew, false);
});
test('first-sync rule: keywords present from the first synced day are not new when history < 2 windows', () => {
  const short = { ...fullCtx, projectMinDate: W.start };
  assert.equal(computeFlags({ ...base, impressions: 10, firstObserved: W.start }, S, short).isNew, false);
  assert.equal(computeFlags({ ...base, impressions: 10, firstObserved: '2026-10-13' }, S, short).isNew, false); // +1 day still first sync
  assert.equal(computeFlags({ ...base, impressions: 10, firstObserved: '2026-10-14' }, S, short).isNew, true);
  // history reaches back to prevStart -> normal rule
  const long = { ...fullCtx, projectMinDate: W.prevStart };
  assert.equal(computeFlags({ ...base, impressions: 10, firstObserved: W.start }, S, long).isNew, true);
});
test('is_lost needs prev threshold, zero current, last_seen before window, and enough history', () => {
  const lost = { ...base, prevImpressions: 60, impressions: 0, lastSeen: '2026-10-10' };
  assert.equal(computeFlags(lost, S, fullCtx).isLost, true);
  assert.equal(computeFlags({ ...lost, prevImpressions: 49 }, S, fullCtx).isLost, false);
  assert.equal(computeFlags({ ...lost, prevImpressions: 50 }, S, fullCtx).isLost, true);
  assert.equal(computeFlags({ ...lost, lastSeen: W.start }, S, fullCtx).isLost, false);
  assert.equal(computeFlags({ ...lost, impressions: 1 }, S, fullCtx).isLost, false);
  // history span must be >= 28 + 2 days
  assert.equal(computeFlags(lost, S, { ...fullCtx, projectMinDate: '2026-10-10', projectMaxDate: '2026-11-08' }).isLost, true); // 30 days
  assert.equal(computeFlags(lost, S, { ...fullCtx, projectMinDate: '2026-10-11', projectMaxDate: '2026-11-08' }).isLost, false); // 29 days
  assert.equal(computeFlags(lost, S, { ...fullCtx, coverageComplete: false }).isLost, null);
});
test('is_declining threshold is inclusive and requires prior window history', () => {
  const d = { ...base, prevImpressions: 200, impressions: 100 };
  assert.equal(computeFlags(d, S, fullCtx).isDeclining, true); // exactly 50%
  assert.equal(computeFlags({ ...d, impressions: 101 }, S, fullCtx).isDeclining, false);
  assert.equal(computeFlags({ ...d, impressions: 0 }, S, fullCtx).isDeclining, false); // that is lost, not declining
  assert.equal(computeFlags({ ...d, prevImpressions: 49, impressions: 1 }, S, fullCtx).isDeclining, false);
  assert.equal(computeFlags(d, S, { ...fullCtx, projectMinDate: '2026-10-01' }).isDeclining, false); // partial prev window
  assert.equal(computeFlags(d, { ...S, declinePct: 30 }, fullCtx).isDeclining, true);
});
test('is_low_hanging: inclusive bounds, impressions gate and expected-CTR gate', () => {
  const m = (position, impressions, ctr) => ({ ...base, position, impressions, ctr });
  const lh = (x) => computeFlags(x, S, fullCtx).isLowHanging;
  assert.equal(lh(m(4, 100, 0)), true);
  assert.equal(lh(m(20, 100, 0)), true);
  assert.equal(lh(m(3.99, 100, 0)), false);
  assert.equal(lh(m(20.01, 100, 0)), false);
  assert.equal(lh(m(8, 49, 0)), false);
  assert.equal(lh(m(8, 50, 0)), true);
  // pos 8 expects 3.2%; threshold 2.56
  assert.equal(lh(m(8, 100, 2.55)), true);
  assert.equal(lh(m(8, 100, 2.56)), false);
  assert.equal(lh(m(8, 100, 5)), false);
  assert.equal(lh(m(null, 0, 0)), false);
});

// ---------- rank ----------
test('rankScore ordering sanity', () => {
  assert.ok(rankScore({ kind: 'new', relevanceScore: 90, impressions: 1000 }) > rankScore({ kind: 'new', relevanceScore: 50, impressions: 1000 }));
  assert.ok(rankScore({ kind: 'new', relevanceScore: 80, impressions: 10000 }) > rankScore({ kind: 'new', relevanceScore: 80, impressions: 100 }));
  assert.equal(rankScore({ kind: 'new', relevanceScore: null, impressions: 99 }), 50 * Math.log10(100));
  const lhBig = rankScore({ kind: 'low_hanging', relevanceScore: 80, impressions: 5000, clicks: 10, position: 9 });
  const lhSmall = rankScore({ kind: 'low_hanging', relevanceScore: 80, impressions: 100, clicks: 1, position: 9 });
  assert.ok(lhBig > lhSmall && lhSmall >= 0);
  assert.equal(rankScore({ kind: 'low_hanging', relevanceScore: 80, impressions: 100, clicks: 100, position: 9 }), 0);
  const lostBig = rankScore({ kind: 'lost', relevanceScore: 70, prevImpressions: 1000, impressions: 0, prevClicks: 50 });
  const lostSmall = rankScore({ kind: 'lost', relevanceScore: 70, prevImpressions: 60, impressions: 0, prevClicks: 0 });
  assert.ok(lostBig > lostSmall);
  assert.ok(rankScore({ kind: 'lost', relevanceScore: 70, prevImpressions: 1000, impressions: 0, prevClicks: 50 }) > rankScore({ kind: 'declining', relevanceScore: 70, prevImpressions: 1000, impressions: 600, prevClicks: 50 }));
  assert.equal(rankScore({ kind: 'nope' }), 0);
});
test('combinedRank takes the strongest applicable kind, 0 when none', () => {
  const metrics = { impressions: 1000, clicks: 0, prevImpressions: 0, prevClicks: 0, position: 8 };
  const both = combinedRank({ isNew: true, isLowHanging: true }, metrics, 80);
  assert.equal(both, Math.max(rankScore({ kind: 'new', relevanceScore: 80, ...metrics }), rankScore({ kind: 'low_hanging', relevanceScore: 80, ...metrics })));
  assert.equal(combinedRank({}, metrics, 80), 0);
});

// ---------- fake db ----------
function placeholderCount(sql) { return (sql.match(/\?/g) || []).length; }

function makeDb({ history, runStatus = 'completed', keywords = [], failOn } = {}) {
  const calls = [];
  const kwByHash = new Map(keywords.map((k) => [k.keyword_hash, { ...k }]));
  let nextId = 100;
  const rollups = new Map();
  const norm = (s) => String(s).toLowerCase();
  const inWin = (d, a, b) => d >= a && d <= b;
  const mine = (userId, projectId) => history.filter((h) => h.user_id === userId && h.project_id === projectId);
  const rec = (kind, sql, params) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    assert.equal(placeholderCount(s), params.length, `placeholder/param mismatch: ${s.slice(0, 80)}`);
    calls.push({ kind, sql: s, params });
    return s;
  };
  const db = {
    calls, rollups, kwByHash,
    async queryOne(sql, params = []) {
      const s = rec('queryOne', sql, params);
      if (/FROM project_sync_source_runs/.test(s)) return runStatus ? { status: runStatus } : undefined;
      if (/MIN\(snapshot_date\).*MAX\(snapshot_date\)/.test(s)) {
        const rows = mine(params[0], params[1]);
        if (!rows.length) return { min_date: null, max_date: null };
        const ds = rows.map((r) => r.snapshot_date).sort();
        return { min_date: ds[0], max_date: ds[ds.length - 1] };
      }
      if (/MAX\(snapshot_date\)/.test(s)) {
        const ds = mine(params[0], params[1]).map((r) => r.snapshot_date).sort();
        return { max_date: ds.length ? ds[ds.length - 1] : null };
      }
      throw new Error('unexpected queryOne ' + s);
    },
    async query(sql, params = []) {
      const s = rec('query', sql, params);
      if (failOn && failOn.test(s)) throw new Error('boom');
      if (/GROUP BY query ORDER BY query LIMIT/.test(s)) {
        const [u, p, a, b, cur] = params;
        const limit = Number(/LIMIT (\d+)/.exec(s)[1]);
        const qs = [...new Set(mine(u, p).filter((r) => inWin(r.snapshot_date, a, b) && r.query != null && r.query > cur).map((r) => r.query))].sort();
        return qs.slice(0, limit).map((q) => ({ q }));
      }
      if (/c_clicks/.test(s)) {
        const d = params.slice(0, 12); const [u, p] = params.slice(12, 14); const qs = params.slice(14);
        assert.ok(qs.length <= BATCH_ROWS);
        const out = [];
        for (const q of qs) {
          const rows = mine(u, p).filter((r) => r.query === q);
          if (!rows.length) continue;
          const agg = (a, b) => rows.filter((r) => inWin(r.snapshot_date, a, b)).reduce((x, r) => ({ c: x.c + r.clicks, i: x.i + r.impressions, w: x.w + r.position * r.impressions }), { c: 0, i: 0, w: 0 });
          const c = agg(d[0], d[1]); const pv = agg(d[6], d[7]);
          const ds = rows.map((r) => r.snapshot_date).sort();
          out.push({ q, c_clicks: String(c.c), c_imp: String(c.i), c_pw: String(c.w), p_clicks: String(pv.c), p_imp: String(pv.i), p_pw: String(pv.w), first_date: ds[0], last_date: ds[ds.length - 1] });
        }
        return out;
      }
      if (/GROUP BY query, page_url/.test(s)) {
        const [a, b, c, d, u, p, e, f, ...qs] = params;
        assert.ok(qs.length <= BATCH_ROWS);
        const acc = new Map();
        for (const r of mine(u, p)) {
          if (!qs.includes(r.query) || !inWin(r.snapshot_date, e, f)) continue;
          const k = r.query + '\u0000' + r.page_url;
          const v = acc.get(k) || { q: r.query, page: r.page_url, c_imp: 0, p_imp: 0 };
          if (inWin(r.snapshot_date, a, b)) v.c_imp += r.impressions;
          if (inWin(r.snapshot_date, c, d)) v.p_imp += r.impressions;
          acc.set(k, v);
        }
        return [...acc.values()];
      }
      if (/FROM project_keywords/.test(s)) {
        const hashes = params.slice(2);
        return hashes.map((h) => kwByHash.get(h)).filter(Boolean);
      }
      throw new Error('unexpected query ' + s);
    },
    async insert(sql, params = []) {
      const s = rec('insert', sql, params);
      if (/^INSERT INTO project_keywords /.test(s)) {
        const n = params.length / 10;
        assert.ok(n <= BATCH_ROWS);
        for (let i = 0; i < n; i++) {
          const [, , hash, keyword, normalized, first, last, branded] = params.slice(i * 10, i * 10 + 10);
          const ex = kwByHash.get(hash);
          if (ex) { ex.first_observed_at = first < ex.first_observed_at ? first : ex.first_observed_at; ex.is_branded = branded; }
          else kwByHash.set(hash, { id: nextId++, keyword_hash: hash, keyword, normalized, first_observed_at: first, last_observed_at: last, is_branded: branded, relevance_score: null, relevance_category: null, override_state: null });
        }
        return { insertId: 0 };
      }
      if (/^INSERT INTO project_keyword_rollups/.test(s)) {
        const n = params.length / 22;
        assert.ok(n <= BATCH_ROWS);
        const complete = /is_new = VALUES\(is_new\)/.test(s);
        for (let i = 0; i < n; i++) {
          const r = params.slice(i * 22, i * 22 + 22);
          const key = `${r[2]}:${r[3]}`;
          const row = { keyword_id: r[2], window_days: r[3], window_end: r[4], clicks: r[5], impressions: r[6], prev_impressions: r[8], position: r[9], ctr: r[11], top_page: r[13], prev_top_page: r[14], last_seen_date: r[15], is_new: r[16], is_lost: r[17], is_declining: r[18], is_low_hanging: r[19], visible: r[20], rank_score: r[21] };
          const ex = rollups.get(key);
          if (ex && !complete) { row.is_new = ex.is_new; row.is_lost = ex.is_lost; row.is_declining = ex.is_declining; }
          rollups.set(key, row);
        }
        return { insertId: 0 };
      }
      throw new Error('unexpected insert ' + s);
    }
  };
  return db;
}

const U = 7; const P = 'proj-1';
const row = (query, snapshot_date, impressions, clicks, position, page_url = 'https://x.com/a') => ({ user_id: String(U), project_id: P, query, snapshot_date, impressions, clicks, position, page_url });
const NOW = new Date('2026-11-11T10:00:00Z'); // 28d window 2026-10-15..2026-11-08
function dates(from, n) { const out = []; let t = Date.parse(from); for (let i = 0; i < n; i++) { out.push(new Date(t).toISOString().slice(0, 10)); t += 86400000; } return out; }

test('syncCoverage: complete only with fresh data and a completed gsc run', async () => {
  const history = [row('a', '2026-11-07', 10, 1, 3)];
  assert.equal((await syncCoverage(U, P, W, makeDb({ history }))).complete, true);
  assert.equal((await syncCoverage(U, P, W, makeDb({ history, runStatus: 'skipped' }))).complete, false);
  assert.equal((await syncCoverage(U, P, W, makeDb({ history, runStatus: 'needs_reauth' }))).complete, false);
  assert.equal((await syncCoverage(U, P, W, makeDb({ history, runStatus: null }))).complete, false);
  assert.equal((await syncCoverage(U, P, W, makeDb({ history: [row('a', '2026-11-06', 10, 1, 3)] }))).complete, false); // < end - 1
  assert.equal((await syncCoverage(U, P, W, makeDb({ history: [] }))).complete, false);
  const db = makeDb({ history });
  await syncCoverage(U, P, W, db);
  const sql = db.calls.map((c) => c.sql).join(' ');
  assert.match(sql, /JOIN project_sync_runs r ON r\.id = sr\.run_id/);
  assert.ok(db.calls.some((c) => c.kind === 'queryOne' && c.params[0] === String(U)), 'gsc_history user bound as string');
  assert.ok(db.calls.some((c) => /project_sync_source_runs/.test(c.sql) && c.params[0] === U), 'sync runs user bound as number');
});

test('buildRollups end to end: metrics, weighted position, top page, flags, visibility', async () => {
  const history = [];
  // "alpha": long history; prev window 200 imp, current 20 (declining >50%)
  for (const d of dates('2026-09-14', 28)) history.push(row('alpha', d, 7, 1, 5));
  for (const d of dates('2026-10-15', 4)) history.push(row('alpha', d, 5, 0, 5));
  // "bravo": two pages, weighted pos 6.8, low-hanging
  for (const d of dates('2026-10-20', 5)) { history.push(row('bravo', d, 18, 0, 2, 'https://x.com/small')); history.push(row('bravo', d, 82, 0, 8, 'https://x.com/big')); }
  // "charlie": lost (prev 100, nothing since 2026-10-01)
  for (const d of dates('2026-09-17', 15)) history.push(row('charlie', d, 10, 1, 4));
  // "delta": new inside window
  for (const d of dates('2026-10-25', 3)) history.push(row('delta', d, 30, 3, 3));
  // fresh data up to window end so coverage holds, history spans > 30 days
  history.push(row('echo', '2026-11-07', 1, 0, 1));
  const db = makeDb({ history, keywords: [{ id: 5, keyword_hash: keywordHash('bravo'), keyword: 'bravo', relevance_score: 90, relevance_category: 'highly_relevant', override_state: null, first_observed_at: '2026-10-20' }] });
  const out = await buildRollups({ userId: U, projectId: P, windowDays: 28, settings: S, now: NOW, db });
  assert.equal(out.hasMore, false);
  assert.equal(out.coverage.complete, true);
  assert.equal(out.keywords, 5);
  const byKw = (hash) => [...db.rollups.values()].find((r) => r.keyword_id === db.kwByHash.get(keywordHash(hash)).id);
  const bravo = byKw('bravo');
  assert.equal(bravo.impressions, 500);
  assert.equal(bravo.position, 6.92);
  assert.equal(bravo.top_page, 'https://x.com/big');
  assert.equal(bravo.is_low_hanging, 1);
  assert.equal(bravo.visible, 1);
  assert.ok(bravo.rank_score > 0);
  assert.equal(byKw('alpha').is_declining, 1);
  assert.equal(byKw('alpha').visible, 0, 'unclassified keywords are hidden');
  assert.equal(byKw('charlie').is_lost, 1);
  assert.equal(byKw('delta').is_new, 1);
  assert.equal(byKw('delta').visible, 0);
  assert.equal(byKw('delta').last_seen_date, '2026-10-27');
  assert.equal(db.kwByHash.get(keywordHash('charlie')).first_observed_at, '2026-09-17');
  assert.equal(db.kwByHash.get(keywordHash('bravo')).relevance_score, 90);
});

test('incomplete coverage keeps previous new/lost/declining values', async () => {
  const history = [];
  for (const d of dates('2026-09-17', 15)) history.push(row('charlie', d, 10, 1, 4));
  history.push(row('echo', '2026-11-07', 1, 0, 1));
  const db = makeDb({ history });
  await buildRollups({ userId: U, projectId: P, windowDays: 28, settings: S, now: NOW, db });
  const id = db.kwByHash.get(keywordHash('charlie')).id;
  assert.equal(db.rollups.get(`${id}:28`).is_lost, 1);
  // sync run now fails -> incomplete; flag must stay, metrics may refresh
  const db2 = makeDb({ history, runStatus: 'failed' });
  db2.rollups.set(`100:28`, { is_new: 0, is_lost: 1, is_declining: 0 });
  const out = await buildRollups({ userId: U, projectId: P, windowDays: 28, settings: S, now: NOW, db: db2 });
  assert.equal(out.coverage.complete, false);
  assert.equal(db2.rollups.get(`100:28`).is_lost, 1);
  const upserts = db2.calls.filter((c) => /INSERT INTO project_keyword_rollups/.test(c.sql));
  assert.ok(upserts.length);
  for (const u of upserts) assert.doesNotMatch(u.sql, /is_lost = VALUES|is_new = VALUES|is_declining = VALUES/);
});

test('first sync: everything present from the first synced day is not new', async () => {
  const history = [];
  for (const d of dates('2026-10-15', 25)) { history.push(row('k1', d, 20, 1, 5)); }
  const db = makeDb({ history });
  await buildRollups({ userId: U, projectId: P, windowDays: 28, settings: S, now: NOW, db });
  assert.equal([...db.rollups.values()][0].is_new, 0);
});

test('chunk loop: cursor resume and budget stop', async () => {
  const history = [];
  const n = CHUNK_QUERIES * 2 + 10;
  for (let i = 0; i < n; i++) history.push(row('kw' + String(i).padStart(5, '0'), '2026-10-20', 5, 0, 30));
  history.push(row('kw00000', '2026-11-07', 5, 0, 30));
  // budget: injectable clock jumps past the budget after the first chunk
  let t = 0;
  const clock = () => { t += 1000; return t; };
  const db = makeDb({ history });
  const first = await buildRollups({ userId: U, projectId: P, windowDays: 28, settings: S, now: NOW, budgetMs: 1500, clock, db });
  assert.equal(first.hasMore, true);
  assert.equal(first.keywords, CHUNK_QUERIES);
  assert.equal(first.nextCursor, 'kw' + String(CHUNK_QUERIES - 1).padStart(5, '0'));
  // resume from the cursor until done with no budget
  const second = await buildRollups({ userId: U, projectId: P, windowDays: 28, settings: S, now: NOW, cursor: first.nextCursor, db });
  assert.equal(second.hasMore, false);
  assert.equal(second.nextCursor, null);
  assert.equal(first.keywords + second.keywords, n);
  assert.equal(db.rollups.size, n);
  for (const c of db.calls.filter((x) => x.kind === 'insert')) {
    const rowsIn = c.params.length / (/rollups/.test(c.sql) ? 22 : 10);
    assert.ok(rowsIn <= BATCH_ROWS);
  }
  assert.ok(db.calls.filter((c) => /INSERT INTO project_keyword_rollups/.test(c.sql)).length >= 4); // 2000 rows -> 4 batches
});

test('upsertKeywordRows: no relevance/override columns in INSERT, brand flag, hash dedupe, batching', async () => {
  const db = makeDb({ history: [] });
  const entries = [
    { keyword: 'Acme Login', firstObserved: '2026-01-02', lastObserved: '2026-02-01' },
    { keyword: 'acme  login', firstObserved: '2026-01-01', lastObserved: '2026-01-05' },
    { keyword: 'towering inferno', firstObserved: '2026-01-01', lastObserved: '2026-01-05' },
    { keyword: '???', firstObserved: '2026-01-01', lastObserved: '2026-01-05' }
  ];
  for (let i = 0; i < 1100; i++) entries.push({ keyword: 'filler ' + i, firstObserved: '2026-01-01', lastObserved: '2026-01-05' });
  const map = await upsertKeywordRows({ userId: U, projectId: P, entries, brandTerms: ['acme', 'tower'], db });
  const inserts = db.calls.filter((c) => c.kind === 'insert');
  assert.equal(inserts.length, 3);
  for (const i of inserts) {
    assert.doesNotMatch(i.sql, /relevance_|override_|classified_at/);
    assert.ok(i.params.length / 10 <= 500);
  }
  assert.equal(map.size, 1102);
  const acme = db.kwByHash.get(keywordHash('acme login'));
  assert.equal(acme.is_branded, 1);
  assert.equal(acme.first_observed_at, '2026-01-01');
  assert.equal(db.kwByHash.get(keywordHash('towering inferno')).is_branded, 0);
  assert.match(inserts[0].sql, /first_observed_at = LEAST\(first_observed_at, VALUES\(first_observed_at\)\)/);
  assert.match(inserts[0].sql, /last_observed_at = GREATEST\(last_observed_at, VALUES\(last_observed_at\)\)/);
  assert.ok(db.calls.filter((c) => c.kind === 'query').every((c) => c.params[0] === U));
});

test('rollup upsert SQL: placeholders match, never writes keyword relevance, variants differ by flags', () => {
  for (const complete of [true, false]) {
    const sql = rollupUpsertSql(3, complete);
    assert.equal((sql.match(/\?/g) || []).length, 66);
    assert.doesNotMatch(sql, /relevance|override/);
    assert.equal(/is_new = VALUES/.test(sql), complete);
  }
});

test('source scan: kw-rollup has COLLATE-safe SQL (no cross-table string column comparison)', () => {
  const src = readFileSync(new URL('../functions/_lib/kw-rollup.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /user_projects/);
  assert.doesNotMatch(src, /\b\w+\.(?:project_id|query|keyword)\s*=\s*\w+\.(?:project_id|query|keyword)/);
});
