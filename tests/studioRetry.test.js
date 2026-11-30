import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, registerHandler, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { startRun, retryStage, enqueueStageJob, jobKey } from '../functions/_lib/studio-workflow.js';
import { enqueueJob } from '../functions/_lib/studio-job-store.js';
import { setTopicsApproval } from '../functions/_lib/studio-topics.js';

const scope = { userId: 1, projectId: 'p1' };
const clear = () => { for (const k of Object.keys(HANDLERS)) delete HANDLERS[k]; };
const due = (db) => db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
const stage = (db, s, topic = 0) => db.t.stages.find((x) => x.stage === s && x.topic_key === topic);
const fastTick = async (db, n = 6) => { for (let i = 0; i < n; i += 1) { due(db); await runDueJobs({ db, limit: 3 }); } };

test('enqueueJob revive re-opens dead/failed rows only', async () => {
  const db = createFakeStudioDb();
  const spec = { userId: 1, projectId: 'p1', jobType: 'studio.x', idempotencyKey: 'k1' };
  await enqueueJob({ db }, spec);
  const row = db.t.jobs[0];
  for (const [from, expect] of [['dead', 'pending'], ['failed', 'pending'], ['done', 'done'], ['running', 'running'], ['pending', 'pending']]) {
    Object.assign(row, { status: from, attempts: 3, last_error: 'boom' });
    const res = await enqueueJob({ db }, { ...spec, revive: true });
    assert.equal(res.created, false);
    assert.equal(row.status, expect, from);
    assert.equal(row.attempts, ['dead', 'failed'].includes(from) ? 0 : 3);
  }
  Object.assign(row, { status: 'dead' });
  await enqueueJob({ db }, spec); // no revive flag: stays dead
  assert.equal(row.status, 'dead');
});

test('retryStage revives a dead continuation slice (:research) and the stage completes', async () => {
  clear();
  const db = createFakeStudioDb();
  let fail = true;
  registerHandler('studio.init', async () => ({ outcome: 'done' }));
  registerHandler('studio.competitors', async (job) => ({ outcome: 'done', next: [{ jobType: 'studio.topic_research', stage: 'competitors', topicId: job.topic_id, idempotencyKey: `${jobKey(job.run_id, 'competitors', job.topic_id)}:research` }] }));
  registerHandler('studio.topic_research', async () => { if (fail) { throw Object.assign(new Error('ai invalid'), { retryable: false }); } return { outcome: 'done' }; });
  const { run } = await startRun({ db }, scope);
  await enqueueStageJob({ db }, run, { jobType: 'studio.competitors', stage: 'competitors', topicId: 5 });
  await fastTick(db);
  assert.equal(stage(db, 'competitors', 5).status, 'failed');
  assert.equal(db.t.jobs.find((j) => /:research$/.test(j.idempotency_key)).status, 'dead');
  fail = false;
  await retryStage({ db }, { ...scope, runId: run.id, stage: 'competitors', topicId: 5 });
  assert.equal(db.t.jobs.find((j) => /:research$/.test(j.idempotency_key)).status, 'pending');
  await fastTick(db);
  assert.equal(stage(db, 'competitors', 5).status, 'done');
  assert.equal(db.t.runs[0].status, 'completed');
  assert.equal(db.t.jobs.filter((j) => /:research$/.test(j.idempotency_key)).length, 1);
  clear();
});

test('retryStage re-runs an awaiting slice whose job finished done (no_key)', async () => {
  clear();
  const db = createFakeStudioDb();
  let key = false;
  registerHandler('studio.init', async () => ({ outcome: 'done', next: [{ jobType: 'studio.topics', stage: 'topics', idempotencyKey: `${jobKey(1, 'topics', 0)}:s1` }] }));
  registerHandler('studio.topics', async () => (key ? { outcome: 'done' } : { outcome: 'awaiting', message: 'no key' }));
  const { run } = await startRun({ db }, scope);
  await fastTick(db);
  assert.equal(stage(db, 'topics').status, 'awaiting');
  assert.equal(db.t.runs[0].status, 'awaiting');
  key = true;
  await retryStage({ db }, { ...scope, runId: run.id, stage: 'topics' });
  await fastTick(db);
  assert.equal(stage(db, 'topics').status, 'done');
  assert.equal(db.t.runs[0].status, 'completed');
  clear();
});

