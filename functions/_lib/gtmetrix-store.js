// Persistence for the GTmetrix integration. Additive and isolated: its own tables, created lazily with
// CREATE TABLE IF NOT EXISTS (same convention as the Studio: no foreign keys, rows are linked by indexed ids, explicit
// utf8mb4_general_ci so joins against user_projects never hit a collation mismatch). Nothing existing is altered.
//
// The raw GTmetrix responses (report, Lighthouse, HAR, resource summary) are kept gzip-compressed in gtmetrix_report_raw,
// separate from the normalised columns, so future improvements never need an old test to be re-run.

import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { defaultDb, toSqlUtc, isoFromSql } from './studio-store.js';

const gz = promisify(gzip);
const gunz = promisify(gunzip);

const TAIL = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci';
const table = (name, body) => `CREATE TABLE IF NOT EXISTS ${name} (\n${body}\n) ${TAIL}`;

export const GTMETRIX_TABLES = Object.freeze([
  'gtmetrix_settings', 'gtmetrix_tests', 'gtmetrix_reports', 'gtmetrix_report_raw', 'gtmetrix_recommendations', 'gtmetrix_waterfall',
]);

export const GTMETRIX_STATEMENTS = Object.freeze([
  table('gtmetrix_settings', `
      user_id BIGINT UNSIGNED NOT NULL,
      api_key_enc TEXT COLLATE utf8mb4_general_ci NOT NULL,
      status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
      account JSON NULL,
      last_error VARCHAR(400) COLLATE utf8mb4_general_ci NULL,
      last_verified_at DATETIME NULL,
      last_success_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (user_id)`),
  table('gtmetrix_tests', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      url VARCHAR(2000) COLLATE utf8mb4_general_ci NOT NULL,
      url_hash CHAR(64) COLLATE utf8mb4_general_ci NOT NULL,
      gt_test_id VARCHAR(64) COLLATE utf8mb4_general_ci NULL,
      state VARCHAR(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
      report_id VARCHAR(64) COLLATE utf8mb4_general_ci NULL,
      location VARCHAR(32) COLLATE utf8mb4_general_ci NULL,
      browser VARCHAR(32) COLLATE utf8mb4_general_ci NULL,
      error VARCHAR(1000) COLLATE utf8mb4_general_ci NULL,
      credits_used DECIMAL(8,2) NULL,
      attempts INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL,
      started_at DATETIME NULL,
      finished_at DATETIME NULL,
      last_polled_at DATETIME NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_gtmetrix_tests_gt (user_id, gt_test_id),
      KEY idx_gtmetrix_tests_project (user_id, project_id, state, created_at)`),
  table('gtmetrix_reports', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      test_row_id BIGINT NULL,
      gt_report_id VARCHAR(64) COLLATE utf8mb4_general_ci NOT NULL,
      url VARCHAR(2000) COLLATE utf8mb4_general_ci NOT NULL,
      grade VARCHAR(4) COLLATE utf8mb4_general_ci NULL,
      gtmetrix_score DOUBLE NULL,
      performance_score DOUBLE NULL,
      structure_score DOUBLE NULL,
      lcp DOUBLE NULL,
      fcp DOUBLE NULL,
      tbt DOUBLE NULL,
      cls DOUBLE NULL,
      speed_index DOUBLE NULL,
      tti DOUBLE NULL,
      ttfb DOUBLE NULL,
      onload DOUBLE NULL,
      fully_loaded DOUBLE NULL,
      page_bytes BIGINT NULL,
      page_requests INT NULL,
      html_bytes BIGINT NULL,
      summary JSON NULL,
      config JSON NULL,
      resources JSON NULL,
      notes JSON NULL,
      ingest_status VARCHAR(12) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'partial',
      report_created DATETIME NULL,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_gtmetrix_reports_gt (user_id, gt_report_id),
      KEY idx_gtmetrix_reports_project (user_id, project_id, created_at)`),
  table('gtmetrix_report_raw', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      report_row_id BIGINT NOT NULL,
      kind VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL,
      encoding VARCHAR(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'gzip',
      bytes INT NOT NULL DEFAULT 0,
      body LONGBLOB NOT NULL,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_gtmetrix_raw (report_row_id, kind)`),
  table('gtmetrix_recommendations', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      report_row_id BIGINT NOT NULL,
      audit_id VARCHAR(120) COLLATE utf8mb4_general_ci NOT NULL,
      title VARCHAR(500) COLLATE utf8mb4_general_ci NOT NULL,
      description TEXT COLLATE utf8mb4_general_ci NULL,
      category VARCHAR(80) COLLATE utf8mb4_general_ci NULL,
      severity VARCHAR(12) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'info',
      score DOUBLE NULL,
      display_value VARCHAR(300) COLLATE utf8mb4_general_ci NULL,
      resource_url VARCHAR(2000) COLLATE utf8mb4_general_ci NULL,
      savings_ms DOUBLE NULL,
      savings_bytes DOUBLE NULL,
      evidence JSON NULL,
      status VARCHAR(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_gtmetrix_reco (report_row_id, audit_id)`),
  table('gtmetrix_waterfall', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      report_row_id BIGINT NOT NULL,
      seq INT NOT NULL,
      url VARCHAR(2000) COLLATE utf8mb4_general_ci NOT NULL,
      resource_type VARCHAR(32) COLLATE utf8mb4_general_ci NULL,
      method VARCHAR(10) COLLATE utf8mb4_general_ci NULL,
      status INT NULL,
      start_ms DOUBLE NULL,
      duration_ms DOUBLE NULL,
      size_bytes BIGINT NULL,
      transfer_bytes BIGINT NULL,
      timings JSON NULL,
      initiator VARCHAR(2000) COLLATE utf8mb4_general_ci NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_gtmetrix_waterfall (report_row_id, seq)`),
]);

let schemaPromise = null;
export function __resetGtmetrixSchemaForTests() { schemaPromise = null; }

/** Creates the tables once per process for the real DB; a no-op for injected fakes. */
export async function ensureGtmetrixTables(db = defaultDb) {
  if (db !== defaultDb) return;
  if (!schemaPromise) {
    schemaPromise = (async () => { for (const sql of GTMETRIX_STATEMENTS) await db.query(sql); })();
    schemaPromise.catch(() => { schemaPromise = null; });
  }
  await schemaPromise;
}

export const urlHash = (url) => createHash('sha256').update(String(url || '').trim().toLowerCase()).digest('hex');
const nowSql = () => toSqlUtc(new Date());

/**
 * Production's MySQL has a small sort buffer (256K) and rows here carry wide VARCHAR/JSON columns, so a sort over full
 * rows can fail there. Sort only the ids, then fetch the rows by primary key and restore the order in JS.
 */
async function rowsInOrder(db, table, columns, idSql, idParams) {
  const ids = ((await db.query(idSql, idParams)) || []).map((r) => Number(r.id));
  if (!ids.length) return [];
  const rows = (await db.query(`SELECT ${columns} FROM ${table} WHERE id IN (${ids.map(() => '?').join(', ')})`, ids)) || [];
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}
const parse = (v, fallback = null) => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
};
// GTmetrix does not document the `created` format: accept an ISO string, epoch seconds or epoch milliseconds.
export function toSqlDate(value) {
  if (value === null || value === undefined || value === '') return null;
  let ms = Number(value);
  if (Number.isFinite(ms)) ms = ms < 1e12 ? ms * 1000 : ms;
  else ms = Date.parse(String(value));
  return Number.isFinite(ms) && ms > 0 ? toSqlUtc(new Date(ms)) : null;
}
const json = (v) => (v === null || v === undefined ? null : JSON.stringify(v));

// ------------------------------------------------------------------ settings

export async function getSettingsRow(db, userId) {
  await ensureGtmetrixTables(db);
  return (await db.queryOne('SELECT * FROM gtmetrix_settings WHERE user_id = ? LIMIT 1', [userId])) || null;
}

export async function upsertSettings(db, userId, { apiKeyEnc, status, account, lastError = null, verified = true }) {
  await ensureGtmetrixTables(db);
  const now = nowSql();
  await db.update(
    `INSERT INTO gtmetrix_settings (user_id, api_key_enc, status, account, last_error, last_verified_at, last_success_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE api_key_enc = VALUES(api_key_enc), status = VALUES(status), account = VALUES(account),
       last_error = VALUES(last_error), last_verified_at = VALUES(last_verified_at),
       last_success_at = COALESCE(VALUES(last_success_at), last_success_at), updated_at = VALUES(updated_at)`,
    [userId, apiKeyEnc, status, json(account), lastError, verified ? now : null, verified && status === 'connected' ? now : null, now, now]
  );
}

export async function markSettings(db, userId, { status, lastError = null, account, success = false }) {
  await ensureGtmetrixTables(db);
  const now = nowSql();
  await db.update(
    `UPDATE gtmetrix_settings SET status = ?, last_error = ?, account = COALESCE(?, account), last_verified_at = ?,
       last_success_at = IF(?, ?, last_success_at), updated_at = ? WHERE user_id = ?`,
    [status, lastError, json(account), now, success ? 1 : 0, now, now, userId]
  );
}

export async function deleteSettings(db, userId) {
  await ensureGtmetrixTables(db);
  await db.update('DELETE FROM gtmetrix_settings WHERE user_id = ?', [userId]);
}

export function presentSettings(row) {
  if (!row) return { connected: false };
  return {
    connected: row.status === 'connected',
    status: row.status,
    account: parse(row.account, null),
    lastError: row.last_error || null,
    lastVerifiedAt: isoFromSql(row.last_verified_at),
    lastSuccessAt: isoFromSql(row.last_success_at),
  };
}

// ------------------------------------------------------------------ tests

const IN_FLIGHT = ['pending', 'queued', 'started'];
const IN_FLIGHT_WINDOW_MS = 30 * 60 * 1000;
// A test row is written BEFORE GTmetrix is called. If the server stops in between (a restart, a crash) the row has no
// GTmetrix test id and never will. Submitting takes seconds (30 s request timeout), so past this grace period such a row
// is an orphan: it must neither be reused as "already running" nor polled forever.
export const SUBMIT_GRACE_MS = 60 * 1000;

export async function findInflightTest(db, { userId, projectId, url }) {
  await ensureGtmetrixTables(db);
  const since = toSqlUtc(new Date(Date.now() - IN_FLIGHT_WINDOW_MS));
  const submitSince = toSqlUtc(new Date(Date.now() - SUBMIT_GRACE_MS));
  return (await db.queryOne(
    `SELECT * FROM gtmetrix_tests WHERE user_id = ? AND project_id = ? AND url_hash = ? AND state IN (${IN_FLIGHT.map(() => '?').join(',')}) AND created_at >= ?
       AND (gt_test_id IS NOT NULL OR created_at >= ?) LIMIT 1`,
    [userId, projectId, urlHash(url), ...IN_FLIGHT, since, submitSince]
  )) || null;
}

export async function insertTest(db, { userId, projectId, url, location, browser }) {
  await ensureGtmetrixTables(db);
  const result = await db.insert(
    `INSERT INTO gtmetrix_tests (user_id, project_id, url, url_hash, state, location, browser, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [userId, projectId, url, urlHash(url), location || null, browser || null, nowSql()]
  );
  return Number(result.insertId);
}

export async function updateTest(db, id, patch) {
  const map = {
    gtTestId: 'gt_test_id', state: 'state', reportId: 'report_id', error: 'error', creditsUsed: 'credits_used',
    startedAt: 'started_at', finishedAt: 'finished_at', lastPolledAt: 'last_polled_at',
  };
  const sets = []; const values = [];
  for (const [k, col] of Object.entries(map)) {
    if (patch[k] !== undefined) { sets.push(`${col} = ?`); values.push(patch[k] instanceof Date ? toSqlUtc(patch[k]) : patch[k]); }
  }
  if (patch.bumpAttempts) sets.push('attempts = attempts + 1');
  if (!sets.length) return;
  await db.update(`UPDATE gtmetrix_tests SET ${sets.join(', ')} WHERE id = ?`, [...values, id]);
}

export async function getTestRow(db, userId, id) {
  await ensureGtmetrixTables(db);
  return (await db.queryOne('SELECT * FROM gtmetrix_tests WHERE id = ? AND user_id = ? LIMIT 1', [id, userId])) || null;
}

export async function listTests(db, userId, projectId, limit = 20) {
  await ensureGtmetrixTables(db);
  const n = Math.min(100, Math.max(1, Number(limit) || 20));
  return rowsInOrder(db, 'gtmetrix_tests', '*', `SELECT id FROM gtmetrix_tests WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT ${n}`, [userId, projectId]);
}

export function presentTest(row) {
  if (!row) return null;
  return {
    id: Number(row.id), projectId: row.project_id, url: row.url, gtTestId: row.gt_test_id || null, state: row.state,
    reportId: row.report_id || null, error: row.error || null, location: row.location || null, browser: row.browser || null,
    creditsUsed: row.credits_used === null || row.credits_used === undefined ? null : Number(row.credits_used),
    createdAt: isoFromSql(row.created_at), startedAt: isoFromSql(row.started_at), finishedAt: isoFromSql(row.finished_at),
  };
}

// ------------------------------------------------------------------ reports

async function multiInsert(db, head, columns, rows, tail = '', size = 100) {
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const placeholders = chunk.map(() => `(${columns.map(() => '?').join(', ')})`).join(', ');
    await db.update(`${head} (${columns.join(', ')}) VALUES ${placeholders} ${tail}`, chunk.flat());
  }
}

export async function findReportByGtId(db, userId, gtReportId) {
  await ensureGtmetrixTables(db);
  return (await db.queryOne('SELECT * FROM gtmetrix_reports WHERE user_id = ? AND gt_report_id = ? LIMIT 1', [userId, gtReportId])) || null;
}

const metricVal = (summary, key) => summary?.metrics?.[key]?.value ?? null;

/** Inserts (or finds) the report row, then upserts every child. Idempotent: safe to run again for a partial ingest. */
export async function saveReport(db, { userId, projectId, testRowId, gtReportId, url, normalized, raw }) {
  await ensureGtmetrixTables(db);
  const s = normalized.summary;
  const now = nowSql();
  let row = await findReportByGtId(db, userId, gtReportId);
  if (!row) {
    await db.update(
      `INSERT INTO gtmetrix_reports (user_id, project_id, test_row_id, gt_report_id, url, grade, gtmetrix_score, performance_score, structure_score,
         lcp, fcp, tbt, cls, speed_index, tti, ttfb, onload, fully_loaded, page_bytes, page_requests, html_bytes,
         summary, config, resources, notes, ingest_status, report_created, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'partial', ?, ?)
       ON DUPLICATE KEY UPDATE id = id`,
      [userId, projectId, testRowId || null, gtReportId, url, s.grade, s.gtmetrixScore, s.performanceScore, s.structureScore,
        metricVal(s, 'lcp'), metricVal(s, 'fcp'), metricVal(s, 'tbt'), metricVal(s, 'cls'), metricVal(s, 'speedIndex'), metricVal(s, 'tti'),
        metricVal(s, 'ttfb'), metricVal(s, 'onload'), metricVal(s, 'fullyLoaded'), metricVal(s, 'pageBytes'), metricVal(s, 'pageRequests'), metricVal(s, 'htmlBytes'),
        json(s), json(normalized.config), json({ source: normalized.resourcesSource, rows: normalized.resources }), json(normalized.notes),
        toSqlDate(s.reportCreated), now]
    );
    row = await findReportByGtId(db, userId, gtReportId);
  }
  const reportRowId = Number(row.id);

  for (const [kind, value] of Object.entries(raw || {})) {
    if (value === null || value === undefined) continue;
    const body = await gz(Buffer.from(JSON.stringify(value)));
    await db.update(
      `INSERT INTO gtmetrix_report_raw (report_row_id, kind, encoding, bytes, body, created_at) VALUES (?, ?, 'gzip', ?, ?, ?)
       ON DUPLICATE KEY UPDATE body = VALUES(body), bytes = VALUES(bytes), encoding = 'gzip'`,
      [reportRowId, kind, body.length, body, now]
    );
  }

  await upsertRecommendations(db, reportRowId, normalized.recommendations);

  await multiInsert(db, 'INSERT INTO gtmetrix_waterfall', ['report_row_id', 'seq', 'url', 'resource_type', 'method', 'status', 'start_ms', 'duration_ms', 'size_bytes', 'transfer_bytes', 'timings', 'initiator'],
    normalized.waterfall.map((w) => [reportRowId, w.seq, w.url, w.resourceType, w.method, w.status, w.startMs, w.durationMs, w.sizeBytes, w.transferBytes, json(w.timings), w.initiator]),
    'ON DUPLICATE KEY UPDATE url = VALUES(url), resource_type = VALUES(resource_type), status = VALUES(status), start_ms = VALUES(start_ms), duration_ms = VALUES(duration_ms), size_bytes = VALUES(size_bytes), transfer_bytes = VALUES(transfer_bytes), timings = VALUES(timings)');

  await db.update("UPDATE gtmetrix_reports SET ingest_status = 'complete' WHERE id = ?", [reportRowId]);
  return reportRowId;
}

export async function upsertRecommendations(db, reportRowId, recommendations) {
  const now = nowSql();
  await multiInsert(db, 'INSERT INTO gtmetrix_recommendations', ['report_row_id', 'audit_id', 'title', 'description', 'category', 'severity', 'score', 'display_value', 'resource_url', 'savings_ms', 'savings_bytes', 'evidence', 'created_at'],
    recommendations.map((r) => [reportRowId, r.auditId, r.title, r.description || null, r.category, r.severity, r.score, r.displayValue, r.resourceUrl, r.savingsMs, r.savingsBytes, json(r.evidence), now]),
    'ON DUPLICATE KEY UPDATE title = VALUES(title), description = VALUES(description), category = VALUES(category), severity = VALUES(severity), score = VALUES(score), display_value = VALUES(display_value), resource_url = VALUES(resource_url), savings_ms = VALUES(savings_ms), savings_bytes = VALUES(savings_bytes), evidence = VALUES(evidence)');
}

export async function updateReportSummary(db, reportRowId, summary) {
  await db.update('UPDATE gtmetrix_reports SET summary = ? WHERE id = ?', [json(summary), reportRowId]);
}

export async function listReports(db, userId, projectId, limit = 50) {
  await ensureGtmetrixTables(db);
  const n = Math.min(200, Math.max(1, Number(limit) || 50));
  return rowsInOrder(db, 'gtmetrix_reports', '*', `SELECT id FROM gtmetrix_reports WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT ${n}`, [userId, projectId]);
}

export async function getReportRow(db, userId, id) {
  await ensureGtmetrixTables(db);
  return (await db.queryOne('SELECT * FROM gtmetrix_reports WHERE id = ? AND user_id = ? LIMIT 1', [id, userId])) || null;
}

export function presentReport(row) {
  if (!row) return null;
  const n = (v) => (v === null || v === undefined ? null : Number(v));
  return {
    id: Number(row.id), projectId: row.project_id, gtReportId: row.gt_report_id, url: row.url, grade: row.grade || null,
    gtmetrixScore: n(row.gtmetrix_score), performanceScore: n(row.performance_score), structureScore: n(row.structure_score),
    metrics: { lcp: n(row.lcp), fcp: n(row.fcp), tbt: n(row.tbt), cls: n(row.cls), speedIndex: n(row.speed_index), tti: n(row.tti), ttfb: n(row.ttfb), onload: n(row.onload), fullyLoaded: n(row.fully_loaded), pageBytes: n(row.page_bytes), pageRequests: n(row.page_requests), htmlBytes: n(row.html_bytes) },
    summary: parse(row.summary), config: parse(row.config), resources: parse(row.resources), notes: parse(row.notes),
    ingestStatus: row.ingest_status, reportCreated: isoFromSql(row.report_created), createdAt: isoFromSql(row.created_at),
  };
}

export async function listRecommendations(db, reportRowId, { severity, category, q } = {}) {
  const where = ['report_row_id = ?']; const params = [reportRowId];
  if (severity) { where.push('severity = ?'); params.push(severity); }
  if (category) { where.push('category = ?'); params.push(category); }
  if (q) { where.push('(title LIKE ? OR resource_url LIKE ?)'); const like = `%${String(q).replace(/[\\%_]/g, '\\$&')}%`; params.push(like, like); }
  const rows = await rowsInOrder(db, 'gtmetrix_recommendations', 'id, audit_id, title, description, category, severity, score, display_value, resource_url, savings_ms, savings_bytes, evidence, status',
    `SELECT id FROM gtmetrix_recommendations WHERE ${where.join(' AND ')} ORDER BY FIELD(severity,'high','medium','low','info'), savings_ms DESC, id ASC LIMIT 300`, params);
  return rows.map((r) => ({
    id: Number(r.id), auditId: r.audit_id, title: r.title, description: r.description || '', category: r.category || 'Other', severity: r.severity,
    score: r.score === null ? null : Number(r.score), displayValue: r.display_value || null, resourceUrl: r.resource_url || null,
    savingsMs: r.savings_ms === null ? null : Number(r.savings_ms), savingsBytes: r.savings_bytes === null ? null : Number(r.savings_bytes),
    evidence: parse(r.evidence, {}), status: r.status,
  }));
}

export async function listWaterfall(db, reportRowId, { type, sort = 'seq', page = 1, pageSize = 100 } = {}) {
  const where = ['report_row_id = ?']; const params = [reportRowId];
  if (type) { where.push('resource_type = ?'); params.push(type); }
  const order = { duration: 'duration_ms DESC, seq ASC', size: 'transfer_bytes DESC, seq ASC' }[sort] || 'seq ASC';
  const size = Math.min(200, Math.max(10, Number(pageSize) || 100));
  const offset = (Math.max(1, Number(page) || 1) - 1) * size;
  const total = Number((await db.queryOne(`SELECT COUNT(*) AS n FROM gtmetrix_waterfall WHERE ${where.join(' AND ')}`, params))?.n || 0);
  const rows = await rowsInOrder(db, 'gtmetrix_waterfall', 'id, seq, url, resource_type, method, status, start_ms, duration_ms, size_bytes, transfer_bytes, timings, initiator',
    `SELECT id FROM gtmetrix_waterfall WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${size} OFFSET ${offset}`, params);
  const n = (v) => (v === null || v === undefined ? null : Number(v));
  return {
    total, page: Math.floor(offset / size) + 1, pageSize: size,
    rows: rows.map((r) => ({ seq: Number(r.seq), url: r.url, resourceType: r.resource_type, method: r.method, status: n(r.status), startMs: n(r.start_ms), durationMs: n(r.duration_ms), sizeBytes: n(r.size_bytes), transferBytes: n(r.transfer_bytes), timings: parse(r.timings, {}), initiator: r.initiator || null })),
  };
}

export async function getRaw(db, reportRowId, kind) {
  const row = await db.queryOne('SELECT body, encoding FROM gtmetrix_report_raw WHERE report_row_id = ? AND kind = ? LIMIT 1', [reportRowId, kind]);
  if (!row?.body) return null;
  const buf = Buffer.isBuffer(row.body) ? row.body : Buffer.from(row.body);
  return JSON.parse((row.encoding === 'gzip' ? await gunz(buf) : buf).toString('utf8'));
}

export async function hasRawKinds(db, reportRowId) {
  const rows = (await db.query('SELECT kind, bytes FROM gtmetrix_report_raw WHERE report_row_id = ?', [reportRowId])) || [];
  return Object.fromEntries(rows.map((r) => [r.kind, Number(r.bytes)]));
}
