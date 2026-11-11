import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { startRun, retryStage, getRun, cancelRun } from '../functions/_lib/studio-workflow.js';
import { HANDLERS, registerHandler, runDueJobs } from '../functions/_lib/studio-jobs.js';

const scope = { userId: 1, projectId: 'p1' };
const cleanup = () => { for (const k of Object.keys(HANDLERS)) delete HANDLERS[k]; };

test('starting a run twice returns the same active run and one init job', async () => {
  const db = createFakeStudioDb();
  const a = await startRun({ db }, scope);
  const b = await startRun({ db }, scope);
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.run.id, b.run.id);
  assert.equal(db.t.runs.length, 1);
  assert.equal(db.t.jobs.length, 1);
  assert.equal(db.t.runs[0].active_key, '1:p1');
  assert.equal(db.t.jobs[0].job_type, 'studio.init');
});

test('a new run can start after the previous one was cancelled', async () => {
  const db = createFakeStudioDb();
  await startRun({ db }, scope);
  await cancelRun({ db }, scope);
  const b = await startRun({ db }, scope);
  assert.equal(b.created, true);
  assert.equal(db.t.runs.length, 2);
});

test('run completes when all stages are done; getRun returns stages and logs', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', message: 'initialised' }));
  await startRun({ db }, scope);
  await runDueJobs({ db });
  const data = await getRun({ db }, scope);
  assert.equal(data.run.status, 'completed');
  assert.equal(data.stages[0].status, 'done');
  assert.ok(data.logs.some((l) => l.message === 'initialised'));
  assert.equal(db.t.runs[0].active_key, null);
  cleanup();
});

test('retryStage re-opens a failed run and re-runs the stage', async () => {
  cleanup();
  const db = createFakeStudioDb();
  let fail = true;
  registerHandler('studio.init', async () => {
    if (fail) throw Object.assign(new Error('x'), { retryable: false });
    return { outcome: 'done' };
  });
  await startRun({ db }, scope);
  await runDueJobs({ db });
  assert.equal(db.t.runs[0].status, 'failed');
  fail = false;
  await retryStage({ db }, { ...scope, stage: 'init' });
  assert.equal(db.t.runs[0].status, 'queued');
  await runDueJobs({ db });
  assert.equal(db.t.runs[0].status, 'completed');
  await assert.rejects(() => retryStage({ db }, { ...scope, stage: 'init' }), (e) => e.status === 409);
  cleanup();
});

test('getRun is scoped by user and project', async () => {
  const db = createFakeStudioDb();
  await startRun({ db }, scope);
  assert.equal(await getRun({ db }, { userId: 2, projectId: 'p1' }), null);
});

test('failed stage with blocked downstream reads failed, not awaiting', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', next: [{ jobType: 'studio.a' }, { jobType: 'studio.b' }] }));
  registerHandler('studio.a', async () => { throw Object.assign(new Error('x'), { retryable: false }); });
  registerHandler('studio.b', async () => ({ outcome: 'blocked', message: 'needs a' }));
  await startRun({ db }, scope);
  await runDueJobs({ db, limit: 5 });
  await runDueJobs({ db, limit: 5 });
  assert.equal(db.t.runs[0].status, 'failed');
  assert.equal(db.t.runs[0].active_key, null);
  cleanup();
});

test('an awaiting-integration stage keeps the run awaiting even with a failed stage', async () => {
  cleanup();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', next: [{ jobType: 'studio.a' }, { jobType: 'studio.b' }] }));
  registerHandler('studio.a', async () => { throw Object.assign(new Error('x'), { retryable: false }); });
  registerHandler('studio.b', async () => ({ outcome: 'awaiting', message: 'no SERP' }));
  await startRun({ db }, scope);
  await runDueJobs({ db, limit: 5 });
  await runDueJobs({ db, limit: 5 });
  assert.equal(db.t.runs[0].status, 'awaiting');
  cleanup();
});

test('startRun self-heals a missing init job on the duplicate path', async () => {
  const db = createFakeStudioDb();
  const a = await startRun({ db }, scope);
  db.t.jobs.length = 0; db.t.stages.length = 0; // crash between run insert and job insert
  const b = await startRun({ db }, scope);
  assert.equal(b.created, false);
  assert.equal(b.run.id, a.run.id);
  assert.equal(db.t.jobs.length, 1);
  await startRun({ db }, scope);
  assert.equal(db.t.jobs.length, 1);
});
