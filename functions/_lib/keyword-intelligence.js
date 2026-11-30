/**
 * KeywordIntelligenceService: read side of the GSC keyword dataset (rollups built by kw-rollup.js).
 *
 * Every exported function takes an optional LAST `db` argument ({ query, queryOne, insert, update }).
 * Standard ranges (7d/28d/3m/6m/12m) read project_keyword_rollups (window_days). Custom from/to ranges
 * are aggregated live from gsc_history over EVERY query in [prevStart, end] (IN-lists of at most
 * CUSTOM_BATCH); flags are then decided with the SAME computeFlags/combinedRank as the rollup
 * builder, so one definition exists. window.capped stays in the response and is always false.
 *
 * Lists and counts share buildPredicate(), so the SQL WHERE text is identical; custom ranges use the
 * matching JS predicate generated from the same spec. Ownership is checked through user_projects with
 * bound params only (user_projects is utf8mb4_0900_ai_ci in prod, every other table general_ci), so no
 * string column is ever compared across tables. kw tables bind user_id as Number, gsc_history as String.
 * Ranked list queries select only narrow columns (keyword ids) in the sorted step and fetch the wide
 * columns (top_page VARCHAR(1000)) in a second keyed read, so the 256 KB prod sort buffer is safe.
 */
import { defaultDb, ready, toSqlUtc, fromSqlUtc } from './sync-store.js';
import { getKwSettings, saveKwSettings } from './kw-settings.js';
import { isVisible, keywordHash, normalizeKeyword } from './kw-relevance.js';
import { setKeywordOverride } from './kw-relevance-ai.js';
import { clearCannibalizationCache } from './kw-cannibalization.js';
import { windowFor, STANDARD_WINDOWS, computeFlags, combinedRank, metricsFromSums, syncCoverage } from './kw-rollup.js';

export const RANGE_DAYS = Object.freeze({ '7d': 7, '28d': 28, '3m': 90, '6m': 180, '12m': 365 });
export const DEFAULT_RANGE = '28d';
export const LAG_DAYS = 3;
export const MAX_CUSTOM_DAYS = 400;
export const CUSTOM_BATCH = 500;
export const MAX_LIMIT = 100;
export const MAX_OFFSET = 10000;
export const MAX_Q = 80;
export const KINDS = Object.freeze(['new', 'low-hanging', 'lost', 'all']);
export const BRANDS = Object.freeze(['all', 'branded', 'non-branded']);
// view=all only. 'gsc': every Search Console keyword with impressions in the range, whatever its relevance
// (the owner's own GSC data, open to non-admins); 'gsc-relevant': the same, visible keywords only.
export const SCOPES = Object.freeze(['gsc', 'gsc-relevant']);
export const HIDDEN_RELEVANCE = Object.freeze(['all', 'highly_relevant', 'relevant', 'partially_relevant', 'irrelevant', 'needs_review', 'overridden']);
const STALE_RUN_MINUTES = 30;
const NEW_PROJECT_SYNC_GRACE_MINUTES = 30;
const DAY_MS = 86400000;

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  e.statusCode = status;
  return e;
}
const bad = (m) => httpError(400, m);
const isAdminRole = (role) => role === 'admin' || role?.admin === true;
const uid = (userId) => Number(userId);
const num = (v) => Number(v) || 0;
const placeholders = (n) => Array(n).fill('?').join(', ');

// ---------- windows ----------

