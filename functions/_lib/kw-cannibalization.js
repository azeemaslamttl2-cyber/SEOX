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
/** Default floor on a query's total window impressions (own constant; not the low-hanging setting). Override with ?minImpressions=. */
export const CANNIBALIZATION_MIN_IMPRESSIONS = 20;
/** A previous window needs this many total impressions (and at least 2x the page minimum) before a leader flip counts. */
export const FLIP_MIN_PREV_IMPRESSIONS = 10;
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 50;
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

const TRACKING_PARAM = /^(utm_.*|gclid|fbclid|msclkid|mc_cid|mc_eid)$/i;
/**
 * Canonical page key: https scheme, lowercase host without www., no fragment, tracking params dropped, remaining
 * params sorted, no trailing slash except the root. Applied to both windows before aggregation.
 */
export function normalizeUrl(url) {
  const raw = String(url || '').trim();
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const keep = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    const qs = new URLSearchParams(keep).toString();
    let p = u.pathname;
    if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
    return `https://${host}${u.port ? `:${u.port}` : ''}${p}${qs ? `?${qs}` : ''}`;
  } catch {
    return raw.replace(/#.*$/, '');
  }
}

const byImpressions = (a, b) => (b.impressions - a.impressions) || ((b.clicks || 0) - (a.clicks || 0)) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);

/**
 * pages / prevPages: [{ url, impressions, clicks?, position? }] for the current / previous window.
 * Returns { candidate, status, reason, leaderUrl, prevLeaderUrl, flipped, replaced, shares: { top, second } }.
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
  const prevTotal = (prevPages || []).reduce((a, p) => a + num(p.impressions), 0);
  const prevUsable = prevTotal >= Math.max(FLIP_MIN_PREV_IMPRESSIONS, minPageImpressions * 2);
  // A flip only counts when the previous leader is STILL a live competing page; a leader that vanished was replaced.
  const prevLeaderLive = !!prevLeaderUrl && eligible.some((p) => p.url === prevLeaderUrl);
  const flipped = prevUsable && prevLeaderLive && prevLeaderUrl !== first.url;
  const replaced = prevUsable && !!prevLeaderUrl && !prevLeaderLive;
  const base = { candidate: true, leaderUrl: first.url, prevLeaderUrl: prevUsable ? prevLeaderUrl : null, flipped, replaced, shares: { top, second: sec } };
  const note = replaced ? ' The previous leading URL no longer competes (URL replaced).' : '';
  const out = (r) => ({ ...base, ...r, reason: r.reason + note });

  if (top >= DOMINANT_SHARE) {
    return out({ status: 'normal', reason: `One page holds ${pct(top)} of impressions; the other pages are incidental.` });
  }
  if (top >= DIFFERENT_INTENT_LEADER_SHARE && pathDepth(first.url) !== pathDepth(second.url)) {
    return out({ status: 'normal', reason: `The leading page holds ${pct(top)} and the pages sit at different URL depths, which suggests different intent.` });
  }
  if (top >= LIKELY_SHARE && sec >= LIKELY_SHARE) {
    const gap = Math.abs(first.position - second.position);
    const close = first.position > 0 && second.position > 0 && gap <= LIKELY_POSITION_GAP;
    if (close || flipped) {
      const why = close && flipped ? `their positions are ${gap.toFixed(1)} apart and the leading page changed since the previous period`
        : close ? `their average positions are only ${gap.toFixed(1)} apart`
          : 'the leading page changed since the previous period';
      return out({ status: 'likely', reason: `Two pages split impressions ${pct(top)} / ${pct(sec)} and ${why}.` });
    }
  }
  if (top >= POSSIBLE_SHARE && sec >= POSSIBLE_SHARE) {
    return out({ status: 'possible', reason: `Two pages each hold at least ${pct(POSSIBLE_SHARE)} of impressions (${pct(top)} / ${pct(sec)}).` });
  }
  return out({ status: 'normal', reason: `The second page holds only ${pct(sec)} of impressions.` });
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

export function normalizeCannibalizationOptions(opts = {}, { isAdmin = false } = {}) {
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
  const minImpressions = intParam(opts.minImpressions, 'minImpressions', 0, 100000000, false) ?? CANNIBALIZATION_MIN_IMPRESSIONS;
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

/**
 * Candidate queries. The per-page minimum is applied INSIDE SQL, before the cap, so noise pages (1-4 impressions)
 * of head queries cannot crowd genuine mid-volume cases out of the 300. The derived table is grouped by
 * (query, page_url); the outer GROUP BY q only uses aggregates and the grouping column (ONLY_FULL_GROUP_BY safe).
 * Params: project, user(String), start, end, [like], MIN_PAGE_IMPRESSIONS, minImpressions.
 */
