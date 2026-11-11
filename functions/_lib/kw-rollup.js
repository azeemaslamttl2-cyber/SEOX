/**
 * Keyword rollup builder (new / lost / declining / low-hanging) over gsc_history.
 *
 * Pure functions (windowFor, expectedCtr, rankScore, computeFlags) hold all decisions.
 * The I/O loop works in resumable chunks keyed by a `query` cursor (<= CHUNK_QUERIES queries
 * per chunk, IN-lists <= BATCH_ROWS), because keyword hashes must be computed in JS and the
 * prod sort buffer is only 256 KB. gsc_history.user_id is VARCHAR (bound as String(userId));
 * project_keywords.user_id is BIGINT (bound as Number). No string column is ever compared to a
 * column of another table; the kw tables and gsc_history are only related through JS hashes.
 */
import { defaultDb, ready, toSqlUtc } from './sync-store.js';
import { keywordHash, normalizeKeyword, isVisible } from './kw-relevance.js';
import { isBrandedQuery } from './kw-brand.js';

export const STANDARD_WINDOWS = Object.freeze([7, 28, 90, 180, 365]);
export const CHUNK_QUERIES = 2000;
export const BATCH_ROWS = 500;
export const NEUTRAL_RELEVANCE = 50;
const DAY_MS = 86400000;

// ---------- dates ----------

const toMs = (d) => {
  if (typeof d === 'string' && /^\d{4}-\d\d-\d\d/.test(d)) {
    return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  }
  const t = d instanceof Date ? d : new Date(d);
  return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
};
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (isoDate, n) => iso(toMs(isoDate) + n * DAY_MS);
const diffDays = (a, b) => Math.round((toMs(a) - toMs(b)) / DAY_MS); // a - b

/**
 * end = today(UTC) - lagDays; start = end - days + 1; previous window = same length ending the
 * day before start. All ISO yyyy-mm-dd.
 */
export function windowFor(days, today = new Date(), lagDays = 3) {
  const n = Math.max(1, Math.floor(Number(days)));
  const endMs = toMs(today) - lagDays * DAY_MS;
  const startMs = endMs - (n - 1) * DAY_MS;
  const prevEndMs = startMs - DAY_MS;
  const prevStartMs = prevEndMs - (n - 1) * DAY_MS;
  return { start: iso(startMs), end: iso(endMs), prevStart: iso(prevStartMs), prevEnd: iso(prevEndMs) };
}

// ---------- expected CTR curve ----------

const CTR_BY_POS = [28, 15, 11, 8, 6.5, 5, 4, 3.2, 2.7, 2.3]; // positions 1..10, percent
export const EXPECTED_CTR_FLOOR = 0.2;

/**
 * Expected organic CTR (percent) at an average position. Positions 1..10 follow a fixed curve
 * (28, 15, 11, 8, 6.5, 5, 4, 3.2, 2.7, 2.3), fractional positions interpolate linearly, beyond 10
 * it decays 2.3 * 0.85^(pos-10) with a floor of 0.2%. Positions < 1 are treated as 1.
 */
export function expectedCtr(position) {
  const p = Number(position);
  if (!Number.isFinite(p) || p <= 1) return CTR_BY_POS[0];
  if (p >= 10) return Math.max(EXPECTED_CTR_FLOOR, 2.3 * 0.85 ** (p - 10));
  const lo = Math.floor(p);
  const frac = p - lo;
  return CTR_BY_POS[lo - 1] + (CTR_BY_POS[lo] - CTR_BY_POS[lo - 1]) * frac;
}

// ---------- rank score ----------

/** Position a low-hanging keyword could plausibly reach with a content/link push (40% closer to #1). */
export const LOW_HANGING_TARGET_FACTOR = 0.6;

/**
 * Ordering score for one kind. relevance NULL -> 50 (neutral, ordering only).
 *  new:         relevance * log10(1 + impressions)
 *  low_hanging: relevance * extra clicks gained if the keyword reached position*0.6 at its expected
 *               CTR (impressions * expectedCtr(target)/100 - clicks), floored at 0
 *  lost/declining: relevance * (prevImpressions - impressions) * (1 + log10(1 + prevClicks))
 */
