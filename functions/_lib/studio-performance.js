/**
 * Post-publication performance feedback from Google Search Console (spec section 21).
 *
 * Data: `gsc_history` (one row per date + query + page, filled by the existing GSC sync). A published article is matched to
 * its rows by NORMALISED URL (scheme, www, host case, trailing slash, utm/click-id params, fragment are ignored).
 *
 * Periods: the CURRENT period is the last 28 complete days ending 3 days before `now` (GSC reports lag); the PREVIOUS period is
 * the 28 days right before it. Both are stored in studio_article_performance (UNIQUE per article + start + end, upsert), so
 * history from earlier syncs is never overwritten.
 *
 * Honesty rules: nothing is stored without GSC data behind it (no connection / no synced rows -> { ok:false, code:'gsc_not_connected' });
 * `insufficientData` is true when the article is < 14 days live, the current period has < MIN_IMPRESSIONS impressions or GSC data
 * stops well before the period end - and then NO decline / new-query / refresh conclusion is drawn.
 *
 * Refresh recommendations live in studio_articles.validation.refresh = {
 *   evaluation: { evaluatedAt, recommended, reasons[{code,message}], flags{...}, periods, newQueries[], contentGaps[], topQueries[] },
 *   requested:  { at, by, reasons[] }   // set by the request-refresh action; consumed by performanceContext()
 * } (the validation step spreads the previous validation, so the key survives revalidation).
 *
 * MySQL notes: mysql2 returns DATE/DATETIME as local-time Dates (use fromSqlUtc / local components, never toISOString);
 * gsc_history.user_id is varchar (String(userId)); queries filter project_id + snapshot_date first (idx project/date/query),
 * aggregate with GROUP BY on the selected columns and never ORDER BY text/JSON columns (sorting is done in JS).
 */
import { registerHandler } from './studio-jobs.js';
import { enqueueJob } from './studio-job-store.js';
import { getStudioSettings } from './studio-settings.js';
import { defaultDb, ready, toSqlUtc, fromSqlUtc } from './studio-store.js';
import { readLastSynced } from './keyword-intelligence.js';

export const PERFORMANCE_JOB = 'studio.performance';
export const PERIOD_DAYS = 28;
export const GSC_DELAY_DAYS = 3;
export const MIN_DAYS_LIVE = 14;
export const MIN_IMPRESSIONS = 30; // floor for any conclusion
export const DECLINE_THRESHOLD = 0.3; // >= 30% fall vs the equivalent previous period
export const MIN_PREV_CLICKS = 10; // a click decline needs this many clicks before (avoids 2 -> 1 noise)
export const NEW_QUERY_MIN_IMPRESSIONS = 5;
export const TOP_QUERIES = 25;
export const MAX_GSC_ROWS = 5000;
const DAY_MS = 86400000;

const parseJson = (v, fallback) => {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};
const nowOf = (deps) => (deps?.now ? new Date(deps.now()) : new Date());
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ---------------------------------------------------------------- URL normalisation

const TRACKING_PARAMS = /^(utm_[a-z0-9_]*|gclid|gbraid|wbraid|fbclid|msclkid|dclid|yclid|mc_cid|mc_eid|_ga|_gl|ref|ref_src)$/i;

/**
 * Canonical key for matching: host (lower case, no www, no default port) + path (trailing slash removed, %-escapes normalised)
 * + remaining query params sorted. Scheme (http vs https) and fragment are ignored. Returns null for non-http(s) / unparsable.
 */
export function normalizeUrl(value) {
  let u;
  try { u = new URL(String(value ?? '').trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!host) return null;
  let path = u.pathname || '/';
  try { path = decodeURI(path); } catch { /* keep encoded */ }
  path = path.replace(/\/{2,}/g, '/');
  if (path.length > 1) path = path.replace(/\/+$/, '');
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAMS.test(k)).sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const query = params.length ? `?${params.map(([k, v]) => `${k}=${v}`).join('&')}` : '';
  return `${host}${path}${query}`;
}

export const sameUrl = (a, b) => { const x = normalizeUrl(a); return x !== null && x === normalizeUrl(b); };

/** A literal needle for a SQL LIKE that is guaranteed to occur in every spelling of the URL (null when none is usable). */
export function likeNeedle(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  const segs = u.pathname.split('/').filter(Boolean);
  const last = segs.length ? segs[segs.length - 1] : '';
  let needle = last;
  if (!needle) {
    const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAMS.test(k));
    if (!kept.length) return null; // the site root: cannot be attributed to one article
    needle = `${kept[0][0]}=${kept[0][1]}`;
  }
  try { needle = decodeURIComponent(needle); } catch { /* keep */ }
  // GSC reports URLs as percent-encoded, so also match the encoded form of non-ASCII slugs
  return needle;
}
const likeEscape = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);

