/**
 * Keyword cannibalization on the server dataset (gsc_history, one row per (date, query, page)).
 *
 * Pipeline (all SQL scoped by project_id + user_id, bound params only, no cross-table string compares;
 * gsc_history.user_id is VARCHAR -> String(userId), project_keywords.user_id is BIGINT -> Number):
 *   1. Candidate queries: one bounded GROUP BY on (query COLLATE utf8mb4_bin) over the window with
 *      HAVING COUNT(DISTINCT page_url) >= 2 AND SUM(impressions) >= minImpressions, ORDER BY impressions
 *      DESC LIMIT CANDIDATE_CAP (the 256 KB prod sort buffer only ever sorts the grouped result).
 *   2. Relevance: queries are hashed in JS (keywordHash) and looked up in project_keywords; hidden keywords
 *      are dropped BEFORE the per-page read (same visible rule as isVisible / VISIBLE_SQL).
 *   3. Per-page metrics for the surviving queries only (IN lists <= IN_CHUNK), current AND previous window in
 *      one statement via SUM(CASE ...), impression-weighted position, ctr = clicks / impressions * 100.
 *   4. classifyCannibalization (pure) decides normal | possible | likely.
 * total / paging are computed in JS over the capped candidate set (window.capped = true when the cap hit).
 * Queries that differ only by case/punctuation are merged by keyword hash (candidate grouping is binary, so a
 * variant with a single page of its own is not a candidate by itself).
 */
import { defaultDb } from './sync-store.js';
import { isVisible, keywordHash, normalizeKeyword } from './kw-relevance.js';
import { HIDDEN_RELEVANCE, MAX_LIMIT, MAX_OFFSET, MAX_Q, escapeLike, loadContext, readLastSynced, rollupStats, deriveSyncState } from './keyword-intelligence.js';

// ---------- thresholds (documented constants) ----------

/** A page only competes when it has at least this many impressions in the window. */
export const MIN_PAGE_IMPRESSIONS = 5;
/** One page holding at least this share of impressions makes the others incidental -> normal. */
export const DOMINANT_SHARE = 0.8;
/** Pages at different URL path depth with a leader of at least this share are different intent -> normal. */
export const DIFFERENT_INTENT_LEADER_SHARE = 0.7;
/** possible: the top-2 pages each hold at least this share. */
export const POSSIBLE_SHARE = 0.2;
/** likely: the top-2 pages each hold at least this share AND (close positions OR leader flipped). */
export const LIKELY_SHARE = 0.3;
/** Average positions of the top-2 pages within this many positions count as "competing". */
export const LIKELY_POSITION_GAP = 3;
export const CANDIDATE_CAP = 300;
export const IN_CHUNK = 100;
export const DEFAULT_LIMIT = 10;
export const STATUSES = Object.freeze(['all', 'likely', 'possible', 'normal']);
export const SORTS = Object.freeze(['severity', 'impressions', 'clicks', 'pages', 'keyword']);
const MAX_PAGES_RETURNED = 10;
const SEVERITY = { likely: 0, possible: 1, normal: 2 };

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  e.statusCode = status;
  return e;
}
const bad = (m) => httpError(400, m);
const num = (v) => Number(v) || 0;
const round = (v, d = 2) => { const f = 10 ** d; return Math.round(v * f) / f; };
const placeholders = (n) => Array(n).fill('?').join(', ');
const chunk = (arr, size) => { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; };
const isAdminFlag = (isAdmin) => isAdmin === true || isAdmin === 'admin';

// ---------- pure classification ----------

function pathDepth(url) {
  let path = String(url || '');
  try { path = new URL(path).pathname; } catch { path = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').replace(/[?#].*$/, ''); }
  return path.split('/').filter(Boolean).length;
}

const byImpressions = (a, b) => (b.impressions - a.impressions) || ((b.clicks || 0) - (a.clicks || 0)) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);

