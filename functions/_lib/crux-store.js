// CrUX persistence. Additive tables only; nothing existing is touched.
//  project_crux_snapshots  one row per (project, address, device, CrUX collection period): the history we keep.
//  project_crux_attempts   the last attempt per (project, address, device), including failures, so a failed request
//                          is reported without ever overwriting a good snapshot.
import { createHash } from "node:crypto";
import { toSqlUtc, isoFromSql } from "./studio-store.js";

const schema = new WeakMap();
export function ensureCruxTables(db) {
  if (!schema.has(db)) {
    const make = async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS project_crux_snapshots (
        id bigint NOT NULL AUTO_INCREMENT,
        user_id bigint unsigned NOT NULL,
        project_id varchar(255) NOT NULL,
        target_hash char(40) NOT NULL,
        level varchar(10) NOT NULL,
        requested_url varchar(1000) DEFAULT NULL,
        requested_origin varchar(300) DEFAULT NULL,
        form_factor varchar(10) NOT NULL,
        period_first date DEFAULT NULL,
        period_last date NOT NULL,
        source varchar(30) NOT NULL DEFAULT 'CrUX API',
        metrics_json mediumtext NOT NULL,
        trend_json mediumtext DEFAULT NULL,
        assessment varchar(10) DEFAULT NULL,
        fetched_at datetime NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_crux_period (user_id, project_id, target_hash, form_factor, level, period_last),
        KEY idx_crux_lookup (user_id, project_id, target_hash, form_factor, fetched_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      await db.query(`CREATE TABLE IF NOT EXISTS project_crux_attempts (
        user_id bigint unsigned NOT NULL,
        project_id varchar(255) NOT NULL,
        target_hash char(40) NOT NULL,
        form_factor varchar(10) NOT NULL,
        status varchar(20) NOT NULL,
        message varchar(400) DEFAULT NULL,
        attempted_at datetime NOT NULL,
        PRIMARY KEY (user_id, project_id, target_hash, form_factor)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    };
    const created = make();
    created.catch(() => schema.delete(db));
    schema.set(db, created);
  }
  return schema.get(db);
}

/** The same page + origin always maps to the same key, so repeat requests share saved rows. */
export const targetHashFor = ({ url, origin }) => createHash("sha1").update(`${origin || ""}|${url || ""}`).digest("hex");

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

function toSnapshot(row) {
  if (!row) return null;
  return {
    level: row.level,
    formFactor: row.form_factor,
    collectionPeriod: row.period_last ? { firstDate: dateText(row.period_first), lastDate: dateText(row.period_last) } : null,
    metrics: parse(row.metrics_json) || {},
    trend: parse(row.trend_json),
    assessment: row.assessment || null,
    source: row.source,
    ...(String(row.source).includes("all devices") ? { allDevices: true } : {}),
    fetchedAt: isoFromSql(row.fetched_at),
    requested: { url: row.requested_url || null, origin: row.requested_origin || null },
  };
}
const dateText = (v) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);

export async function latestSnapshot(db, { userId, projectId, targetHash, formFactor }) {
  await ensureCruxTables(db);
  const row = await db.queryOne(
    `SELECT * FROM project_crux_snapshots WHERE user_id = ? AND project_id = ? AND target_hash = ? AND form_factor = ?
     ORDER BY fetched_at DESC, id DESC LIMIT 1`,
    [userId, projectId, targetHash, formFactor]
  );
  return toSnapshot(row);
}

/** Newest first. Used for "compared with the previous period". */
export async function snapshotHistory(db, { userId, projectId, targetHash, formFactor, limit = 12 }) {
  await ensureCruxTables(db);
  const size = Math.max(1, Math.min(Math.trunc(Number(limit)) || 12, 60));
  const rows = await db.query(
    `SELECT * FROM project_crux_snapshots WHERE user_id = ? AND project_id = ? AND target_hash = ? AND form_factor = ?
     ORDER BY period_last DESC, id DESC LIMIT ${size}`,
    [userId, projectId, targetHash, formFactor]
  );
  return rows.map(toSnapshot);
}

/** One row per collection period: a repeat for the same period updates that row instead of adding a duplicate. */
export async function saveSnapshot(db, { userId, projectId, targetHash, result, now = new Date() }) {
  await ensureCruxTables(db);
  const last = result.collectionPeriod?.lastDate;
  if (!last) return false; // a record without a collection period cannot be de-duplicated, so it is not stored
  await db.query(
    `INSERT INTO project_crux_snapshots
      (user_id, project_id, target_hash, level, requested_url, requested_origin, form_factor, period_first, period_last, source, metrics_json, trend_json, assessment, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE metrics_json = VALUES(metrics_json), trend_json = VALUES(trend_json), assessment = VALUES(assessment), fetched_at = VALUES(fetched_at)`,
    [
      userId, projectId, targetHash, result.level, (result.requested?.url || "").slice(0, 1000) || null, (result.requested?.origin || "").slice(0, 300) || null,
      result.formFactor, result.collectionPeriod.firstDate || null, last, result.source || "CrUX API",
      JSON.stringify(result.metrics), result.trend ? JSON.stringify(result.trend) : null, result.assessment || null, toSqlUtc(now),
    ]
  );
  return true;
}

export async function recordAttempt(db, { userId, projectId, targetHash, formFactor, status, message, now = new Date() }) {
  await ensureCruxTables(db);
  await db.query(
    `INSERT INTO project_crux_attempts (user_id, project_id, target_hash, form_factor, status, message, attempted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), message = VALUES(message), attempted_at = VALUES(attempted_at)`,
    [userId, projectId, targetHash, formFactor, status, message ? String(message).slice(0, 400) : null, toSqlUtc(now)]
  );
}

export async function lastAttempt(db, { userId, projectId, targetHash, formFactor }) {
  await ensureCruxTables(db);
  const row = await db.queryOne(
    "SELECT status, message, attempted_at FROM project_crux_attempts WHERE user_id = ? AND project_id = ? AND target_hash = ? AND form_factor = ?",
    [userId, projectId, targetHash, formFactor]
  );
  return row ? { status: row.status, message: row.message, attemptedAt: isoFromSql(row.attempted_at) } : null;
}
