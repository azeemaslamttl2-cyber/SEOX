// Storage for the Moz integration. Only new moz_* tables, created on first use; no existing table is altered.
// Token columns hold ciphertext only. No token is ever written to the usage, cache or history tables.
import * as mysql from './mysql.js';
import { toSqlUtc, isoFromSql } from './studio-store.js';

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params),
};

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS moz_credentials (
    owner_type VARCHAR(10) NOT NULL, owner_id VARCHAR(255) NOT NULL DEFAULT '',
    token_cipher TEXT NULL, token_hint VARCHAR(8) NULL, enabled TINYINT NOT NULL DEFAULT 1,
    status VARCHAR(30) NOT NULL DEFAULT 'saved', auth_status VARCHAR(20) NULL, quota_status VARCHAR(20) NULL,
    message VARCHAR(500) NULL, quota_json TEXT NULL, monthly_limit INT NULL,
    last_attempt_at DATETIME NULL, last_success_at DATETIME NULL, quota_checked_at DATETIME NULL, updated_at DATETIME NOT NULL,
    PRIMARY KEY (owner_type, owner_id)
  )`,
  `CREATE TABLE IF NOT EXISTS moz_settings (
    id TINYINT NOT NULL PRIMARY KEY, config_json TEXT NOT NULL, updated_by VARCHAR(255) NULL, updated_at DATETIME NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS moz_project_settings (
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL DEFAULT '', preference VARCHAR(10) NOT NULL, updated_at DATETIME NOT NULL,
    PRIMARY KEY (user_id, project_id)
  )`,
  `CREATE TABLE IF NOT EXISTS moz_usage_logs (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, month CHAR(7) NOT NULL,
    owner_type VARCHAR(10) NOT NULL, owner_id VARCHAR(255) NOT NULL DEFAULT '',
    user_id VARCHAR(255) NOT NULL, project_id VARCHAR(255) NULL, method VARCHAR(80) NOT NULL,
    rows_estimated INT NOT NULL DEFAULT 0, rows_used INT NULL, status VARCHAR(20) NOT NULL, error_kind VARCHAR(30) NULL,
    created_at DATETIME NOT NULL,
    KEY idx_moz_usage_cred (month, owner_type, owner_id(100)), KEY idx_moz_usage_user (month, user_id(100))
  )`,
  `CREATE TABLE IF NOT EXISTS moz_cache (
    cache_key CHAR(64) NOT NULL PRIMARY KEY, method VARCHAR(80) NOT NULL, result_json MEDIUMTEXT NOT NULL,
    fetched_at DATETIME NOT NULL, expires_at DATETIME NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS moz_metric_history (
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, target VARCHAR(191) NOT NULL,
    metric VARCHAR(40) NOT NULL, snapshot_date DATE NOT NULL, value DOUBLE NOT NULL, fetched_at DATETIME NOT NULL,
    PRIMARY KEY (user_id, project_id, target, metric, snapshot_date)
  )`,
  `CREATE TABLE IF NOT EXISTS moz_quota_snapshots (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, owner_type VARCHAR(10) NOT NULL, owner_id VARCHAR(255) NOT NULL DEFAULT '',
    total_rows BIGINT NULL, used_rows BIGINT NULL, remaining_rows BIGINT NULL, created_at DATETIME NOT NULL,
    KEY idx_moz_quota_cred (owner_type, owner_id(100), created_at)
  )`,
];

const ready = new WeakMap();
export function ensureMozTables(db = defaultDb) {
  if (!ready.has(db)) {
    const run = (async () => { for (const sql of SCHEMA) await db.query(sql); })();
    ready.set(db, run);
    run.catch(() => ready.delete(db));
  }
  return ready.get(db);
}

export const monthOf = (date) => date.toISOString().slice(0, 7);

// --- credentials -----------------------------------------------------------

export async function getCredential(db, ownerType, ownerId = '') {
  await ensureMozTables(db);
  const r = await db.queryOne('SELECT * FROM moz_credentials WHERE owner_type = ? AND owner_id = ? LIMIT 1', [ownerType, ownerId]);
  if (!r) return null;
  let quota = null;
  try { quota = r.quota_json ? JSON.parse(r.quota_json) : null; } catch { /* unreadable snapshot */ }
  return {
    ownerType: r.owner_type,
    ownerId: r.owner_id,
    tokenCipher: r.token_cipher || null,
    tokenHint: r.token_hint || null,
    enabled: Boolean(Number(r.enabled)),
    status: r.status,
    authStatus: r.auth_status || null,
    quotaStatus: r.quota_status || null,
    message: r.message || null,
    quota,
    monthlyLimit: r.monthly_limit === null || r.monthly_limit === undefined ? null : Number(r.monthly_limit),
    lastAttemptAt: isoFromSql(r.last_attempt_at),
    lastSuccessAt: isoFromSql(r.last_success_at),
    quotaCheckedAt: isoFromSql(r.quota_checked_at),
  };
}

const CRED_COLUMNS = {
  tokenCipher: 'token_cipher', tokenHint: 'token_hint', enabled: 'enabled', status: 'status', authStatus: 'auth_status',
  quotaStatus: 'quota_status', message: 'message', quota: 'quota_json', monthlyLimit: 'monthly_limit',
  lastAttemptAt: 'last_attempt_at', lastSuccessAt: 'last_success_at', quotaCheckedAt: 'quota_checked_at',
};
const DATE_FIELDS = new Set(['lastAttemptAt', 'lastSuccessAt', 'quotaCheckedAt']);

/** Writes only the fields given; anything else on the row is left as it is. */
export async function saveCredential(db, ownerType, ownerId, fields, now) {
  await ensureMozTables(db);
  const names = Object.keys(fields).filter((k) => CRED_COLUMNS[k]);
  const values = names.map((k) => {
    const v = fields[k];
    if (v === null || v === undefined) return null;
    if (k === 'quota') return JSON.stringify(v);
    if (k === 'enabled') return v ? 1 : 0;
    if (DATE_FIELDS.has(k)) return toSqlUtc(v);
    return v;
  });
  const columns = names.map((k) => CRED_COLUMNS[k]);
  await db.insert(
    `INSERT INTO moz_credentials (owner_type, owner_id, ${columns.join(', ')}${columns.length ? ', ' : ''}updated_at)
     VALUES (?, ?, ${columns.map(() => '?').join(', ')}${columns.length ? ', ' : ''}?)
     ON DUPLICATE KEY UPDATE ${columns.concat('updated_at').map((c) => `${c} = VALUES(${c})`).join(', ')}`,
    [ownerType, ownerId, ...values, toSqlUtc(now)]
  );
}

export async function addQuotaSnapshot(db, ownerType, ownerId, quota, now) {
  await db.insert(
    'INSERT INTO moz_quota_snapshots (owner_type, owner_id, total_rows, used_rows, remaining_rows, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [ownerType, ownerId, quota.total, quota.used, quota.remaining, toSqlUtc(now)]
  );
}

// --- configuration and preferences ------------------------------------------

export const DEFAULT_CONFIG = {
  sharedAccessEnabled: false,
  commercialApprovalConfirmed: false,
  warnThresholds: [50, 75, 90, 100],
  lowQuotaPercentUsed: 90,
  sharedMonthlyLimit: null,
  perUserMonthlyLimit: 500,
  minIntervalMs: 1000,
  ttlHours: { domain: 24, backlinks: 24, anchorText: 48, keyword: 168, competitor: 168 },
};

const clampInt = (v, min, max, fallback) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && v !== '' && v !== null ? Math.min(max, Math.max(min, n)) : fallback;
};

export function cleanConfig(input = {}) {
  const base = DEFAULT_CONFIG;
  const thresholds = (Array.isArray(input.warnThresholds) ? input.warnThresholds : base.warnThresholds)
    .map((v) => clampInt(v, 1, 100, null)).filter((v) => v !== null);
  const ttlHours = {};
  for (const [k, v] of Object.entries(base.ttlHours)) ttlHours[k] = clampInt(input.ttlHours?.[k], 1, 24 * 90, v);
  return {
    sharedAccessEnabled: input.sharedAccessEnabled === true,
    commercialApprovalConfirmed: input.commercialApprovalConfirmed === true,
    warnThresholds: [...new Set(thresholds.length ? thresholds : base.warnThresholds)].sort((a, b) => a - b),
    lowQuotaPercentUsed: clampInt(input.lowQuotaPercentUsed, 1, 100, base.lowQuotaPercentUsed),
    sharedMonthlyLimit: clampInt(input.sharedMonthlyLimit, 0, 100_000_000, null),
    perUserMonthlyLimit: input.perUserMonthlyLimit === null || input.perUserMonthlyLimit === ''
      ? null : clampInt(input.perUserMonthlyLimit, 0, 100_000_000, base.perUserMonthlyLimit),
    minIntervalMs: clampInt(input.minIntervalMs, 0, 15_000, base.minIntervalMs),
    ttlHours,
  };
}

export async function getConfig(db) {
  await ensureMozTables(db);
  const row = await db.queryOne('SELECT config_json FROM moz_settings WHERE id = 1');
  if (!row) return cleanConfig(DEFAULT_CONFIG);
  try { return cleanConfig(JSON.parse(row.config_json)); } catch { return cleanConfig(DEFAULT_CONFIG); }
}

export async function saveConfig(db, config, userId, now) {
  await ensureMozTables(db);
  const clean = cleanConfig(config);
  await db.insert(
    `INSERT INTO moz_settings (id, config_json, updated_by, updated_at) VALUES (1, ?, ?, ?)
     ON DUPLICATE KEY UPDATE config_json = VALUES(config_json), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [JSON.stringify(clean), userId, toSqlUtc(now)]
  );
  return clean;
}