const ISO_DATE = /^\d{4}-\d\d-\d\d$/;
function validIso(s) {
  if (typeof s !== 'string' || !ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const dayMs = (s) => Date.parse(`${s}T00:00:00Z`);
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * range: 7d|28d|3m|6m|12m|custom (default 28d; from+to without range means custom).
 * Custom: from <= to, at most 400 days, to <= today(UTC) - 3 days. Invalid -> 400.
 */
export function resolveWindow({ range, from, to } = {}, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const hasDates = (from != null && from !== '') || (to != null && to !== '');
  const r = range == null || range === '' ? (hasDates ? 'custom' : DEFAULT_RANGE) : String(range);
  if (r !== 'custom') {
    const days = RANGE_DAYS[r];
    if (!days) throw bad(`range must be one of: ${[...Object.keys(RANGE_DAYS), 'custom'].join(', ')}`);
    return { kind: 'standard', windowDays: days, days, capped: false, ...windowFor(days, nowDate, LAG_DAYS) };
  }
  if (!validIso(from) || !validIso(to)) throw bad('from and to must be ISO dates (YYYY-MM-DD) for a custom range');
  if (from > to) throw bad('from must be on or before to');
  const days = Math.round((dayMs(to) - dayMs(from)) / DAY_MS) + 1;
  if (days > MAX_CUSTOM_DAYS) throw bad(`custom range may span at most ${MAX_CUSTOM_DAYS} days`);
  const latest = isoDay(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate()) - LAG_DAYS * DAY_MS);
  if (to > latest) throw bad(`to must be on or before ${latest} (Search Console data lags ${LAG_DAYS} days)`);
  const prevEndMs = dayMs(from) - DAY_MS;
  return {
    kind: 'custom', windowDays: null, capped: false, start: from, end: to,
    prevStart: isoDay(prevEndMs - (days - 1) * DAY_MS), prevEnd: isoDay(prevEndMs), days
  };
}

// ---------- predicate (shared by list + count) ----------

const RELEVANCE_FILTERS = {
  all: { sql: null, js: () => true },
  highly_relevant: { sql: 'k.override_state IS NULL AND k.relevance_category = ?', arg: 'highly_relevant', js: (i) => !i.overrideState && i.relevanceCategory === 'highly_relevant' },
  relevant: { sql: 'k.override_state IS NULL AND k.relevance_category = ?', arg: 'relevant', js: (i) => !i.overrideState && i.relevanceCategory === 'relevant' },
  partially_relevant: { sql: 'k.override_state IS NULL AND k.relevance_category = ?', arg: 'partially_relevant', js: (i) => !i.overrideState && i.relevanceCategory === 'partially_relevant' },
  irrelevant: { sql: 'k.override_state IS NULL AND k.relevance_category = ?', arg: 'irrelevant', js: (i) => !i.overrideState && i.relevanceCategory === 'irrelevant' },
  needs_review: {
    sql: "k.override_state IS NULL AND (k.relevance_category IS NULL OR k.relevance_category = 'needs_review')",
    js: (i) => !i.overrideState && (!i.relevanceCategory || i.relevanceCategory === 'needs_review')
  },
  overridden: { sql: 'k.override_state IS NOT NULL', js: (i) => !!i.overrideState }
};

// Fail-closed visibility: the denormalised r.visible flag AND the live classification/override must agree.
export const VISIBLE_SQL = "r.visible = 1 AND (k.override_state = 'relevant' OR (k.override_state IS NULL AND k.relevance_category IN ('highly_relevant', 'relevant', 'needs_review')))";
// Lost rows are guarded against stale flags: lost needs no impressions now, declining needs some.
export const LOST_SQL = '((r.is_lost = 1 AND r.impressions = 0) OR (r.is_declining = 1 AND r.impressions > 0))';

const KIND_SQL = {
  new: 'r.is_new = 1',
  'low-hanging': 'r.is_low_hanging = 1',
  lost: LOST_SQL,
  dashboard: `(r.is_new = 1 OR r.is_low_hanging = 1 OR ${LOST_SQL})`,
  all: null
};
const isLostItem = (i) => (i.flags.isLost && i.impressions === 0) || (i.flags.isDeclining && i.impressions > 0);
const KIND_JS = {
  new: (i) => i.flags.isNew,
  'low-hanging': (i) => i.flags.isLowHanging,
  lost: (i) => isLostItem(i),
  dashboard: (i) => i.flags.isNew || i.flags.isLowHanging || isLostItem(i),
  all: () => true
};

export function escapeLike(s) {
  return String(s).replace(/[!%_]/g, (c) => `!${c}`);
}

/**
 * relevance: 'default' (visible only) or an admin category from HIDDEN_RELEVANCE. `isAdmin` is enforced by
 * normalizeOptions, never here. Returns { where, params, matches(item) } - `where` covers scope, window,
 * stale-row exclusion, kind, visibility, brand and q, so list and count use the identical text.
 */
export function buildPredicate({ kind = 'all', relevance = 'default', brand = 'all', q = '', scope = null, windowDays, userId, projectId } = {}) {
  if (!(kind in KIND_SQL)) throw bad(`kind must be one of: ${KINDS.join(', ')}`);
  if (relevance !== 'default' && !RELEVANCE_FILTERS[relevance]) throw bad(`relevance must be default or one of: ${HIDDEN_RELEVANCE.join(', ')}`);
  if (!BRANDS.includes(brand)) throw bad(`brand must be one of: ${BRANDS.join(', ')}`);
  const clauses = [
    'r.user_id = ?', 'r.project_id = ?', 'r.window_days = ?',
    'k.user_id = ?', 'k.project_id = ?',
    '(r.impressions > 0 OR r.prev_impressions > 0)'
  ];
  const params = [uid(userId), projectId, windowDays, uid(userId), projectId];
  if (KIND_SQL[kind]) clauses.push(KIND_SQL[kind]);
  if (scope) clauses.push('r.impressions > 0');
  if (scope === 'gsc') { /* no relevance restriction */ }
  else if (relevance === 'default') clauses.push(VISIBLE_SQL);
  else if (RELEVANCE_FILTERS[relevance].sql) {
    clauses.push(RELEVANCE_FILTERS[relevance].sql);
    if (RELEVANCE_FILTERS[relevance].arg) params.push(RELEVANCE_FILTERS[relevance].arg);
  }
  if (brand === 'branded') clauses.push('k.is_branded = 1');
  else if (brand === 'non-branded') clauses.push('k.is_branded = 0');
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    clauses.push("k.keyword LIKE ? ESCAPE '!'");
    params.push(`%${escapeLike(needle)}%`);
  }
  const matches = (item) => {
    if (!(item.impressions > 0 || item.prevImpressions > 0)) return false;
    if (!KIND_JS[kind](item)) return false;
    if (scope && !(item.impressions > 0)) return false;
    if (scope !== 'gsc' && (relevance === 'default' ? !item.visible : !RELEVANCE_FILTERS[relevance].js(item))) return false;
    if (brand === 'branded' && !item.isBranded) return false;
    if (brand === 'non-branded' && item.isBranded) return false;
    if (needle && !String(item.keyword).toLowerCase().includes(needle)) return false;
    return true;
  };
  return { where: clauses.join(' AND '), params, matches };
}

// ---------- sorting ----------

// Position sort: rows without impressions (position 0) always go last.
const SORT_COLUMNS = {
  rank: { sql: 'r.rank_score', js: (i) => i.rankScore, dir: 'desc' },
  clicks: { sql: 'r.clicks', js: (i) => i.clicks, dir: 'desc' },
  impressions: { sql: 'r.impressions', js: (i) => i.impressions, dir: 'desc' },
  position: { sql: 'r.impressions = 0 ASC, r.position', js: (i) => i.position, dir: 'asc' },
  ctr: { sql: 'r.ctr', js: (i) => i.ctr, dir: 'desc' },
  first_observed: { sql: 'k.first_observed_at', js: (i) => i.firstObserved || '', dir: 'desc' },
  keyword: { sql: 'k.keyword', js: (i) => String(i.keyword).toLowerCase(), dir: 'asc' }
};
export const SORTS_BY_KIND = Object.freeze({
  new: ['rank', 'clicks', 'impressions', 'position', 'ctr', 'first_observed', 'keyword'],
  'low-hanging': ['rank', 'clicks', 'impressions', 'position', 'ctr', 'keyword'],
  lost: ['rank', 'clicks', 'impressions', 'position', 'ctr', 'keyword'],
  all: ['rank', 'clicks', 'impressions', 'position', 'ctr', 'first_observed', 'keyword']
});

// ---------- option normalisation ----------

function intParam(v, name, min, max, clampIt) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw bad(`${name} must be an integer`);
  if (clampIt) return Math.min(max, Math.max(min, n));
  if (n < min || n > max) throw bad(`${name} must be between ${min} and ${max}`);
  return n;
}

