// Four new tables for writing quality. Nothing here deletes rows: findings from an older check are marked not current,
// and ignored words are switched off rather than removed. Large text columns are never selected together with ORDER BY.
import { toSqlUtc, isoFromSql } from './studio-store.js';
import { defaultDb } from './minhash-store.js';
import { sha } from './minhash-text.js';
import { CATEGORIES } from './grammar-engine.js';

export { defaultDb };

const COUNTS = CATEGORIES.map((c) => `n_${c} INT NOT NULL DEFAULT 0`).join(', ');

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS seo_grammar_jobs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, scan_type VARCHAR(10) NOT NULL,
    options_json TEXT NOT NULL, urls_json MEDIUMTEXT NULL, summary_json TEXT NULL,
    total_urls INT NOT NULL DEFAULT 0, processed_urls INT NOT NULL DEFAULT 0, failed_urls INT NOT NULL DEFAULT 0,
    job_status VARCHAR(12) NOT NULL, phase VARCHAR(10) NOT NULL DEFAULT 'reading', checked_pages INT NOT NULL DEFAULT 0,
    error VARCHAR(255) NULL, attempts INT NOT NULL DEFAULT 0, active_key CHAR(64) NULL,
    started_at DATETIME NULL, completed_at DATETIME NULL, created_at DATETIME NOT NULL,
    UNIQUE KEY uq_grammar_active (active_key),
    KEY idx_grammar_queue (job_status, id),
    KEY idx_grammar_project (user_id, project_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS seo_grammar_pages (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, url_hash CHAR(64) NOT NULL, url VARCHAR(2048) NOT NULL,
    title VARCHAR(500) NULL, content_blocks MEDIUMTEXT NULL, checked_text MEDIUMTEXT NULL, check_key CHAR(64) NULL,
    language VARCHAR(20) NULL, word_count INT NOT NULL DEFAULT 0, ${COUNTS},
    crawl_status VARCHAR(12) NOT NULL, reason VARCHAR(255) NULL,
    checked_at DATETIME NULL, last_scanned_at DATETIME NOT NULL, created_at DATETIME NOT NULL,
    UNIQUE KEY uq_grammar_page (user_id, project_id, url_hash)
  )`,
  `CREATE TABLE IF NOT EXISTS seo_grammar_issues (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, page_id BIGINT UNSIGNED NOT NULL,
    category VARCHAR(16) NOT NULL, rule_id VARCHAR(120) NOT NULL, offset_at INT NOT NULL, length_of INT NOT NULL,
    original VARCHAR(500) NOT NULL, replacements_json TEXT NOT NULL, message VARCHAR(500) NOT NULL,
    before_text VARCHAR(120) NOT NULL, after_text VARCHAR(120) NOT NULL, fingerprint CHAR(64) NOT NULL,
    decision VARCHAR(10) NOT NULL DEFAULT 'open', is_current TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL,
    KEY idx_grammar_issue_list (user_id, project_id, is_current, category),
    KEY idx_grammar_issue_page (page_id, is_current)
  )`,
  `CREATE TABLE IF NOT EXISTS seo_grammar_dictionary (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, kind VARCHAR(6) NOT NULL, value VARCHAR(191) NOT NULL,
    active TINYINT NOT NULL DEFAULT 1, created_at DATETIME NOT NULL,
    UNIQUE KEY uq_grammar_word (user_id, project_id, kind, value)
  )`,
];

const ready = new WeakMap();
export function ensureTables(db = defaultDb) {
  if (!ready.has(db)) {
    const run = (async () => { for (const sql of SCHEMA) await db.query(sql); })();
    ready.set(db, run);
    run.catch(() => ready.delete(db));
  }
  return ready.get(db);
}

const parse = (json, fallback) => { try { return json ? JSON.parse(json) : fallback; } catch { return fallback; } };
const marks = (list) => list.map(() => '?').join(', ');
const chunks = (list, size = 100) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const whole = (n) => Math.max(0, Math.trunc(Number(n) || 0)); // LIMIT and OFFSET cannot be bound parameters
const like = (q) => `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;

// ---------- jobs ----------

export async function createJob(db, { userId, projectId, scanType, options, urls = null, now = new Date() }) {
  await ensureTables(db);
  try {
    const result = await db.insert(
      `INSERT INTO seo_grammar_jobs (user_id, project_id, scan_type, options_json, urls_json, total_urls, job_status, active_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      [String(userId), projectId, scanType, JSON.stringify(options), urls ? JSON.stringify(urls) : null, urls?.length || 0, sha(`${userId}|${projectId}`), toSqlUtc(now)]);
    return result.insertId;
  } catch (error) {
    if (error?.code === 'ER_DUP_ENTRY') throw Object.assign(new Error('A grammar scan is already waiting or running for this website.'), { status: 409 });
    throw error;
  }
}

const JOB_COLUMNS = 'id, scan_type, options_json, summary_json, total_urls, processed_urls, failed_urls, job_status, phase, checked_pages, error, started_at, completed_at, created_at';
const jobView = (r) => r && ({
  id: Number(r.id), scanType: r.scan_type, options: parse(r.options_json, {}), summary: parse(r.summary_json, null), status: r.job_status, phase: r.phase, error: r.error,
  total: r.total_urls, processed: r.processed_urls, failed: r.failed_urls, checked: r.checked_pages,
  createdAt: isoFromSql(r.created_at), startedAt: isoFromSql(r.started_at), completedAt: isoFromSql(r.completed_at),
});

export async function getJob(db, userId, projectId, jobId) {
  await ensureTables(db);
  return jobView(await db.queryOne(`SELECT ${JOB_COLUMNS} FROM seo_grammar_jobs WHERE id = ? AND user_id = ? AND project_id = ?`, [jobId, String(userId), projectId]));
}

export async function recentJobs(db, userId, projectId, limit = 10) {
  await ensureTables(db);
  const rows = await db.query(`SELECT ${JOB_COLUMNS} FROM seo_grammar_jobs WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT ${whole(limit)}`, [String(userId), projectId]);
  return rows.map(jobView);
}

export async function cancelJob(db, userId, projectId, jobId) {
  await ensureTables(db);
  const params = [jobId, String(userId), projectId];
  const waiting = await db.update("UPDATE seo_grammar_jobs SET job_status = 'cancelled', active_key = NULL WHERE id = ? AND user_id = ? AND project_id = ? AND job_status = 'queued'", params);
  if (waiting?.affectedRows) return true;
  const running = await db.update("UPDATE seo_grammar_jobs SET job_status = 'cancelling' WHERE id = ? AND user_id = ? AND project_id = ? AND job_status = 'running'", params);
  return Boolean(running?.affectedRows);
}

export async function claimJob(db, now = new Date()) {
  await ensureTables(db);
  const next = await db.queryOne("SELECT id FROM seo_grammar_jobs WHERE job_status = 'queued' ORDER BY id LIMIT 1", []);
  if (!next) return null;
  const claimed = await db.update("UPDATE seo_grammar_jobs SET job_status = 'running', attempts = attempts + 1, started_at = COALESCE(started_at, ?) WHERE id = ? AND job_status = 'queued'", [toSqlUtc(now), next.id]);
  if (!claimed?.affectedRows) return null;
  const r = await db.queryOne('SELECT id, user_id, project_id, scan_type, options_json, urls_json, processed_urls, failed_urls FROM seo_grammar_jobs WHERE id = ?', [next.id]);
  return { id: Number(r.id), userId: r.user_id, projectId: r.project_id, scanType: r.scan_type, options: parse(r.options_json, {}), urls: parse(r.urls_json, null), processed: r.processed_urls, failed: r.failed_urls };
}

const stillWanted = async (db, jobId) => (await db.queryOne('SELECT job_status FROM seo_grammar_jobs WHERE id = ?', [jobId]))?.job_status !== 'cancelling';

/** Saves how far the reading got (so a scan resumes after a restart) and returns false when the user cancelled it. */
export async function saveProgress(db, job) {
  await db.update("UPDATE seo_grammar_jobs SET urls_json = ?, total_urls = ?, processed_urls = ?, failed_urls = ?, phase = 'reading' WHERE id = ?",
    [JSON.stringify(job.urls), job.urls.length, job.processed, job.failed, job.id]);
  return stillWanted(db, job.id);
}

/** The number to check is kept in the summary until the finished summary replaces it. */
export async function saveCheckProgress(db, jobId, checked, toCheck) {
  await db.update("UPDATE seo_grammar_jobs SET phase = 'checking', checked_pages = ?, summary_json = ? WHERE id = ?", [checked, JSON.stringify({ toCheck }), jobId]);
  return stillWanted(db, jobId);
}

export async function endJob(db, jobId, status, { error = null, summary = null, now = new Date() } = {}) {
  await db.update('UPDATE seo_grammar_jobs SET job_status = ?, error = ?, summary_json = ?, completed_at = ?, active_key = NULL WHERE id = ?',
    [status, error ? String(error).slice(0, 255) : null, summary ? JSON.stringify(summary) : null, toSqlUtc(now), jobId]);
}

/** Scans cut off by a restart continue from their saved position, at most three times. */
export async function recoverJobs(db) {
  await ensureTables(db);
  await db.update("UPDATE seo_grammar_jobs SET job_status = 'cancelled', active_key = NULL WHERE job_status = 'cancelling'", []);
  await db.update("UPDATE seo_grammar_jobs SET job_status = 'failed', error = 'The scan stopped three times', active_key = NULL WHERE job_status = 'running' AND attempts >= 3", []);
  await db.update("UPDATE seo_grammar_jobs SET job_status = 'queued' WHERE job_status = 'running'", []);
}

// ---------- pages ----------

/** Same shape as the similarity scan's savePage, so its page reader can be reused. A failed read keeps the last good text. */
export async function savePage(db, { userId, projectId, url, status, reason = null, title = null, blocks = null, words = 0, now = new Date() }) {
  const at = toSqlUtc(now);
  const set = (column) => (status === 'ok' ? `${column} = VALUES(${column})` : `${column} = ${column}`);
  await db.insert(
    `INSERT INTO seo_grammar_pages (user_id, project_id, url_hash, url, title, content_blocks, word_count, crawl_status, reason, last_scanned_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE ${set('title')}, ${set('content_blocks')}, ${set('word_count')},
       crawl_status = VALUES(crawl_status), reason = VALUES(reason), last_scanned_at = VALUES(last_scanned_at)`,
    [String(userId), projectId, sha(url), url, title, blocks ? JSON.stringify(blocks) : null, words, status, reason ? String(reason).slice(0, 255) : null, at, at]);
}

export async function knownUrls(db, userId, projectId) {
  await ensureTables(db);
  const rows = await db.query("SELECT url FROM seo_grammar_pages WHERE user_id = ? AND project_id = ? AND url NOT LIKE '%#shared-template-text' LIMIT 2000", [String(userId), projectId]);
  return rows.map((r) => r.url);
}

export async function loadCheckable(db, userId, projectId) {
  const ids = (await db.query(
    "SELECT id FROM seo_grammar_pages WHERE user_id = ? AND project_id = ? AND content_blocks IS NOT NULL AND crawl_status <> 'gone' AND url NOT LIKE '%#shared-template-text' LIMIT 2000",
    [String(userId), projectId])).map((r) => Number(r.id));
  const out = [];
  for (const part of chunks(ids)) {
    const rows = await db.query(`SELECT id, content_blocks, check_key FROM seo_grammar_pages WHERE id IN (${marks(part)})`, part);
    for (const r of rows) out.push({ id: Number(r.id), blocks: parse(r.content_blocks, []), checkKey: r.check_key });
  }
  return out;
}

export const findPage = async (db, userId, projectId, url) => Number((await db.queryOne('SELECT id FROM seo_grammar_pages WHERE user_id = ? AND project_id = ? AND url_hash = ?', [String(userId), projectId, sha(url)]))?.id || 0);

export const fingerprint = (issue) => sha(`${issue.ruleId}|${issue.original}|${issue.before.slice(-30)}|${issue.after.slice(0, 30)}`);

/** Replaces a page's current findings. Decisions made earlier on the same finding carry over. */
export async function saveFindings(db, { userId, projectId, pageId, text, language, checkKey, issues, now = new Date() }) {
  const at = toSqlUtc(now);
  const earlier = await db.query("SELECT fingerprint, decision FROM seo_grammar_issues WHERE page_id = ? AND decision <> 'open'", [pageId]);
  const decided = new Map(earlier.map((r) => [r.fingerprint, r.decision]));
  await db.update('UPDATE seo_grammar_issues SET is_current = 0 WHERE page_id = ? AND is_current = 1', [pageId]);
  for (const part of chunks(issues.slice(0, 1000))) {
    const params = [];
    for (const i of part) {
      const print = fingerprint(i);
      params.push(String(userId), projectId, pageId, i.category, i.ruleId, i.offset, i.length, i.original, JSON.stringify(i.replacements), i.message, i.before.slice(-120), i.after.slice(0, 120), print, decided.get(print) || 'open', at);
    }
    await db.insert(
      `INSERT INTO seo_grammar_issues (user_id, project_id, page_id, category, rule_id, offset_at, length_of, original, replacements_json, message, before_text, after_text, fingerprint, decision, created_at)
       VALUES ${part.map(() => `(${Array(15).fill('?').join(', ')})`).join(', ')}`, params);
  }
  await db.update('UPDATE seo_grammar_pages SET checked_text = ?, language = ?, check_key = ?, checked_at = ? WHERE id = ?', [text, language, checkKey, at, pageId]);
  await recount(db, pageId);
}

/** A page's counts leave out the findings the user rejected. */
export async function recount(db, pageId) {
  const rows = await db.query("SELECT category, COUNT(*) AS n FROM seo_grammar_issues WHERE page_id = ? AND is_current = 1 AND decision <> 'rejected' GROUP BY category", [pageId]);
  const counts = Object.fromEntries(rows.map((r) => [r.category, Number(r.n)]));
  await db.update(`UPDATE seo_grammar_pages SET ${CATEGORIES.map((c) => `n_${c} = ?`).join(', ')} WHERE id = ?`, [...CATEGORIES.map((c) => counts[c] || 0), pageId]);
}

const TOTAL = CATEGORIES.map((c) => `n_${c}`).join(' + ');
const pageView = (r) => ({
  id: Number(r.id), url: r.url, title: r.title, words: r.word_count, language: r.language, status: r.crawl_status, reason: r.reason,
  checkedAt: isoFromSql(r.checked_at), total: Number(r.total || 0),
  counts: Object.fromEntries(CATEGORIES.map((c) => [c, Number(r[`n_${c}`] || 0)])),
});
const PAGE_COLUMNS = `id, url, title, word_count, language, crawl_status, reason, checked_at, ${CATEGORIES.map((c) => `n_${c}`).join(', ')}, (${TOTAL}) AS total`;

export async function totals(db, userId, projectId) {
  await ensureTables(db);
  const r = await db.queryOne(
    `SELECT COUNT(*) AS pages, SUM(checked_at IS NOT NULL) AS checked, SUM(crawl_status = 'failed') AS failed, SUM((${TOTAL}) > 0) AS with_issues,
            ${CATEGORIES.map((c) => `SUM(n_${c}) AS ${c}`).join(', ')}
       FROM seo_grammar_pages WHERE user_id = ? AND project_id = ?`, [String(userId), projectId]);
  const categories = Object.fromEntries(CATEGORIES.map((c) => [c, Number(r?.[c] || 0)]));
  return { pages: Number(r?.pages || 0), analyzed: Number(r?.checked || 0), failed: Number(r?.failed || 0), withIssues: Number(r?.with_issues || 0), categories, issues: Object.values(categories).reduce((a, b) => a + b, 0) };
}

export async function listPages(db, userId, projectId, { q = '', limit = 25, offset = 0 } = {}) {
  await ensureTables(db);
  const where = `WHERE user_id = ? AND project_id = ?${q ? ' AND url LIKE ?' : ''}`;
  const params = [String(userId), projectId, ...(q ? [like(q)] : [])];
  const total = Number((await db.queryOne(`SELECT COUNT(*) AS n FROM seo_grammar_pages ${where}`, params))?.n || 0);
  const rows = await db.query(`SELECT ${PAGE_COLUMNS} FROM seo_grammar_pages ${where} ORDER BY total DESC, id LIMIT ${whole(limit)} OFFSET ${whole(offset)}`, params);
  return { total, rows: rows.map(pageView) };
}

export async function getPage(db, userId, projectId, id) {
  await ensureTables(db);
  const r = await db.queryOne(`SELECT ${PAGE_COLUMNS}, checked_text FROM seo_grammar_pages WHERE id = ? AND user_id = ? AND project_id = ?`, [id, String(userId), projectId]);
  return r ? { ...pageView(r), text: r.checked_text || '' } : null;
}

// ---------- issues ----------

const issueView = (r) => ({
  id: Number(r.id), pageId: Number(r.page_id), url: r.url, category: r.category, ruleId: r.rule_id, offset: r.offset_at, length: r.length_of,
  original: r.original, replacements: parse(r.replacements_json, []), message: r.message, before: r.before_text, after: r.after_text, decision: r.decision,
});

export async function listIssues(db, userId, projectId, { category = '', decision = '', q = '', pageId = 0, limit = 25, offset = 0 } = {}) {
  await ensureTables(db);
  const parts = ['i.user_id = ?', 'i.project_id = ?', 'i.is_current = 1'];
  const params = [String(userId), projectId];
  if (CATEGORIES.includes(category)) { parts.push('i.category = ?'); params.push(category); }
  if (['open', 'accepted', 'rejected'].includes(decision)) { parts.push('i.decision = ?'); params.push(decision); }
  if (pageId) { parts.push('i.page_id = ?'); params.push(pageId); }
  if (q) { parts.push('(i.original LIKE ? OR i.message LIKE ? OR p.url LIKE ?)'); params.push(like(q), like(q), like(q)); }
  const from = `FROM seo_grammar_issues i JOIN seo_grammar_pages p ON p.id = i.page_id WHERE ${parts.join(' AND ')}`;
  const total = Number((await db.queryOne(`SELECT COUNT(*) AS n ${from}`, params))?.n || 0);
  const rows = await db.query(
    `SELECT i.id, i.page_id, p.url, i.category, i.rule_id, i.offset_at, i.length_of, i.original, i.replacements_json, i.message, i.before_text, i.after_text, i.decision
       ${from} ORDER BY i.page_id, i.offset_at LIMIT ${whole(limit)} OFFSET ${whole(offset)}`, params);
  return { total, rows: rows.map(issueView) };
}

export async function setDecision(db, userId, projectId, issueId, decision) {
  await ensureTables(db);
  const row = await db.queryOne('SELECT page_id FROM seo_grammar_issues WHERE id = ? AND user_id = ? AND project_id = ?', [issueId, String(userId), projectId]);
  if (!row) return false;
  await db.update('UPDATE seo_grammar_issues SET decision = ? WHERE id = ?', [decision, issueId]);
  await recount(db, Number(row.page_id));
  return true;
}

// ---------- dictionary ----------

export async function dictionary(db, userId, projectId) {
  await ensureTables(db);
  const rows = await db.query('SELECT id, kind, value FROM seo_grammar_dictionary WHERE user_id = ? AND project_id = ? AND active = 1 ORDER BY value LIMIT 2000', [String(userId), projectId]);
  return rows.map((r) => ({ id: Number(r.id), kind: r.kind, value: r.value }));
}

export async function addToDictionary(db, userId, projectId, kind, value, now = new Date()) {
  await ensureTables(db);
  await db.insert(
    'INSERT INTO seo_grammar_dictionary (user_id, project_id, kind, value, created_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE active = 1',
    [String(userId), projectId, kind, value, toSqlUtc(now)]);
  // Findings already on screen are rejected at once.
  const column = kind === 'word' ? "category = 'spelling' AND LOWER(original) = LOWER(?)" : 'rule_id = ?';
  const hit = await db.query(`SELECT DISTINCT page_id FROM seo_grammar_issues WHERE user_id = ? AND project_id = ? AND is_current = 1 AND ${column}`, [String(userId), projectId, value]);
  await db.update(`UPDATE seo_grammar_issues SET decision = 'rejected' WHERE user_id = ? AND project_id = ? AND is_current = 1 AND ${column}`, [String(userId), projectId, value]);
  for (const r of hit) await recount(db, Number(r.page_id));
}

export async function removeFromDictionary(db, userId, projectId, id) {
  await ensureTables(db);
  const result = await db.update('UPDATE seo_grammar_dictionary SET active = 0 WHERE id = ? AND user_id = ? AND project_id = ?', [id, String(userId), projectId]);
  return Boolean(result?.affectedRows);
}
