import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { enqueueJob, claimJobs, releaseStaleJobs } from '../functions/_lib/studio-job-store.js';
import { HANDLERS, registerHandler, runDueJobs, RETRY_BACKOFF_SECONDS } from '../functions/_lib/studio-jobs.js';
import { startRun, pauseRun, cancelRun, resumeRun } from '../functions/_lib/studio-workflow.js';

const spec = (extra = {}) => ({ userId: 1, projectId: 'p1', jobType: 'studio.t', idempotencyKey: 'k1', ...extra });
const cleanup = () => { for (const k of Object.keys(HANDLERS)) delete HANDLERS[k]; };
const scope = { userId: 1, projectId: 'p1' };

test('enqueue is idempotent on the key', async () => {
  const db = createFakeStudioDb();
  const a = await enqueueJob({ db }, spec());
  const b = await enqueueJob({ db }, spec());
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.id, b.id);
  assert.equal(db.t.jobs.length, 1);
});

test('two claims never return the same job', async () => {
  const db = createFakeStudioDb();
  for (let i = 0; i < 4; i += 1) await enqueueJob({ db }, spec({ idempotencyKey: `k${i}` }));
  const [x, y] = await Promise.all([claimJobs({ db }, 'tok-a', 3), claimJobs({ db }, 'tok-b', 3)]);
  const ids = [...x, ...y].map((j) => j.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 4);
  assert.ok(x.every((j) => j.attempts === 1));
});

test('stale lease is released and re-claimable', async () => {
  const db = createFakeStudioDb();
  await enqueueJob({ db }, spec());
  await claimJobs({ db }, 'tok', 1);
  assert.equal(await releaseStaleJobs({ db }, 15), 0);
  db.t.jobs[0].locked_at = '2000-01-01 00:00:00';
  assert.equal(await releaseStaleJobs({ db }, 15), 1);
  assert.equal((await claimJobs({ db }, 'tok2', 1)).length, 1);
});

test('retry with backoff, then dead-letter and stage failed', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => { throw new Error('boom'); });
  const { run } = await startRun({ db }, scope);
  const delays = [];
  for (let i = 0; i < 3; i += 1) {
    const r = await runDueJobs({ db, limit: 3 });
    assert.equal(r.claimed, 1, `attempt ${i + 1}`);
    const job = db.t.jobs[0];
    if (i < 2) {
      assert.equal(job.status, 'pending');
      delays.push(Math.round((Date.parse(job.run_after.replace(' ', 'T') + 'Z') - Date.now()) / 1000));
      job.run_after = '2000-01-01 00:00:00';
    }
  }
  assert.ok(Math.abs(delays[0] - RETRY_BACKOFF_SECONDS[0]) <= 3);
  assert.ok(Math.abs(delays[1] - RETRY_BACKOFF_SECONDS[1]) <= 3);
  assert.equal(db.t.jobs[0].status, 'dead');
  assert.equal(db.t.stages[0].status, 'failed');
  assert.match(db.t.stages[0].error, /boom/);
  assert.equal(db.t.runs.find((r) => r.id === run.id).status, 'failed');
  assert.equal(db.t.runs[0].active_key, null);
  cleanup();
});

test('retryable:false dead-letters immediately; retryable:true (timeout) retries', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => { throw Object.assign(new Error('bad input'), { retryable: false }); });
  await startRun({ db }, scope);
  await runDueJobs({ db });
  assert.equal(db.t.jobs[0].status, 'dead');
  assert.equal(db.t.stages[0].status, 'failed');

  const db2 = createFakeStudioDb();
  registerHandler('studio.init', async () => { throw Object.assign(new Error('timeout'), { retryable: true }); });
  await startRun({ db: db2 }, scope);
  await runDueJobs({ db: db2 });
  assert.equal(db2.t.jobs[0].status, 'pending');
  cleanup();
});

test('a permanent failure in one topic does not block another', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', next: [{ jobType: 'studio.topic', topicId: 1 }, { jobType: 'studio.topic', topicId: 2 }] }));
  registerHandler('studio.topic', async (job) => {
    if (job.topic_id === 1) throw Object.assign(new Error('nope'), { retryable: false });
    return { outcome: 'done' };
  });
  await startRun({ db }, scope);
  await runDueJobs({ db, limit: 5 });
  await runDueJobs({ db, limit: 5 });
  const st = (id) => db.t.stages.find((s) => s.topic_id === id).status;
  assert.equal(st(1), 'failed');
  assert.equal(st(2), 'done');
  cleanup();
});

test('unknown job type dead-letters with a clear error', async () => {
  cleanup();
  const db = createFakeStudioDb();
  await startRun({ db }, scope);
  await runDueJobs({ db });
  assert.equal(db.t.jobs[0].status, 'dead');
  assert.match(db.t.jobs[0].last_error, /No handler registered for job type "studio\.init"/);
});

test('awaiting outcome marks the stage and run honestly (run stays active)', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'awaiting', message: 'No SERP provider configured' }));
  await startRun({ db }, scope);
  await runDueJobs({ db });
  assert.equal(db.t.stages[0].status, 'awaiting');
  assert.equal(db.t.runs[0].status, 'awaiting');
  assert.equal(db.t.runs[0].active_key, '1:p1');
  cleanup();
});

