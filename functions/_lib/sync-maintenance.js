/**
 * Housekeeping for project_sync_runs / project_sync_source_runs.
 * All work is done in bounded batches (500 ids) with bound parameters.
 * Note: project_sync_runs has no index on (status, started_at); the only index
 * is (user_id, project_id, started_at), so these filters scan the table (the
 * PK-ordered LIMIT keeps each statement bounded).
 */
import { defaultDb, toSqlUtc, ready } from "./sync-store.js";

const BATCH = 500;
const MAX_BATCHES = 200;
const MINUTE = 60000;
const DAY = 86400000;
export const INTERRUPTED_ERROR = "Interrupted (service restart or timeout).";

export async function reapStaleRuns({ olderThanMinutes = 30, now = new Date(), db = defaultDb } = {}) {
  const minutes = Math.max(1, Number(olderThanMinutes) || 30);
  const cutoff = toSqlUtc(new Date(now.getTime() - minutes * MINUTE));
  const nowSql = toSqlUtc(now);
  await ready(db);
  let runs = 0;
  let sources = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const rows = await db.query(
      `SELECT id FROM project_sync_runs WHERE status = 'running' AND started_at < ? ORDER BY id ASC LIMIT ${BATCH}`,
      [cutoff]
    );
    if (!rows || !rows.length) break;
    const ids = rows.map((r) => r.id);
    const marks = ids.map(() => "?").join(", ");
    const s = await db.update(
      `UPDATE project_sync_source_runs SET status = 'failed', finished_at = ?, error = ?
        WHERE status = 'running' AND run_id IN (${marks})`,
      [nowSql, INTERRUPTED_ERROR, ...ids]
    );
    const r = await db.update(
      `UPDATE project_sync_runs SET status = 'failed', finished_at = ?, error = ?
        WHERE status = 'running' AND id IN (${marks})`,
      [nowSql, INTERRUPTED_ERROR, ...ids]
    );
    sources += Number(s?.affectedRows) || 0;
    runs += Number(r?.affectedRows) || 0;
    if (rows.length < BATCH) break;
  }
  // Orphans: source rows still running although their parent run already finished.
  for (let i = 0; i < MAX_BATCHES; i++) {
    const res = await db.update(
      `UPDATE project_sync_source_runs SET status = 'failed', finished_at = ?, error = ?
        WHERE status = 'running' AND started_at < ? ORDER BY id ASC LIMIT ${BATCH}`,
      [nowSql, INTERRUPTED_ERROR, cutoff]
    );
    const n = Number(res?.affectedRows) || 0;
    sources += n;
    if (n < BATCH) break;
  }
  return { runs, sources };
}

export async function pruneOldRuns({ olderThanDays = 90, now = new Date(), db = defaultDb } = {}) {
  const days = Math.max(1, Number(olderThanDays) || 90);
  const cutoff = toSqlUtc(new Date(now.getTime() - days * DAY));
  await ready(db);
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const res = await db.update(
      `DELETE FROM project_sync_runs WHERE started_at < ? AND status <> 'running' ORDER BY id ASC LIMIT ${BATCH}`,
      [cutoff]
    );
    const n = Number(res?.affectedRows) || 0;
    total += n;
    if (n < BATCH) break;
  }
  return total;
}