export async function getPreference(db, userId, projectId = '') {
  await ensureMozTables(db);
  const row = await db.queryOne('SELECT preference FROM moz_project_settings WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);
  return row?.preference || 'inherit';
}

export async function savePreference(db, userId, projectId, preference, now) {
  await ensureMozTables(db);
  await db.insert(
    `INSERT INTO moz_project_settings (user_id, project_id, preference, updated_at) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE preference = VALUES(preference), updated_at = VALUES(updated_at)`,
    [userId, projectId, preference, toSqlUtc(now)]
  );
}

// --- usage -------------------------------------------------------------------

// A request still in flight counts at its estimate; a finished one at what it really cost.
const SPENT = 'COALESCE(SUM(COALESCE(rows_used, rows_estimated)), 0) AS total';

export async function reserveUsage(db, { ownerType, ownerId, userId, projectId, method, estimate, now }) {
  const result = await db.insert(
    `INSERT INTO moz_usage_logs (month, owner_type, owner_id, user_id, project_id, method, rows_estimated, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [monthOf(now), ownerType, ownerId, userId, projectId || null, method, estimate, toSqlUtc(now)]
  );
  return result?.insertId ?? null;
}

export async function settleUsage(db, id, { rows, status, errorKind = null }) {
  if (id === null) return;
  await db.update('UPDATE moz_usage_logs SET rows_used = ?, status = ?, error_kind = ? WHERE id = ?', [rows, status, errorKind, id]);
}

export async function usedThisMonth(db, { ownerType, ownerId, userId = null, now }) {
  const params = [monthOf(now), ownerType, ownerId];
  if (userId !== null) params.push(userId);
  const row = await db.queryOne(
    `SELECT ${SPENT} FROM moz_usage_logs WHERE month = ? AND owner_type = ? AND owner_id = ?${userId !== null ? ' AND user_id = ?' : ''}`,
    params
  );
  return Number(row?.total || 0);
}

export async function usageReport(db, { ownerType, ownerId, userId = null }) {
  await ensureMozTables(db);
  const params = [ownerType, ownerId];
  if (userId !== null) params.push(userId);
  const where = `owner_type = ? AND owner_id = ?${userId !== null ? ' AND user_id = ?' : ''}`;
  const months = await db.query(
    `SELECT month, ${SPENT}, COUNT(*) AS requests, SUM(status = 'error') AS failed
       FROM moz_usage_logs WHERE ${where} GROUP BY month ORDER BY month DESC LIMIT 12`, params);
  const recent = await db.query(
    `SELECT user_id, project_id, method, rows_estimated, rows_used, status, error_kind, created_at
       FROM moz_usage_logs WHERE ${where} ORDER BY id DESC LIMIT 100`, params);
  return {
    months: months.map((m) => ({ month: m.month, rows: Number(m.total), requests: Number(m.requests), failed: Number(m.failed || 0) })),
    recent: recent.map((r) => ({
      userId: r.user_id, projectId: r.project_id, method: r.method, estimated: Number(r.rows_estimated),
      rows: r.rows_used === null ? null : Number(r.rows_used), status: r.status, error: r.error_kind, at: isoFromSql(r.created_at),
    })),
  };
}

// --- cache and history -------------------------------------------------------

export async function readCache(db, key) {
  const row = await db.queryOne('SELECT result_json, fetched_at, expires_at FROM moz_cache WHERE cache_key = ? LIMIT 1', [key]);
  if (!row) return null;
  try {
    return { data: JSON.parse(row.result_json), fetchedAt: isoFromSql(row.fetched_at), expiresAt: isoFromSql(row.expires_at) };
  } catch {
    return null;
  }
}

export async function writeCache(db, key, method, data, fetchedAt, expiresAt) {
  await db.insert(
    `INSERT INTO moz_cache (cache_key, method, result_json, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE result_json = VALUES(result_json), fetched_at = VALUES(fetched_at), expires_at = VALUES(expires_at)`,
    [key, method, JSON.stringify(data), toSqlUtc(fetchedAt), toSqlUtc(expiresAt)]
  );
}

export async function saveSnapshots(db, userId, projectId, target, values, now) {
  for (const [metric, value] of Object.entries(values)) {
    if (typeof value !== 'number') continue;
    await db.insert(
      `INSERT INTO moz_metric_history (user_id, project_id, target, metric, snapshot_date, value, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE value = VALUES(value), fetched_at = VALUES(fetched_at)`,
      [userId, projectId, String(target).slice(0, 191), metric, now.toISOString().slice(0, 10), value, toSqlUtc(now)]
    );
  }
}

export async function readSnapshots(db, userId, projectId) {
  await ensureMozTables(db);
  const rows = await db.query(
    `SELECT target, metric, DATE_FORMAT(snapshot_date, '%Y-%m-%d') AS day, value, fetched_at
       FROM moz_metric_history WHERE user_id = ? AND project_id = ? ORDER BY snapshot_date DESC LIMIT 1000`,
    [userId, projectId]
  );
  return rows.map((r) => ({ target: r.target, metric: r.metric, date: r.day, value: Number(r.value), fetchedAt: isoFromSql(r.fetched_at) })).reverse();
}