/** Safe public link: only http(s). */
export const safeHttpUrl = (u) => { try { const x = new URL(String(u)); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch { return null; } };

// ---------------------------------------------------------------- periods + aggregation (pure)

const ymdUtc = (ms) => new Date(ms).toISOString().slice(0, 10);
const utcDay = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/** Current = 28 complete days ending GSC_DELAY_DAYS before today (UTC); previous = the 28 days right before it. */
export function periodsFor(now = new Date()) {
  const end = utcDay(now) - GSC_DELAY_DAYS * DAY_MS;
  const start = end - (PERIOD_DAYS - 1) * DAY_MS;
  const prevEnd = start - DAY_MS;
  const prevStart = prevEnd - (PERIOD_DAYS - 1) * DAY_MS;
  return { current: { start: ymdUtc(start), end: ymdUtc(end) }, previous: { start: ymdUtc(prevStart), end: ymdUtc(prevEnd) } };
}

/** mysql2 DATE (local-time Date) or 'YYYY-MM-DD' string -> 'YYYY-MM-DD' without any UTC shift. */
export function dayString(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  return String(v).slice(0, 10);
}

const dayMs = (s) => Date.parse(`${s}T00:00:00Z`);

/**
 * rows: [{ page_url, query, clicks, impressions, pos_weighted }] (already grouped by page + query in SQL).
 * Keeps only rows whose normalised page matches `matchKeys`. Position is impression-weighted; ctr = clicks / impressions (percent).
 */
export function aggregateRows(rows, matchKeys) {
  const keys = matchKeys instanceof Set ? matchKeys : new Set(matchKeys);
  const byQuery = new Map();
  let clicks = 0;
  let impressions = 0;
  let pw = 0;
  for (const r of rows || []) {
    const key = normalizeUrl(r.page_url);
    if (key === null || !keys.has(key)) continue;
    const c = num(r.clicks); const i = num(r.impressions); const w = num(r.pos_weighted);
    clicks += c; impressions += i; pw += w;
    const q = String(r.query ?? '').trim();
    if (!q) continue;
    const k = q.toLowerCase();
    const cur = byQuery.get(k) || { query: q, clicks: 0, impressions: 0, pw: 0 };
    cur.clicks += c; cur.impressions += i; cur.pw += w;
    byQuery.set(k, cur);
  }
  const queries = [...byQuery.values()].map((q) => ({
    query: q.query, clicks: q.clicks, impressions: q.impressions,
    ctr: q.impressions > 0 ? round2((q.clicks / q.impressions) * 100) : 0,
    position: q.impressions > 0 ? round2(q.pw / q.impressions) : 0
  })).sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || a.query.localeCompare(b.query));
  return {
    clicks, impressions,
    ctr: impressions > 0 ? round2((clicks / impressions) * 100) : 0,
    position: impressions > 0 ? round2(pw / impressions) : 0,
    queries
  };
}

const pctChange = (now, before) => (before > 0 ? round2(((now - before) / before) * 100) : null);

const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'how', 'why', 'are', 'you', 'your', 'can', 'does', 'from', 'that', 'this', 'near', 'best', 'vs', 'into', 'about']);
const stem = (w) => (w.length > 3 ? w.replace(/(ing|es|s)$/, '') : w);
const tokens = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((t) => t.length >= 3 && !STOP.has(t)).map(stem);
export const stripTags = (html) => String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

/** A query is covered when every meaningful word of it (stemmed) occurs in the article text. */
export function queryCovered(query, textTokenSet) {
  const t = tokens(query);
  return t.length === 0 || t.every((w) => textTokenSet.has(w));
}

/**
 * Pure evaluation of two aggregated periods.
 * input: { current, previous, publishedAt (Date|null), now, previousComparable?, articleText?, dataThrough? ('YYYY-MM-DD'|null), periods }
 */
