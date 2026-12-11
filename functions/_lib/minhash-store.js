// Four new tables for page similarity. Nothing here deletes rows: pages are excluded (reversible) and every scan keeps
// its own matches and clusters. Large text columns are never selected together with ORDER BY (small production sort buffer).
import * as mysql from './mysql.js';
import { toSqlUtc, isoFromSql } from './studio-store.js';
import { sha } from './minhash-text.js';

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params),
};

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS seo_minhash_documents (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, url_hash CHAR(64) NOT NULL, url VARCHAR(2048) NOT NULL,
    title VARCHAR(500) NULL, canonical VARCHAR(2048) NULL, noindex TINYINT NOT NULL DEFAULT 0,
    content_hash CHAR(64) NULL, content_blocks MEDIUMTEXT NULL, signature_key CHAR(64) NULL, minhash_signature TEXT NULL,
    word_count INT NOT NULL DEFAULT 0, boilerplate_percent INT NOT NULL DEFAULT 0, shingle_size INT NULL, num_perm INT NULL,
    crawl_status VARCHAR(12) NOT NULL, reason VARCHAR(255) NULL, excluded TINYINT NOT NULL DEFAULT 0,
    last_scanned_at DATETIME NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL,
    UNIQUE KEY uq_minhash_doc (user_id, project_id, url_hash)
  )`,
  `CREATE TABLE IF NOT EXISTS seo_minhash_matches (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, job_id BIGINT UNSIGNED NOT NULL,
    source_document_id BIGINT UNSIGNED NOT NULL, matched_document_id BIGINT UNSIGNED NOT NULL,
    similarity_score DECIMAL(5,4) NOT NULL, estimated_score DECIMAL(5,4) NOT NULL, similarity_type VARCHAR(10) NOT NULL,
    first_detected_at DATETIME NOT NULL, created_at DATETIME NOT NULL,
    UNIQUE KEY uq_minhash_match (job_id, source_document_id, matched_document_id),
    KEY idx_minhash_match_list (user_id, project_id, job_id, similarity_score)
  )`,
  `CREATE TABLE IF NOT EXISTS seo_minhash_clusters (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, job_id BIGINT UNSIGNED NOT NULL,
    primary_document_id BIGINT UNSIGNED NOT NULL, total_documents INT NOT NULL,
    average_similarity DECIMAL(5,4) NOT NULL, highest_similarity DECIMAL(5,4) NOT NULL, lowest_similarity DECIMAL(5,4) NOT NULL,
    member_ids MEDIUMTEXT NOT NULL, created_at DATETIME NOT NULL,
    KEY idx_minhash_cluster (user_id, project_id, job_id, total_documents)
  )`,
  // active_key is set while a scan is waiting or running; its unique index allows one such scan per project.
  `CREATE TABLE IF NOT EXISTS seo_minhash_scan_jobs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, scan_type VARCHAR(10) NOT NULL,
    options_json TEXT NOT NULL, urls_json MEDIUMTEXT NULL, summary_json MEDIUMTEXT NULL,
    total_urls INT NOT NULL DEFAULT 0, processed_urls INT NOT NULL DEFAULT 0, failed_urls INT NOT NULL DEFAULT 0,
    job_status VARCHAR(12) NOT NULL, error VARCHAR(255) NULL, attempts INT NOT NULL DEFAULT 0, active_key CHAR(64) NULL,
    started_at DATETIME NULL, completed_at DATETIME NULL, created_at DATETIME NOT NULL,
    UNIQUE KEY uq_minhash_active (active_key),
    KEY idx_minhash_queue (job_status, id),
    KEY idx_minhash_project (user_id, project_id, id)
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
const chunks = (list, size = 200) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const whole = (n) => Math.max(0, Math.trunc(Number(n) || 0)); // LIMIT and OFFSET cannot be bound parameters

// ---------- jobs ----------

export class ActiveScanError extends Error {
  constructor() {
    super('A similarity scan is already waiting or running for this website.');
    this.status = 409;
  }
}

