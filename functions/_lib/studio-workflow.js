/**
 * Run lifecycle for AI Content Studio: start (one active run per project), pause / resume / cancel,
 * stage retry and the read model for the progress UI. Every function takes `{ db }` first.
 *
 * A run owns stages (studio_run_stages, one per stage+topic) and jobs (studio_jobs). The stage row is
 * the user-visible state; the job is the unit of work. Job idempotency keys are derived from
 * (run, stage, topic) so a duplicate kickoff or double tick can never create a second job.
 */
import { defaultDb, ready, toSqlUtc, fromSqlUtc } from './studio-store.js';
import { StudioError } from './studio-access.js';
import {
  enqueueJob, isDuplicateKey, cancelPendingJobs, reviveJobs, reviveJobIds, listSkippedJobs
} from './studio-job-store.js';

const ACTIVE_STATUSES = ['queued', 'running', 'paused', 'awaiting'];
const TERMINAL_STAGE = new Set(['done', 'failed', 'blocked', 'awaiting', 'cancelled']);
const RETRYABLE_STAGE = new Set(['failed', 'blocked', 'awaiting']);

const nowSql = () => toSqlUtc(new Date());
const iso = (v) => { const d = v ? fromSqlUtc(v) : null; return d ? d.toISOString() : null; };

export const activeKey = (userId, projectId) => `${userId}:${projectId}`;
export const stageOfJobType = (jobType) => String(jobType || '').replace(/^studio\./, '');
export const jobKey = (runId, stage, topicId) => `studio:${runId}:${stage}:${topicId || 0}`;

// --- logs & stages ---------------------------------------------------------

export async function logRun({ db = defaultDb } = {}, runId, level, stage, message) {
  try {
    await db.insert(
      'INSERT INTO studio_run_logs (run_id, level, stage, message, created_at) VALUES (?, ?, ?, ?, ?)',
      [runId, level || 'info', stage || null, String(message || '').slice(0, 1000), nowSql()]
    );
  } catch (error) {
    console.error('[studio-workflow] log insert failed:', error?.message || error);
  }
}

export async function ensureStage({ db = defaultDb } = {}, runId, stage, topicId = null) {
  await db.insert(
    `INSERT INTO studio_run_stages (run_id, stage, topic_id, topic_key, status)
     VALUES (?, ?, ?, ?, 'pending')
     ON DUPLICATE KEY UPDATE run_id = run_id`,
    [runId, stage, topicId || null, topicId || 0]
  );
}

export async function setStageStatus({ db = defaultDb } = {}, runId, stage, topicId, status, { error = null, countAttempt = false, resultRef = null } = {}) {
  const ts = nowSql();
  await db.update(
    `UPDATE studio_run_stages SET status = ?, error = ?, result_ref = COALESCE(?, result_ref),
       attempts = attempts + ?, started_at = COALESCE(started_at, ?), finished_at = ?
     WHERE run_id = ? AND stage = ? AND topic_key = ?`,
    [status, error ? String(error).slice(0, 2000) : null, resultRef, countAttempt ? 1 : 0,
      status === 'running' ? ts : null, TERMINAL_STAGE.has(status) ? ts : null, runId, stage, topicId || 0]
  );
}

/** Ensure the stage row exists, then enqueue its job (idempotent on run+stage+topic unless a key is given). */
export async function enqueueStageJob({ db = defaultDb } = {}, run, spec) {
  const stage = spec.stage || spec.payload?.stage || stageOfJobType(spec.jobType);
  const topicId = spec.topicId || null;
  await ensureStage({ db }, run.id, stage, topicId);
  return enqueueJob({ db }, {
    ...spec,
    userId: run.user_id ?? run.userId,
    projectId: run.project_id ?? run.projectId,
    runId: run.id,
    topicId,
    payload: { ...(spec.payload || {}), stage },
    idempotencyKey: spec.idempotencyKey || jobKey(run.id, stage, topicId)
  });
}

// --- run status ------------------------------------------------------------

