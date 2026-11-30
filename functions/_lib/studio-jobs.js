/**
 * Studio job runner: handler registry, retry / dead-letter policy and the tick loop (pattern of
 * gbp-jobs.js). Later phases add stages with `registerHandler(type, fn)`.
 *
 * A handler is `async (job, ctx) => { outcome: 'done'|'retry'|'blocked'|'awaiting', next?: [jobSpec], message }`.
 * 'continue' = this slice finished but the stage is not complete: the job is done, the stage goes back to
 * pending and `next` (e.g. the same stage with a new idempotency key) is enqueued.
 * A handler may return `resultRef` (small object, stored as JSON in studio_run_stages.result_ref).
 * Throwing is a failure: `error.retryable === false` dead-letters at once (stage failed, other topics
 * unaffected); anything else (including AI timeouts) is retried with backoff until max_attempts.
 */
import { randomUUID } from 'node:crypto';
import { defaultDb, ready } from './studio-store.js';
import { tuneOutboundNetworking } from './google-fetch.js';
import { PROVIDER_LABELS } from './ai-client.js';
import {
  claimJobs, completeJob, retryJob, deadLetterJob, releaseJob, releaseStaleJobs, deadLetterExpiredJobs, parsePayload
} from './studio-job-store.js';
import {
  enqueueStageJob, setStageStatus, refreshRunStatus, logRun, stageOfJobType, pauseRunForProvider
} from './studio-workflow.js';

export const RETRY_BACKOFF_SECONDS = [60, 300, 1800];
export const TICK_DEADLINE_MS = 100000;
export const HANDLERS = {};

export function registerHandler(type, fn) {
  if (!type || typeof fn !== 'function') throw new Error('registerHandler(type, fn) requires a job type and a function');
  HANDLERS[type] = fn;
}

const clean = (msg) => String(msg || 'Job failed.').replace(/Bearer\s+\S+/gi, '[redacted]').replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]').slice(0, 1000);
const backoff = (attempts) => RETRY_BACKOFF_SECONDS[Math.min(Math.max(attempts - 1, 0), RETRY_BACKOFF_SECONDS.length - 1)];
// result_ref is VARCHAR(255): store the handler's resultRef object as compact JSON, never a truncated (invalid) string.
export function serializeResultRef(ref) {
  if (ref == null) return null;
  let text;
  try { text = typeof ref === 'string' ? ref : JSON.stringify(ref); } catch { return null; }
  if (!text) return null;
  return text.length <= 255 ? text : JSON.stringify({ truncated: true });
}
const OUTCOMES = new Set(['done', 'retry', 'blocked', 'awaiting', 'continue']);

/**
 * The active AI provider says the account/key is unusable (no credit, bad key): retrying or moving on cannot help.
 * Works for every provider: the label comes from the error's provider (or the message prefix), and the class of
 * failure from its kind ('auth' / 'quota') with the HTTP status and wording as a fallback.
 */
export function providerAccountMessage(error) {
  if (error?.name !== "StudioAiError") return null;
  const status = Number(error.status);
  const text = String(error.message || "");
  const labels = Object.values(PROVIDER_LABELS);
  const prefixed = labels.find((name) => text.toLowerCase().startsWith(name.toLowerCase()));
  const quota = error.kind === "quota" || status === 402 || /insufficient balance|credit balance|exceeded your current quota/i.test(text);
  const auth = error.kind === "auth" || status === 401 || status === 403;
  if (!quota && !auth) return null;
  const label = PROVIDER_LABELS[error.provider] || prefixed || "AI provider";
  const prefix = new RegExp(`^(${labels.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}) API error \\d+:\\s*`, "i");
  const detail = text.replace(prefix, "").trim() || "request rejected";
  const advice = auth && !quota ? `Check the ${label} API key in Settings` : `Add credit to the ${label} account`;
  return `${label}: ${detail}. Studio is paused. ${advice}, then press Resume.`;
}