export function rankScore({ kind, relevanceScore, impressions = 0, clicks = 0, prevImpressions = 0, prevClicks = 0, position = 0 } = {}) {
  const rel = Number.isFinite(Number(relevanceScore)) && relevanceScore !== null ? Number(relevanceScore) : NEUTRAL_RELEVANCE;
  const imp = Number(impressions) || 0;
  if (kind === 'new') return rel * Math.log10(1 + imp);
  if (kind === 'low_hanging') {
    const target = Math.max(1, Number(position) * LOW_HANGING_TARGET_FACTOR);
    const gain = Math.max(0, imp * (expectedCtr(target) / 100) - (Number(clicks) || 0));
    return rel * gain;
  }
  if (kind === 'lost' || kind === 'declining') {
    const lostImp = Math.max(0, (Number(prevImpressions) || 0) - imp);
    return rel * lostImp * (1 + Math.log10(1 + (Number(prevClicks) || 0)));
  }
  return 0;
}

// ---------- flags (pure) ----------

/**
 * metrics: { clicks, impressions, prevClicks, prevImpressions, position, ctr, firstObserved, lastSeen }
 * ctx: { window:{start,end,prevStart,prevEnd}, coverageComplete, projectMinDate, projectMaxDate }
 * settings: kw-settings camelCase.
 *
 * is_new / is_lost / is_declining are `null` ("leave previous value untouched") when coverage is
 * incomplete. is_low_hanging depends on the current window only and is always decided.
 *
 * Stored history may be shorter than a window (sync keeps ~90 days initially):
 *  - is_new: first observed inside the window and prev impressions 0. If stored history does not
 *    reach back to prevStart (shorter than two windows) a keyword only counts as new when
 *    firstObserved > projectMinDate + 1 day, so keywords present from the first synced day are
 *    never "new" right after the first sync.
 *  - is_lost: prev >= lostMinPrevImpressions, current 0, lastSeen < window.start and the project's
 *    stored history spans >= window days + lostConfirmChecks days.
 *  - is_declining: prev >= lostMinPrevImpressions, current > 0, current <= prev*(1-declinePct/100),
 *    and stored history covers the whole previous window (projectMinDate <= prevStart), otherwise
 *    the "previous" figure is a partial window and the drop would be an artefact.
 */
export function computeFlags(metrics, settings, ctx) {
  const m = metrics || {};
  const s = settings || {};
  const { window: w, coverageComplete, projectMinDate } = ctx || {};
  const imp = Number(m.impressions) || 0;
  const prevImp = Number(m.prevImpressions) || 0;
  const pos = Number(m.position);
  const ctr = Number(m.ctr) || 0;

  const lowMin = s.lowHangingMinPosition ?? 4;
  const lowMax = s.lowHangingMaxPosition ?? 20;
  const minImp = s.minImpressions ?? 50;
  const isLowHanging = Number.isFinite(pos) && imp > 0 && pos >= lowMin && pos <= lowMax
    && imp >= minImp && ctr + 1e-9 < expectedCtr(pos) * 0.8;

  if (!coverageComplete || !w) {
    return { isNew: null, isLost: null, isDeclining: null, isLowHanging };
  }

  const days = diffDays(w.end, w.start) + 1;
  const hasMin = !!projectMinDate;
  const projectMax = ctx.projectMaxDate;
  const spanDays = hasMin && projectMax ? diffDays(projectMax, projectMinDate) + 1 : 0;
  const first = m.firstObserved || null;

  let isNew = !!first && first >= w.start && first <= w.end && prevImp === 0;
  if (isNew && hasMin && projectMinDate > w.prevStart) {
    isNew = diffDays(first, projectMinDate) > 1;
  }

  const lostMin = s.lostMinPrevImpressions ?? 50;
  const confirm = s.lostConfirmChecks ?? 2;
  const isLost = prevImp >= lostMin && imp === 0
    && (!m.lastSeen || m.lastSeen < w.start)
    && spanDays >= days + confirm;

  const declinePct = s.declinePct ?? 50;
  const isDeclining = prevImp >= lostMin && imp > 0 && imp <= prevImp * (1 - declinePct / 100)
    && hasMin && projectMinDate <= w.prevStart;

  return { isNew, isLost, isDeclining, isLowHanging };
}