export function evaluatePerformance({ current, previous, publishedAt, now = new Date(), articleText = null, dataThrough = null, periods }) {
  const daysLive = publishedAt ? Math.max(0, Math.floor((now.getTime() - publishedAt.getTime()) / DAY_MS)) : null;
  const insufficientReasons = [];
  if (daysLive === null || daysLive < MIN_DAYS_LIVE) insufficientReasons.push({ code: 'recently_published', message: `The article has been live for ${daysLive ?? 0} day(s); at least ${MIN_DAYS_LIVE} are needed before drawing conclusions.` });
  if (current.impressions < MIN_IMPRESSIONS) insufficientReasons.push({ code: 'low_impressions', message: `Only ${current.impressions} impression(s) in the last ${PERIOD_DAYS} days; at least ${MIN_IMPRESSIONS} are needed.` });
  if (dataThrough && periods && dayMs(dataThrough) < dayMs(periods.current.end) - 7 * DAY_MS) insufficientReasons.push({ code: 'gsc_data_behind', message: `Search Console data in Studio only goes up to ${dataThrough}; wait for the next sync.` });
  const insufficientData = insufficientReasons.length > 0;

  // the previous period is only a fair comparison when the article was already live for all of it
  const previousComparable = !!(publishedAt && periods && publishedAt.getTime() <= dayMs(periods.previous.start));

  const flags = { insufficientData, insufficientReasons, daysLive, previousComparable, declining: false, declines: [], newQueryCount: 0, contentGapCount: 0 };
  const reasons = [];
  let newQueries = [];
  let contentGaps = [];

  if (!insufficientData && previousComparable) {
    const imp = pctChange(current.impressions, previous.impressions);
    const clk = pctChange(current.clicks, previous.clicks);
    if (previous.impressions >= MIN_IMPRESSIONS && imp !== null && imp <= -DECLINE_THRESHOLD * 100) flags.declines.push({ metric: 'impressions', changePct: imp, before: previous.impressions, now: current.impressions });
    if (previous.clicks >= MIN_PREV_CLICKS && clk !== null && clk <= -DECLINE_THRESHOLD * 100) flags.declines.push({ metric: 'clicks', changePct: clk, before: previous.clicks, now: current.clicks });
    flags.declining = flags.declines.length > 0;
    for (const d of flags.declines) reasons.push({ code: `declining_${d.metric}`, message: `${d.metric === 'clicks' ? 'Clicks' : 'Impressions'} fell ${Math.abs(d.changePct)}% versus the previous ${PERIOD_DAYS} days (${d.before} to ${d.now}).` });

    const before = new Set(previous.queries.map((q) => q.query.toLowerCase()));
    newQueries = current.queries.filter((q) => q.impressions >= NEW_QUERY_MIN_IMPRESSIONS && !before.has(q.query.toLowerCase())).slice(0, TOP_QUERIES);
    if (articleText != null) {
      const set = new Set(tokens(articleText));
      contentGaps = newQueries.filter((q) => !queryCovered(q.query, set)).map((q) => ({ query: q.query, impressions: q.impressions, clicks: q.clicks, position: q.position }));
    }
    if (contentGaps.length) reasons.push({ code: 'content_gaps', message: `${contentGaps.length} new search quer${contentGaps.length === 1 ? 'y' : 'ies'} the article text does not cover: ${contentGaps.slice(0, 5).map((g) => `"${g.query}"`).join(', ')}.` });
  }
  flags.newQueryCount = newQueries.length;
  flags.contentGapCount = contentGaps.length;

  return {
    flags, newQueries, contentGaps, reasons,
    recommended: !insufficientData && reasons.length > 0,
    change: {
      impressionsPct: pctChange(current.impressions, previous.impressions), clicksPct: pctChange(current.clicks, previous.clicks),
      ctrDelta: previous.impressions > 0 ? round2(current.ctr - previous.ctr) : null,
      positionDelta: previous.impressions > 0 && current.impressions > 0 ? round2(current.position - previous.position) : null
    }
  };
}

// ---------------------------------------------------------------- DB reads

/** Confirmed publications of an article (status published AND remote_url AND cms_post_id), newest first. */
export function confirmedPublications(rows) {
  return (rows || []).filter((r) => r.status === 'published' && r.remote_url && r.cms_post_id).sort((a, b) => Number(b.id) - Number(a.id));
}
const publishedAtOf = (confirmed) => {
  const times = confirmed.map((r) => fromSqlUtc(r.created_at)).filter(Boolean).map((d) => d.getTime());
  return times.length ? new Date(Math.min(...times)) : null;
};