/**
 * pages / prevPages: [{ url, impressions, clicks?, position? }] for the current / previous window.
 * Returns { candidate, status, reason, leaderUrl, prevLeaderUrl, flipped, shares: { top, second } }.
 * candidate = false (status 'normal') when fewer than 2 pages reach minPageImpressions. Shares are taken over
 * ALL current-window impressions of the query, so incidental tiny pages still dilute nothing but are counted.
 */
export function classifyCannibalization(pages, prevPages = [], { minPageImpressions = MIN_PAGE_IMPRESSIONS } = {}) {
  const all = (pages || []).map((p) => ({ ...p, impressions: num(p.impressions), clicks: num(p.clicks), position: num(p.position) })).filter((p) => p.impressions > 0).sort(byImpressions);
  const eligible = all.filter((p) => p.impressions >= minPageImpressions);
  if (eligible.length < 2) {
    return { candidate: false, status: 'normal', reason: `Fewer than 2 pages have ${minPageImpressions}+ impressions.`, leaderUrl: all[0]?.url ?? null, prevLeaderUrl: null, flipped: false, shares: { top: 0, second: 0 } };
  }
  const total = all.reduce((a, p) => a + p.impressions, 0);
  const [first, second] = eligible;
  const top = first.impressions / total;
  const sec = second.impressions / total;
  const pct = (v) => `${Math.round(v * 100)}%`;
  const prev = (prevPages || []).map((p) => ({ ...p, impressions: num(p.impressions), clicks: num(p.clicks) })).filter((p) => p.impressions >= minPageImpressions).sort(byImpressions);
  const prevLeaderUrl = prev[0]?.url ?? null;
  const flipped = !!prevLeaderUrl && prevLeaderUrl !== first.url;
  const base = { candidate: true, leaderUrl: first.url, prevLeaderUrl, flipped, shares: { top, second: sec } };

  if (top >= DOMINANT_SHARE) {
    return { ...base, status: 'normal', reason: `One page holds ${pct(top)} of impressions; the other pages are incidental.` };
  }
  if (top >= DIFFERENT_INTENT_LEADER_SHARE && pathDepth(first.url) !== pathDepth(second.url)) {
    return { ...base, status: 'normal', reason: `The leading page holds ${pct(top)} and the pages sit at different URL depths, which suggests different intent.` };
  }
  if (top >= LIKELY_SHARE && sec >= LIKELY_SHARE) {
    const gap = Math.abs(first.position - second.position);
    const close = first.position > 0 && second.position > 0 && gap <= LIKELY_POSITION_GAP;
    if (close || flipped) {
      const why = close && flipped ? `their positions are ${gap.toFixed(1)} apart and the leading page changed since the previous period`
        : close ? `their average positions are only ${gap.toFixed(1)} apart`
          : 'the leading page changed since the previous period';
      return { ...base, status: 'likely', reason: `Two pages split impressions ${pct(top)} / ${pct(sec)} and ${why}.` };
    }
  }
  if (top >= POSSIBLE_SHARE && sec >= POSSIBLE_SHARE) {
    return { ...base, status: 'possible', reason: `Two pages each hold at least ${pct(POSSIBLE_SHARE)} of impressions (${pct(top)} / ${pct(sec)}).` };
  }
  return { ...base, status: 'normal', reason: `The second page holds only ${pct(sec)} of impressions.` };
}

// ---------- option normalisation ----------

function intParam(v, name, min, max, clampIt) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw bad(`${name} must be an integer`);
  if (clampIt) return Math.min(max, Math.max(min, n));
  if (n < min || n > max) throw bad(`${name} must be between ${min} and ${max}`);
  return n;
}