/** Strongest applicable rank across kinds (decided flags only). */
export function combinedRank(flags, metrics, relevanceScore) {
  const base = { relevanceScore, ...metrics };
  let best = 0;
  if (flags.isNew) best = Math.max(best, rankScore({ kind: 'new', ...base }));
  if (flags.isLowHanging) best = Math.max(best, rankScore({ kind: 'low_hanging', ...base }));
  if (flags.isLost) best = Math.max(best, rankScore({ kind: 'lost', ...base }));
  if (flags.isDeclining) best = Math.max(best, rankScore({ kind: 'declining', ...base }));
  return best;
}

// ---------- metrics from aggregated sums (pure) ----------

export function metricsFromSums({ clicks = 0, impressions = 0, posWeighted = 0 } = {}) {
  const c = Number(clicks) || 0;
  const i = Number(impressions) || 0;
  return {
    clicks: c,
    impressions: i,
    position: i > 0 ? (Number(posWeighted) || 0) / i : null, // impression-weighted, never a naive average
    ctr: i > 0 ? (c / i) * 100 : 0 // recomputed, never averaged
  };
}

// ---------- coverage ----------

/**
 * complete = MAX(snapshot_date) >= window.end - 1 day AND the latest `gsc` source run is 'completed'.
 * The join is between sync tables only (both general_ci).
 */
export async function syncCoverage(userId, projectId, window, db = defaultDb) {
  await ready(db);
  const maxRow = await db.queryOne(
    `SELECT DATE_FORMAT(MAX(snapshot_date), '%Y-%m-%d') AS max_date
       FROM gsc_history WHERE user_id = ? AND project_id = ?`,
    [String(userId), projectId]
  );
  const maxDate = maxRow?.max_date || null;
  const runRow = await db.queryOne(
    `SELECT sr.status AS status
       FROM project_sync_source_runs sr
       JOIN project_sync_runs r ON r.id = sr.run_id
      WHERE r.user_id = ? AND r.project_id = ? AND sr.source = 'gsc'
      ORDER BY sr.id DESC LIMIT 1`,
    [Number(userId), projectId]
  );
  const status = runRow?.status || null;
  const dataOk = !!maxDate && maxDate >= addDays(window.end, -1);
  const runOk = status === 'completed';
  return {
    complete: dataOk && runOk,
    maxDate,
    lastStatus: status,
    reason: !dataOk ? 'history_behind_window' : !runOk ? 'last_gsc_run_not_completed' : null
  };
}

// ---------- SQL helpers ----------

const placeholders = (n) => Array(n).fill('?').join(', ');
const chunksOf = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};
const clamp = (n, max) => Math.min(max, Math.max(0, n));
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ---------- project_keywords upsert ----------

/**
 * Registers keywords. entries: [{ keyword, firstObserved, lastObserved }] (ISO dates over ALL stored
 * history). Never writes relevance_* / override_* columns. Returns Map<hash, row> where row has
 * { id, keyword_hash, relevance_score, relevance_category, override_state }.
 */
