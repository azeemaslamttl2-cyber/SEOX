/**
 * studio_jobs queue storage (pattern of gbp-store.js). Every function takes `{ db }` first so tests
 * can inject a fake; timestamps are bound parameters (UTC) rather than SQL functions.
 */
import { defaultDb, ready, toSqlUtc } from './studio-store.js';

const nowSql = () => toSqlUtc(new Date());
const trunc = (msg, n = 1000) => (msg ? String(msg).slice(0, n) : null);

export function isDuplicateKey(error) {
  return error?.code === 'ER_DUP_ENTRY' || error?.errno === 1062 || /duplicate entry/i.test(String(error?.message || ''));
}

export function parsePayload(value) {
  if (value == null) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value) || {}; } catch { return {}; }
}

/** Idempotent insert: the same idempotencyKey never creates a second row. */
export async function enqueueJob({ db = defaultDb } = {}, spec = {}) {
  await ready(db);
  const { userId, projectId, runId = null, topicId = null, articleId = null, jobType, payload = null, idempotencyKey, runAfter = null, maxAttempts = 3, revive = false } = spec;
  if (!userId || !projectId || !jobType || !idempotencyKey) throw new Error('enqueueJob requires userId, projectId, jobType and idempotencyKey');
  const ts = nowSql();
  try {
    const result = await db.insert(
      `INSERT INTO studio_jobs
         (user_id, project_id, run_id, topic_id, article_id, job_type, payload, status, attempts, max_attempts, run_after, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?)`,
      [userId, projectId, runId, topicId, articleId, jobType, payload == null ? null : JSON.stringify(payload),
        maxAttempts, toSqlUtc(runAfter) || ts, idempotencyKey, ts, ts]
    );
    return { id: result.insertId, created: true };
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = await db.queryOne('SELECT id FROM studio_jobs WHERE idempotency_key = ? LIMIT 1', [idempotencyKey]);
    // revive: a dead / failed row with this key is re-opened (never a pending or running one).
    let revived = false;
    if (revive && existing) {
      const res = await db.update(
        `UPDATE studio_jobs SET attempts = 0, status = 'pending', run_after = ?, last_error = NULL, lock_token = NULL, locked_at = NULL, updated_at = ?
         WHERE idempotency_key = ? AND status IN ('dead','failed')`,
        [ts, ts, idempotencyKey]
      );
      revived = Number(res?.affectedRows || 0) > 0;
    }
    return { id: existing?.id ?? null, created: false, revived };
  }
}

/**
 * Write a token onto due rows first, then read back only rows carrying it: two concurrent claimers can
 * never receive the same job. Jobs of paused / cancelled runs are skipped.
 */