async function getRunRow(db, runId) {
  return db.queryOne('SELECT * FROM studio_runs WHERE id = ? LIMIT 1', [runId]);
}

async function writeRunStatus(db, run, status, { lastError = null } = {}) {
  const terminal = ['completed', 'failed', 'cancelled'].includes(status);
  const ts = nowSql();
  await db.update(
    `UPDATE studio_runs SET status = ?, active_key = ?, finished_at = ?, last_error = COALESCE(?, last_error),
       started_at = COALESCE(started_at, ?)
     WHERE id = ? AND status NOT IN ('paused','cancelled')`,
    [status, terminal ? null : activeKey(run.user_id, run.project_id), terminal ? ts : null,
      lastError ? String(lastError).slice(0, 2000) : null, status === 'running' ? ts : null, run.id]
  );
}

/** Derive the run status from its stages. Paused / cancelled runs are never touched. */
export async function refreshRunStatus({ db = defaultDb } = {}, runId) {
  const run = await getRunRow(db, runId);
  if (!run || ['paused', 'cancelled'].includes(run.status)) return run;
  const rows = await db.query('SELECT status, COUNT(*) AS total FROM studio_run_stages WHERE run_id = ? GROUP BY status', [runId]);
  if (!rows.length) return run;
  const has = (s) => rows.some((r) => r.status === s && Number(r.total) > 0);
  let status;
  let lastError = null;
  if (has('pending') || has('running')) status = 'running';
  else if (has('awaiting')) status = 'awaiting'; // genuine integration wait
  else if (has('failed')) {
    // Failed wins over blocked: blocked stages here are downstream of the failure.
    status = 'failed';
    const failed = await db.queryOne("SELECT stage, error FROM studio_run_stages WHERE run_id = ? AND status = 'failed' LIMIT 1", [runId]);
    lastError = failed ? `${failed.stage}: ${failed.error || 'failed'}` : 'A stage failed.';
  } else if (has('blocked')) status = 'awaiting';
  else status = 'completed';
  if (status !== run.status) await writeRunStatus(db, run, status, { lastError });
  return getRunRow(db, runId);
}

// --- lifecycle -------------------------------------------------------------

async function findActiveRun(db, userId, projectId) {
  return db.queryOne('SELECT * FROM studio_runs WHERE active_key = ? AND user_id = ? AND project_id = ? LIMIT 1', [activeKey(userId, projectId), userId, projectId]);
}