export async function upsertKeywordRows({ userId, projectId, entries = [], brandTerms = [], now = new Date(), db = defaultDb } = {}) {
  await ready(db);
  const byHash = new Map();
  for (const e of entries) {
    const normalized = normalizeKeyword(e.keyword);
    if (!normalized) continue;
    const hash = keywordHash(e.keyword);
    const cur = byHash.get(hash);
    if (cur) {
      if (e.firstObserved && e.firstObserved < cur.first) cur.first = e.firstObserved;
      if (e.lastObserved && e.lastObserved > cur.last) cur.last = e.lastObserved;
    } else {
      byHash.set(hash, {
        hash,
        keyword: String(e.keyword).slice(0, 500),
        normalized: normalized.slice(0, 500),
        first: e.firstObserved,
        last: e.lastObserved,
        branded: isBrandedQuery(e.keyword, brandTerms) ? 1 : 0
      });
    }
  }
  const ts = toSqlUtc(now instanceof Date ? now : new Date(now));
  const rows = [...byHash.values()];
  for (const batch of chunksOf(rows, BATCH_ROWS)) {
    const params = [];
    for (const r of batch) {
      params.push(Number(userId), projectId, r.hash, r.keyword, r.normalized, r.first, r.last, r.branded, ts, ts);
    }
    await db.insert(
      `INSERT INTO project_keywords
         (user_id, project_id, keyword_hash, keyword, normalized_keyword, first_observed_at, last_observed_at, is_branded, created_at, updated_at)
       VALUES ${batch.map(() => `(${placeholders(10)})`).join(', ')}
       ON DUPLICATE KEY UPDATE
         first_observed_at = LEAST(first_observed_at, VALUES(first_observed_at)),
         last_observed_at = GREATEST(last_observed_at, VALUES(last_observed_at)),
         is_branded = VALUES(is_branded),
         updated_at = VALUES(updated_at)`,
      params
    );
  }
  const out = new Map();
  for (const batch of chunksOf(rows, BATCH_ROWS)) {
    const found = await db.query(
      `SELECT id, keyword_hash, relevance_score, relevance_category, override_state
         FROM project_keywords
        WHERE user_id = ? AND project_id = ? AND keyword_hash IN (${placeholders(batch.length)})`,
      [Number(userId), projectId, ...batch.map((r) => r.hash)]
    );
    for (const f of found || []) out.set(f.keyword_hash, f);
  }
  return out;
}

// ---------- rollup upsert ----------

const ROLLUP_COLS = [
  'user_id', 'project_id', 'keyword_id', 'window_days', 'window_end', 'clicks', 'impressions',
  'prev_clicks', 'prev_impressions', 'position', 'prev_position', 'ctr', 'prev_ctr', 'top_page',
  'prev_top_page', 'last_seen_date', 'is_new', 'is_lost', 'is_declining', 'is_low_hanging', 'visible', 'rank_score'
];
const METRIC_UPDATES = [
  'window_end', 'clicks', 'impressions', 'prev_clicks', 'prev_impressions', 'position', 'prev_position',
  'ctr', 'prev_ctr', 'top_page', 'prev_top_page', 'last_seen_date', 'is_low_hanging', 'visible'
].map((c) => `${c} = VALUES(${c})`);

/** When coverage is incomplete is_new/is_lost/is_declining keep their stored values (and a rank they earned). */
export function rollupUpsertSql(rowCount, coverageComplete) {
  const flagUpdates = coverageComplete
    ? ['is_new = VALUES(is_new)', 'is_lost = VALUES(is_lost)', 'is_declining = VALUES(is_declining)', 'rank_score = VALUES(rank_score)']
    : ['rank_score = IF(is_new + is_lost + is_declining > 0, GREATEST(rank_score, VALUES(rank_score)), VALUES(rank_score))'];
  return `INSERT INTO project_keyword_rollups (${ROLLUP_COLS.join(', ')})
       VALUES ${Array(rowCount).fill(`(${placeholders(ROLLUP_COLS.length)})`).join(', ')}
       ON DUPLICATE KEY UPDATE ${[...METRIC_UPDATES, ...flagUpdates].join(', ')}`;
}

async function upsertRollupRows(rows, coverageComplete, db) {
  for (const batch of chunksOf(rows, BATCH_ROWS)) {
    await db.insert(rollupUpsertSql(batch.length, coverageComplete), batch.flat());
  }
}

// ---------- chunk readers ----------

const num = (v) => Number(v) || 0;

async function readChunkQueries(db, { userId, projectId, window: w, cursor }) {
  const rows = await db.query(
    `SELECT query AS q FROM gsc_history
      WHERE user_id = ? AND project_id = ? AND snapshot_date BETWEEN ? AND ?
        AND query IS NOT NULL AND query > ?
      GROUP BY query ORDER BY query LIMIT ${CHUNK_QUERIES + 1}`,
    [String(userId), projectId, w.prevStart, w.end, cursor || '']
  );
  return (rows || []).map((r) => r.q);
}