export async function claimJobs({ db = defaultDb } = {}, lockToken, limit = 3) {
  await ready(db);
  const ts = nowSql();
  const claim = () => db.update(
    `UPDATE studio_jobs SET status = 'running', locked_at = ?, lock_token = ?, attempts = attempts + 1, updated_at = ?
     WHERE status = 'pending' AND run_after <= ?
       AND (run_id IS NULL OR run_id NOT IN (SELECT id FROM studio_runs WHERE status IN ('paused','cancelled')))
     ORDER BY run_after ASC, id ASC LIMIT ?`,
    [ts, lockToken, ts, ts, Number(limit)]
  );
  try {
    await claim();
  } catch (error) {
    if (!['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error?.code)) throw error;
    await claim(); // concurrent claimers can deadlock on the row locks; one retry is enough
  }
  return db.query("SELECT * FROM studio_jobs WHERE lock_token = ? AND status = 'running' ORDER BY id ASC", [lockToken]);
}

export async function completeJob({ db = defaultDb } = {}, jobId, status = 'done', message = null) {
  await db.update(
    'UPDATE studio_jobs SET status = ?, last_error = ?, lock_token = NULL, locked_at = NULL, updated_at = ? WHERE id = ?',
    [status, trunc(message), nowSql(), jobId]
  );
}

export async function retryJob({ db = defaultDb } = {}, jobId, delaySeconds, message = null) {
  const at = new Date(Date.now() + Number(delaySeconds) * 1000);
  await db.update(
    `UPDATE studio_jobs SET status = 'pending', run_after = ?, last_error = ?, lock_token = NULL, locked_at = NULL, updated_at = ?
     WHERE id = ?`,
    [toSqlUtc(at), trunc(message), nowSql(), jobId]
  );
}

export async function deadLetterJob({ db = defaultDb } = {}, jobId, message) {
  await db.update(
    `UPDATE studio_jobs SET status = 'dead', last_error = ?, lock_token = NULL, locked_at = NULL, updated_at = ? WHERE id = ?`,
    [trunc(message), nowSql(), jobId]
  );
}

/** Give a claimed-but-unstarted job back (e.g. tick deadline reached) without spending an attempt. */
export async function releaseJob({ db = defaultDb } = {}, jobId) {
  await db.update(
    `UPDATE studio_jobs SET status = 'pending', attempts = GREATEST(attempts - 1, 0), lock_token = NULL, locked_at = NULL, updated_at = ?
     WHERE id = ? AND status = 'running'`,
    [nowSql(), jobId]
  );
}

/** A worker that died mid-job leaves rows 'running'; return those whose lease expired to 'pending'. */
export async function releaseStaleJobs({ db = defaultDb } = {}, minutes = 15) {
  await ready(db);
  const cutoff = toSqlUtc(new Date(Date.now() - minutes * 60000));
  const result = await db.update(
    `UPDATE studio_jobs SET status = 'pending', lock_token = NULL, locked_at = NULL, updated_at = ?
     WHERE status = 'running' AND locked_at < ? AND attempts < max_attempts`,
    [nowSql(), cutoff]
  );
  return Number(result?.affectedRows || 0);
}

/** Expired leases that already used every attempt: dead-letter them (returns the rows for stage failing). */
export async function deadLetterExpiredJobs({ db = defaultDb } = {}, minutes = 15) {
  await ready(db);
  const cutoff = toSqlUtc(new Date(Date.now() - minutes * 60000));
  const rows = await db.query(
    "SELECT * FROM studio_jobs WHERE status = 'running' AND locked_at < ? AND attempts >= max_attempts",
    [cutoff]
  );
  for (const job of rows) await deadLetterJob({ db }, job.id, 'Lease expired after the final attempt (worker stopped mid-job).');
  return rows;
}

/** Cancel every not-yet-started job of a run. */
export async function cancelPendingJobs({ db = defaultDb } = {}, runId) {
  const result = await db.update(
    "UPDATE studio_jobs SET status = 'cancelled', updated_at = ? WHERE run_id = ? AND status = 'pending'",
    [nowSql(), runId]
  );
  return Number(result?.affectedRows || 0);
}

/** Reset a dead/failed/cancelled job (by key) so it runs again; false when no such row. */
export async function requeueJobByKey({ db = defaultDb } = {}, idempotencyKey) {
  const result = await db.update(
    `UPDATE studio_jobs SET status = 'pending', attempts = 0, run_after = ?, last_error = NULL, lock_token = NULL, locked_at = NULL, updated_at = ?
     WHERE idempotency_key = ? AND status IN ('dead','failed','cancelled','done')`,
    [nowSql(), nowSql(), idempotencyKey]
  );
  return Number(result?.affectedRows || 0) > 0;
}

export async function getJob({ db = defaultDb } = {}, jobId) {
  return db.queryOne('SELECT * FROM studio_jobs WHERE id = ? LIMIT 1', [jobId]);
}

const REVIVABLE = "('dead','failed','cancelled','done')";

/** Reset these job ids to pending (attempts 0, run now). Running / pending rows are never touched. */
export async function reviveJobIds({ db = defaultDb } = {}, ids = []) {
  const list = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!list.length) return 0;
  const ts = nowSql();
  const result = await db.update(
    `UPDATE studio_jobs SET attempts = 0, status = 'pending', run_after = ?, last_error = NULL, lock_token = NULL, locked_at = NULL, updated_at = ?
     WHERE id IN (${list.map(() => '?').join(', ')}) AND status IN ${REVIVABLE}`,
    [ts, ts, ...list]
  );
  return Number(result?.affectedRows || 0);
}

/**
 * Re-open the job chain of one stage (+topic) of a run for a manual retry. The chain's keys are
 * `<stageKey>` and `<stageKey>:<suffix>`; every dead / failed / cancelled job is reset, plus the most
 * recent job when it ended 'done' with an awaiting / blocked outcome (the only way a stage fails to
 * progress while its job is done). Returns the number of revived jobs.
 */
export async function reviveJobs({ db = defaultDb } = {}, { runId, stage, topicId = null } = {}) {
  await ready(db);
  const base = `studio:${runId}:${stage}:${topicId || 0}`;
  const rows = (await db.query(
    'SELECT id, status FROM studio_jobs WHERE run_id = ? AND (idempotency_key = ? OR idempotency_key LIKE ?) ORDER BY id DESC',
    [runId, base, `${base}:%`]
  )) || [];
  const ids = rows.filter((r) => ['dead', 'failed', 'cancelled'].includes(r.status)).map((r) => r.id);
  if (rows.length && rows[0].status === 'done') ids.push(rows[0].id);
  return reviveJobIds({ db }, ids);
}

/** Done-but-skipped jobs of a topic (last_error 'skipped:rejected'): the topic was rejected before they ran. */
export async function listSkippedJobs({ db = defaultDb } = {}, runId, topicId) {
  return (await db.query(
    "SELECT id, job_type FROM studio_jobs WHERE run_id = ? AND topic_id = ? AND status = 'done' AND last_error = 'skipped:rejected'",
    [runId, topicId]
  )) || [];
}