async function requireRun(db, { userId, projectId, runId }, { active = true } = {}) {
  const run = runId
    ? await db.queryOne('SELECT * FROM studio_runs WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [runId, userId, projectId])
    : active
      ? await findActiveRun(db, userId, projectId)
      : await db.queryOne('SELECT * FROM studio_runs WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1', [userId, projectId]);
  if (!run) throw new StudioError(runId || !active ? 'Run not found.' : 'No active run for this project.', 404);
  return run;
}

/**
 * Pressing Start on a run whose Search Console wait gave up (stage 'gsc' awaiting) re-checks now:
 * a fresh studio.gsc job (new key suffix) so connecting GSC later is picked up.
 */
async function resumeAwaitingGsc(db, run) {
  const gsc = await db.queryOne('SELECT * FROM studio_run_stages WHERE run_id = ? AND stage = ? AND topic_key = ? LIMIT 1', [run.id, 'gsc', 0]);
  if (!gsc || gsc.status !== 'awaiting') return false;
  const ts = Date.now();
  await enqueueStageJob({ db }, run, {
    jobType: 'studio.gsc', stage: 'gsc', idempotencyKey: `${jobKey(run.id, 'gsc', 0)}:p${ts}`,
    payload: { n: 0, since: new Date(ts).toISOString(), degradedSent: true }
  });
  await setStageStatus({ db }, run.id, 'gsc', null, 'pending');
  await logRun({ db }, run.id, 'info', 'gsc', 'Search Console re-check requested.');
  return true;
}

/**
 * A topic approved again after being rejected before its job ran leaves done+skipped job rows; re-open
 * them (and their stage rows / the run) so the topic is processed. Returns the number revived.
 */
export async function reviveSkippedJobs({ db = defaultDb } = {}, run, topicId) {
  const skipped = await listSkippedJobs({ db }, run.id, topicId);
  if (!skipped.length) return 0;
  const n = await reviveJobIds({ db }, skipped.map((j) => j.id));
  for (const j of skipped) await setStageStatus({ db }, run.id, stageOfJobType(j.job_type), topicId, 'pending');
  await refreshRunStatus({ db }, run.id);
  return n;
}

/** Create the run (unique active guard) and enqueue studio.init. A second start returns the same run. */
export async function startRun({ db = defaultDb } = {}, { userId, projectId, trigger = 'manual' } = {}) {
  await ready(db);
  if (!userId || !projectId) throw new StudioError('userId and projectId are required.', 400);
  const key = activeKey(userId, projectId);
  let runId;
  try {
    const res = await db.insert(
      `INSERT INTO studio_runs (user_id, project_id, status, trigger_source, active_key, created_at)
       VALUES (?, ?, 'queued', ?, ?, ?)`,
      [userId, projectId, String(trigger || 'manual').slice(0, 32), key, nowSql()]
    );
    runId = res.insertId;
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = await findActiveRun(db, userId, projectId);
    if (!existing) throw new StudioError('A run is already starting for this project. Try again.', 409);
    // Self-heal a crash between the run insert and the job insert (same key, so never a duplicate).
    await enqueueStageJob({ db }, existing, { jobType: 'studio.init', stage: 'init' });
    await resumeAwaitingGsc(db, existing);
    return { run: existing, created: false };
  }
  const run = await getRunRow(db, runId);
  await enqueueStageJob({ db }, run, { jobType: 'studio.init', stage: 'init' });
  await logRun({ db }, runId, 'info', 'init', `Run started (${trigger}).`);
  return { run, created: true };
}

export async function pauseRun({ db = defaultDb } = {}, scope) {
  await ready(db);
  const run = await requireRun(db, scope);
  if (run.status !== 'paused') {
    await db.update("UPDATE studio_runs SET status = 'paused' WHERE id = ? AND status IN ('queued','running','awaiting')", [run.id]);
    await logRun({ db }, run.id, 'info', null, 'Run paused.');
  }
  return getRunRow(db, run.id);
}

/**
 * A provider-account failure (DeepSeek balance / key) stops the whole run: every other job would fail the same way.
 * The run is paused with the provider message; stages stay pending so Resume continues where it stopped.
 */
export async function pauseRunForProvider({ db = defaultDb } = {}, runId, message) {
  await ready(db);
  const text = String(message || "The AI provider rejected the request.").slice(0, 1800);
  await db.update("UPDATE studio_runs SET last_error = ?, status = 'paused' WHERE id = ? AND status IN ('queued','running','awaiting')", [text, runId]);
  await logRun({ db }, runId, "error", null, text);
}

/** Resume: back to running, and make sure every pending stage still has a job. */
export async function resumeRun({ db = defaultDb } = {}, scope) {
  await ready(db);
  const run = await requireRun(db, scope);
  if (run.status !== 'paused') throw new StudioError('Run is not paused.', 409);
  await db.update("UPDATE studio_runs SET status = 'running', last_error = NULL WHERE id = ? AND status = 'paused'", [run.id]);
  const pending = await db.query("SELECT stage, topic_id FROM studio_run_stages WHERE run_id = ? AND status = 'pending'", [run.id]);
  for (const s of pending) {
    await enqueueStageJob({ db }, run, { jobType: `studio.${s.stage}`, stage: s.stage, topicId: s.topic_id });
  }
  await logRun({ db }, run.id, 'info', null, 'Run resumed.');
  return refreshRunStatus({ db }, run.id);
}

/** Cancel: pending jobs/stages are cancelled; a running job finishes its call, then sees the status and stops. */
export async function cancelRun({ db = defaultDb } = {}, scope) {
  await ready(db);
  const run = await requireRun(db, scope);
  if (run.status === 'cancelled') return run;
  if (!ACTIVE_STATUSES.includes(run.status)) throw new StudioError('Run has already finished.', 409);
  await db.update("UPDATE studio_runs SET status = 'cancelled', active_key = NULL, finished_at = ? WHERE id = ?", [nowSql(), run.id]);
  await cancelPendingJobs({ db }, run.id);
  await db.update("UPDATE studio_run_stages SET status = 'cancelled', finished_at = ? WHERE run_id = ? AND status = 'pending'", [nowSql(), run.id]);
  await logRun({ db }, run.id, 'info', null, 'Run cancelled.');
  return getRunRow(db, run.id);
}

/** Re-run one failed / blocked / awaiting stage (and re-open the run if it had finished). */
export async function retryStage({ db = defaultDb } = {}, { userId, projectId, runId = null, stage, topicId = null } = {}) {
  await ready(db);
  if (!stage || typeof stage !== 'string') throw new StudioError('stage is required.', 400);
  const run = await requireRun(db, { userId, projectId, runId }, { active: false });
  if (run.status === 'cancelled') throw new StudioError('Run was cancelled.', 409);
  const row = await db.queryOne('SELECT * FROM studio_run_stages WHERE run_id = ? AND stage = ? AND topic_key = ? LIMIT 1', [run.id, stage, topicId || 0]);
  if (!row) throw new StudioError('Stage not found.', 404);
  if (!RETRYABLE_STAGE.has(row.status)) throw new StudioError(`Stage is ${row.status}; only failed, blocked or awaiting stages can be retried.`, 409);

  if (['completed', 'failed'].includes(run.status)) {
    try {
      await db.update("UPDATE studio_runs SET status = 'queued', active_key = ?, finished_at = NULL WHERE id = ?", [activeKey(userId, projectId), run.id]);
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      throw new StudioError('Another run is already active for this project.', 409);
    }
  }
  await db.update("UPDATE studio_run_stages SET status = 'pending', error = NULL, finished_at = NULL WHERE run_id = ? AND stage = ? AND topic_key = ?", [run.id, stage, topicId || 0]);
  // Re-open the whole job chain of the stage (continuation slices included), not just the first key.
  if (!(await reviveJobs({ db }, { runId: run.id, stage, topicId }))) {
    await enqueueStageJob({ db }, run, { jobType: `studio.${stage}`, stage, topicId, revive: true });
  }
  await logRun({ db }, run.id, 'info', stage, `Stage retry requested${topicId ? ` (topic ${topicId})` : ''}.`);
  return getRun({ db }, { userId, projectId, runId: run.id });
}

// --- read model ------------------------------------------------------------

export async function getRun({ db = defaultDb } = {}, { userId, projectId, runId = null } = {}) {
  await ready(db);
  const run = runId
    ? await db.queryOne('SELECT * FROM studio_runs WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [runId, userId, projectId])
    : await db.queryOne('SELECT * FROM studio_runs WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1', [userId, projectId]);
  if (!run) return null;
  const stages = await db.query(
    `SELECT stage, topic_id, status, attempts, result_ref, error, started_at, finished_at
     FROM studio_run_stages WHERE run_id = ? ORDER BY id ASC`, [run.id]);
  const logs = await db.query(
    'SELECT level, stage, message, created_at FROM studio_run_logs WHERE run_id = ? ORDER BY id DESC LIMIT 100', [run.id]);
  return {
    run: {
      id: run.id, status: run.status, trigger: run.trigger_source, startedAt: iso(run.started_at),
      finishedAt: iso(run.finished_at), lastError: run.last_error || null, createdAt: iso(run.created_at)
    },
    stages: stages.map((s) => ({
      stage: s.stage, topicId: s.topic_id ?? null, status: s.status, attempts: Number(s.attempts || 0),
      resultRef: s.result_ref || null, error: s.error || null, startedAt: iso(s.started_at), finishedAt: iso(s.finished_at)
    })),
    logs: logs.reverse().map((l) => ({ level: l.level, stage: l.stage || null, message: l.message, at: iso(l.created_at) }))
  };
}
