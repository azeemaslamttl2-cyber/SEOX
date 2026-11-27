/**
 * Discovered-page registry: every page URL the Site Audit finds, plus append-only
 * On-Page analysis reports per page.
 *
 * Every function takes an optional LAST `db` argument ({ query, queryOne, insert,
 * update, transaction? }) so tests can inject a fake. Every query is scoped by
 * user_id + project_id. Pages are NEVER deleted: pages missing from a later audit
 * are flagged last_crawl_status = 'not_seen', and URLs that only redirect elsewhere are
 * flagged 'redirected' (an alias, hidden from lists). Reports are never overwritten.
 */
import crypto from 'node:crypto';
import * as mysql from './mysql.js';
import { ensurePageUrlTables } from './page-urls-schema.js';
import { normalizeCrawlUrl } from '../../src/lib/siteCrawler.js';
import { classifyPageType, hasPageSignals } from '../../src/lib/pageClassification.js';

export { classifyPageType };

export const PAGE_TYPES = ['homepage', 'page', 'blog', 'category', 'tag', 'product', 'custom', 'service', 'landing', 'other'];
// WordPress ID parameters: a URL using one is a shortlink for a page that has a real permalink.
const SHORTLINK_PARAMS = ['p', 'page_id', 'attachment_id'];
export const ANALYSIS_STATUSES = ['not_analyzed', 'analyzing', 'completed', 'failed'];
export const INDEXABILITY = ['indexable', 'noindex', 'blocked', 'unknown'];
const ANALYZING_STALE_MINUTES = 10;
const SORTS = {
  score: 'latest_score',
  url: 'url',
  title: 'title',
  analyzed: 'last_analyzed_at',
  type: 'page_type',
  status: 'status_code'
};
const ASSET_EXT = /\.(?:css|js|mjs|json|xml|txt|ico|png|jpe?g|gif|webp|svg|avif|bmp|woff2?|ttf|eot|otf|mp4|webm|mp3|wav|zip|gz|rar|pdf|docx?|xlsx?|pptx?|rss|atom)$/i;

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params),
  async transaction(fn) {
    const conn = await mysql.getPool().getConnection();
    try {
      await conn.beginTransaction();
      const tx = {
        query: async (sql, params) => (await conn.execute(sql, params))[0],
        queryOne: async (sql, params) => (await conn.execute(sql, params))[0][0] || null,
        insert: async (sql, params) => (await conn.execute(sql, params))[0],
        update: async (sql, params) => (await conn.execute(sql, params))[0]
      };
      const out = await fn(tx);
      await conn.commit();
      return out;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }
};

let schemaPromise = null;
let poolOverride = null;
export function __resetPageUrlSchemaMemoForTests() { schemaPromise = null; }
export function __setPoolForTests(pool) { poolOverride = pool; }