export function normalizeOptions(kind, opts = {}, { isAdmin = false, defaultLimit = 10 } = {}) {
  if (!KINDS.includes(kind)) throw bad(`kind must be one of: ${KINDS.join(', ')}`);
  const relevance = opts.relevance == null || opts.relevance === '' ? 'default' : String(opts.relevance);
  if (relevance !== 'default') {
    if (!HIDDEN_RELEVANCE.includes(relevance)) throw bad(`relevance must be default or one of: ${HIDDEN_RELEVANCE.join(', ')}`);
    if (!isAdmin) throw httpError(403, 'You do not have access to hidden keywords.');
  }
  const brand = opts.brand == null || opts.brand === '' ? 'all' : String(opts.brand);
  if (!BRANDS.includes(brand)) throw bad(`brand must be one of: ${BRANDS.join(', ')}`);
  const q = opts.q == null ? '' : String(opts.q).trim();
  if (q.length > MAX_Q) throw bad(`q must be at most ${MAX_Q} characters`);
  const sort = opts.sort == null || opts.sort === '' ? 'rank' : String(opts.sort);
  if (!SORTS_BY_KIND[kind].includes(sort)) throw bad(`sort must be one of: ${SORTS_BY_KIND[kind].join(', ')}`);
  const dirRaw = opts.dir == null || opts.dir === '' ? SORT_COLUMNS[sort].dir : String(opts.dir).toLowerCase();
  if (dirRaw !== 'asc' && dirRaw !== 'desc') throw bad('dir must be asc or desc');
  const limit = intParam(opts.limit, 'limit', 1, MAX_LIMIT, true) ?? Math.min(MAX_LIMIT, Math.max(1, defaultLimit));
  // No result cap on lists: every page up to the last row must be reachable (MAX_OFFSET is the cannibalization view's).
  const offset = intParam(opts.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, false) ?? 0;
  const scope = opts.scope == null || opts.scope === '' ? null : String(opts.scope);
  if (scope && (kind !== 'all' || !SCOPES.includes(scope))) throw bad(`scope must be one of: ${SCOPES.join(', ')} (view=all only)`);
  return { relevance, brand, q, sort, dir: dirRaw, limit, offset, scope };
}

// ---------- context (ownership + settings + window) ----------

