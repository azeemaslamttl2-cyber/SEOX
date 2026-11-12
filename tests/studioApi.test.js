import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { handleStudioRunsRequest } from '../functions/api/studio/runs.js';
import { handleStudioJobsRequest } from '../functions/api/studio/jobs.js';
import { assertProjectAccess } from '../functions/_lib/studio-access.js';

const authed = async () => ({ uid: '1' });
const unauth = async () => { const e = new Error('Unauthorized'); e.status = 401; throw e; };
const req = (method, path, body, headers = {}) => new Request(`http://x${path}`, {
  method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined
});

test('runs: 401 without a session', async () => {
  const res = await handleStudioRunsRequest({ request: req('GET', '/api/studio/runs?projectId=p1'), env: {} }, { db: createFakeStudioDb(), requireUser: unauth });
  assert.equal(res.status, 401);
});

test('runs: foreign / unknown project is 404 for GET and POST', async () => {
  const db = createFakeStudioDb();
  for (const r of [req('GET', '/api/studio/runs?projectId=other'), req('POST', '/api/studio/runs?projectId=other', { action: 'start' })]) {
    const res = await handleStudioRunsRequest({ request: r, env: {} }, { db, requireUser: authed });
    assert.equal(res.status, 404);
  }
  assert.equal(db.t.runs.length, 0);
});

test('runs: start twice returns the same run; GET shows stages; validation', async () => {
  const db = createFakeStudioDb();
  const call = (r) => handleStudioRunsRequest({ request: r, env: {} }, { db, requireUser: authed });
  const a = await call(req('POST', '/api/studio/runs?projectId=p1', { action: 'start' }));
  const b = await call(req('POST', '/api/studio/runs?projectId=p1', { action: 'start' }));
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal((await a.json()).run.id, (await b.json()).run.id);
  const g = await (await call(req('GET', '/api/studio/runs?projectId=p1'))).json();
  assert.equal(g.stages[0].stage, 'init');
  const paused = await (await call(req('POST', '/api/studio/runs?projectId=p1', { action: 'pause' }))).json();
  assert.equal(paused.run.status, 'paused');
  assert.equal((await call(req('POST', '/api/studio/runs?projectId=p1', { action: 'explode' }))).status, 400);
  assert.equal((await call(req('GET', '/api/studio/runs'))).status, 400);
});

test('runs: GET with no run yields run:null', async () => {
  const res = await handleStudioRunsRequest({ request: req('GET', '/api/studio/runs?projectId=p1'), env: {} }, { db: createFakeStudioDb(), requireUser: authed });
  assert.deepEqual(await res.json(), { run: null, stages: [], logs: [] });
});

test('jobs: 503 when token unset, 401 bad/missing token, 200 good token', async () => {
  const deps = { configureDb: () => {}, runDueJobs: async () => ({ claimed: 0 }) };
  const post = (env, headers) => handleStudioJobsRequest({ request: req('POST', '/api/studio/jobs', null, headers), env }, deps);
  assert.equal((await post({}, {})).status, 503);
  assert.equal((await post({ STUDIO_SCHEDULER_TOKEN: 'secret' }, {})).status, 401);
  assert.equal((await post({ STUDIO_SCHEDULER_TOKEN: 'secret' }, { 'x-studio-scheduler-token': 'wrong!' })).status, 401);
  assert.equal((await post({ STUDIO_SCHEDULER_TOKEN: 'secret' }, { 'x-studio-scheduler-token': 'secret' })).status, 200);
  assert.equal((await post({ STUDIO_SCHEDULER_TOKEN: 'secret' }, { authorization: 'Bearer secret' })).status, 200);
  const get = await handleStudioJobsRequest({ request: req('GET', '/api/studio/jobs'), env: {} }, deps);
  assert.equal(get.status, 405);
});

test('assertProjectAccess throws StudioError 404', async () => {
  const db = createFakeStudioDb();
  await assertProjectAccess(db, 1, 'p1');
  await assert.rejects(() => assertProjectAccess(db, 2, 'p1'), (e) => e.status === 404 && e.name === 'StudioError');
});

test('runs: start / resume / retry kick the job runner at once; read-only and stopping actions do not', async () => {
  const db = createFakeStudioDb();
  const kicks = [];
  const call = (r) => handleStudioRunsRequest({ request: r, env: {} }, { db, requireUser: authed, kickJobs: (info) => kicks.push(info.action) });
  await call(req('GET', '/api/studio/runs?projectId=p1'));
  await call(req('POST', '/api/studio/runs?projectId=p1', { action: 'start' }));
  await call(req('POST', '/api/studio/runs?projectId=p1', { action: 'pause' }));
  assert.deepEqual(kicks, ['start'], 'GET and pause must not kick');
  await call(req('POST', '/api/studio/runs?projectId=p1', { action: 'resume' }));
  assert.deepEqual(kicks, ['start', 'resume']);
});

test('runs: a failing kick never fails the request', async () => {
  const db = createFakeStudioDb();
  const res = await handleStudioRunsRequest({ request: req('POST', '/api/studio/runs?projectId=p1', { action: 'start' }), env: {} },
    { db, requireUser: authed, kickJobs: () => { throw new Error('boom'); } });
  assert.equal(res.status, 201);
});