export function normalizeCannibalizationOptions(opts = {}, { isAdmin = false, defaultMinImpressions = 20 } = {}) {
  const relevance = opts.relevance == null || opts.relevance === '' ? 'default' : String(opts.relevance);
  if (relevance !== 'default') {
    if (!HIDDEN_RELEVANCE.includes(relevance)) throw bad(`relevance must be default or one of: ${HIDDEN_RELEVANCE.join(', ')}`);
    if (!isAdmin) throw httpError(403, 'You do not have access to hidden keywords.');
  }
  const status = opts.status == null || opts.status === '' ? 'all' : String(opts.status);
  if (!STATUSES.includes(status)) throw bad(`status must be one of: ${STATUSES.join(', ')}`);
  const sort = opts.sort == null || opts.sort === '' ? 'severity' : String(opts.sort);
  if (!SORTS.includes(sort)) throw bad(`sort must be one of: ${SORTS.join(', ')}`);
  const q = opts.q == null ? '' : String(opts.q).trim();
  if (q.length > MAX_Q) throw bad(`q must be at most ${MAX_Q} characters`);
  const limit = intParam(opts.limit, 'limit', 1, MAX_LIMIT, true) ?? DEFAULT_LIMIT;
  const offset = intParam(opts.offset, 'offset', 0, MAX_OFFSET, false) ?? 0;
  const minImpressions = intParam(opts.minImpressions, 'minImpressions', 0, 100000000, false) ?? Math.max(0, Math.floor(num(defaultMinImpressions)));
  return { relevance, status, sort, q, limit, offset, minImpressions };
}

// ---------- relevance (JS mirror of VISIBLE_SQL / the admin category filters) ----------

const ADMIN_MATCH = {
  all: () => true,
  highly_relevant: (k) => !k?.override_state && k?.relevance_category === 'highly_relevant',
  relevant: (k) => !k?.override_state && k?.relevance_category === 'relevant',
  partially_relevant: (k) => !k?.override_state && k?.relevance_category === 'partially_relevant',
  irrelevant: (k) => !k?.override_state && k?.relevance_category === 'irrelevant',
  needs_review: (k) => !k?.override_state && (!k?.relevance_category || k.relevance_category === 'needs_review'),
  overridden: (k) => !!k?.override_state
};
const matchesRelevance = (kw, relevance) => (relevance === 'default'
  ? !!kw && isVisible({ category: kw.relevance_category, override_state: kw.override_state })
  : ADMIN_MATCH[relevance](kw));

// ---------- SQL reads ----------

export const CANDIDATE_SQL = (withQ) => `SELECT query COLLATE utf8mb4_bin AS q, SUM(impressions) AS imp, COUNT(DISTINCT page_url) AS pages
       FROM gsc_history
      WHERE project_id = ? AND user_id = ? AND snapshot_date BETWEEN ? AND ? AND query IS NOT NULL${withQ ? " AND query LIKE ? ESCAPE '!'" : ''}
      GROUP BY query COLLATE utf8mb4_bin
     HAVING COUNT(DISTINCT page_url) >= 2 AND SUM(impressions) >= ?
      ORDER BY imp DESC LIMIT ${CANDIDATE_CAP}`;

async function loadCandidates(db, userId, projectId, window, { q, minImpressions }) {
  const params = [projectId, String(userId), window.start, window.end];
  const needle = String(q || '').trim().toLowerCase();
  if (needle) params.push(`%${escapeLike(needle)}%`);
  params.push(minImpressions);
  const rows = await db.query(CANDIDATE_SQL(!!needle), params);
  return { rows: rows || [], capped: (rows || []).length >= CANDIDATE_CAP };
}

async function loadKeywordRows(db, userId, projectId, hashes) {
  const out = new Map();
  for (const part of chunk(hashes, IN_CHUNK)) {
    const rows = await db.query(
      `SELECT id, keyword_hash, keyword, relevance_score, relevance_category, relevance_reason, override_state
         FROM project_keywords WHERE user_id = ? AND project_id = ? AND keyword_hash IN (${placeholders(part.length)})`,
      [Number(userId), projectId, ...part]
    );
    for (const r of rows || []) out.set(r.keyword_hash, r);
  }
  return out;
}