async function readMetrics(db, { userId, projectId, window: w, queries }) {
  const cur = [w.start, w.end];
  const prev = [w.prevStart, w.prevEnd];
  const between = 'snapshot_date BETWEEN ? AND ?';
  const out = [];
  for (const batch of chunksOf(queries, BATCH_ROWS)) {
    const rows = await db.query(
      `SELECT query AS q,
         SUM(CASE WHEN ${between} THEN clicks ELSE 0 END) AS c_clicks,
         SUM(CASE WHEN ${between} THEN impressions ELSE 0 END) AS c_imp,
         SUM(CASE WHEN ${between} THEN position * impressions ELSE 0 END) AS c_pw,
         SUM(CASE WHEN ${between} THEN clicks ELSE 0 END) AS p_clicks,
         SUM(CASE WHEN ${between} THEN impressions ELSE 0 END) AS p_imp,
         SUM(CASE WHEN ${between} THEN position * impressions ELSE 0 END) AS p_pw,
         DATE_FORMAT(MIN(snapshot_date), '%Y-%m-%d') AS first_date,
         DATE_FORMAT(MAX(snapshot_date), '%Y-%m-%d') AS last_date
       FROM gsc_history
       WHERE user_id = ? AND project_id = ? AND query IN (${placeholders(batch.length)})
       GROUP BY query`,
      [...cur, ...cur, ...cur, ...prev, ...prev, ...prev, String(userId), projectId, ...batch]
    );
    out.push(...(rows || []));
  }
  return out;
}

async function readTopPages(db, { userId, projectId, window: w, queries }) {
  const out = [];
  for (const batch of chunksOf(queries, BATCH_ROWS)) {
    const rows = await db.query(
      `SELECT query AS q, page_url AS page,
         SUM(CASE WHEN snapshot_date BETWEEN ? AND ? THEN impressions ELSE 0 END) AS c_imp,
         SUM(CASE WHEN snapshot_date BETWEEN ? AND ? THEN impressions ELSE 0 END) AS p_imp
       FROM gsc_history
       WHERE user_id = ? AND project_id = ? AND snapshot_date BETWEEN ? AND ?
         AND query IN (${placeholders(batch.length)})
       GROUP BY query, page_url`,
      [w.start, w.end, w.prevStart, w.prevEnd, String(userId), projectId, w.prevStart, w.end, ...batch]
    );
    out.push(...(rows || []));
  }
  return out;
}

/**
 * Builds/refreshes rollup rows for ONE window, resumably.
 * `now`: Date | ms | () => ms (today for the window and, when a function, the budget clock);
 * `clock` overrides the budget clock. Returns { keywords, rollups, hasMore, nextCursor, coverage }.
 */