test('a handler re-running after a retry revives its dead next job instead of stalling', async () => {
  clear();
  const db = createFakeStudioDb();
  registerHandler('studio.init', async () => ({ outcome: 'done', next: [{ jobType: 'studio.crawl', stage: 'crawl', idempotencyKey: 'studio:1:crawl:0:s2' }] }));
  await startRun({ db }, scope);
  await fastTick(db, 1);
  db.t.jobs.find((j) => j.idempotency_key === 'studio:1:crawl:0:s2').status = 'dead';
  db.t.jobs[0].status = 'pending'; // init re-runs (e.g. revived) and re-enqueues the same next key
  await fastTick(db, 1);
  const rows = db.t.jobs.filter((j) => j.idempotency_key === 'studio:1:crawl:0:s2');
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].status, 'dead');
  clear();
});

// ---- reject -> approve (topics table modelled by a thin wrapper over the fake db) ----
function withTopics(db, topics) {
  const handle = (kind) => async (sql, p = []) => {
    const q = String(sql).replace(/\s+/g, ' ');
    if (/^SELECT \* FROM studio_topics WHERE id IN/.test(q)) return topics.filter((t) => p.slice(0, -2).map(Number).includes(t.id));
    if (/^UPDATE studio_topics SET approval = \?/.test(q)) {
      const ids = p.slice(2, -2).map(Number);
      topics.forEach((t) => { if (ids.includes(t.id)) t.approval = p[0]; });
      return { affectedRows: ids.length };
    }
    return db[kind](sql, p);
  };
  return { query: handle('query'), queryOne: async (s, p) => (await handle('query')(s, p))?.[0] ?? null, insert: (s, p) => db.insert(s, p), update: handle('update'), t: db.t };
}

for (const claimed of [false, true]) {
  test(`reject then approve ${claimed ? 'after' : 'before'} the competitors job was claimed still processes the topic`, async () => {
    clear();
    const base = createFakeStudioDb();
    const topics = [{ id: 7, user_id: 1, project_id: 'p1', approval: 'proposed' }];
    const db = withTopics(base, topics);
    const processed = [];
    registerHandler('studio.init', async () => ({ outcome: 'done' }));
    registerHandler('studio.competitors', async (job) => {
      const t = topics.find((x) => x.id === Number(job.topic_id));
      if (t.approval === 'rejected') return { outcome: 'done', skipped: 'rejected', message: 'rejected; skipping' };
      processed.push(Number(job.topic_id));
      return { outcome: 'done' };
    });
    const { run } = await startRun({ db: base }, scope);
    await fastTick(base, 1); // init
    await setTopicsApproval({ db, userId: 1, projectId: 'p1', ids: [7], approval: 'approved', run });
    await setTopicsApproval({ db, userId: 1, projectId: 'p1', ids: [7], approval: 'rejected', run });
    if (claimed) {
      await fastTick(base, 2);
      assert.equal(processed.length, 0);
      const j = base.t.jobs.find((x) => x.job_type === 'studio.competitors');
      assert.equal(j.status, 'done');
      assert.equal(j.last_error, 'skipped:rejected');
      assert.equal(base.t.runs[0].status, 'completed');
    }
    const res = await setTopicsApproval({ db, userId: 1, projectId: 'p1', ids: [7], approval: 'approved', run });
    assert.equal(res.updated, 1);
    await fastTick(base, 3);
    assert.deepEqual(processed, [7]);
    assert.equal(base.t.jobs.filter((x) => x.job_type === 'studio.competitors').length, 1);
    assert.equal(stage(base, 'competitors', 7).status, 'done');
    assert.equal(base.t.runs[0].status, 'completed');
    clear();
  });
}