const BETWEEN = 'snapshot_date BETWEEN ? AND ?';
export const PAGE_SQL = (n) => `SELECT query COLLATE utf8mb4_bin AS q, page_url AS page,
       SUM(CASE WHEN ${BETWEEN} THEN clicks ELSE 0 END) AS c_clicks,
       SUM(CASE WHEN ${BETWEEN} THEN impressions ELSE 0 END) AS c_imp,
       SUM(CASE WHEN ${BETWEEN} THEN position * impressions ELSE 0 END) AS c_pw,
       SUM(CASE WHEN ${BETWEEN} THEN clicks ELSE 0 END) AS p_clicks,
       SUM(CASE WHEN ${BETWEEN} THEN impressions ELSE 0 END) AS p_imp,
       SUM(CASE WHEN ${BETWEEN} THEN position * impressions ELSE 0 END) AS p_pw
     FROM gsc_history
    WHERE project_id = ? AND user_id = ? AND snapshot_date BETWEEN ? AND ? AND page_url IS NOT NULL AND query IN (${placeholders(n)})
    GROUP BY query COLLATE utf8mb4_bin, page_url`;

async function loadPageRows(db, userId, projectId, window, queries) {
  const cur = [window.start, window.end];
  const prev = [window.prevStart, window.prevEnd];
  const all = [];
  for (const part of chunk(queries, IN_CHUNK)) {
    const rows = await db.query(
      PAGE_SQL(part.length),
      [...cur, ...cur, ...cur, ...prev, ...prev, ...prev, projectId, String(userId), window.prevStart, window.end, ...part]
    );
    all.push(...(rows || []));
  }
  return all;
}

// ---------- row assembly ----------

const mkAgg = () => ({ clicks: 0, impressions: 0, pw: 0, pClicks: 0, pImpressions: 0, pPw: 0 });

function buildRow(group, kw, isAdmin) {
  const pages = [...group.pages.entries()].map(([url, a]) => ({ url, ...a }));
  const cur = pages.filter((p) => p.impressions > 0).map((p) => ({ url: p.url, clicks: p.clicks, impressions: p.impressions, position: p.impressions ? p.pw / p.impressions : 0 }));
  const prevPages = pages.filter((p) => p.pImpressions > 0).map((p) => ({ url: p.url, clicks: p.pClicks, impressions: p.pImpressions, position: p.pImpressions ? p.pPw / p.pImpressions : 0 }));
  const cls = classifyCannibalization(cur, prevPages);
  if (!cls.candidate) return null;

  const totalImp = cur.reduce((a, p) => a + p.impressions, 0);
  const totalClicks = cur.reduce((a, p) => a + p.clicks, 0);
  const pw = pages.reduce((a, p) => a + p.pw, 0);
  const prevImp = prevPages.reduce((a, p) => a + p.impressions, 0);
  const prevClicks = prevPages.reduce((a, p) => a + p.clicks, 0);
  const prevPw = pages.reduce((a, p) => a + p.pPw, 0);
  const position = totalImp ? pw / totalImp : 0;
  const prevPosition = prevImp ? prevPw / prevImp : 0;

  const sorted = pages.filter((p) => p.impressions > 0).sort(byImpressions);
  const out = {
    keyword: kw?.keyword ?? group.keyword,
    keywordId: kw ? num(kw.id) : null,
    totalClicks, totalImpressions: totalImp, position: round(position), pageCount: sorted.length,
    pages: sorted.slice(0, MAX_PAGES_RETURNED).map((p) => ({
      url: p.url, clicks: p.clicks, impressions: p.impressions,
      ctr: p.impressions ? round((p.clicks / p.impressions) * 100) : 0,
      position: round(p.impressions ? p.pw / p.impressions : 0),
      impressionShare: round((p.impressions / totalImp) * 100, 1),
      prevImpressions: p.pImpressions,
      prevPosition: p.pImpressions ? round(p.pPw / p.pImpressions) : null
    })),
    previous: {
      totalImpressions: prevImp, totalClicks: prevClicks,
      position: prevImp ? round(prevPosition) : null,
      positionChange: prevImp && totalImp ? round(position - prevPosition) : null,
      leaderUrl: cls.prevLeaderUrl, leaderChanged: cls.flipped
    },
    status: cls.status, reason: cls.reason,
    relevanceScore: kw?.relevance_score == null ? null : num(kw.relevance_score),
    relevanceCategory: kw?.override_state === 'relevant' ? 'relevant' : (kw?.relevance_category ?? null)
  };
  if (!isAdmin) {
    // Effective relevance only: never expose hidden/partial/needs_review values to non-admins.
    out.relevanceCategory = out.relevanceCategory === 'highly_relevant' || out.relevanceCategory === 'relevant' ? out.relevanceCategory : null;
  } else {
    out.relevanceCategory = kw?.relevance_category ?? null;
    out.relevanceReason = kw?.relevance_reason ?? null;
    out.overrideState = kw?.override_state ?? null;
  }
  return out;
}