export async function buildRollups({
  userId, projectId, windowDays, settings, brandTerms = [], now, budgetMs, cursor = null, clock, lagDays = 3, db = defaultDb
} = {}) {
  await ready(db);
  const nowFn = typeof now === 'function' ? now : () => (now == null ? Date.now() : (now instanceof Date ? now.getTime() : Number(now)));
  const budgetClock = clock || (typeof now === 'function' ? now : () => Date.now());
  const startedAt = budgetClock();
  const window = windowFor(windowDays, new Date(nowFn()), lagDays);
  const s = settings || {};

  const coverage = await syncCoverage(userId, projectId, window, db);
  const bounds = await db.queryOne(
    `SELECT DATE_FORMAT(MIN(snapshot_date), '%Y-%m-%d') AS min_date, DATE_FORMAT(MAX(snapshot_date), '%Y-%m-%d') AS max_date
       FROM gsc_history WHERE user_id = ? AND project_id = ?`,
    [String(userId), projectId]
  );
  const ctx = { window, coverageComplete: coverage.complete, projectMinDate: bounds?.min_date || null, projectMaxDate: bounds?.max_date || null };

  let keywords = 0;
  let rollups = 0;
  let nextCursor = cursor;
  let hasMore = true;

  while (hasMore) {
    if (budgetMs != null && budgetClock() - startedAt >= budgetMs && keywords > 0) break;
    const found = await readChunkQueries(db, { userId, projectId, window, cursor: nextCursor });
    const more = found.length > CHUNK_QUERIES;
    const queries = more ? found.slice(0, CHUNK_QUERIES) : found;
    if (!queries.length) { hasMore = false; break; }

    const metricRows = await readMetrics(db, { userId, projectId, window, queries });
    const pageRows = await readTopPages(db, { userId, projectId, window, queries });

    // merge case/accent variants that normalise to the same keyword
    const merged = new Map();
    for (const r of metricRows) {
      const hash = keywordHash(r.q);
      if (!normalizeKeyword(r.q)) continue;
      const m = merged.get(hash) || { hash, keyword: r.q, c: { clicks: 0, impressions: 0, posWeighted: 0 }, p: { clicks: 0, impressions: 0, posWeighted: 0 }, first: r.first_date, last: r.last_date, queries: new Set() };
      m.c.clicks += num(r.c_clicks); m.c.impressions += num(r.c_imp); m.c.posWeighted += num(r.c_pw);
      m.p.clicks += num(r.p_clicks); m.p.impressions += num(r.p_imp); m.p.posWeighted += num(r.p_pw);
      if (r.first_date < m.first) m.first = r.first_date;
      if (r.last_date > m.last) m.last = r.last_date;
      m.queries.add(r.q);
      merged.set(hash, m);
    }
    const topCur = new Map();
    const topPrev = new Map();
    const pick = (map, hash, page, imp) => {
      if (!page || imp <= 0) return;
      const cur = map.get(hash);
      const acc = cur?.pages.get(page) || 0;
      const pages = cur?.pages || new Map();
      pages.set(page, acc + imp);
      map.set(hash, { pages });
    };
    for (const r of pageRows) {
      const hash = keywordHash(r.q);
      pick(topCur, hash, r.page, num(r.c_imp));
      pick(topPrev, hash, r.page, num(r.p_imp));
    }
    const best = (entry) => {
      if (!entry) return null;
      let bp = null; let bi = -1;
      for (const [p, i] of entry.pages) if (i > bi || (i === bi && p < bp)) { bp = p; bi = i; }
      return bp ? bp.slice(0, 1000) : null;
    };

    const items = [...merged.values()];
    const kwMap = await upsertKeywordRows({
      userId, projectId, brandTerms: [...(brandTerms || []), ...(s.brandVariations || [])],
      now: new Date(nowFn()), db,
      entries: items.map((m) => ({ keyword: m.keyword, firstObserved: m.first, lastObserved: m.last }))
    });
    keywords += items.length;

    const rows = [];
    for (const m of items) {
      const kw = kwMap.get(m.hash);
      if (!kw) continue;
      const cm = metricsFromSums(m.c);
      const pm = metricsFromSums(m.p);
      const metrics = {
        clicks: cm.clicks, impressions: cm.impressions, position: cm.position, ctr: cm.ctr,
        prevClicks: pm.clicks, prevImpressions: pm.impressions, firstObserved: m.first, lastSeen: m.last
      };
      const flags = computeFlags(metrics, s, ctx);
      const decided = { isNew: !!flags.isNew, isLost: !!flags.isLost, isDeclining: !!flags.isDeclining, isLowHanging: flags.isLowHanging };
      const rank = combinedRank(decided, { ...metrics, position: metrics.position ?? 0 }, kw.relevance_score);
      const visible = isVisible({ category: kw.relevance_category, override_state: kw.override_state }) ? 1 : 0;
      rows.push([
        Number(userId), projectId, kw.id, windowDays, window.end,
        cm.clicks, cm.impressions, pm.clicks, pm.impressions,
        round2(clamp(cm.position ?? 0, 9999.99)), round2(clamp(pm.position ?? 0, 9999.99)),
        round2(clamp(cm.ctr, 9999.99)), round2(clamp(pm.ctr, 9999.99)),
        best(topCur.get(m.hash)), best(topPrev.get(m.hash)), m.last,
        decided.isNew ? 1 : 0, decided.isLost ? 1 : 0, decided.isDeclining ? 1 : 0, decided.isLowHanging ? 1 : 0,
        visible, Number.isFinite(rank) ? rank : 0
      ]);
    }
    await upsertRollupRows(rows, coverage.complete, db);
    rollups += rows.length;

    nextCursor = queries[queries.length - 1];
    hasMore = more;
  }
  return { keywords, rollups, hasMore, nextCursor: hasMore ? nextCursor : null, coverage, window };
}