export async function ready(db) {
  if (db !== defaultDb) return;
  if (!schemaPromise) {
    schemaPromise = ensurePageUrlTables(poolOverride || mysql.getPool()).catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  await schemaPromise;
}

const tx = (db, fn) => (db.transaction ? db.transaction(fn) : fn(db));
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clip = (v, n) => (v == null || v === '' ? null : String(v).slice(0, n));
const pad = (n) => String(n).padStart(2, '0');
export function toSqlUtc(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
// DATETIME values are stored as UTC wall-clock strings. mysql2 builds Dates in the process-local
// zone from them, so read the LOCAL components back as UTC (same as sync-store fromSqlUtc).
const iso = (v) => {
  if (!v) return null;
  let d;
  if (v instanceof Date) {
    d = new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds()));
  } else {
    const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(String(v).trim());
    d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : new Date(String(v));
  }
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const int = (v, lo, hi, dflt) => Math.max(lo, Math.min(Number.parseInt(v, 10) || dflt, hi));

// ---------- pure helpers ----------

/** Dedupe key: protocol, www, default port, fragment and trailing slash are ignored. */
export function pageKey(input) {
  const norm = normalizeCrawlUrl(String(input || '').trim());
  if (!norm) return '';
  try {
    const u = new URL(norm);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
    const params = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    const qs = params.length ? `?${params.map(([k, v]) => `${k}=${v}`).join('&')}` : '';
    return `${host}${path}${qs}`;
  } catch {
    return '';
  }
}
export const pageHash = (url) => {
  const key = pageKey(url);
  return key ? sha256(key) : '';
};

export function classifyIndexability({ status, robotsMeta, xRobotsTag, noindex, blocked } = {}) {
  if (blocked) return 'blocked';
  if (noindex === true || /noindex/i.test(`${robotsMeta || ''} ${xRobotsTag || ''}`)) return 'noindex';
  const s = Number(status);
  if (s >= 200 && s < 300) return 'indexable';
  return 'unknown';
}

/** Is this crawl row an HTML page (not an asset / sitemap / robots file)? */
export function isPageRow(row) {
  if (!row || !row.url) return false;
  let path;
  try {
    const u = new URL(row.url);
    if (!/^https?:$/.test(u.protocol)) return false;
    path = u.pathname;
  } catch {
    return false;
  }
  if (ASSET_EXT.test(path)) return false;
  const ct = String(row.contentType || '').toLowerCase();
  if (ct.includes('html')) return true;
  const s = Number(row.status);
  // Redirects and error pages carry no HTML content type: keep them if the URL looks like a page.
  return (s === 0 || s >= 300) && !/xml|json|image|css|javascript|font|pdf|video|audio/.test(ct);
}

const hostOf = (u) => {
  try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
};

/** Same host (www-insensitive); subdomains only when the project scope allows them. */
export function hostAllowed(pageUrl, siteUrl, scope) {
  const base = hostOf(siteUrl);
  const host = hostOf(pageUrl);
  if (!base || !host) return false;
  if (host === base) return true;
  return String(scope || '').toLowerCase().includes('subdomain') && host.endsWith(`.${base}`);
}

/**
 * Where this URL really lives, when it is only another address for a different page: an HTTP redirect,
 * or a shortlink (?p=123) whose canonical is the permalink. Empty when the URL is a page of its own.
 */
export function aliasTarget(row) {
  const status = Number(row?.status);
  let target = '';
  if (status >= 300 && status < 400) {
    target = row.redirectTo || row.redirectedTo || '';
  } else if (status >= 200 && status < 300 && (row.canonicalUrl || row.canonical)) {
    try {
      const own = new URL(row.url);
      const canonical = new URL(row.canonicalUrl || row.canonical, own);
      if (SHORTLINK_PARAMS.some((k) => own.searchParams.has(k)) && hostOf(canonical.href) === hostOf(own.href)) target = canonical.href;
    } catch {
      return '';
    }
  }
  const norm = target ? normalizeCrawlUrl(target) : '';
  return norm && pageKey(norm) !== pageKey(row.url) ? norm : '';
}

/** Row sent by the browser crawler -> normalised page record (or null if not an eligible page). */
export function toPageRecord(row, { sitemapKeys = new Set() } = {}) {
  if (!isPageRow(row)) return null;
  const norm = normalizeCrawlUrl(row.url);
  const hash = pageHash(row.url);
  if (!norm || !hash) return null;
  const status = Number.isFinite(Number(row.status)) ? Math.round(Number(row.status)) : null;
  const key = pageKey(row.url);
  const type = classifyPageType(norm, row.signals);
  return {
    hash,
    url: clip(norm, 1000),
    redirectTo: clip(row.redirectedTo || row.redirectTo, 1000),
    title: clip(row.title, 500),
    status,
    canonical: clip(row.canonicalUrl || row.canonical, 1000),
    indexability: classifyIndexability(row),
    pageType: type,
    typeFromSignals: hasPageSignals(row.signals),
    source: type === 'homepage' ? 'homepage' : row.inSitemap === true || sitemapKeys.has(key) ? 'sitemap' : 'internal_link'
  };
}

// ---------- projects ----------

export async function getOwnedProject(userId, projectId, db = defaultDb) {
  await ready(db);
  return db.queryOne(
    'SELECT project_id, domain, full_url, scope FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
}

// ---------- sync (audit -> registry) ----------

/**
 * Upsert discovered pages. Existing rows keep first_discovered_at, analysis state and
 * latest report; only discovery/crawl fields move. Never deletes.
 */
export async function upsertDiscoveredPages(userId, projectId, siteUrl, auditId, records, now = new Date(), db = defaultDb) {
  await ready(db);
  const nowSql = toSqlUtc(now);
  const byHash = new Map();
  for (const r of records || []) if (r?.hash && !byHash.has(r.hash)) byHash.set(r.hash, r);
  const list = [...byHash.values()];
  let affected = 0;
  // A type read from the page itself wins; a URL-only guess never replaces a better stored type.
  const groups = [
    [list.filter((r) => r.typeFromSignals), 'VALUES(page_type)'],
    [list.filter((r) => !r.typeFromSignals), "IF(page_type IN ('other','homepage'), VALUES(page_type), page_type)"]
  ];
  for (const [group, typeSql] of groups) for (let i = 0; i < group.length; i += 200) {
    const chunk = group.slice(i, i + 200);
    const ph = chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
    const params = [];
    for (const r of chunk) {
      params.push(userId, projectId, clip(siteUrl, 1000), r.hash, r.url, r.redirectTo, r.title, r.status, r.canonical,
        r.indexability, r.pageType, r.source, nowSql, nowSql, 'found', clip(auditId, 64));
    }
    await tx(db, async (t) => {
      const res = await t.query(
        `INSERT INTO project_page_urls
          (user_id, project_id, site_url, url_hash, url, redirect_to, title, status_code, canonical,
           indexability, page_type, discovery_source, first_discovered_at, last_discovered_at, last_crawl_status, last_audit_id)
         VALUES ${ph}
         ON DUPLICATE KEY UPDATE
           url = VALUES(url),
           site_url = VALUES(site_url),
           redirect_to = VALUES(redirect_to),
           title = COALESCE(VALUES(title), title),
           status_code = VALUES(status_code),
           canonical = VALUES(canonical),
           indexability = VALUES(indexability),
           page_type = ${typeSql},
           discovery_source = VALUES(discovery_source),
           last_discovered_at = VALUES(last_discovered_at),
           last_crawl_status = 'found',
           last_audit_id = VALUES(last_audit_id)`,
        params
      );
      affected += Number(res?.affectedRows || 0);
    });
  }
  return { received: list.length, affected };
}

const findRow = (userId, projectId, url, db) =>
  db.queryOne(
    'SELECT id, status_code, redirect_to, last_crawl_status FROM project_page_urls WHERE user_id = ? AND project_id = ? AND url_hash = ? LIMIT 1',
    [userId, projectId, pageHash(url)]
  );

/**
 * `fromUrl` turned out to be another address for `toUrl`. If the real page already has a row (or lives on another
 * site), the old row becomes an alias. Otherwise the old row is re-addressed to the real URL. No row or report is
 * removed, and no duplicate row is created.
 */
export async function applyRedirect(userId, projectId, fromUrl, toUrl, siteUrl, db = defaultDb) {
  await ready(db);
  const from = await findRow(userId, projectId, fromUrl, db);
  const to = normalizeCrawlUrl(toUrl);
  if (!from || !to || pageHash(fromUrl) === pageHash(to)) return 'none';
  const target = await findRow(userId, projectId, to, db);
  if (target || !hostAllowed(to, siteUrl, 'subdomain')) {
    await db.update(
      "UPDATE project_page_urls SET last_crawl_status = 'redirected', redirect_to = ? WHERE user_id = ? AND project_id = ? AND id = ?",
      [clip(to, 1000), userId, projectId, from.id]
    );
    return 'alias';
  }
  // A score taken from a redirect response says nothing about the real page, so that page counts as not analysed.
  // The report itself stays in the page's history.
  const wasRedirect = Number(from.status_code) >= 300 && Number(from.status_code) < 400;
  const reset = wasRedirect ? ", analysis_status = 'not_analyzed', latest_report_id = NULL, latest_score = NULL, last_analyzed_at = NULL" : '';
  await db.update(
    `UPDATE project_page_urls SET url = ?, url_hash = ?, redirect_to = NULL, status_code = NULL, title = NULL,
            page_type = ?, last_crawl_status = 'found'${reset}
      WHERE user_id = ? AND project_id = ? AND id = ?`,
    [clip(to, 1000), pageHash(to), classifyPageType(to), userId, projectId, from.id]
  );
  return 'renamed';
}

/** Update what is known about an existing page (repair job). Audit bookkeeping is left alone; nothing is inserted. */
export async function refreshPage(userId, projectId, record, db = defaultDb) {
  await ready(db);
  const res = await db.update(
    `UPDATE project_page_urls SET url = ?, title = COALESCE(?, title), status_code = ?, canonical = COALESCE(?, canonical),
            indexability = ?, page_type = ?
      WHERE user_id = ? AND project_id = ? AND url_hash = ?`,
    [record.url, record.title, record.status, record.canonical, record.indexability, record.pageType, userId, projectId, record.hash]
  );
  return Number(res?.affectedRows || 0);
}

/** After the final chunk of an audit: flag pages not seen in this audit. Rows are kept. */
export async function markUnseenPages(userId, projectId, auditId, db = defaultDb) {
  await ready(db);
  if (!auditId) return 0;
  const res = await db.update(
    `UPDATE project_page_urls SET last_crawl_status = 'not_seen'
      WHERE user_id = ? AND project_id = ? AND (last_audit_id IS NULL OR last_audit_id <> ?)
        AND last_crawl_status NOT IN ('not_seen', 'redirected')`,
    [userId, projectId, clip(auditId, 64)]
  );
  return Number(res?.affectedRows || 0);
}

// ---------- listing ----------

const PAGE_COLS = `id, url, redirect_to, title, status_code, canonical, indexability, page_type, discovery_source,
  first_discovered_at, last_discovered_at, last_crawl_status, last_audit_id, analysis_status, latest_report_id,
  latest_score, last_analyzed_at`;

export function rowToPage(r) {
  return {
    id: Number(r.id),
    url: r.url,
    redirectTo: r.redirect_to || null,
    title: r.title || '',
    statusCode: r.status_code == null ? null : Number(r.status_code),
    canonical: r.canonical || '',
    indexability: r.indexability,
    pageType: r.page_type,
    discoverySource: r.discovery_source,
    firstDiscoveredAt: iso(r.first_discovered_at),
    lastDiscoveredAt: iso(r.last_discovered_at),
    lastCrawlStatus: r.last_crawl_status,
    lastAuditId: r.last_audit_id || null,
    analysisStatus: r.analysis_status,
    latestReportId: r.latest_report_id == null ? null : Number(r.latest_report_id),
    score: r.latest_score == null ? null : Number(r.latest_score),
    lastAnalyzedAt: iso(r.last_analyzed_at)
  };
}

function buildWhere(userId, projectId, f = {}) {
  const where = ['user_id = ?', 'project_id = ?', "last_crawl_status <> 'redirected'"];
  const params = [userId, projectId];
  const q = String(f.q || '').trim().slice(0, 200);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(url LIKE ? OR title LIKE ?)');
    params.push(like, like);
  }
  if (PAGE_TYPES.includes(f.type)) { where.push('page_type = ?'); params.push(f.type); }
  if (ANALYSIS_STATUSES.includes(f.analysis)) { where.push('analysis_status = ?'); params.push(f.analysis); }
  if (INDEXABILITY.includes(f.indexability)) { where.push('indexability = ?'); params.push(f.indexability); }
  const sc = String(f.status || '');
  if (/^[2345]xx$/.test(sc)) { where.push('status_code >= ? AND status_code < ?'); params.push(Number(sc[0]) * 100, Number(sc[0]) * 100 + 100); }
  else if (sc === '0') where.push('(status_code IS NULL OR status_code = 0)');
  return { sql: where.join(' AND '), params };
}

export async function listPages(userId, projectId, filters = {}, db = defaultDb) {
  await ready(db);
  const pageSize = int(filters.pageSize, 1, 200, 25);
  const page = int(filters.page, 1, 1e6, 1);
  const col = SORTS[filters.sort] || 'page_type';
  const dir = String(filters.dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const { sql, params } = buildWhere(userId, projectId, filters);
  // Homepage always first, then the requested order (NULL scores/dates sort last).
  const order = `(page_type = 'homepage') DESC, (${col} IS NULL) ASC, ${col} ${dir}, id ASC`;
  const rows = await db.query(
    `SELECT ${PAGE_COLS} FROM project_page_urls WHERE ${sql} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    params
  );
  const total = await db.queryOne(`SELECT COUNT(*) AS c FROM project_page_urls WHERE ${sql}`, params);
  return { items: (rows || []).map(rowToPage), total: Number(total?.c || 0), page, pageSize };
}

export async function pageSummary(userId, projectId, db = defaultDb) {
  await ready(db);
  const r = await db.queryOne(
    `SELECT COUNT(*) AS total,
            SUM(analysis_status = 'completed') AS analyzed,
            SUM(analysis_status = 'analyzing') AS analyzing,
            SUM(analysis_status = 'failed') AS failed,
            SUM(analysis_status = 'not_analyzed') AS pending,
            SUM(last_crawl_status = 'not_seen') AS not_seen,
            MAX(last_discovered_at) AS last_discovered_at,
            MAX(last_audit_id) AS last_audit_id
       FROM project_page_urls WHERE user_id = ? AND project_id = ? AND last_crawl_status <> 'redirected'`,
    [userId, projectId]
  );
  const n = (v) => Number(v || 0);
  return {
    total: n(r?.total),
    analyzed: n(r?.analyzed),
    analyzing: n(r?.analyzing),
    failed: n(r?.failed),
    pending: n(r?.pending),
    unanalyzed: n(r?.total) - n(r?.analyzed),
    notSeen: n(r?.not_seen),
    lastDiscoveredAt: iso(r?.last_discovered_at),
    lastAuditId: r?.last_audit_id || null
  };
}

export async function getPage(userId, projectId, pageUrlId, db = defaultDb) {
  await ready(db);
  const r = await db.queryOne(
    `SELECT ${PAGE_COLS} FROM project_page_urls WHERE user_id = ? AND project_id = ? AND id = ? LIMIT 1`,
    [userId, projectId, Number(pageUrlId) || 0]
  );
  return r ? rowToPage(r) : null;
}

/** The page for a URL. An old (aliased) address resolves to the page it now points at. */
export async function findPageByUrl(userId, projectId, url, db = defaultDb) {
  await ready(db);
  let next = url;
  let found = null;
  for (let hop = 0; hop < 4; hop += 1) {
    const hash = pageHash(next);
    if (!hash) break;
    const r = await db.queryOne(
      `SELECT ${PAGE_COLS} FROM project_page_urls WHERE user_id = ? AND project_id = ? AND url_hash = ? LIMIT 1`,
      [userId, projectId, hash]
    );
    if (!r) break;
    found = rowToPage(r);
    if (found.lastCrawlStatus !== 'redirected' || !found.redirectTo) break;
    next = found.redirectTo;
  }
  return found;
}

// ---------- analysis status / claim ----------

/**
 * Claim pages for analysis. A page already 'analyzing' (and not stale) is skipped, so two
 * tabs / repeated clicks never analyse the same page twice. Returns the ids actually claimed.
 */
export async function claimPages(userId, projectId, ids, now = new Date(), db = defaultDb) {
  await ready(db);
  const clean = [...new Set((ids || []).map((x) => Number(x)).filter((x) => x > 0))].slice(0, 500);
  if (!clean.length) return [];
  const nowSql = toSqlUtc(now);
  const staleSql = toSqlUtc(new Date(now.getTime() - ANALYZING_STALE_MINUTES * 60000));
  return tx(db, async (t) => {
    const claimed = [];
    // One UPDATE per id: affectedRows tells us exactly which claims we won, even when two
    // requests race in the same second.
    for (const id of clean) {
      const res = await t.update(
        `UPDATE project_page_urls SET analysis_status = 'analyzing', analysis_started_at = ?
          WHERE user_id = ? AND project_id = ? AND id = ?
            AND (analysis_status <> 'analyzing' OR analysis_started_at IS NULL OR analysis_started_at < ?)`,
        [nowSql, userId, projectId, id, staleSql]
      );
      if (Number(res?.affectedRows || 0) > 0) claimed.push(id);
    }
    return claimed;
  });
}

export async function setAnalysisFailed(userId, projectId, ids, db = defaultDb) {
  await ready(db);
  const clean = [...new Set((ids || []).map((x) => Number(x)).filter((x) => x > 0))].slice(0, 500);
  if (!clean.length) return 0;
  const res = await db.update(
    `UPDATE project_page_urls SET analysis_status = 'failed'
      WHERE user_id = ? AND project_id = ? AND id IN (${clean.map(() => '?').join(',')}) AND analysis_status = 'analyzing'`,
    [userId, projectId, ...clean]
  );
  return Number(res?.affectedRows || 0);
}

// ---------- reports (append-only) ----------

function extractIssues(result) {
  const out = [];
  for (const s of result?.sections || []) {
    for (const c of s.checks || []) {
      if (c.status === 'fail') out.push({ section: s.title, name: c.name, desc: c.desc || '', detail: c.detail || '', manual: !!c.isManual });
    }
  }
  return out;
}

function extractRecommendations(issues) {
  return issues.map((i) => ({
    severity: i.manual ? 'warning' : 'critical',
    section: i.section,
    action: i.desc ? `${i.name}: ${i.desc}` : i.name
  }));
}

/** Insert a NEW report, then point the page at it. Old reports are untouched. */
export async function saveReport(userId, projectId, pageUrlId, input, now = new Date(), db = defaultDb) {
  await ready(db);
  const page = await getPage(userId, projectId, pageUrlId, db);
  if (!page) return null;
  const result = input.result && typeof input.result === 'object' ? input.result : null;
  if (!result) throw Object.assign(new Error('result is required'), { status: 400 });
  const json = JSON.stringify(result);
  if (json.length > 2_000_000) throw Object.assign(new Error('result is too large'), { status: 413 });
  const score = Number.isFinite(Number(result.score)) ? Math.max(0, Math.min(100, Math.round(Number(result.score)))) : null;
  const issues = extractIssues(result);
  const nowSql = toSqlUtc(now);
  return tx(db, async (t) => {
    const ins = await t.insert(
      `INSERT INTO project_page_reports
        (user_id, project_id, page_url_id, url, audit_id, keyword, score, status, result, issues, recommendations, analyzed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [userId, projectId, page.id, page.url, clip(input.auditId || page.lastAuditId, 64), clip(input.keyword || result.keyword, 255),
        score, 'completed', json, JSON.stringify(issues), JSON.stringify(extractRecommendations(issues)), nowSql]
    );
    const reportId = Number(ins?.insertId || 0);
    await t.update(
      `UPDATE project_page_urls SET analysis_status = 'completed', latest_report_id = ?, latest_score = ?, last_analyzed_at = ?
        WHERE user_id = ? AND project_id = ? AND id = ?`,
      [reportId, score, nowSql, userId, projectId, page.id]
    );
    return { reportId, score, analyzedAt: now.toISOString() };
  });
}

export async function listReports(userId, projectId, pageUrlId, limit = 50, db = defaultDb) {
  await ready(db);
  const n = int(limit, 1, 200, 50);
  const rows = await db.query(
    `SELECT id, page_url_id, url, audit_id, keyword, score, status, analyzed_at
       FROM project_page_reports WHERE user_id = ? AND project_id = ? AND page_url_id = ?
       ORDER BY analyzed_at DESC, id DESC LIMIT ${n}`,
    [userId, projectId, Number(pageUrlId) || 0]
  );
  return (rows || []).map((r) => ({
    id: Number(r.id), pageUrlId: Number(r.page_url_id), url: r.url, auditId: r.audit_id || null,
    keyword: r.keyword || '', score: r.score == null ? null : Number(r.score), status: r.status, analyzedAt: iso(r.analyzed_at)
  }));
}

export async function getReport(userId, projectId, reportId, db = defaultDb) {
  await ready(db);
  const r = await db.queryOne(
    `SELECT id, page_url_id, url, audit_id, keyword, score, status, result, issues, recommendations, analyzed_at
       FROM project_page_reports WHERE user_id = ? AND project_id = ? AND id = ? LIMIT 1`,
    [userId, projectId, Number(reportId) || 0]
  );
  if (!r) return null;
  const parse = (v) => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v);
  return {
    id: Number(r.id), pageUrlId: Number(r.page_url_id), url: r.url, auditId: r.audit_id || null, keyword: r.keyword || '',
    score: r.score == null ? null : Number(r.score), status: r.status, result: parse(r.result),
    issues: parse(r.issues) || [], recommendations: parse(r.recommendations) || [], analyzedAt: iso(r.analyzed_at)
  };
}