const SORT_JS = {
  severity: (a, b) => (SEVERITY[a.status] - SEVERITY[b.status]) || (b.totalImpressions - a.totalImpressions),
  impressions: (a, b) => b.totalImpressions - a.totalImpressions,
  clicks: (a, b) => (b.totalClicks - a.totalClicks) || (b.totalImpressions - a.totalImpressions),
  pages: (a, b) => (b.pageCount - a.pageCount) || (b.totalImpressions - a.totalImpressions),
  keyword: (a, b) => (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0)
};

// ---------- public API ----------

/**
 * opts: { range|from|to, limit, offset, q, minImpressions, relevance, status, sort }
 * ctx: { isAdmin, db, now }. Returns { rows, total, limit, offset, window, syncState, syncing, lastSyncedAt }.
 */
export async function listCannibalization(userId, projectId, opts = {}, { isAdmin = false, db = defaultDb, now } = {}) {
  const admin = isAdminFlag(isAdmin);
  const { settings, window, now: at } = await loadContext(userId, projectId, { ...opts, now: now ?? opts.now }, db);
  const o = normalizeCannibalizationOptions(opts, { isAdmin: admin, defaultMinImpressions: Number.isFinite(settings?.minImpressions) ? settings.minImpressions : 20 });

  const cand = await loadCandidates(db, userId, projectId, window, o);
  // Group binary-distinct query strings under their normalised hash.
  const groups = new Map();
  for (const c of cand.rows) {
    if (!c.q || !normalizeKeyword(c.q)) continue;
    const hash = keywordHash(c.q);
    const g = groups.get(hash);
    if (g) g.queries.push(c.q);
    else groups.set(hash, { hash, keyword: c.q, queries: [c.q], pages: new Map() });
  }
  const kwByHash = await loadKeywordRows(db, userId, projectId, [...groups.keys()]);
  const kept = [...groups.values()].filter((g) => matchesRelevance(kwByHash.get(g.hash), o.relevance));

  const queries = kept.flatMap((g) => g.queries);
  const byHash = new Map(kept.map((g) => [g.hash, g]));
  for (const r of queries.length ? await loadPageRows(db, userId, projectId, window, queries) : []) {
    const g = r.q ? byHash.get(keywordHash(r.q)) : null;
    if (!g || !r.page) continue;
    const a = g.pages.get(r.page) || mkAgg();
    a.clicks += num(r.c_clicks); a.impressions += num(r.c_imp); a.pw += num(r.c_pw);
    a.pClicks += num(r.p_clicks); a.pImpressions += num(r.p_imp); a.pPw += num(r.p_pw);
    g.pages.set(r.page, a);
  }

  let rows = kept.map((g) => buildRow(g, kwByHash.get(g.hash), admin)).filter(Boolean);
  if (o.status !== 'all') rows = rows.filter((r) => r.status === o.status);
  rows.sort((a, b) => SORT_JS[o.sort](a, b) || (a.keyword < b.keyword ? -1 : 1));
  const total = rows.length;

  const stats = await rollupStats(db, userId, projectId, window.kind === 'standard' ? window.windowDays : 365);
  const meta = await deriveSyncState(db, userId, projectId, stats, at);
  const lastSyncedAt = await readLastSynced(db, userId, projectId);
  return {
    rows: rows.slice(o.offset, o.offset + o.limit),
    total, limit: o.limit, offset: o.offset,
    window: { ...window, capped: cand.capped },
    syncState: meta.syncState, syncing: meta.syncing, lastSyncedAt
  };
}