export async function loadContext(userId, projectId, opts, db) {
  if (!projectId || typeof projectId !== 'string' || projectId.length > 255) throw bad('projectId is required');
  if (!Number.isSafeInteger(uid(userId))) throw httpError(401, 'Unauthorized');
  await ready(db);
  const owned = await db.queryOne('SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [uid(userId), projectId]);
  if (!owned) throw httpError(404, 'Project not found');
  const settings = await getKwSettings(uid(userId), projectId, db);
  if (!settings) throw httpError(404, 'Project not found');
  const now = opts.now instanceof Date ? opts.now : (opts.now != null ? new Date(opts.now) : new Date());
  const window = resolveWindow({ range: opts.range, from: opts.from, to: opts.to }, now);
  return { settings, window, now };
}

function assertAdmin(role) {
  if (!isAdminRole(role)) throw httpError(403, 'You do not have admin access.');
}

// ---------- row mapping ----------

const ROW_COLUMNS = `r.keyword_id AS keyword_id, r.clicks, r.impressions, r.ctr, r.position, r.prev_clicks, r.prev_impressions,
  r.prev_ctr, r.prev_position, r.top_page, r.prev_top_page, DATE_FORMAT(r.last_seen_date, '%Y-%m-%d') AS last_seen_date,
  r.is_new, r.is_lost, r.is_declining, r.is_low_hanging, r.visible, r.rank_score,
  k.keyword, k.is_branded, k.relevance_score, k.relevance_category, k.relevance_reason, k.override_state,
  DATE_FORMAT(k.first_observed_at, '%Y-%m-%d') AS first_observed`;

function kindsOf(flags, impressions) {
  const out = [];
  if (flags.isNew) out.push('new');
  if (flags.isLowHanging) out.push('low-hanging');
  if (lostStatusOf(flags, impressions)) out.push('lost');
  return out;
}

function lostStatusOf(flags, impressions) {
  if (flags.isLost && impressions === 0) return 'lost';
  if (flags.isDeclining && impressions > 0) return 'declining';
  return null;
}

function toItem(row) {
  const flags = { isNew: !!num(row.is_new), isLost: !!num(row.is_lost), isDeclining: !!num(row.is_declining), isLowHanging: !!num(row.is_low_hanging) };
  const item = {
    keywordId: num(row.keyword_id),
    keyword: row.keyword,
    clicks: num(row.clicks),
    impressions: num(row.impressions),
    ctr: num(row.ctr),
    position: num(row.position),
    prevClicks: num(row.prev_clicks),
    prevImpressions: num(row.prev_impressions),
    prevCtr: num(row.prev_ctr),
    prevPosition: num(row.prev_position),
    topPage: row.top_page ?? null,
    prevTopPage: row.prev_top_page ?? null,
    lastSeenDate: dateStr(row.last_seen_date),
    firstObserved: dateStr(row.first_observed),
    lostStatus: lostStatusOf(flags, num(row.impressions)),
    relevanceScore: row.relevance_score == null ? null : num(row.relevance_score),
    relevanceCategory: row.relevance_category ?? null,
    isBranded: !!num(row.is_branded),
    rankScore: num(row.rank_score),
    kinds: kindsOf(flags, num(row.impressions)),
    // internal (stripped by publicRow)
    flags, visible: !!num(row.visible), overrideState: row.override_state ?? null, _reason: row.relevance_reason ?? null
  };
  return item;
}

export function publicRow(item, isAdmin, everyRating = false) {
  const { flags, visible, overrideState, _reason, rankScore, kinds, ...rest } = item;
  const out = { ...rest, kinds };
  if (!isAdmin && everyRating) {
    // The Search Console list includes every keyword, so it states each real rating instead of blanking it.
    out.relevanceCategory = overrideState || rest.relevanceCategory;
  } else if (!isAdmin) {
    // Effective relevance only: never expose hidden/partial/needs_review values to non-admins.
    out.relevanceCategory = overrideState === 'relevant' ? 'relevant'
      : (rest.relevanceCategory === 'highly_relevant' || rest.relevanceCategory === 'relevant' || rest.relevanceCategory === 'needs_review') ? rest.relevanceCategory : null;
  }
  if (isAdmin) {
    out.relevanceReason = _reason;
    out.overrideState = overrideState;
  }
  return out;
}

// ---------- sync meta ----------

function parseSummary(v) {
  if (v && typeof v === 'object') return v;
  if (typeof v === 'string' && v) { try { const p = JSON.parse(v); return p && typeof p === 'object' ? p : {}; } catch { return {}; } }
  return {};
}
// DATETIME columns are stored as UTC wall clock; always go through fromSqlUtc (host TZ is not UTC in prod).
function toIso(v) {
  return fromSqlUtc(v)?.toISOString() ?? null;
}
// DATE columns: strings stay 'YYYY-MM-DD'; mysql2 Dates are built from LOCAL components.
export function dateStr(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const p = (n) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  const m = /^\d{4}-\d\d-\d\d/.exec(String(v));
  return m ? m[0] : null;
}

export async function readLastSynced(db, userId, projectId) {
  // Latest completed gsc run that actually pulled data (skipped runs, e.g. not_connected, do not count).
  const rows = await db.query(
    `SELECT sr.finished_at AS finished_at, sr.summary AS summary
       FROM project_sync_source_runs sr
       JOIN project_sync_runs r ON r.id = sr.run_id
      WHERE r.user_id = ? AND r.project_id = ? AND sr.source = 'gsc' AND sr.status = 'completed'
      ORDER BY sr.id DESC LIMIT 10`,
    [uid(userId), projectId]
  );
  for (const row of rows || []) {
    if (!parseSummary(row.summary).skipped) return toIso(row.finished_at);
  }
  return null;
}

/**
 * stats: { rollupRows, visibleRows } for the non-stale rollup rows of the window in use.
 * Order: rollups exist -> data wins (visible rows -> ready). No rollups -> no_gsc | syncing | no_property | no_data.
 * Rollups but nothing visible -> syncing | pending_classification | no_relevant. `syncing` (boolean)
 * is reported separately so a populated dashboard can still show a "syncing" hint.
 */
export async function deriveSyncState(db, userId, projectId, stats, now = new Date()) {
  const running = async () => {
    const cutoff = toSqlUtc(new Date(now.getTime() - STALE_RUN_MINUTES * 60000));
    const r = await db.queryOne(
      "SELECT id FROM project_sync_runs WHERE user_id = ? AND project_id = ? AND status = 'running' AND started_at > ? LIMIT 1",
      [uid(userId), projectId, cutoff]
    );
    if (r) return true;
    const s = await db.queryOne('SELECT resume_scope, updated_at FROM project_sync_settings WHERE user_id = ? AND project_id = ? LIMIT 1', [uid(userId), projectId]);
    const scope = String(s?.resume_scope || '').split(',').map((x) => x.trim());
    if (!(scope.includes('keywords') || scope.includes('gsc'))) return false;
    // A stale resume_scope (not touched for 24 h) must not keep the project in 'syncing' forever.
    const touched = fromSqlUtc(s.updated_at);
    return !!touched && now.getTime() - touched.getTime() < 24 * 3600000;
  };
  if (!stats.rollupRows) {
    const lastRun = await db.queryOne(
      `SELECT sr.summary AS summary FROM project_sync_source_runs sr
         JOIN project_sync_runs r ON r.id = sr.run_id
        WHERE r.user_id = ? AND r.project_id = ? AND sr.source = 'gsc' ORDER BY sr.id DESC LIMIT 1`,
      [uid(userId), projectId]
    );
    const conn = await db.queryOne(
      'SELECT id FROM gsc_connections WHERE user_id = ? AND (project_id = ? OR project_id IS NULL) LIMIT 1',
      [uid(userId), projectId]
    );
    const notConnected = parseSummary(lastRun?.summary).skipped === 'not_connected';
    if (!conn || notConnected) return { syncState: 'no_gsc', syncing: false };
    if (await running()) return { syncState: 'syncing', syncing: true };
    const hist = await db.queryOne('SELECT 1 AS n FROM gsc_history WHERE project_id = ? AND user_id = ? LIMIT 1', [projectId, String(userId)]);
    // History without a keyword index yet means the rollup/classification pass has not finished.
    if (hist) return { syncState: 'syncing', syncing: true };
    // A new project's first sync is queued (enabled schedule that has never run): still "syncing", not "no data".
    const sched = await db.queryOne('SELECT enabled, last_run_at FROM project_sync_settings WHERE user_id = ? AND project_id = ? LIMIT 1', [uid(userId), projectId]);
    if (sched && Number(sched.enabled) === 1 && !sched.last_run_at) return { syncState: 'syncing', syncing: true };
    // The last Search Console sync could not find this site among the connected account's properties: say so
    // (an actionable state) instead of the vague "no data". Polling is not needed; Studio re-checks on its own.
    if (parseSummary(lastRun?.summary).code === 'GSC_SITE_NOT_FOUND') return { syncState: 'no_property', syncing: false };
    // A project that was just added and has not had any sync attempt yet: its first sync is being started right now
    // (the settings row is seeded asynchronously), so show "syncing" rather than a misleading "no data".
    if (!lastRun) {
      const age = await db.queryOne('SELECT TIMESTAMPDIFF(MINUTE, created_at, NOW()) AS age FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [uid(userId), projectId]).catch(() => null);
      const minutes = Number(age?.age);
      if (Number.isFinite(minutes) && minutes >= 0 && minutes < NEW_PROJECT_SYNC_GRACE_MINUTES) return { syncState: 'syncing', syncing: true };
    }
    return { syncState: 'no_data', syncing: false };
  }
  if (stats.visibleRows > 0) return { syncState: 'ready', syncing: await running() };
  if (await running()) return { syncState: 'syncing', syncing: true };
  const kc = await db.queryOne(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN k.override_state IS NULL AND (k.relevance_category IS NULL OR k.relevance_category = 'needs_review') THEN 1 ELSE 0 END) AS pending
       FROM project_keyword_rollups r JOIN project_keywords k ON k.id = r.keyword_id
      WHERE r.user_id = ? AND r.project_id = ? AND r.window_days = ? AND k.user_id = ? AND k.project_id = ?
        AND (r.impressions > 0 OR r.prev_impressions > 0)`,
    [uid(userId), projectId, stats.windowDays, uid(userId), projectId]
  );
  // Any not-yet-classified keyword in the window means the empty list may be transient.
  if (num(kc?.pending) > 0) return { syncState: 'pending_classification', syncing: false };
  return { syncState: 'no_relevant', syncing: false };
}

export async function rollupStats(db, userId, projectId, windowDays) {
  const row = await db.queryOne(
    `SELECT COUNT(*) AS n, SUM(CASE WHEN ${VISIBLE_SQL} THEN 1 ELSE 0 END) AS vis
       FROM project_keyword_rollups r JOIN project_keywords k ON k.id = r.keyword_id
      WHERE r.user_id = ? AND r.project_id = ? AND r.window_days = ? AND k.user_id = ? AND k.project_id = ?
        AND (r.impressions > 0 OR r.prev_impressions > 0)`,
    [uid(userId), projectId, windowDays, uid(userId), projectId]
  );
  return { rollupRows: num(row?.n), visibleRows: num(row?.vis), windowDays };
}

// ---------- custom range (live) ----------

async function loadCustomItems(db, userId, projectId, window, settings) {
  const spanFrom = window.prevStart;
  const cand = await db.query(
    `SELECT query COLLATE utf8mb4_bin AS q, SUM(impressions) AS imp
       FROM gsc_history
      WHERE project_id = ? AND user_id = ? AND snapshot_date BETWEEN ? AND ? AND query IS NOT NULL
      GROUP BY query COLLATE utf8mb4_bin`,
    [projectId, String(userId), spanFrom, window.end]
  );
  const queries = (cand || []).map((c) => c.q).filter(Boolean);
  if (!queries.length) return { items: [] };
  const between = 'snapshot_date BETWEEN ? AND ?';
  const cur = [window.start, window.end];
  const prev = [window.prevStart, window.prevEnd];
  const metricRows = [];
  const pageRows = [];
  const obsRows = [];
  // `query IN` matches case-insensitively, so spellings that differ only by case can land in two batches and
  // return the same aggregate twice; keyed by the exact spelling so it is only counted once.
  const seen = [new Set(), new Set(), new Set()];
  const collect = (into, set, rows, keyOf) => {
    for (const row of rows || []) {
      const key = keyOf(row);
      if (!set.has(key)) { set.add(key); into.push(row); }
    }
  };
  for (let i = 0; i < queries.length; i += CUSTOM_BATCH) {
    const batch = queries.slice(i, i + CUSTOM_BATCH);
    const ph = placeholders(batch.length);
    collect(metricRows, seen[0], await db.query(
      `SELECT query COLLATE utf8mb4_bin AS q,
         SUM(CASE WHEN ${between} THEN clicks ELSE 0 END) AS c_clicks,
         SUM(CASE WHEN ${between} THEN impressions ELSE 0 END) AS c_imp,
         SUM(CASE WHEN ${between} THEN position * impressions ELSE 0 END) AS c_pw,
         SUM(CASE WHEN ${between} THEN clicks ELSE 0 END) AS p_clicks,
         SUM(CASE WHEN ${between} THEN impressions ELSE 0 END) AS p_imp,
         SUM(CASE WHEN ${between} THEN position * impressions ELSE 0 END) AS p_pw
       FROM gsc_history
       WHERE project_id = ? AND user_id = ? AND snapshot_date BETWEEN ? AND ? AND query IN (${ph})
       GROUP BY query COLLATE utf8mb4_bin`,
      [...cur, ...cur, ...cur, ...prev, ...prev, ...prev, projectId, String(userId), spanFrom, window.end, ...batch]
    ), (r) => r.q);
    collect(pageRows, seen[1], await db.query(
      `SELECT query COLLATE utf8mb4_bin AS q, page_url AS page,
         SUM(CASE WHEN ${between} THEN impressions ELSE 0 END) AS c_imp,
         SUM(CASE WHEN ${between} THEN impressions ELSE 0 END) AS p_imp
       FROM gsc_history
       WHERE project_id = ? AND user_id = ? AND snapshot_date BETWEEN ? AND ? AND query IN (${ph})
       GROUP BY query COLLATE utf8mb4_bin, page_url`,
      [...cur, ...prev, projectId, String(userId), spanFrom, window.end, ...batch]
    ), (r) => JSON.stringify([r.q, r.page]));
    collect(obsRows, seen[2], await db.query(
      `SELECT query COLLATE utf8mb4_bin AS q, DATE_FORMAT(MIN(snapshot_date), '%Y-%m-%d') AS first_date,
              DATE_FORMAT(MAX(CASE WHEN snapshot_date <= ? THEN snapshot_date END), '%Y-%m-%d') AS last_date
         FROM gsc_history WHERE project_id = ? AND user_id = ? AND query IN (${ph}) GROUP BY query COLLATE utf8mb4_bin`,
      [window.end, projectId, String(userId), ...batch]
    ), (r) => r.q);
  }
  const merged = new Map();
  const slot = (q) => {
    if (!normalizeKeyword(q)) return null;
    const hash = keywordHash(q);
    let m = merged.get(hash);
    if (!m) {
      m = { hash, keyword: q, c: { clicks: 0, impressions: 0, posWeighted: 0 }, p: { clicks: 0, impressions: 0, posWeighted: 0 }, first: null, last: null, curPages: new Map(), prevPages: new Map() };
      merged.set(hash, m);
    }
    return m;
  };
  for (const r of metricRows || []) {
    const m = slot(r.q); if (!m) continue;
    m.c.clicks += num(r.c_clicks); m.c.impressions += num(r.c_imp); m.c.posWeighted += num(r.c_pw);
    m.p.clicks += num(r.p_clicks); m.p.impressions += num(r.p_imp); m.p.posWeighted += num(r.p_pw);
  }
  for (const r of obsRows || []) {
    const m = slot(r.q); if (!m) continue;
    if (r.first_date && (!m.first || r.first_date < m.first)) m.first = r.first_date;
    if (r.last_date && (!m.last || r.last_date > m.last)) m.last = r.last_date;
  }
  for (const r of pageRows || []) {
    const m = slot(r.q); if (!m || !r.page) continue;
    if (num(r.c_imp) > 0) m.curPages.set(r.page, (m.curPages.get(r.page) || 0) + num(r.c_imp));
    if (num(r.p_imp) > 0) m.prevPages.set(r.page, (m.prevPages.get(r.page) || 0) + num(r.p_imp));
  }
  const hashes = [...merged.keys()];
  const kwRows = [];
  for (let i = 0; i < hashes.length; i += CUSTOM_BATCH) {
    const batch = hashes.slice(i, i + CUSTOM_BATCH);
    const found = await db.query(
      `SELECT id, keyword_hash, keyword, relevance_score, relevance_category, relevance_reason, override_state, is_branded,
              DATE_FORMAT(first_observed_at, '%Y-%m-%d') AS first_observed
         FROM project_keywords WHERE user_id = ? AND project_id = ? AND keyword_hash IN (${placeholders(batch.length)})`,
      [uid(userId), projectId, ...batch]
    );
    kwRows.push(...(found || []));
  }
  const kwByHash = new Map(kwRows.map((k) => [k.keyword_hash, k]));

  const minRow = await db.queryOne("SELECT DATE_FORMAT(snapshot_date, '%Y-%m-%d') AS d FROM gsc_history WHERE project_id = ? AND user_id = ? ORDER BY snapshot_date ASC LIMIT 1", [projectId, String(userId)]);
  const maxRow = await db.queryOne("SELECT DATE_FORMAT(snapshot_date, '%Y-%m-%d') AS d FROM gsc_history WHERE project_id = ? AND user_id = ? ORDER BY snapshot_date DESC LIMIT 1", [projectId, String(userId)]);
  // Coverage: a range ending within 7 days of the latest stored data must pass the same completed-run check as
  // the rollups (a failed/partial pull must not yield new/lost flags). Older ranges are final history, so
  // coverage is treated as complete. The project max date used for the history span is capped at window.end.
  const latest = maxRow?.d || null;
  const recent = !!latest && window.end >= isoDay(dayMs(latest) - 7 * DAY_MS);
  const coverageComplete = recent ? (await syncCoverage(uid(userId), projectId, window, db)).complete : true;
  const ctx = { window, coverageComplete, projectMinDate: minRow?.d || null, projectMaxDate: latest && latest < window.end ? latest : window.end };

  const bestPage = (pages) => {
    let bp = null; let bi = -1;
    for (const [p, i] of pages || []) if (i > bi || (i === bi && p < bp)) { bp = p; bi = i; }
    return bp ? bp.slice(0, 1000) : null;
  };
  const items = [];
  for (const m of merged.values()) {
    const kw = kwByHash.get(m.hash);
    if (!kw || !m.first) continue;
    const cm = metricsFromSums(m.c);
    const pm = metricsFromSums(m.p);
    const metrics = { clicks: cm.clicks, impressions: cm.impressions, position: cm.position, ctr: cm.ctr, prevClicks: pm.clicks, prevImpressions: pm.impressions, firstObserved: m.first, lastSeen: m.last };
    const f = computeFlags(metrics, settings, ctx);
    const flags = { isNew: !!f.isNew, isLost: !!f.isLost, isDeclining: !!f.isDeclining, isLowHanging: !!f.isLowHanging };
    const rank = combinedRank(flags, { ...metrics, position: metrics.position ?? 0 }, kw.relevance_score);
    const visible = isVisible({ category: kw.relevance_category, override_state: kw.override_state });
    items.push({
      keywordId: num(kw.id), keyword: kw.keyword,
      clicks: cm.clicks, impressions: cm.impressions,
      ctr: Math.round(cm.ctr * 100) / 100, position: Math.round((cm.position ?? 0) * 100) / 100,
      prevClicks: pm.clicks, prevImpressions: pm.impressions,
      prevCtr: Math.round(pm.ctr * 100) / 100, prevPosition: Math.round((pm.position ?? 0) * 100) / 100,
      topPage: bestPage(m.curPages), prevTopPage: bestPage(m.prevPages),
      lastSeenDate: dateStr(m.last), firstObserved: dateStr(kw.first_observed) ?? m.first,
      lostStatus: lostStatusOf(flags, cm.impressions),
      relevanceScore: kw.relevance_score == null ? null : num(kw.relevance_score),
      relevanceCategory: kw.relevance_category ?? null,
      isBranded: !!num(kw.is_branded), rankScore: Number.isFinite(rank) ? rank : 0,
      kinds: kindsOf(flags, cm.impressions), flags, visible, overrideState: kw.override_state ?? null, _reason: kw.relevance_reason ?? null
    });
  }
  return { items };
}

function sortItems(items, sort, dir) {
  const col = SORT_COLUMNS[sort];
  const mul = dir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    if (sort === 'position' && (a.impressions === 0) !== (b.impressions === 0)) return a.impressions === 0 ? 1 : -1;
    const x = col.js(a); const y = col.js(b);
    if (x < y) return -1 * mul;
    if (x > y) return 1 * mul;
    return a.keywordId - b.keywordId;
  });
}

// ---------- list ----------

/**
 * kind: new | low-hanging | lost | all. role: 'admin' | 'user'. opts: { range|from,to, limit, offset, relevance,
 * brand, q, sort, dir, now }. Returns { rows, total, limit, offset, window, syncState, syncing, lastSyncedAt }.
 */
export async function listKeywords(userId, projectId, kind, opts = {}, role = 'user', db = defaultDb) {
  const isAdmin = isAdminRole(role);
  const { settings, window, now } = await loadContext(userId, projectId, opts, db);
  const o = normalizeOptions(kind, opts, { isAdmin, defaultLimit: settings.defaultLimit });
  const pred = buildPredicate({ kind, relevance: o.relevance, brand: o.brand, q: o.q, scope: o.scope, windowDays: window.windowDays, userId, projectId });
  let rows; let total; let stats;

  if (window.kind === 'standard') {
    const from = 'FROM project_keyword_rollups r JOIN project_keywords k ON k.id = r.keyword_id';
    const col = SORT_COLUMNS[o.sort].sql;
    const order = `${col} ${o.dir.toUpperCase()}, k.id ASC`;
    const countRow = await db.queryOne(`SELECT COUNT(*) AS n ${from} WHERE ${pred.where}`, pred.params);
    total = num(countRow?.n);
    const ids = total > o.offset
      ? await db.query(`SELECT r.keyword_id AS keyword_id ${from} WHERE ${pred.where} ORDER BY ${order} LIMIT ${o.limit} OFFSET ${o.offset}`, pred.params)
      : [];
    const keyIds = (ids || []).map((r) => num(r.keyword_id));
    rows = [];
    if (keyIds.length) {
      const detail = await db.query(
        `SELECT ${ROW_COLUMNS} ${from}
          WHERE r.user_id = ? AND r.project_id = ? AND r.window_days = ? AND r.keyword_id IN (${placeholders(keyIds.length)})`,
        [uid(userId), projectId, window.windowDays, ...keyIds]
      );
      const byId = new Map((detail || []).map((d) => [num(d.keyword_id), toItem(d, isAdmin)]));
      rows = keyIds.map((id) => byId.get(id)).filter(Boolean);
    }
    stats = await rollupStats(db, userId, projectId, window.windowDays);
  } else {
    const loaded = await loadCustomItems(db, userId, projectId, window, settings);
    const customPred = buildPredicate({ kind, relevance: o.relevance, brand: o.brand, q: o.q, scope: o.scope, windowDays: 0, userId, projectId });
    const matched = sortItems(loaded.items.filter(customPred.matches), o.sort, o.dir);
    total = matched.length;
    rows = matched.slice(o.offset, o.offset + o.limit);
    stats = await rollupStats(db, userId, projectId, 365);
  }

  const meta = await deriveSyncState(db, userId, projectId, stats, now);
  const lastSyncedAt = await readLastSynced(db, userId, projectId);
  return {
    rows: rows.map((r) => publicRow(r, isAdmin, o.scope === 'gsc')),
    total, limit: o.limit, offset: o.offset,
    window,
    defaultLimit: settings.defaultLimit,
    syncState: meta.syncState, syncing: meta.syncing, lastSyncedAt
  };
}

// ---------- counts + totals ----------

async function standardTotals(db, userId, projectId, windowDays) {
  const row = await db.queryOne(
    `SELECT SUM(r.clicks) AS clicks, SUM(r.impressions) AS impressions, SUM(r.position * r.impressions) AS pw,
            SUM(CASE WHEN ${VISIBLE_SQL} THEN r.clicks ELSE 0 END) AS v_clicks,
            SUM(CASE WHEN ${VISIBLE_SQL} THEN r.impressions ELSE 0 END) AS v_impressions,
            SUM(CASE WHEN ${VISIBLE_SQL} THEN r.position * r.impressions ELSE 0 END) AS v_pw
       FROM project_keyword_rollups r JOIN project_keywords k ON k.id = r.keyword_id
      WHERE r.user_id = ? AND r.project_id = ? AND r.window_days = ? AND k.user_id = ? AND k.project_id = ?
        AND (r.impressions > 0 OR r.prev_impressions > 0)`,
    [uid(userId), projectId, windowDays, uid(userId), projectId]
  );
  return {
    totals: { ...shapeTotals({ clicks: row?.clicks, impressions: row?.impressions, posWeighted: row?.pw }), scope: 'all_keywords' },
    relevantTotals: { ...shapeTotals({ clicks: row?.v_clicks, impressions: row?.v_impressions, posWeighted: row?.v_pw }), scope: 'visible_keywords' }
  };
}

function shapeTotals(sums) {
  const m = metricsFromSums(sums);
  return { clicks: m.clicks, impressions: m.impressions, ctr: Math.round(m.ctr * 100) / 100, position: m.position == null ? null : Math.round(m.position * 100) / 100 };
}

async function customTotals(db, userId, projectId, window) {
  const row = await db.queryOne(
    `SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS pw
       FROM gsc_history WHERE project_id = ? AND user_id = ? AND snapshot_date BETWEEN ? AND ?`,
    [projectId, String(userId), window.start, window.end]
  );
  return { ...shapeTotals({ clicks: row?.clicks, impressions: row?.impressions, posWeighted: row?.pw }), scope: 'all_keywords' };
}

const emptyCounts = () => ({ new: 0, lowHanging: 0, lost: 0, declining: 0, lostTotal: 0, totalRelevant: 0, highlyRelevant: 0, branded: 0, nonBranded: 0 });

/**
 * Counts for one prepared context. `loaded` (custom ranges only) is the shared loadCustomItems result so a
 * dashboard computes it once. Uses the SAME predicate pieces as the list (kind 'all'), independent of limit/offset.
 * lostTotal = rows the Lost list returns (lost OR declining, guarded); new / lowHanging equal their list totals.
 */
async function buildCounts(userId, projectId, ctx, o, db, loaded) {
  const { window, now } = ctx;
  const pred = buildPredicate({ kind: 'all', relevance: o.relevance, brand: o.brand, q: o.q, windowDays: window.windowDays ?? 0, userId, projectId });
  let counts = emptyCounts(); let totals; let relevantTotals; let stats;

  if (window.kind === 'standard') {
    const row = await db.queryOne(
      `SELECT SUM(r.is_new) AS n_new, SUM(r.is_low_hanging) AS n_low,
              SUM(CASE WHEN r.is_lost = 1 AND r.impressions = 0 THEN 1 ELSE 0 END) AS n_lost,
              SUM(CASE WHEN r.is_declining = 1 AND r.impressions > 0 THEN 1 ELSE 0 END) AS n_decl,
              SUM(CASE WHEN ${LOST_SQL} THEN 1 ELSE 0 END) AS n_lost_total,
              COUNT(*) AS n_total,
              SUM(CASE WHEN k.override_state IS NULL AND k.relevance_category = 'highly_relevant' THEN 1 ELSE 0 END) AS n_high,
              SUM(k.is_branded) AS n_branded,
              SUM(CASE WHEN k.is_branded = 0 THEN 1 ELSE 0 END) AS n_nonbranded
         FROM project_keyword_rollups r JOIN project_keywords k ON k.id = r.keyword_id
        WHERE ${pred.where}`,
      pred.params
    );
    counts = {
      new: num(row?.n_new), lowHanging: num(row?.n_low), lost: num(row?.n_lost), declining: num(row?.n_decl), lostTotal: num(row?.n_lost_total),
      totalRelevant: num(row?.n_total), highlyRelevant: num(row?.n_high), branded: num(row?.n_branded), nonBranded: num(row?.n_nonbranded)
    };
    ({ totals, relevantTotals } = await standardTotals(db, userId, projectId, window.windowDays));
    stats = await rollupStats(db, userId, projectId, window.windowDays);
  } else {
    const customPred = buildPredicate({ kind: 'all', relevance: o.relevance, brand: o.brand, q: o.q, windowDays: 0, userId, projectId });
    const sel = loaded.items.filter(customPred.matches);
    counts = {
      new: sel.filter((i) => i.flags.isNew).length, lowHanging: sel.filter((i) => i.flags.isLowHanging).length,
      lost: sel.filter((i) => i.flags.isLost && i.impressions === 0).length,
      declining: sel.filter((i) => i.flags.isDeclining && i.impressions > 0).length,
      lostTotal: sel.filter(isLostItem).length,
      totalRelevant: sel.length,
      highlyRelevant: sel.filter((i) => !i.overrideState && i.relevanceCategory === 'highly_relevant').length,
      branded: sel.filter((i) => i.isBranded).length, nonBranded: sel.filter((i) => !i.isBranded).length
    };
    totals = await customTotals(db, userId, projectId, window);
    const vis = loaded.items.filter((i) => i.visible && (i.impressions > 0 || i.prevImpressions > 0));
    relevantTotals = {
      ...shapeTotals({
        clicks: vis.reduce((a, i) => a + i.clicks, 0), impressions: vis.reduce((a, i) => a + i.impressions, 0),
        posWeighted: vis.reduce((a, i) => a + i.position * i.impressions, 0)
      }),
      scope: 'visible_keywords'
    };
    stats = await rollupStats(db, userId, projectId, 365);
  }
  const meta = await deriveSyncState(db, userId, projectId, stats, now);
  const lastSyncedAt = await readLastSynced(db, userId, projectId);
  return {
    counts, totals, relevantTotals,
    window,
    syncState: meta.syncState, syncing: meta.syncing, lastSyncedAt
  };
}

export async function keywordCounts(userId, projectId, opts = {}, role = 'user', db = defaultDb) {
  const isAdmin = isAdminRole(role);
  const ctx = await loadContext(userId, projectId, opts, db);
  const o = normalizeOptions('all', { ...opts, sort: undefined, dir: undefined, limit: undefined, offset: undefined }, { isAdmin, defaultLimit: ctx.settings.defaultLimit });
  const loaded = ctx.window.kind === 'custom' ? await loadCustomItems(db, userId, projectId, ctx.window, ctx.settings) : null;
  return buildCounts(userId, projectId, ctx, o, db, loaded);
}

// ---------- dashboard ----------

/**
 * top: <= settings.defaultLimit visible rows, best rank across new/low-hanging/lost (each row has `kinds`).
 * ONE context load and (custom ranges) ONE live aggregation feed both the top list and the counts.
 */
export async function dashboardSummary(userId, projectId, opts = {}, db = defaultDb) {
  const ctx = await loadContext(userId, projectId, opts, db);
  const { settings, window } = ctx;
  const loaded = window.kind === 'custom' ? await loadCustomItems(db, userId, projectId, window, settings) : null;
  const o = normalizeOptions('all', {}, { isAdmin: false, defaultLimit: settings.defaultLimit });
  const limit = Math.min(MAX_LIMIT, Math.max(1, settings.defaultLimit));
  let top;
  if (window.kind === 'standard') {
    const pred = buildPredicate({ kind: 'dashboard', windowDays: window.windowDays, userId, projectId });
    const from = 'FROM project_keyword_rollups r JOIN project_keywords k ON k.id = r.keyword_id';
    const ids = await db.query(`SELECT r.keyword_id AS keyword_id ${from} WHERE ${pred.where} ORDER BY r.rank_score DESC, k.id ASC LIMIT ${limit}`, pred.params);
    const keyIds = (ids || []).map((r) => num(r.keyword_id));
    top = [];
    if (keyIds.length) {
      const detail = await db.query(
        `SELECT ${ROW_COLUMNS} ${from}
          WHERE r.user_id = ? AND r.project_id = ? AND r.window_days = ? AND r.keyword_id IN (${placeholders(keyIds.length)})`,
        [uid(userId), projectId, window.windowDays, ...keyIds]
      );
      const byId = new Map((detail || []).map((d) => [num(d.keyword_id), toItem(d)]));
      top = keyIds.map((id) => byId.get(id)).filter(Boolean).map((i) => publicRow(i, false));
    }
  } else {
    const pred = buildPredicate({ kind: 'dashboard', windowDays: 0, userId, projectId });
    top = sortItems(loaded.items.filter(pred.matches), 'rank', 'desc').slice(0, limit).map((i) => publicRow(i, false));
  }
  const c = await buildCounts(userId, projectId, ctx, o, db, loaded);
  return {
    top, counts: c.counts, totals: c.totals, relevantTotals: c.relevantTotals,
    window: c.window, lastSyncedAt: c.lastSyncedAt, syncState: c.syncState, syncing: c.syncing,
    defaultLimit: settings.defaultLimit
  };
}

// ---------- admin ----------

export async function relevanceDetail(userId, projectId, keywordId, role = 'user', db = defaultDb) {
  assertAdmin(role);
  const id = Number(keywordId);
  if (!Number.isSafeInteger(id) || id <= 0) throw bad('keywordId must be a positive integer');
  await loadContext(userId, projectId, {}, db);
  const k = await db.queryOne(
    `SELECT id, keyword, relevance_score, relevance_category, relevance_reason, relevance_method, relevance_version,
            classified_at, override_state, override_by, override_at, is_branded
       FROM project_keywords WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1`,
    [id, uid(userId), projectId]
  );
  if (!k) throw httpError(404, 'Keyword not found');
  const log = await db.query(
    `SELECT old_category, new_category, old_score, new_score, old_state, new_state, method, actor, created_at
       FROM project_keyword_relevance_log WHERE keyword_id = ? AND user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 20`,
    [id, uid(userId), projectId]
  );
  return {
    keywordId: num(k.id), keyword: k.keyword,
    score: k.relevance_score == null ? null : num(k.relevance_score),
    category: k.relevance_category ?? null, reason: k.relevance_reason ?? null,
    method: k.relevance_method ?? null, version: num(k.relevance_version),
    classifiedAt: toIso(k.classified_at), isBranded: !!num(k.is_branded),
    override: k.override_state ? { state: k.override_state, by: k.override_by == null ? null : num(k.override_by), at: toIso(k.override_at) } : null,
    visible: isVisible({ category: k.relevance_category, override_state: k.override_state }),
    log: (log || []).slice(0, 20).map((l) => ({
      oldCategory: l.old_category ?? null, newCategory: l.new_category ?? null, oldScore: l.old_score ?? null, newScore: l.new_score ?? null,
      oldState: l.old_state ?? null, newState: l.new_state ?? null, method: l.method ?? null, actor: l.actor ?? null, at: toIso(l.created_at)
    }))
  };
}

/** state: 'relevant' | 'irrelevant' | null (clear). actor: { role, actorId } - actorId must be the numeric user id. */
export async function setOverride(userId, projectId, keywordId, state, actor = {}, db = defaultDb) {
  assertAdmin(actor.role ?? actor);
  const id = Number(keywordId);
  if (!Number.isSafeInteger(id) || id <= 0) throw bad('keywordId must be a positive integer');
  if (state !== null && state !== 'relevant' && state !== 'irrelevant') throw bad("state must be 'relevant', 'irrelevant' or null");
  const actorId = Number(actor.actorId);
  if (!Number.isSafeInteger(actorId) || actorId <= 0) throw httpError(403, 'A numeric admin user id is required.');
  await loadContext(userId, projectId, {}, db);
  const result = await setKeywordOverride(uid(userId), projectId, id, state, actorId, db);
  dropCannibalizationCache(projectId);
  return result;
}

// The cannibalization list is cached in-process (TTL); relevance writes must not wait for it to expire.
function dropCannibalizationCache(projectId) {
  try { clearCannibalizationCache(projectId); } catch { /* cache is best-effort */ }
}

export async function getSettings(userId, projectId, role = 'user', db = defaultDb) {
  await loadContext(userId, projectId, {}, db);
  const s = await getKwSettings(uid(userId), projectId, db);
  if (!s) throw httpError(404, 'Project not found');
  return isAdminRole(role) ? s : { defaultLimit: s.defaultLimit };
}

export async function saveSettings(userId, projectId, patch, role = 'user', db = defaultDb) {
  assertAdmin(role);
  if (!projectId || typeof projectId !== 'string') throw bad('projectId is required');
  const res = await saveKwSettings(uid(userId), projectId, patch, db);
  if (!res.ok) {
    if (res.errors?.includes('Project not found')) throw httpError(404, 'Project not found');
    throw bad((res.errors || ['Invalid settings']).join('; '));
  }
  dropCannibalizationCache(projectId);
  return res.settings;
}

export { STANDARD_WINDOWS };