async function loadArticle(db, userId, projectId, articleId) {
  return (await db.queryOne('SELECT * FROM studio_articles WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [String(articleId), userId, projectId])) || null;
}

async function loadPublications(db, userId, projectId, articleId) {
  return (await db.query('SELECT * FROM studio_publications WHERE article_id = ? AND user_id = ? AND project_id = ?', [String(articleId), userId, projectId])) || [];
}

/** GSC availability for the project: { connected, lastSyncedAt, dataThrough }. Never throws. */
export async function gscStatus(db, userId, projectId, deps = {}) {
  let lastSyncedAt = null;
  try { lastSyncedAt = await (deps.readLastSynced || readLastSynced)(db, userId, projectId); } catch { lastSyncedAt = null; }
  let dataThrough = null;
  try {
    const row = await db.queryOne('SELECT MAX(snapshot_date) AS d FROM gsc_history WHERE project_id = ? AND user_id = ?', [projectId, String(userId)]);
    dataThrough = dayString(row?.d);
  } catch { dataThrough = null; }
  return { connected: !!(lastSyncedAt || dataThrough), lastSyncedAt: lastSyncedAt || null, dataThrough };
}

async function readPeriod(db, userId, projectId, period, needles, keys) {
  const like = needles.map(() => 'page_url LIKE ?').join(' OR ');
  const rows = await db.query(
    `SELECT page_url, query, SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS pos_weighted
       FROM gsc_history
      WHERE project_id = ? AND snapshot_date >= ? AND snapshot_date <= ? AND user_id = ? AND (${like})
      GROUP BY page_url, query
      LIMIT ${MAX_GSC_ROWS}`,
    [projectId, period.start, period.end, String(userId), ...needles.map((n) => `%${likeEscape(n)}%`)]
  );
  return { agg: aggregateRows(rows, keys), truncated: (rows || []).length >= MAX_GSC_ROWS };
}

const storedQueries = (agg) => JSON.stringify(agg.queries.slice(0, TOP_QUERIES));

async function upsertPeriod(db, articleId, period, agg, syncedAt) {
  await db.insert(
    `INSERT INTO studio_article_performance (article_id, period_start, period_end, clicks, impressions, ctr, position, queries, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE clicks = VALUES(clicks), impressions = VALUES(impressions), ctr = VALUES(ctr), position = VALUES(position), queries = VALUES(queries), synced_at = VALUES(synced_at)`,
    [articleId, period.start, period.end, agg.clicks, agg.impressions, agg.ctr, agg.position, storedQueries(agg), toSqlUtc(syncedAt)]
  );
}

const metricsOf = (agg, period) => ({ start: period.start, end: period.end, clicks: agg.clicks, impressions: agg.impressions, ctr: agg.ctr, position: agg.position });

/**
 * Syncs one published article. Returns { ok:true, ... } or { ok:false, code, reason }:
 * not_found | not_published | no_matchable_url | gsc_not_connected. Nothing is stored in the failure cases.
 */
export async function syncArticlePerformance({ db = defaultDb, userId, projectId, articleId, now, deps = {} } = {}) {
  await ready(db);
  const at = now ? new Date(now) : nowOf(deps);
  const article = await loadArticle(db, userId, projectId, articleId);
  if (!article) return { ok: false, code: 'not_found', reason: 'Article not found.' };
  const confirmed = confirmedPublications(await loadPublications(db, userId, projectId, articleId));
  if (!confirmed.length) return { ok: false, code: 'not_published', reason: 'The article has no CMS-confirmed published record.' };

  const urls = [...new Set(confirmed.map((r) => r.remote_url))].slice(0, 3);
  const keys = new Set(urls.map(normalizeUrl).filter(Boolean));
  const needles = [...new Set(urls.map(likeNeedle).filter(Boolean))];
  if (!keys.size || !needles.length) return { ok: false, code: 'no_matchable_url', reason: 'The published URL cannot be matched to Search Console pages (no article-specific path).' };

  const gsc = await gscStatus(db, userId, projectId, deps);
  if (!gsc.connected) return { ok: false, code: 'gsc_not_connected', reason: 'Google Search Console data is not available for this project. Connect Search Console and run a sync.' };

  const periods = periodsFor(at);
  const cur = await readPeriod(db, userId, projectId, periods.current, needles, keys);
  const prev = await readPeriod(db, userId, projectId, periods.previous, needles, keys);

  let articleText = null;
  if (article.current_version_id) {
    const v = await db.queryOne('SELECT * FROM studio_article_versions WHERE id = ? AND article_id = ? LIMIT 1', [Number(article.current_version_id), article.id]);
    if (v?.content_html) articleText = stripTags(v.content_html);
  }
  const publishedAt = publishedAtOf(confirmed);
  const ev = evaluatePerformance({ current: cur.agg, previous: prev.agg, publishedAt, now: at, articleText, dataThrough: gsc.dataThrough, periods });

  await upsertPeriod(db, article.id, periods.current, cur.agg, at);
  await upsertPeriod(db, article.id, periods.previous, prev.agg, at);

  const evaluation = {
    evaluatedAt: at.toISOString(), recommended: ev.recommended, reasons: ev.reasons, flags: ev.flags, change: ev.change,
    periods: { current: metricsOf(cur.agg, periods.current), previous: metricsOf(prev.agg, periods.previous) },
    newQueries: ev.newQueries.slice(0, 15), contentGaps: ev.contentGaps.slice(0, 15), topQueries: cur.agg.queries.slice(0, 10),
    truncated: cur.truncated || prev.truncated, dataThrough: gsc.dataThrough
  };
  await saveEvaluation(db, userId, projectId, article.id, evaluation);
  return { ok: true, articleId: article.id, evaluation, current: cur.agg, previous: prev.agg, periods, syncedAt: at.toISOString() };
}

/** Writes validation.refresh.evaluation (re-reads the row first so a concurrent change to `requested` or other keys is kept). */
async function saveEvaluation(db, userId, projectId, articleId, evaluation) {
  const fresh = await loadArticle(db, userId, projectId, articleId);
  if (!fresh) return;
  const validation = parseJson(fresh.validation, {}) || {};
  validation.refresh = { ...(validation.refresh || {}), evaluation };
  await db.update('UPDATE studio_articles SET validation = ? WHERE id = ? AND user_id = ? AND project_id = ?', [JSON.stringify(validation), articleId, userId, projectId]);
}

// ---------------------------------------------------------------- read models for the API

function presentRow(r) {
  return {
    periodStart: dayString(r.period_start), periodEnd: dayString(r.period_end), clicks: num(r.clicks), impressions: num(r.impressions),
    ctr: num(r.ctr), position: num(r.position), syncedAt: fromSqlUtc(r.synced_at)?.toISOString() || null
  };
}

/** Delta of the latest stored period against the one that ends the day before it starts (null when that was never stored). */
function withDeltas(latest, rows) {
  if (!latest) return null;
  const prevEnd = dayMs(latest.periodStart) - DAY_MS;
  const prev = rows.find((r) => dayMs(r.periodEnd) === prevEnd && dayMs(r.periodStart) === prevEnd - (dayMs(latest.periodEnd) - dayMs(latest.periodStart))) || null;
  return {
    ...latest,
    previous: prev ? { periodStart: prev.periodStart, periodEnd: prev.periodEnd, clicks: prev.clicks, impressions: prev.impressions, ctr: prev.ctr, position: prev.position } : null,
    deltas: prev ? {
      clicksPct: pctChange(latest.clicks, prev.clicks), impressionsPct: pctChange(latest.impressions, prev.impressions),
      ctr: prev.impressions > 0 ? round2(latest.ctr - prev.ctr) : null, position: prev.impressions > 0 && latest.impressions > 0 ? round2(latest.position - prev.position) : null
    } : null
  };
}

const pickLatest = (rows) => rows.reduce((best, r) => (!best || r.periodEnd > best.periodEnd || (r.periodEnd === best.periodEnd && String(r.syncedAt) > String(best.syncedAt)) ? r : best), null);

/** Performance of one article: history (newest first), latest with deltas, queries, flags, refresh state. */
export async function readArticlePerformance({ db = defaultDb, userId, projectId, articleId, deps = {} } = {}) {
  await ready(db);
  const article = await loadArticle(db, userId, projectId, articleId);
  if (!article) return null;
  const confirmed = confirmedPublications(await loadPublications(db, userId, projectId, articleId));
  if (!confirmed.length) return null; // drafts / unpublished articles have no performance page
  const stored = ((await db.query('SELECT period_start, period_end, clicks, impressions, ctr, position, queries, synced_at FROM studio_article_performance WHERE article_id = ?', [article.id])) || []);
  const rows = stored.map((r) => ({ ...presentRow(r), queries: parseJson(r.queries, []) }));
  const latestRaw = pickLatest(rows);
  const latest = withDeltas(latestRaw, rows);
  const refresh = (parseJson(article.validation, {}) || {}).refresh || {};
  const evaluation = refresh.evaluation || null;
  const gsc = await gscStatus(db, userId, projectId, deps);
  const publishedAt = publishedAtOf(confirmed);
  return {
    article: { id: article.id, title: article.title || '', remoteUrl: safeHttpUrl(confirmed[0].remote_url), publishedAt: publishedAt?.toISOString() || null },
    gsc: { connected: gsc.connected, lastSyncedAt: gsc.lastSyncedAt, dataThrough: gsc.dataThrough },
    history: rows.map(({ queries, ...r }) => r).sort((a, b) => (b.periodEnd < a.periodEnd ? -1 : b.periodEnd > a.periodEnd ? 1 : 0)).slice(0, 30),
    latest: latest ? { ...latest, queries: (latestRaw.queries || []).slice(0, TOP_QUERIES) } : null,
    synced: rows.length > 0,
    flags: evaluation?.flags || null,
    insufficientData: evaluation ? !!evaluation.flags?.insufficientData : true,
    newQueries: evaluation?.newQueries || [],
    contentGaps: evaluation?.contentGaps || [],
    refresh: { recommended: !!evaluation?.recommended, reasons: evaluation?.reasons || [], evaluatedAt: evaluation?.evaluatedAt || null, requested: refresh.requested || null }
  };
}

/** Published articles of a project with their latest stored metrics (one query per table, no joins, no ORDER BY). */
export async function listPublishedArticles({ db = defaultDb, userId, projectId, topics = [], deps = {} } = {}) {
  await ready(db);
  const pubs = confirmedPublications(await db.query(
    "SELECT id, article_id, cms, status, cms_post_id, remote_url, created_at FROM studio_publications WHERE user_id = ? AND project_id = ? AND status = 'published'",
    [userId, projectId]
  ));
  const byArticle = new Map();
  for (const p of pubs) (byArticle.get(p.article_id) || byArticle.set(p.article_id, []).get(p.article_id)).push(p);
  const ids = [...byArticle.keys()];
  const gsc = await gscStatus(db, userId, projectId, deps);
  if (!ids.length) return { rows: [], gsc };

  const marks = ids.map(() => '?').join(', ');
  const articles = (await db.query(`SELECT id, topic_id, title, primary_keyword, status, validation FROM studio_articles WHERE id IN (${marks}) AND user_id = ? AND project_id = ?`, [...ids, userId, projectId])) || [];
  const perf = (await db.query(`SELECT article_id, period_start, period_end, clicks, impressions, ctr, position, synced_at FROM studio_article_performance WHERE article_id IN (${marks})`, ids)) || [];
  const perfBy = new Map();
  for (const r of perf) (perfBy.get(r.article_id) || perfBy.set(r.article_id, []).get(r.article_id)).push(presentRow(r));
  const topicById = new Map(topics.map((t) => [Number(t.id), t]));

  const rows = articles.map((a) => {
    const confirmed = byArticle.get(a.id) || [];
    const t = topicById.get(Number(a.topic_id)) || null;
    const parent = t?.parent_id != null ? topicById.get(Number(t.parent_id)) || null : null;
    const main = t ? (t.kind === 'main' ? t : parent) : null;
    const supporting = t && t.kind === 'supporting' ? t : null;
    const evaluation = ((parseJson(a.validation, {}) || {}).refresh || {}).evaluation || null;
    const mine = perfBy.get(a.id) || [];
    const latest = withDeltas(pickLatest(mine), mine);
    const publishedAt = publishedAtOf(confirmed);
    const secondary = t ? parseJson(t.secondary_keywords, []) : [];
    return {
      articleId: a.id, title: a.title || '', remoteUrl: safeHttpUrl(confirmed[0].remote_url), cms: confirmed[0].cms || 'wordpress',
      publishedAt: publishedAt?.toISOString() || null,
      mainTopic: main ? { id: Number(main.id), name: main.name } : null, supportingTopic: supporting ? { id: Number(supporting.id), name: supporting.name } : null,
      targetKeywords: [...new Set([a.primary_keyword, ...(Array.isArray(secondary) ? secondary : [])].filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim()))].slice(0, 8),
      lastGscSync: gsc.lastSyncedAt, metrics: latest,
      flags: evaluation ? { insufficientData: !!evaluation.flags?.insufficientData, declining: !!evaluation.flags?.declining, newQueryCount: evaluation.flags?.newQueryCount || 0, contentGapCount: evaluation.flags?.contentGapCount || 0, refreshRecommended: !!evaluation.recommended } : null
    };
  }).sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  return { rows, gsc };
}

// ---------------------------------------------------------------- feeding prompts / optimisation

/**
 * Compact performance summary for prompts. By default only for topics whose article has an open refresh request
 * (so ordinary prompt generation and its input hash are unchanged). Returns null when there is nothing to feed.
 */
export async function performanceContext({ db = defaultDb, userId, projectId, articleId = null, topicId = null, requestedOnly = true } = {}) {
  const article = articleId
    ? await loadArticle(db, userId, projectId, articleId)
    : (topicId != null ? await db.queryOne('SELECT * FROM studio_articles WHERE topic_id = ? AND user_id = ? AND project_id = ? LIMIT 1', [Number(topicId), userId, projectId]) : null);
  if (!article) return null;
  const refresh = (parseJson(article.validation, {}) || {}).refresh || {};
  const ev = refresh.evaluation;
  if (!ev || (requestedOnly && !refresh.requested)) return null;
  if (ev.flags?.insufficientData) return null;
  const cut = (arr, n) => (Array.isArray(arr) ? arr.slice(0, n).map((q) => ({ query: q.query, impressions: q.impressions, clicks: q.clicks, position: q.position })) : []);
  return {
    source: 'google_search_console', evaluatedAt: ev.evaluatedAt, periods: ev.periods, change: ev.change || null,
    declining: !!ev.flags?.declining, reasons: (ev.reasons || []).map((r) => r.message).slice(0, 6),
    topQueries: cut(ev.topQueries, 10), newQueries: cut(ev.newQueries, 10), contentGaps: cut(ev.contentGaps, 10)
  };
}

// ---------------------------------------------------------------- request refresh

/**
 * Marks a published article for refresh and queues the regeneration. The queue helpers are injected (deps) so this module has no
 * import cycle with studio-prompts: { requestPromptRegeneration, requestArticleRegeneration } (both required by the API wiring).
 * 409 not_published when there is no CMS-confirmed publication; 409 in_progress while a generation / optimisation is running.
 * Order matters: the prompt job is enqueued first (forced, rebuilt with `performance` in its DATA) and the article regeneration
 * after it, so within a tick the new prompt is used. The new version needs review again; the live CMS post is untouched.
 */
export async function requestRefresh({ db = defaultDb, userId, projectId, article, now = new Date(), deps = {} } = {}) {
  const confirmed = confirmedPublications(await loadPublications(db, userId, projectId, article.id));
  if (!confirmed.length) return { status: 409, body: { error: 'Only articles published through a connected CMS can be refreshed.', code: 'not_published' } };
  if (['generating', 'optimizing'].includes(article.status)) return { status: 409, body: { error: 'The article is already being generated or optimised.', code: 'in_progress', articleStatus: article.status } };
  if (!article.topic_id) return { status: 409, body: { error: 'The article has no topic to regenerate from.', code: 'no_topic' } };
  if (typeof deps.requestPromptRegeneration !== 'function' || typeof deps.requestArticleRegeneration !== 'function') throw new Error('requestRefresh needs the regeneration helpers.');

  const fresh = (await loadArticle(db, userId, projectId, article.id)) || article;
  const validation = parseJson(fresh.validation, {}) || {};
  const prior = validation.refresh || {};
  const requested = { at: now.toISOString(), by: userId, reasons: (prior.evaluation?.reasons || []).map((r) => r.message).slice(0, 6) };
  validation.refresh = { ...prior, requested };
  await db.update('UPDATE studio_articles SET validation = ? WHERE id = ? AND user_id = ? AND project_id = ?', [JSON.stringify(validation), article.id, userId, projectId]);

  const clear = async () => {
    const again = (await loadArticle(db, userId, projectId, article.id)) || fresh;
    const v = parseJson(again.validation, {}) || {};
    if (v.refresh) { const { requested: _r, ...rest } = v.refresh; v.refresh = rest; }
    await db.update('UPDATE studio_articles SET validation = ? WHERE id = ? AND user_id = ? AND project_id = ?', [JSON.stringify(v), article.id, userId, projectId]);
  };
  const common = { db, userId, projectId, topicId: article.topic_id };
  const prompt = await deps.requestPromptRegeneration(common);
  if (!prompt?.ok) { await clear(); return { status: prompt?.status || 409, body: { error: prompt?.reason || 'Could not queue the prompt regeneration.', code: 'not_queued' } }; }
  const art = await deps.requestArticleRegeneration(common);
  if (!art?.ok) return { status: 202, body: { ok: true, action: 'request-refresh', queued: true, promptQueued: true, articleQueued: false, runId: prompt.runId ?? null, warning: art?.reason || 'The prompt was regenerated but the article regeneration could not be queued.' } };
  return { status: 202, body: { ok: true, action: 'request-refresh', queued: true, promptQueued: true, articleQueued: true, runId: art.runId ?? prompt.runId ?? null, status: article.status } };
}

// ---------------------------------------------------------------- recurring job

const bucketOf = (d) => ymdUtc(utcDay(d));

/** Enqueues the next recurring performance job (one chain per project). No-op when one is already pending / running. */
export async function ensureNextPerformanceJob({ db = defaultDb, userId, projectId, runAfter, excludeJobId = null } = {}) {
  const open = await db.queryOne(
    "SELECT id FROM studio_jobs WHERE user_id = ? AND project_id = ? AND job_type = 'studio.performance' AND status IN ('pending','running') AND article_id IS NULL AND id <> ? LIMIT 1",
    [userId, projectId, excludeJobId ?? 0]
  );
  if (open) return { enqueued: false, reason: 'already_scheduled', id: open.id };
  const res = await enqueueJob({ db }, {
    userId, projectId, jobType: PERFORMANCE_JOB, payload: { recurring: true }, runAfter,
    idempotencyKey: `studio:performance:${userId}:${projectId}:${bucketOf(runAfter)}`, revive: true, maxAttempts: 3
  });
  return { enqueued: !!res.created || !!res.revived, id: res.id, runAfter: runAfter.toISOString() };
}

const frequencyDays = (settings) => Math.max(1, Math.floor(Number(settings?.syncFrequencyDays) || 7));

/**
 * Called after a publication became `published`: makes sure the project's recurring performance job exists.
 * The first run is one sync interval after publishing (nothing to measure earlier). Never throws into the publish path.
 */
export async function maybeEnqueuePerformance({ db = defaultDb, userId, projectId, settings = null, deps = {} } = {}) {
  try {
    const s = settings || (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};
    const runAfter = new Date(nowOf(deps).getTime() + frequencyDays(s) * DAY_MS);
    return await ensureNextPerformanceJob({ db, userId, projectId, runAfter });
  } catch (error) {
    return { enqueued: false, reason: 'error', error: String(error?.message || error).slice(0, 200) };
  }
}

/** Manual sync request from the API: one job for one article (idempotent per article and minute). */
export async function enqueueArticleSync({ db = defaultDb, userId, projectId, articleId, now = new Date() } = {}) {
  const minute = Math.floor(now.getTime() / 60000);
  return enqueueJob({ db }, {
    userId, projectId, articleId, jobType: PERFORMANCE_JOB, payload: { articleId },
    idempotencyKey: `studio:performance:${userId}:${projectId}:${articleId}:m${minute}`, maxAttempts: 3
  });
}

const MAX_ARTICLES_PER_JOB = 200;
const JOB_BUDGET_MS = 80000;

export async function runPerformanceJob(job, ctx) {
  const { db, deps = {} } = ctx;
  const userId = job.user_id;
  const projectId = job.project_id;
  const payload = job.payload || {};
  const started = Date.now();
  const at = nowOf(deps);
  const settings = (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};
  const recurring = !payload.articleId;

  // Reschedule first (idempotent): a crash later never ends the chain.
  if (recurring) await ensureNextPerformanceJob({ db, userId, projectId, runAfter: new Date(at.getTime() + frequencyDays(settings) * DAY_MS), excludeJobId: job.id });

  const gsc = await gscStatus(db, userId, projectId, deps);
  if (!gsc.connected) return { outcome: 'awaiting', message: 'Google Search Console is not connected or has not synced yet, so no performance data was collected. It will be retried on the next schedule.' };

  let ids;
  if (payload.articleId) ids = [String(payload.articleId)];
  else {
    const pubs = confirmedPublications(await db.query("SELECT id, article_id, cms, status, cms_post_id, remote_url, created_at FROM studio_publications WHERE user_id = ? AND project_id = ? AND status = 'published'", [userId, projectId]));
    ids = [...new Set(pubs.map((p) => p.article_id))].slice(0, MAX_ARTICLES_PER_JOB);
  }
  let synced = 0; let skipped = 0; let errors = 0;
  for (const id of ids) {
    if (Date.now() - started > JOB_BUDGET_MS) { skipped += 1; continue; }
    try {
      const r = await (deps.syncArticle || syncArticlePerformance)({ db, userId, projectId, articleId: id, now: at, deps });
      if (r.ok) synced += 1; else skipped += 1;
    } catch { errors += 1; }
  }
  if (errors && !synced && !skipped) return { outcome: 'retry', message: `Performance sync failed for ${errors} article(s).` };
  return { outcome: 'done', message: `Performance synced for ${synced} article(s)${skipped ? `, ${skipped} skipped` : ''}${errors ? `, ${errors} failed` : ''}.`, resultRef: { synced, skipped, errors } };
}

registerHandler(PERFORMANCE_JOB, runPerformanceJob);