async function failStage(db, job, message) {
  if (!job.run_id) return;
  const stage = parsePayload(job.payload).stage || stageOfJobType(job.job_type);
  await setStageStatus({ db }, job.run_id, stage, job.topic_id, 'failed', { error: message });
  await logRun({ db }, job.run_id, 'error', stage, message);
  await refreshRunStatus({ db }, job.run_id);
}

async function processJob(job, { env, db, deps, results }) {
  const payload = parsePayload(job.payload);
  const stage = payload.stage || stageOfJobType(job.job_type);
  const runRow = job.run_id ? await db.queryOne('SELECT * FROM studio_runs WHERE id = ? LIMIT 1', [job.run_id]) : null;

  if (runRow?.status === 'cancelled') {
    await completeJob({ db }, job.id, 'cancelled', 'Run cancelled.');
    results.cancelled += 1;
    return;
  }
  if (runRow?.status === 'paused') { // paused between claim and start: hand it back without spending an attempt
    await releaseJob({ db }, job.id);
    results.deferred += 1;
    return;
  }

  const handler = HANDLERS[job.job_type];
  if (!handler) {
    const message = `No handler registered for job type "${job.job_type}".`;
    await deadLetterJob({ db }, job.id, message);
    await failStage(db, job, message);
    results.dead += 1;
    results.details.push({ jobId: job.id, type: job.job_type, error: message });
    return;
  }

  if (runRow) {
    await db.update("UPDATE studio_runs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ? AND status IN ('queued','awaiting')", [new Date().toISOString().slice(0, 19).replace('T', ' '), runRow.id]);
    await setStageStatus({ db }, runRow.id, stage, job.topic_id, 'running', { countAttempt: true });
  }

  const ctx = {
    env, db, deps, runId: job.run_id, userId: job.user_id, projectId: job.project_id, topicId: job.topic_id, stage,
    log: (level, message) => (job.run_id ? logRun({ db }, job.run_id, level, stage, message) : null)
  };

  try {
    const result = await handler({ ...job, payload }, ctx);
    if (!result || !OUTCOMES.has(result.outcome)) {
      const err = new Error(`Handler for "${job.job_type}" returned an invalid outcome.`);
      err.retryable = false;
      throw err;
    }
    const message = result.message ? clean(result.message) : null;

    // A cancel that arrived while the handler ran: stop here, enqueue nothing further.
    const after = runRow ? await db.queryOne('SELECT status FROM studio_runs WHERE id = ? LIMIT 1', [runRow.id]) : null;
    if (after?.status === 'cancelled') {
      await completeJob({ db }, job.id, 'done', 'Run cancelled during execution.');
      await setStageStatus({ db }, runRow.id, stage, job.topic_id, 'cancelled');
      results.cancelled += 1;
      return;
    }

    if (result.outcome === 'retry') {
      if (Number(job.attempts) >= Number(job.max_attempts || 3)) {
        const msg = message || 'Retries exhausted.';
        await deadLetterJob({ db }, job.id, msg);
        await failStage(db, job, msg);
        results.dead += 1;
      } else {
        await retryJob({ db }, job.id, backoff(Number(job.attempts)), message);
        if (runRow) await setStageStatus({ db }, runRow.id, stage, job.topic_id, 'pending', { error: message });
        results.retried += 1;
      }
    } else {
      // Enqueue follow-ups FIRST (idempotent keys): a crash after this point is reclaimed by the stale-job
      // release and re-runs the handler, whose identical next jobs are no-ops. Never leave a stage
      // 'pending' with no job.
      if (runRow && (result.outcome === 'done' || result.outcome === 'continue')) {
        for (const spec of result.next || []) await enqueueStageJob({ db }, runRow, { revive: true, ...spec });
      }
      await completeJob({ db }, job.id, 'done', result.skipped ? `skipped:${result.skipped}` : null);
      if (runRow) {
        const status = result.outcome === 'done' ? 'done' : result.outcome === 'continue' ? 'pending' : result.outcome;
        await setStageStatus({ db }, runRow.id, stage, job.topic_id, status, { error: ['done', 'pending'].includes(status) ? null : message, resultRef: serializeResultRef(result.resultRef) });
        if (message) await logRun({ db }, runRow.id, ['done', 'pending'].includes(status) ? 'info' : 'warn', stage, message);
      }
      results.completed += 1;
    }
    results.details.push({ jobId: job.id, type: job.job_type, outcome: result.outcome });
  } catch (error) {
    const message = clean(error?.message);
    const providerMessage = providerAccountMessage(error);
    if (providerMessage && runRow) {
      await releaseJob({ db }, job.id);
      await setStageStatus({ db }, runRow.id, stage, job.topic_id, "pending", { error: providerMessage });
      await pauseRunForProvider({ db }, runRow.id, providerMessage);
      results.failed += 1;
      results.deferred += 1;
      results.details.push({ jobId: job.id, type: job.job_type, error: providerMessage });
      return;
    }
    const permanent = error?.retryable === false;
    if (permanent || Number(job.attempts) >= Number(job.max_attempts || 3)) {
      await deadLetterJob({ db }, job.id, message);
      await failStage(db, job, message);
      results.dead += 1;
    } else {
      await retryJob({ db }, job.id, backoff(Number(job.attempts)), message);
      if (runRow) {
        await setStageStatus({ db }, runRow.id, stage, job.topic_id, 'pending', { error: message });
        await logRun({ db }, runRow.id, 'warn', stage, `Attempt ${job.attempts} failed, will retry: ${message}`);
      }
      results.retried += 1;
    }
    results.failed += 1;
    results.details.push({ jobId: job.id, type: job.job_type, error: message });
  }
  if (job.run_id) await refreshRunStatus({ db }, job.run_id);
}