export async function createJob(db, { userId, projectId, scanType, options, urls = null, now = new Date() }) {
  await ensureTables(db);
  try {
    const result = await db.insert(
      `INSERT INTO seo_minhash_scan_jobs (user_id, project_id, scan_type, options_json, urls_json, total_urls, job_status, active_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      [String(userId), projectId, scanType, JSON.stringify(options), urls ? JSON.stringify(urls) : null, urls?.length || 0, sha(`${userId}|${projectId}`), toSqlUtc(now)]
    );
    return result.insertId;
  } catch (error) {
    if (error?.code === 'ER_DUP_ENTRY') throw new ActiveScanError();
    throw error;
  }
}

const JOB_COLUMNS = 'id, user_id, project_id, scan_type, options_json, total_urls, processed_urls, failed_urls, job_status, error, started_at, completed_at, created_at';
const jobView = (r) => r && ({
  id: Number(r.id), scanType: r.scan_type, options: parse(r.options_json, {}), status: r.job_status, error: r.error,
  total: r.total_urls, processed: r.processed_urls, failed: r.failed_urls,
  createdAt: isoFromSql(r.created_at), startedAt: isoFromSql(r.started_at), completedAt: isoFromSql(r.completed_at),
});

export async function getJob(db, userId, projectId, jobId) {
  await ensureTables(db);
  return jobView(await db.queryOne(`SELECT ${JOB_COLUMNS} FROM seo_minhash_scan_jobs WHERE id = ? AND user_id = ? AND project_id = ?`, [jobId, String(userId), projectId]));
}

export async function latestJob(db, userId, projectId, status = null) {
  await ensureTables(db);
  return jobView(await db.queryOne(
    `SELECT ${JOB_COLUMNS} FROM seo_minhash_scan_jobs WHERE user_id = ? AND project_id = ?${status ? ' AND job_status = ?' : ''} ORDER BY id DESC LIMIT 1`,
    status ? [String(userId), projectId, status] : [String(userId), projectId]));
}

export async function jobSummary(db, jobId) {
  const row = await db.queryOne('SELECT summary_json FROM seo_minhash_scan_jobs WHERE id = ?', [jobId]);
  return parse(row?.summary_json, {});
}

export async function cancelJob(db, userId, projectId, jobId) {
  await ensureTables(db);
  const params = [jobId, String(userId), projectId];
  const waiting = await db.update("UPDATE seo_minhash_scan_jobs SET job_status = 'cancelled', active_key = NULL WHERE id = ? AND user_id = ? AND project_id = ? AND job_status = 'queued'", params);
  if (waiting?.affectedRows) return true;
  const running = await db.update("UPDATE seo_minhash_scan_jobs SET job_status = 'cancelling' WHERE id = ? AND user_id = ? AND project_id = ? AND job_status = 'running'", params);
  return Boolean(running?.affectedRows);
}

export async function claimJob(db, now = new Date()) {
  await ensureTables(db);
  const next = await db.queryOne("SELECT id FROM seo_minhash_scan_jobs WHERE job_status = 'queued' ORDER BY id LIMIT 1", []);
  if (!next) return null;
  const claimed = await db.update("UPDATE seo_minhash_scan_jobs SET job_status = 'running', attempts = attempts + 1, started_at = COALESCE(started_at, ?) WHERE id = ? AND job_status = 'queued'", [toSqlUtc(now), next.id]);
  if (!claimed?.affectedRows) return null;
  const r = await db.queryOne('SELECT id, user_id, project_id, scan_type, options_json, urls_json, processed_urls, failed_urls FROM seo_minhash_scan_jobs WHERE id = ?', [next.id]);
  return { id: Number(r.id), userId: r.user_id, projectId: r.project_id, scanType: r.scan_type, options: parse(r.options_json, {}), urls: parse(r.urls_json, null), processed: r.processed_urls, failed: r.failed_urls };
}

/** Saves how far a scan got (so it resumes after a restart) and returns false when the user cancelled it. */
export async function saveProgress(db, job) {
  await db.update('UPDATE seo_minhash_scan_jobs SET urls_json = ?, total_urls = ?, processed_urls = ?, failed_urls = ? WHERE id = ?',
    [JSON.stringify(job.urls), job.urls.length, job.processed, job.failed, job.id]);
  const row = await db.queryOne('SELECT job_status FROM seo_minhash_scan_jobs WHERE id = ?', [job.id]);
  return row?.job_status !== 'cancelling';
}

export async function endJob(db, jobId, status, { error = null, summary = null, now = new Date() } = {}) {
  await db.update('UPDATE seo_minhash_scan_jobs SET job_status = ?, error = ?, summary_json = ?, completed_at = ?, active_key = NULL WHERE id = ?',
    [status, error ? String(error).slice(0, 255) : null, summary ? JSON.stringify(summary) : null, toSqlUtc(now), jobId]);
}

/** Scans cut off by a restart continue from their saved position, at most three times. */
export async function recoverJobs(db) {
  await ensureTables(db);
  await db.update("UPDATE seo_minhash_scan_jobs SET job_status = 'cancelled', active_key = NULL WHERE job_status = 'cancelling'", []);
  await db.update("UPDATE seo_minhash_scan_jobs SET job_status = 'failed', error = 'The scan stopped three times', active_key = NULL WHERE job_status = 'running' AND attempts >= 3", []);
  await db.update("UPDATE seo_minhash_scan_jobs SET job_status = 'queued' WHERE job_status = 'running'", []);
}

// ---------- documents ----------

export async function savePage(db, { userId, projectId, url, status, reason = null, title = null, canonical = null, noindex = false, blocks = null, words = 0, now = new Date() }) {
  const at = toSqlUtc(now);
  const content = blocks ? JSON.stringify(blocks) : null;
  // A failed fetch keeps the text from the last good one.
  const keep = status === 'ok' ? 'VALUES' : null;
  const set = (column) => (keep ? `${column} = VALUES(${column})` : `${column} = ${column}`);
  await db.insert(
    `INSERT INTO seo_minhash_documents (user_id, project_id, url_hash, url, title, canonical, noindex, content_hash, content_blocks, word_count, crawl_status, reason, last_scanned_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE ${set('title')}, ${set('canonical')}, ${set('noindex')},
       updated_at = IF(content_hash <=> VALUES(content_hash), updated_at, VALUES(updated_at)),
       ${set('content_hash')}, ${set('content_blocks')}, ${set('word_count')},
       crawl_status = VALUES(crawl_status), reason = VALUES(reason), last_scanned_at = VALUES(last_scanned_at)`,
    [String(userId), projectId, sha(url), url, title, canonical, noindex ? 1 : 0, blocks ? sha(content) : null, content, words, status, reason ? String(reason).slice(0, 255) : null, at, at, at]
  );
}

export async function knownUrls(db, userId, projectId) {
  await ensureTables(db);
  const rows = await db.query('SELECT url FROM seo_minhash_documents WHERE user_id = ? AND project_id = ? AND excluded = 0 LIMIT 2000', [String(userId), projectId]);
  return rows.map((r) => r.url);
}

export async function loadComparable(db, userId, projectId) {
  const ids = (await db.query("SELECT id FROM seo_minhash_documents WHERE user_id = ? AND project_id = ? AND excluded = 0 AND content_blocks IS NOT NULL AND crawl_status <> 'gone' LIMIT 2000", [String(userId), projectId])).map((r) => Number(r.id));
  const out = [];
  for (const part of chunks(ids)) {
    const rows = await db.query(`SELECT id, content_blocks, signature_key, minhash_signature FROM seo_minhash_documents WHERE id IN (${marks(part)})`, part);
    for (const r of rows) out.push({ id: Number(r.id), blocks: parse(r.content_blocks, []), signatureKey: r.signature_key, signature: r.minhash_signature });
  }
  return out;
}

export async function saveSignature(db, id, { signature, signatureKey, shingleSize, numPerm, boilerplatePercent }) {
  if (signature) {
    await db.update('UPDATE seo_minhash_documents SET minhash_signature = ?, signature_key = ?, shingle_size = ?, num_perm = ?, boilerplate_percent = ? WHERE id = ?',
      [signature, signatureKey, shingleSize, numPerm, boilerplatePercent, id]);
  } else {
    await db.update('UPDATE seo_minhash_documents SET boilerplate_percent = ? WHERE id = ?', [boilerplatePercent, id]);
  }
}

export async function documentsById(db, userId, projectId, ids) {
  const out = new Map();
  for (const part of chunks([...new Set(ids)])) {
    const rows = await db.query(`SELECT id, url, title, canonical, noindex, word_count, last_scanned_at FROM seo_minhash_documents WHERE user_id = ? AND project_id = ? AND id IN (${marks(part)})`, [String(userId), projectId, ...part]);
    for (const r of rows) out.set(Number(r.id), { id: Number(r.id), url: r.url, title: r.title, canonical: r.canonical, noindex: Boolean(r.noindex), words: r.word_count, lastScannedAt: isoFromSql(r.last_scanned_at) });
  }
  return out;
}

export async function documentText(db, userId, projectId, id) {
  const r = await db.queryOne('SELECT content_blocks FROM seo_minhash_documents WHERE id = ? AND user_id = ? AND project_id = ?', [id, String(userId), projectId]);
  return parse(r?.content_blocks, []).join('\n');
}

export async function listPages(db, userId, projectId, { limit = 50, offset = 0 } = {}) {
  await ensureTables(db);
  const params = [String(userId), projectId];
  const total = Number((await db.queryOne('SELECT COUNT(*) AS n FROM seo_minhash_documents WHERE user_id = ? AND project_id = ?', params))?.n || 0);
  const rows = await db.query(
    `SELECT id, url, title, word_count, boilerplate_percent, crawl_status, reason, excluded, last_scanned_at FROM seo_minhash_documents
      WHERE user_id = ? AND project_id = ? ORDER BY word_count, id LIMIT ${whole(limit)} OFFSET ${whole(offset)}`, params);
  return {
    total,
    rows: rows.map((r) => ({ id: Number(r.id), url: r.url, title: r.title, words: r.word_count, boilerplatePercent: r.boilerplate_percent, status: r.crawl_status, reason: r.reason, excluded: Boolean(r.excluded), lastScannedAt: isoFromSql(r.last_scanned_at) })),
  };
}

export async function setExcluded(db, userId, projectId, id, excluded) {
  await ensureTables(db);
  const result = await db.update('UPDATE seo_minhash_documents SET excluded = ? WHERE id = ? AND user_id = ? AND project_id = ?', [excluded ? 1 : 0, id, String(userId), projectId]);
  return Boolean(result?.affectedRows);
}

// ---------- results ----------

export async function saveResults(db, { userId, projectId, jobId, previousJobId, pairs, clusters, now = new Date() }) {
  const at = toSqlUtc(now);
  const first = new Map();
  if (previousJobId) {
    const old = await db.query('SELECT source_document_id AS a, matched_document_id AS b, first_detected_at AS d FROM seo_minhash_matches WHERE job_id = ?', [previousJobId]);
    for (const r of old) first.set(`${r.a}|${r.b}`, r.d);
  }
  for (const part of chunks(pairs)) {
    const params = [];
    for (const p of part) {
      const [a, b] = p.a < p.b ? [p.a, p.b] : [p.b, p.a];
      params.push(String(userId), projectId, jobId, a, b, p.exact.toFixed(4), p.estimate.toFixed(4), p.identical ? 'identical' : 'near', first.get(`${a}|${b}`) || at, at);
    }
    await db.insert(
      `INSERT IGNORE INTO seo_minhash_matches (user_id, project_id, job_id, source_document_id, matched_document_id, similarity_score, estimated_score, similarity_type, first_detected_at, created_at)
       VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`, params);
  }
  for (const c of clusters) {
    await db.insert(
      `INSERT INTO seo_minhash_clusters (user_id, project_id, job_id, primary_document_id, total_documents, average_similarity, highest_similarity, lowest_similarity, member_ids, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [String(userId), projectId, jobId, c.primary, c.members.length, c.average.toFixed(4), c.highest.toFixed(4), c.lowest.toFixed(4), JSON.stringify(c.members), at]);
  }
}

// Pages excluded after a scan drop out of its results at once.
const VISIBLE = `FROM seo_minhash_matches m
  JOIN seo_minhash_documents a ON a.id = m.source_document_id AND a.excluded = 0
  JOIN seo_minhash_documents b ON b.id = m.matched_document_id AND b.excluded = 0
  WHERE m.user_id = ? AND m.project_id = ? AND m.job_id = ?`;

const matchView = (r) => ({
  id: Number(r.id), sourceId: Number(r.source_document_id), matchedId: Number(r.matched_document_id),
  score: Number(r.similarity_score), estimate: Number(r.estimated_score), identical: r.similarity_type === 'identical',
  detectedAt: isoFromSql(r.first_detected_at),
});

export async function listMatches(db, userId, projectId, jobId, { min = 0, q = '', limit = 25, offset = 0 } = {}) {
  const like = `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
  const where = ` AND m.similarity_score >= ?${q ? ' AND (a.url LIKE ? OR b.url LIKE ?)' : ''}`;
  const params = [String(userId), projectId, jobId, min, ...(q ? [like, like] : [])];
  const total = Number((await db.queryOne(`SELECT COUNT(*) AS n ${VISIBLE}${where}`, params))?.n || 0);
  const rows = await db.query(
    `SELECT m.id, m.source_document_id, m.matched_document_id, m.similarity_score, m.estimated_score, m.similarity_type, m.first_detected_at ${VISIBLE}${where}
      ORDER BY m.similarity_score DESC, m.id LIMIT ${whole(limit)} OFFSET ${whole(offset)}`, params);
  return { total, rows: rows.map(matchView) };
}

export async function getMatch(db, userId, projectId, matchId) {
  await ensureTables(db);
  const r = await db.queryOne('SELECT * FROM seo_minhash_matches WHERE id = ? AND user_id = ? AND project_id = ?', [matchId, String(userId), projectId]);
  return r ? matchView(r) : null;
}

export async function matchCounts(db, userId, projectId, jobId) {
  const r = await db.queryOne(
    `SELECT COUNT(*) AS pairs, SUM(m.similarity_type = 'identical') AS identical, SUM(m.similarity_type <> 'identical' AND m.similarity_score >= 0.75) AS near ${VISIBLE}`,
    [String(userId), projectId, jobId]);
  const involved = await db.queryOne(
    `SELECT COUNT(*) AS n FROM (SELECT m.source_document_id AS id ${VISIBLE} AND m.similarity_score >= 0.75
       UNION SELECT m.matched_document_id ${VISIBLE} AND m.similarity_score >= 0.75) x`,
    [String(userId), projectId, jobId, String(userId), projectId, jobId]);
  return { pairs: Number(r?.pairs || 0), identicalPairs: Number(r?.identical || 0), nearPairs: Number(r?.near || 0), pagesToReview: Number(involved?.n || 0) };
}

const clusterView = (r) => ({
  id: Number(r.id), primaryId: Number(r.primary_document_id), size: r.total_documents, memberIds: parse(r.member_ids, []),
  average: Number(r.average_similarity), highest: Number(r.highest_similarity), lowest: Number(r.lowest_similarity), createdAt: isoFromSql(r.created_at),
});

export async function listClusters(db, userId, projectId, jobId, { limit = 25, offset = 0 } = {}) {
  const params = [String(userId), projectId, jobId];
  const total = Number((await db.queryOne('SELECT COUNT(*) AS n FROM seo_minhash_clusters WHERE user_id = ? AND project_id = ? AND job_id = ?', params))?.n || 0);
  const ids = await db.query(`SELECT id FROM seo_minhash_clusters WHERE user_id = ? AND project_id = ? AND job_id = ? ORDER BY total_documents DESC, id LIMIT ${whole(limit)} OFFSET ${whole(offset)}`, params);
  const rows = [];
  for (const { id } of ids) rows.push(await getCluster(db, userId, projectId, id));
  return { total, rows };
}

export async function getCluster(db, userId, projectId, id) {
  const r = await db.queryOne('SELECT * FROM seo_minhash_clusters WHERE id = ? AND user_id = ? AND project_id = ?', [id, String(userId), projectId]);
  return r ? clusterView(r) : null;
}
