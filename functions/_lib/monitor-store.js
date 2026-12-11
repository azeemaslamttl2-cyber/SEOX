// Tables and queries for website monitoring. Every project-facing read and write is scoped by user and project.
// All DATETIME values are UTC.
import * as mysql from './mysql.js';
import { sealSecret, openSecret } from './ai-secrets.js';
import { toSqlUtc } from './page-urls-store.js';
import { hourTotals } from './monitor-metrics.js';

export const defaultDb = mysql;
export const CHECK_KEEP_DAYS = 35;

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS site_monitor_settings (
    id TINYINT NOT NULL PRIMARY KEY, enabled TINYINT NOT NULL DEFAULT 0, server_url VARCHAR(300) NOT NULL DEFAULT '',
    username VARCHAR(100) NOT NULL DEFAULT '', password_cipher TEXT NULL, sync_seconds INT NOT NULL DEFAULT 60,
    history_days INT NOT NULL DEFAULT 400, connection_status VARCHAR(20) NOT NULL DEFAULT 'not_configured',
    last_error VARCHAR(300) NULL, kuma_version VARCHAR(20) NULL, last_connected_at DATETIME NULL, last_sync_at DATETIME NULL,
    updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS site_monitors (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, external_id INT NULL,
    name VARCHAR(150) NOT NULL, type VARCHAR(10) NOT NULL, target VARCHAR(500) NOT NULL, port INT NULL, dns_type VARCHAR(6) NULL,
    interval_seconds INT NOT NULL DEFAULT 60, retries INT NOT NULL DEFAULT 1, response_limit_ms INT NULL, notify TINYINT NOT NULL DEFAULT 1,
    enabled TINYINT NOT NULL DEFAULT 1, dedupe_key CHAR(40) NULL,
    last_status TINYINT NULL, last_ping INT NULL, last_message VARCHAR(300) NULL,
    last_check_at DATETIME(3) NULL, last_ok_at DATETIME(3) NULL, last_fail_at DATETIME(3) NULL,
    cert_json TEXT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, removed_at DATETIME NULL,
    UNIQUE KEY uq_monitor_target (dedupe_key), KEY idx_monitor_owner (user_id(100), project_id(100)), KEY idx_monitor_external (external_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS site_monitor_checks (
    monitor_id BIGINT UNSIGNED NOT NULL, checked_at DATETIME(3) NOT NULL, status TINYINT NOT NULL,
    ping_ms INT NULL, message VARCHAR(300) NULL, PRIMARY KEY (monitor_id, checked_at), KEY idx_check_age (checked_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS site_monitor_hours (
    monitor_id BIGINT UNSIGNED NOT NULL, hour_at DATETIME NOT NULL,
    up_count INT NOT NULL, down_count INT NOT NULL, pending_count INT NOT NULL, maintenance_count INT NOT NULL,
    ping_sum BIGINT NOT NULL, ping_count INT NOT NULL, ping_min INT NULL, ping_max INT NULL,
    PRIMARY KEY (monitor_id, hour_at), KEY idx_hour_age (hour_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS site_monitor_incidents (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, monitor_id BIGINT UNSIGNED NOT NULL,
    started_at DATETIME(3) NOT NULL, ended_at DATETIME(3) NULL, reason VARCHAR(300) NULL, alert_issue_id BIGINT NULL,
    UNIQUE KEY uq_incident (monitor_id, started_at), KEY idx_incident_time (started_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS site_monitor_insights (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL,
    data_fingerprint CHAR(40) NOT NULL, findings_json MEDIUMTEXT NOT NULL, provider VARCHAR(30) NOT NULL, model VARCHAR(80) NULL,
    generated_at DATETIME NOT NULL, KEY idx_insight_owner (user_id(100), project_id(100), id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

// Columns added after the first release; each is added once, only if missing.
const ADDED_COLUMNS = [
  ['site_monitors', 'contact_email', 'VARCHAR(500) NULL'],
  ['site_monitors', 'notify_mode', "VARCHAR(10) NOT NULL DEFAULT 'auto'"],
  ['site_monitor_incidents', 'emailed_at', 'DATETIME(3) NULL'],
  ['site_monitor_incidents', 'emailed_to', 'VARCHAR(500) NULL'],
];
async function addColumns(db) {
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const found = await db.queryOne('SELECT COUNT(*) AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [table, column]);
    if (!Number(found?.c)) await db.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

let ready = null;
export function ensureTables(db = defaultDb) {
  if (db !== defaultDb) return Promise.resolve();
  ready ||= (async () => { for (const sql of SCHEMA) await db.query(sql); await addColumns(db); })().catch((error) => { ready = null; throw error; });
  return ready;
}

const ms = (value) => {
  if (!value) return null;
  const at = value instanceof Date ? value.getTime() : Date.parse(`${String(value).replace(' ', 'T')}Z`);
  return Number.isFinite(at) ? at : null;
};
const sqlMs = (at) => new Date(at).toISOString().replace('T', ' ').replace('Z', '');
const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));

// DATETIME values are read as text so the server's time zone never shifts them.
const stamp = (column, alias) => `CAST(${column} AS CHAR) AS ${alias}`;

// ── Integration settings ─────────────────────────────────────────────────────────

const SETTING_COLUMNS = `enabled, server_url, username, password_cipher, sync_seconds, history_days, connection_status, last_error, kuma_version,
  ${stamp('last_connected_at', 'last_connected_at')}, ${stamp('last_sync_at', 'last_sync_at')}`;

export async function getSettings(db = defaultDb) {
  await ensureTables(db);
  const row = await db.queryOne(`SELECT ${SETTING_COLUMNS} FROM site_monitor_settings WHERE id = 1`);
  return {
    enabled: Boolean(row?.enabled), serverUrl: row?.server_url || '', username: row?.username || '', passwordCipher: row?.password_cipher || '',
    syncSeconds: Number(row?.sync_seconds) || 60, historyDays: Number(row?.history_days) || 400,
    status: row?.connection_status || 'not_configured', lastError: row?.last_error || '', version: row?.kuma_version || '',
    lastConnectedAt: ms(row?.last_connected_at), lastSyncAt: ms(row?.last_sync_at),
  };
}

/** The sign-in for Uptime Kuma. Stays on the server: never put the result in a response or a log. */
export const credentials = async (settings, env) => ({ url: settings.serverUrl, username: settings.username, password: await openSecret(settings.passwordCipher, env) });

export async function saveSettings(db, values, env) {
  const current = await getSettings(db);
  const next = { ...current, ...values };
  const cipher = values.password ? await sealSecret(values.password, env) : values.removeCredentials ? '' : current.passwordCipher;
  if (values.removeCredentials) Object.assign(next, { username: '', enabled: false, status: 'not_configured' });
  await db.query(
    `INSERT INTO site_monitor_settings (id, enabled, server_url, username, password_cipher, sync_seconds, history_days, connection_status, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), server_url = VALUES(server_url), username = VALUES(username), password_cipher = VALUES(password_cipher),
       sync_seconds = VALUES(sync_seconds), history_days = VALUES(history_days), connection_status = VALUES(connection_status), updated_at = VALUES(updated_at)`,
    [next.enabled ? 1 : 0, next.serverUrl, next.username, cipher || null, next.syncSeconds, next.historyDays, next.status, toSqlUtc(new Date())]);
  return getSettings(db);
}

export async function recordConnection(db, { ok, error = '', version = '', synced = false }, now = new Date()) {
  const at = toSqlUtc(now);
  await db.query(
    `UPDATE site_monitor_settings SET connection_status = ?, last_error = ?, kuma_version = COALESCE(NULLIF(?, ''), kuma_version),
       last_connected_at = IF(?, ?, last_connected_at), last_sync_at = IF(?, ?, last_sync_at) WHERE id = 1`,
    [ok ? 'connected' : 'disconnected', ok ? null : String(error).slice(0, 300), version, ok ? 1 : 0, at, ok && synced ? 1 : 0, at]);
}

// ── Monitors ─────────────────────────────────────────────────────────────────────

const MONITOR_COLUMNS = `id, user_id, project_id, external_id, name, type, target, port, dns_type, interval_seconds, retries, response_limit_ms, notify, enabled, contact_email, notify_mode,
  last_status, last_ping, last_message, cert_json, ${stamp('last_check_at', 'last_check_at')}, ${stamp('last_ok_at', 'last_ok_at')},
  ${stamp('last_fail_at', 'last_fail_at')}, ${stamp('created_at', 'created_at')}`;

function monitorView(row) {
  if (!row) return null;
  let cert = null;
  try { cert = row.cert_json ? JSON.parse(row.cert_json) : null; } catch { cert = null; }
  return {
    id: Number(row.id), userId: row.user_id, projectId: row.project_id, externalId: row.external_id === null ? null : Number(row.external_id),
    name: row.name, type: row.type, target: row.target, port: row.port, dnsType: row.dns_type, interval: Number(row.interval_seconds),
    retries: Number(row.retries), responseLimit: row.response_limit_ms, notify: Boolean(row.notify), enabled: Boolean(row.enabled),
    contactEmail: row.contact_email || '', notifyMode: row.notify_mode === 'manual' ? 'manual' : 'auto',
    lastStatus: row.last_status, lastPing: row.last_ping, lastMessage: row.last_message || '', cert,
    lastCheckAt: ms(row.last_check_at), lastOkAt: ms(row.last_ok_at), lastFailAt: ms(row.last_fail_at), createdAt: ms(row.created_at),
  };
}

export async function listMonitors(db, userId, projectId) {
  await ensureTables(db);
  const rows = await db.query(`SELECT ${MONITOR_COLUMNS} FROM site_monitors WHERE user_id = ? AND project_id = ? AND removed_at IS NULL ORDER BY id`, [String(userId), projectId]);
  return rows.map(monitorView);
}

export async function getMonitor(db, userId, projectId, id) {
  await ensureTables(db);
  return monitorView(await db.queryOne(`SELECT ${MONITOR_COLUMNS} FROM site_monitors WHERE id = ? AND user_id = ? AND project_id = ? AND removed_at IS NULL`, [whole(id), String(userId), projectId]));
}

/** Every monitor Kuma should be checking, for the background sync. */
export async function syncableMonitors(db) {
  await ensureTables(db);
  return (await db.query(`SELECT ${MONITOR_COLUMNS} FROM site_monitors WHERE removed_at IS NULL AND external_id IS NOT NULL ORDER BY id`)).map(monitorView);
}

const duplicate = () => Object.assign(new Error('This project already monitors that address. Tick "monitor it again" to add a second one.'), { status: 409 });

export async function insertMonitor(db, m, now = new Date()) {
  await ensureTables(db);
  const at = toSqlUtc(now);
  try {
    const result = await db.insert(
      `INSERT INTO site_monitors (user_id, project_id, name, type, target, port, dns_type, interval_seconds, retries, response_limit_ms, notify, enabled, dedupe_key, created_at, updated_at, contact_email, notify_mode)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      [String(m.userId), m.projectId, m.name, m.type, m.target, m.port, m.dnsType, m.interval, m.retries, m.responseLimit, m.notify ? 1 : 0, m.dedupeKey, at, at, m.contactEmail || null, m.notifyMode === 'manual' ? 'manual' : 'auto']);
    return result.insertId;
  } catch (error) {
    if (error?.code === 'ER_DUP_ENTRY') throw duplicate();
    throw error;
  }
}

export async function updateMonitor(db, id, m, now = new Date()) {
  try {
    await db.update(
      `UPDATE site_monitors SET name = ?, type = ?, target = ?, port = ?, dns_type = ?, interval_seconds = ?, retries = ?, response_limit_ms = ?, notify = ?, enabled = ?, dedupe_key = ?, updated_at = ?, contact_email = ?, notify_mode = ? WHERE id = ?`,
      [m.name, m.type, m.target, m.port, m.dnsType, m.interval, m.retries, m.responseLimit, m.notify ? 1 : 0, m.enabled ? 1 : 0, m.dedupeKey, toSqlUtc(now), m.contactEmail || null, m.notifyMode === 'manual' ? 'manual' : 'auto', id]);
  } catch (error) {
    if (error?.code === 'ER_DUP_ENTRY') throw duplicate();
    throw error;
  }
}

export const setExternalId = (db, id, externalId) => db.update('UPDATE site_monitors SET external_id = ? WHERE id = ?', [externalId, id]);

/** Removing keeps the history: the monitor is only hidden, and its address can be added again. */
export const removeMonitor = (db, id, now = new Date()) =>
  db.update('UPDATE site_monitors SET removed_at = ?, enabled = 0, external_id = NULL, dedupe_key = NULL WHERE id = ?', [toSqlUtc(now), id]);

/** Only for a monitor Uptime Kuma refused to create, which has no history to keep. */
export const discardMonitor = (db, id) => db.deleteQuery('DELETE FROM site_monitors WHERE id = ? AND external_id IS NULL', [id]);

// ── Checks, hourly totals and incidents ──────────────────────────────────────────

const checkRow = (row) => ({ at: ms(row.checked_at), status: Number(row.status), ping: row.ping_ms, message: row.message || '' });

export async function saveChecks(db, monitorId, checks) {
  for (let start = 0; start < checks.length; start += 500) {
    const batch = checks.slice(start, start + 500);
    await db.query(
      `INSERT IGNORE INTO site_monitor_checks (monitor_id, checked_at, status, ping_ms, message) VALUES ${batch.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
      batch.flatMap((c) => [monitorId, sqlMs(c.at), c.status, c.ping, c.message || null]));
  }
  // Recount every hour these checks touched from what is stored, so a repeated sync cannot count anything twice.
  const first = Math.floor(checks[0].at / 3_600_000) * 3_600_000;
  const stored = await db.query(`SELECT ${stamp('checked_at', 'checked_at')}, status, ping_ms FROM site_monitor_checks WHERE monitor_id = ? AND checked_at >= ?`, [monitorId, sqlMs(first)]);
  const hours = hourTotals(stored.map(checkRow));
  for (let start = 0; start < hours.length; start += 200) {
    const batch = hours.slice(start, start + 200);
    await db.query(
      `INSERT INTO site_monitor_hours (monitor_id, hour_at, up_count, down_count, pending_count, maintenance_count, ping_sum, ping_count, ping_min, ping_max)
       VALUES ${batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
       ON DUPLICATE KEY UPDATE up_count = VALUES(up_count), down_count = VALUES(down_count), pending_count = VALUES(pending_count), maintenance_count = VALUES(maintenance_count),
         ping_sum = VALUES(ping_sum), ping_count = VALUES(ping_count), ping_min = VALUES(ping_min), ping_max = VALUES(ping_max)`,
      batch.flatMap((h) => [monitorId, sqlMs(h.at), h.up, h.down, h.pending, h.maintenance, h.pingSum, h.pingCount, h.pingMin, h.pingMax]));
  }
}

export async function saveState(db, monitorId, state) {
  await db.update(
    `UPDATE site_monitors SET last_status = ?, last_ping = ?, last_message = ?, last_check_at = ?, last_ok_at = COALESCE(?, last_ok_at),
       last_fail_at = COALESCE(?, last_fail_at), cert_json = COALESCE(?, cert_json) WHERE id = ?`,
    [state.status, state.ping, state.message || null, sqlMs(state.at), state.okAt ? sqlMs(state.okAt) : null, state.failAt ? sqlMs(state.failAt) : null, state.cert, monitorId]);
}

export const saveCert = (db, monitorId, cert) => db.update('UPDATE site_monitors SET cert_json = ? WHERE id = ?', [cert, monitorId]);

export async function hoursBetween(db, monitorIds, from, to) {
  const byMonitor = new Map(monitorIds.map((id) => [id, []]));
  if (!monitorIds.length) return byMonitor;
  const rows = await db.query(
    `SELECT monitor_id, ${stamp('hour_at', 'hour_at')}, up_count, down_count, pending_count, maintenance_count, ping_sum, ping_count, ping_min, ping_max
     FROM site_monitor_hours WHERE monitor_id IN (${monitorIds.map(() => '?').join(',')}) AND hour_at >= ? AND hour_at < ? ORDER BY hour_at`,
    [...monitorIds, sqlMs(Math.floor(from / 3_600_000) * 3_600_000), sqlMs(to)]);
  for (const r of rows) {
    byMonitor.get(Number(r.monitor_id)).push({ at: ms(r.hour_at), up: r.up_count, down: r.down_count, pending: r.pending_count, maintenance: r.maintenance_count, pingSum: Number(r.ping_sum), pingCount: r.ping_count, pingMin: r.ping_min, pingMax: r.ping_max });
  }
  return byMonitor;
}

export async function recentChecks(db, monitorId, limit = 100) {
  const rows = await db.query(`SELECT ${stamp('checked_at', 'checked_at')}, status, ping_ms, message FROM site_monitor_checks WHERE monitor_id = ? ORDER BY checked_at DESC LIMIT ${whole(limit)}`, [monitorId]);
  return rows.map(checkRow);
}

const INCIDENT_COLUMNS = `i.id, i.monitor_id, i.reason, i.alert_issue_id, ${stamp('i.started_at', 'started_at')}, ${stamp('i.ended_at', 'ended_at')}, ${stamp('i.emailed_at', 'emailed_at')}, i.emailed_to`;
const incidentView = (r) => ({ id: Number(r.id), monitorId: Number(r.monitor_id), monitor: r.name, startedAt: ms(r.started_at), endedAt: ms(r.ended_at), reason: r.reason || '', alertIssueId: r.alert_issue_id, emailedAt: ms(r.emailed_at), emailedTo: r.emailed_to || '', stopped: Boolean(r.removed) && !r.ended_at });

export async function openIncident(db, monitorId) {
  const row = await db.queryOne(`SELECT ${INCIDENT_COLUMNS} FROM site_monitor_incidents i WHERE i.monitor_id = ? AND i.ended_at IS NULL ORDER BY i.started_at DESC LIMIT 1`, [monitorId]);
  return row ? incidentView(row) : null;
}

export async function insertIncident(db, monitorId, incident) {
  const result = await db.insert('INSERT IGNORE INTO site_monitor_incidents (monitor_id, started_at, ended_at, reason) VALUES (?, ?, ?, ?)',
    [monitorId, sqlMs(incident.startedAt), incident.endedAt ? sqlMs(incident.endedAt) : null, incident.reason || null]);
  return result.insertId;
}

export const closeIncident = (db, id, endedAt) => db.update('UPDATE site_monitor_incidents SET ended_at = ? WHERE id = ?', [sqlMs(endedAt), id]);
export const setIncidentAlert = (db, id, issueId) => db.update('UPDATE site_monitor_incidents SET alert_issue_id = ? WHERE id = ?', [issueId, id]);

/** Records that the monitor person was emailed about an incident. */
export const markIncidentEmailed = (db, id, to, now = new Date()) =>
  db.update('UPDATE site_monitor_incidents SET emailed_at = ?, emailed_to = ? WHERE id = ?', [toSqlUtc(now), String(to).slice(0, 500), id]);

/** One incident of this user's project with its monitor, or null. */
export async function getIncident(db, userId, projectId, id) {
  await ensureTables(db);
  const row = await db.queryOne(`SELECT ${INCIDENT_COLUMNS}, m.name, m.removed_at IS NOT NULL AS removed FROM site_monitor_incidents i JOIN site_monitors m ON m.id = i.monitor_id WHERE i.id = ? AND m.user_id = ? AND m.project_id = ?`, [whole(id), String(userId), projectId]);
  return row ? incidentView(row) : null;
}

/** Incidents of this user's project, newest first. Removed monitors keep their history. */
export async function incidents(db, userId, projectId, { monitorId, state, from, to, limit = 500, offset = 0 } = {}) {
  await ensureTables(db);
  const where = ['m.user_id = ?', 'm.project_id = ?'];
  const params = [String(userId), projectId];
  if (monitorId) { where.push('i.monitor_id = ?'); params.push(whole(monitorId)); }
  if (state === 'open') where.push('i.ended_at IS NULL', 'm.removed_at IS NULL');
  if (state === 'resolved') where.push('i.ended_at IS NOT NULL');
  // An incident belongs to a period when any part of it falls inside.
  if (to) { where.push('i.started_at < ?'); params.push(sqlMs(to)); }
  if (from) { where.push('(i.ended_at IS NULL OR i.ended_at >= ?)'); params.push(sqlMs(from)); }
  const sql = `FROM site_monitor_incidents i JOIN site_monitors m ON m.id = i.monitor_id WHERE ${where.join(' AND ')}`;
  const rows = await db.query(`SELECT ${INCIDENT_COLUMNS}, m.name, m.removed_at IS NOT NULL AS removed ${sql} ORDER BY i.started_at DESC LIMIT ${whole(limit)} OFFSET ${whole(offset)}`, params);
  const total = await db.queryOne(`SELECT COUNT(*) AS n ${sql}`, params);
  return { rows: rows.map(incidentView), total: Number(total?.n) || 0 };
}

export async function prune(db, historyDays, now = Date.now()) {
  await db.query('DELETE FROM site_monitor_checks WHERE checked_at < ? LIMIT 20000', [sqlMs(now - CHECK_KEEP_DAYS * 86_400_000)]);
  await db.query('DELETE FROM site_monitor_hours WHERE hour_at < ? LIMIT 20000', [sqlMs(now - historyDays * 86_400_000)]);
}

// ── Insights ─────────────────────────────────────────────────────────────────────

export async function latestInsight(db, userId, projectId) {
  await ensureTables(db);
  const row = await db.queryOne(`SELECT data_fingerprint, findings_json, provider, model, ${stamp('generated_at', 'generated_at')} FROM site_monitor_insights WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1`, [String(userId), projectId]);
  if (!row) return null;
  return { fingerprint: row.data_fingerprint, findings: JSON.parse(row.findings_json), provider: row.provider, model: row.model, generatedAt: ms(row.generated_at) };
}

export const saveInsight = (db, userId, projectId, insight, now = new Date()) => db.insert(
  'INSERT INTO site_monitor_insights (user_id, project_id, data_fingerprint, findings_json, provider, model, generated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  [String(userId), projectId, insight.fingerprint, JSON.stringify(insight.findings), insight.provider, insight.model || null, toSqlUtc(now)]);