// Chain mode: stop starting new batches this long before the tick deadline (a job can take up to ~90 s: an AI call).
const CHAIN_HEADROOM_MS = 40000;
const MAX_CHAIN_BATCHES = 200;

/**
 * One scheduler tick. With `chain: true` (the scheduler endpoint) it keeps claiming the follow-up jobs that
 * the finished jobs just enqueued, until nothing is due or the time budget is nearly used, so a pipeline of
 * stages no longer waits one cron minute per stage. Claims are lock-token based, so overlapping ticks are safe.
 */
export async function runDueJobs({ env = {}, db = defaultDb, lockToken = randomUUID(), limit = 3, deadlineMs = TICK_DEADLINE_MS, deps = {}, chain = false } = {}) {
  await ready(db);
  try { await tuneOutboundNetworking(); } catch { /* tuning is best-effort */ }
  const started = Date.now();
  const results = { released: 0, claimed: 0, completed: 0, failed: 0, retried: 0, dead: 0, cancelled: 0, deferred: 0, details: [] };

  results.released = await releaseStaleJobs({ db }, 15);
  for (const job of await deadLetterExpiredJobs({ db }, 15)) {
    await failStage(db, job, 'Worker stopped mid-job and the attempt budget is used up.');
    results.dead += 1;
  }

  const stopClaimingAt = started + Math.max(0, deadlineMs - Math.min(CHAIN_HEADROOM_MS, Math.floor(deadlineMs / 2)));
  for (let batch = 0; batch < (chain ? MAX_CHAIN_BATCHES : 1); batch += 1) {
    const jobs = await claimJobs({ db }, lockToken, limit);
    results.claimed += jobs.length;
    for (const job of jobs) {
      if (Date.now() - started >= deadlineMs) {
        await releaseJob({ db }, job.id);
        results.deferred += 1;
        continue;
      }
      await processJob(job, { env, db, deps, results });
    }
    if (!jobs.length || Date.now() >= stopClaimingAt || results.deferred > 0) break;
  }
  return results;
}