export const CANDIDATE_SQL = (withQ) => `SELECT q, SUM(imp) AS imp, COUNT(*) AS pages
       FROM (SELECT query COLLATE utf8mb4_bin AS q, page_url, SUM(impressions) AS imp
               FROM gsc_history
              WHERE project_id = ? AND user_id = ? AND snapshot_date BETWEEN ? AND ? AND query IS NOT NULL AND page_url IS NOT NULL${withQ ? " AND query LIKE ? ESCAPE '!'" : ''}
              GROUP BY query COLLATE utf8mb4_bin, page_url
             HAVING SUM(impressions) >= ?) t
      GROUP BY q
     HAVING COUNT(*) >= 2 AND SUM(imp) >= ?
      ORDER BY imp DESC LIMIT ${CANDIDATE_CAP}`;

async function loadCandidates(db, userId, projectId, window, { q, minImpressions }) {
  const params = [projectId, String(userId), window.start, window.end];
  const needle = String(q || '').trim().toLowerCase();
  if (needle) params.push(`%${escapeLike(needle)}%`);
  params.push(MIN_PAGE_IMPRESSIONS, minImpressions);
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

const mkAgg = () => ({ clicks: 0, impressions: 0, pw: 0, pClicks: 0, pImpressions: 0, pPw: 0, display: null, bestC: -1, bestP: -1 });

function buildRow(group, kw, isAdmin) {
  // group.pages is keyed by the NORMALISED url; `display` is the highest-impression raw url of that key.
  const pages = [...group.pages.entries()].map(([key, a]) => ({ key, ...a }));
  const displayOf = new Map(pages.map((p) => [p.key, p.display]));
  const cur = pages.filter((p) => p.impressions > 0).map((p) => ({ url: p.key, clicks: p.clicks, impressions: p.impressions, position: p.impressions ? p.pw / p.impressions : 0 }));
  const prevPages = pages.filter((p) => p.pImpressions > 0).map((p) => ({ url: p.key, clicks: p.pClicks, impressions: p.pImpressions, position: p.pImpressions ? p.pPw / p.pImpressions : 0 }));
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

  const sorted = pages.filter((p) => p.impressions > 0).sort((a, b) => byImpressions({ ...a, url: a.key }, { ...b, url: b.key }));
  const out = {
    keyword: kw?.keyword ?? group.keyword,
    keywordId: kw ? num(kw.id) : null,
    totalClicks, totalImpressions: totalImp, position: round(position), pageCount: sorted.length,
    pages: sorted.slice(0, MAX_PAGES_RETURNED).map((p) => ({
      url: p.display, clicks: p.clicks, impressions: p.impressions,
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
      leaderUrl: cls.prevLeaderUrl ? (displayOf.get(cls.prevLeaderUrl) ?? cls.prevLeaderUrl) : null,
      leaderChanged: cls.flipped, leaderReplaced: cls.replaced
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

const cmpKeyword = (a, b) => a.keyword.localeCompare(b.keyword);
const SORT_JS = {
  severity: (a, b) => (SEVERITY[a.status] - SEVERITY[b.status]) || (b.totalImpressions - a.totalImpressions),
  impressions: (a, b) => b.totalImpressions - a.totalImpressions,
  clicks: (a, b) => (b.totalClicks - a.totalClicks) || (b.totalImpressions - a.totalImpressions),
  pages: (a, b) => (b.pageCount - a.pageCount) || (b.totalImpressions - a.totalImpressions),
  keyword: cmpKeyword
};

// ---------- in-process cache of the computed candidate list ----------
// Holds the fully computed, relevance-filtered list (all statuses, unsorted). Status / sort / paging are served from
// it. The key carries user, project, window, search, min impressions, relevance filter, admin-ness and lastSyncedAt,
// so it can never serve across users, projects or admin views, and a new sync invalidates it.

const cache = new Map();
export function __clearCannibalizationCache() { cache.clear(); }
// Drops cached candidate lists after a write that changes relevance/visibility (override, settings). Keys are
// JSON arrays [userId, projectId, ...]; without a projectId the whole cache is cleared.
export function clearCannibalizationCache(projectId) {
  if (projectId == null) { cache.clear(); return; }
  for (const key of [...cache.keys()]) {
    try { if (JSON.parse(key)[1] === projectId) cache.delete(key); } catch { cache.delete(key); }
  }
}
function cacheGet(key) {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() - e.at > CACHE_TTL_MS) { cache.delete(key); return null; }
  cache.delete(key); cache.set(key, e); // refresh recency
  return e.value;
}
function cachePut(key, value) {
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });
  while (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

async function computeRows(db, userId, projectId, window, o, admin) {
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
    const key = normalizeUrl(r.page);
    const a = g.pages.get(key) || mkAgg();
    a.clicks += num(r.c_clicks); a.impressions += num(r.c_imp); a.pw += num(r.c_pw);
    a.pClicks += num(r.p_clicks); a.pImpressions += num(r.p_imp); a.pPw += num(r.p_pw);
    if (num(r.c_imp) > a.bestC || (num(r.c_imp) === a.bestC && num(r.p_imp) > a.bestP)) { a.display = r.page; a.bestC = num(r.c_imp); a.bestP = num(r.p_imp); }
    g.pages.set(key, a);
  }
  const rows = kept.map((g) => buildRow(g, kwByHash.get(g.hash), admin)).filter(Boolean);
  const statusCounts = { all: rows.length, likely: 0, possible: 0, normal: 0 };
  for (const r of rows) statusCounts[r.status] += 1;
  return { rows, statusCounts, capped: cand.capped };
}

// ---------- public API ----------

/**
 * opts: { range|from|to, limit, offset, q, minImpressions, relevance, status, sort }
 * ctx: { isAdmin, db, now }.
 * Returns { rows, total, statusCounts, limit, offset, window, syncState, syncing, lastSyncedAt }.
 * total = rows matching `status`; statusCounts = counts per status for the same q / relevance / window.
 */
export async function listCannibalization(userId, projectId, opts = {}, { isAdmin = false, db = defaultDb, now } = {}) {
  const admin = isAdminFlag(isAdmin);
  // Ownership + window are checked on every request, cache or not.
  const { window, now: at } = await loadContext(userId, projectId, { ...opts, now: now ?? opts.now }, db);
  const o = normalizeCannibalizationOptions(opts, { isAdmin: admin });
  const lastSyncedAt = await readLastSynced(db, userId, projectId);

  const key = JSON.stringify([Number(userId), projectId, window.start, window.end, o.q.toLowerCase(), o.minImpressions, o.relevance, admin, lastSyncedAt]);
  let computed = cacheGet(key);
  if (!computed) {
    computed = await computeRows(db, userId, projectId, window, o, admin);
    cachePut(key, computed);
  }

  let rows = o.status === 'all' ? computed.rows : computed.rows.filter((r) => r.status === o.status);
  rows = [...rows].sort((a, b) => SORT_JS[o.sort](a, b) || cmpKeyword(a, b));

  const stats = await rollupStats(db, userId, projectId, window.kind === 'standard' ? window.windowDays : 365);
  const meta = await deriveSyncState(db, userId, projectId, stats, at);
  return {
    rows: rows.slice(o.offset, o.offset + o.limit),
    total: rows.length, statusCounts: { ...computed.statusCounts },
    limit: o.limit, offset: o.offset,
    window: { ...window, capped: computed.capped },
    syncState: meta.syncState, syncing: meta.syncing, lastSyncedAt
  };
}
