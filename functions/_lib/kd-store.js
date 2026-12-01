// Keyword difficulty history: one row per analysis, kept per user, project and article. Additive table only.
import * as mysql from './mysql.js';
import { toSqlUtc, fromSqlUtc } from './sync-store.js';

export const STALE_RUN_MS = 10 * 60 * 1000;
const STALE_MESSAGE = 'The analysis did not finish (the server may have restarted). Run it again.';

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params),
};

const schema = new WeakMap();
const ready = (db) => {
  if (!schema.has(db)) {
    const created = db.query(`CREATE TABLE IF NOT EXISTS writer_kd_analyses (
      id bigint NOT NULL AUTO_INCREMENT,
      user_id bigint unsigned NOT NULL,
      project_id varchar(255) NOT NULL,
      article_id varchar(80) NOT NULL,
      keyword varchar(255) NOT NULL,
      country varchar(60) NOT NULL,
      status varchar(10) NOT NULL,
      overall smallint DEFAULT NULL,
      version varchar(10) DEFAULT NULL,
      result mediumtext,
      error varchar(500) DEFAULT NULL,
      created_at datetime NOT NULL,
      finished_at datetime DEFAULT NULL,
      PRIMARY KEY (id),
      KEY idx_writer_kd_article (user_id, project_id(100), article_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    created.catch(() => schema.delete(db));
    schema.set(db, created);
  }
  return schema.get(db);
};

const where = 'user_id = ? AND project_id = ? AND article_id = ?';
const keyParams = (key) => [key.userId, key.projectId, key.articleId];
const SUMMARY = 'id, keyword, country, status, overall, version, error, created_at, finished_at';
const iso = (value) => (value ? new Date(fromSqlUtc(value)).toISOString() : null);

function toRun(row) {
  if (!row) return null;
  const started = iso(row.created_at);
  const stale = row.status === 'running' && Date.now() - new Date(started).getTime() > STALE_RUN_MS;
  let result = null;
  if (row.result) { try { result = JSON.parse(row.result); } catch { result = null; } }
  return {
    id: Number(row.id), keyword: row.keyword, country: row.country,
    status: stale ? 'failed' : row.status,
    overall: row.overall === null || row.overall === undefined ? null : Number(row.overall),
    version: row.version || null,
    error: stale ? STALE_MESSAGE : row.error || null,
    createdAt: started, finishedAt: iso(row.finished_at),
    ...(row.result !== undefined ? { result } : {}),
  };
}

// Two clicks arriving together must not start two paid analyses.
const starting = new Map();

export function startRun(db, key, meta) {
  const lock = JSON.stringify(keyParams(key));
  const previous = starting.get(lock) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    await ready(db);
    const running = toRun(await db.queryOne(`SELECT ${SUMMARY} FROM writer_kd_analyses WHERE ${where} AND status = 'running' ORDER BY id DESC LIMIT 1`, keyParams(key)));
    if (running?.status === 'running') return { id: running.id, alreadyRunning: true };
    const res = await db.insert(
      "INSERT INTO writer_kd_analyses (user_id, project_id, article_id, keyword, country, status, created_at) VALUES (?, ?, ?, ?, ?, 'running', ?)",
      [...keyParams(key), String(meta.keyword).slice(0, 255), String(meta.country).slice(0, 60), toSqlUtc(new Date())],
    );
    return { id: Number(res.insertId), alreadyRunning: false };
  });
  starting.set(lock, next);
  next.finally(() => { if (starting.get(lock) === next) starting.delete(lock); }).catch(() => {});
  return next;
}

export async function finishRun(db, id, result) {
  await db.update(
    "UPDATE writer_kd_analyses SET status = 'done', overall = ?, version = ?, result = ?, finished_at = ? WHERE id = ?",
    [result?.scores?.overall ?? null, result?.version || null, JSON.stringify(result), toSqlUtc(new Date()), id],
  );
}

export async function failRun(db, id, message) {
  await db.update("UPDATE writer_kd_analyses SET status = 'failed', error = ?, finished_at = ? WHERE id = ?", [String(message).slice(0, 500), toSqlUtc(new Date()), id]);
}

export async function latestRun(db, key) {
  await ready(db);
  return toRun(await db.queryOne(`SELECT ${SUMMARY}, result FROM writer_kd_analyses WHERE ${where} ORDER BY id DESC LIMIT 1`, keyParams(key)));
}

export async function listRuns(db, key) {
  await ready(db);
  const rows = await db.query(`SELECT ${SUMMARY} FROM writer_kd_analyses WHERE ${where} ORDER BY id DESC LIMIT 50`, keyParams(key));
  return rows.map(toRun);
}

export async function getRun(db, key, id) {
  if (!/^\d{1,18}$/.test(String(id))) return null;
  await ready(db);
  return toRun(await db.queryOne(`SELECT ${SUMMARY}, result FROM writer_kd_analyses WHERE ${where} AND id = ?`, [...keyParams(key), Number(id)]));
}