test('paused run jobs are not claimed; resume restores; cancel stops', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', next: [{ jobType: 'studio.next' }] }));
  registerHandler('studio.next', async () => ({ outcome: 'done' }));
  await startRun({ db }, scope);
  await pauseRun({ db }, scope);
  assert.equal((await runDueJobs({ db })).claimed, 0);
  await resumeRun({ db }, scope);
  assert.equal((await runDueJobs({ db })).claimed, 1);
  await cancelRun({ db }, scope);
  assert.equal(db.t.jobs.find((j) => j.job_type === 'studio.next').status, 'cancelled');
  assert.equal((await runDueJobs({ db })).claimed, 0);
  assert.equal(db.t.runs[0].active_key, null);
  cleanup();
});

test('cancel while a job runs: it finishes its call, enqueues nothing more', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => {
    await cancelRun({ db }, scope);
    return { outcome: 'done', next: [{ jobType: 'studio.next' }] };
  });
  await startRun({ db }, scope);
  await runDueJobs({ db });
  assert.equal(db.t.jobs.length, 1);
  assert.equal(db.t.stages[0].status, 'cancelled');
  assert.equal(db.t.runs[0].status, 'cancelled');
  cleanup();
});

test('claimJobs retries once on deadlock / lock wait timeout, then surfaces', async () => {
  for (const code of ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']) {
    const base = createFakeStudioDb();
    await enqueueJob({ db: base }, spec());
    let fails = 1;
    const db = { ...base, update: async (sql, p) => { if (/status = 'running', locked_at/.test(sql) && fails-- > 0) throw Object.assign(new Error(code), { code }); return base.update(sql, p); } };
    assert.equal((await claimJobs({ db }, 'tok', 1)).length, 1);
  }
  const bad = { ...createFakeStudioDb(), update: async () => { throw Object.assign(new Error('d'), { code: 'ER_LOCK_DEADLOCK' }); } };
  await assert.rejects(() => claimJobs({ db: bad }, 'tok', 1), /d/);
});

test('handler resultRef object is stored as JSON on the stage; oversize becomes a truncated marker', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', resultRef: { profile: true, pages: 12 } }));
  await startRun({ db }, scope);
  await runDueJobs({ db });
  assert.deepEqual(JSON.parse(db.t.stages[0].result_ref), { profile: true, pages: 12 });

  const db2 = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', resultRef: { big: 'x'.repeat(400) } }));
  await startRun({ db: db2 }, scope);
  await runDueJobs({ db: db2 });
  assert.deepEqual(JSON.parse(db2.t.stages[0].result_ref), { truncated: true });
  cleanup();
});

test('chain mode: follow-up jobs enqueued during a tick run in the same tick (no one-minute wait per stage)', async () => {
  cleanup();
  const db = createFakeStudioDb();
  const order = [];
  registerHandler('studio.init', async (job) => { order.push('init'); return { outcome: 'done', next: [{ jobType: 'studio.crawl', stage: 'crawl', payload: {} }] }; });
  registerHandler('studio.crawl', async () => { order.push('crawl'); return { outcome: 'done', next: [{ jobType: 'studio.profile', stage: 'profile', payload: {} }] }; });
  registerHandler('studio.profile', async () => { order.push('profile'); return { outcome: 'done' }; });
  await startRun({ db }, scope);
  const single = await runDueJobs({ db, limit: 3 });
  assert.deepEqual(order, ['init']);                 // default behaviour unchanged: one batch per tick
  assert.equal(single.claimed, 1);

  order.length = 0;
  const chained = await runDueJobs({ db, limit: 3, chain: true });
  assert.deepEqual(order, ['crawl', 'profile']);     // chained: the rest of the pipeline drains in one tick
  assert.equal(chained.claimed, 2);
  assert.equal(chained.completed, 2);
});

test('chain mode stops at the time limit and never spins', async () => {
  cleanup();
  const db = createFakeStudioDb();
  let n = 0;
  // every job enqueues another one, forever
  registerHandler('studio.init', async () => { n += 1; return { outcome: 'done', next: [{ jobType: 'studio.init', stage: 'init', payload: {}, idempotencyKey: `loop-${n}` }] }; });
  await startRun({ db }, scope);
  const res = await runDueJobs({ db, limit: 3, chain: true, deadlineMs: 50 });
  assert.ok(res.claimed >= 1 && res.claimed < 100000, `bounded (${res.claimed})`);
});

test("a DeepSeek billing/key failure pauses the run with the provider message instead of failing every stage", async () => {
  cleanup();
  const db = createFakeStudioDb();
  const { StudioAiError } = await import("../functions/_lib/studio-ai.js");
  let calls = 0;
  registerHandler("studio.init", async () => ({ outcome: "done", next: [{ jobType: "studio.topic", topicId: 1 }, { jobType: "studio.topic", topicId: 2 }] }));
  registerHandler("studio.topic", async () => {
    calls += 1;
    throw new StudioAiError("upstream", "DeepSeek API error 402: Insufficient Balance", { retryable: false, status: 402 });
  });
  await startRun({ db }, scope);
  await runDueJobs({ db, limit: 5, chain: true });
  const run = db.t.runs[0];
  assert.equal(run.status, "paused");
  assert.match(run.last_error, /DeepSeek.*Insufficient Balance.*Resume/);
  assert.equal(calls, 1, "no further jobs may burn through the broken account");
  assert.ok(db.t.stages.filter((s) => s.stage === "topic").every((s) => s.status === "pending"), "stages stay resumable, not failed");
  assert.ok(db.t.jobs.filter((j) => j.job_type === "studio.topic").every((j) => j.status === "pending"));
  cleanup();
});
