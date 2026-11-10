import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSyncJobsRequest } from '../functions/api/sync/jobs.js';
import { handleSyncRequest } from '../functions/api/sync/index.js';

const TOKEN = 'sched-secret-token-123';
const jobsReq = (headers = {}) => new Request('http://x/api/sync/jobs', { method: 'POST', headers, body: '{}' });

test('tick: 503 when token unset', async () => {
  const res = await handleSyncJobsRequest({ request: jobsReq(), env: {} }, {});
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'Sync scheduler is not configured.' });
});

test('tick: 401 missing and wrong token, no token in body', async () => {
  for (const h of [{}, { 'x-sync-scheduler-token': 'wrong-token-xxxxxxx' }]) {
    const res = await handleSyncJobsRequest({ request: jobsReq(h), env: { SYNC_SCHEDULER_TOKEN: TOKEN } }, {});
    assert.equal(res.status, 401);
    assert.ok(!(await res.text()).includes(TOKEN));
  }
});

test('tick: accepts header and bearer token', async () => {
  for (const h of [{ 'x-sync-scheduler-token': TOKEN }, { authorization: `Bearer ${TOKEN}` }]) {
    const res = await handleSyncJobsRequest(
      { request: jobsReq(h), env: { SYNC_SCHEDULER_TOKEN: TOKEN } },
      { runSyncTick: async () => ({ claimed: 0, results: [] }) }
    );
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).claimed, 0);
  }
});

test('tick: failure returns generic 500 without details', async () => {
  const orig = console.error; console.error = () => {};
  try {
    const res = await handleSyncJobsRequest(
      { request: jobsReq({ 'x-sync-scheduler-token': TOKEN }), env: { SYNC_SCHEDULER_TOKEN: TOKEN } },
      { runSyncTick: async () => { throw new Error(`secret ${TOKEN}`); } }
    );
    assert.equal(res.status, 500);
    assert.ok(!(await res.text()).includes(TOKEN));
  } finally { console.error = orig; }
});

// ---- user API ----
const okSettings = { enabled: false, frequency: 'daily', mode: 'incremental', gscEnabled: true, timezone: 'UTC', integrations: [] };
function mk(over = {}) {
  const calls = { save: [], claim: [], run: [] };
  const store = {
    getSyncSettings: async (u, p) => (u === 'A' && p === 'p1' ? { ...okSettings } : null),
    saveSyncSettings: async (u, p, s) => { calls.save.push(s); return { ok: true, settings: s }; },
    mergeSyncSettings: (a, b) => ({ ...a, ...b }),
    listRuns: async () => ({ runs: [{ id: 1, user_id: 'A' }], sources: [] }),
    claimProjectNow: async (u, p, t) => { calls.claim.push(t); return true; },
    ...over.store
  };
  const deps = {
    verifyAccessToken: async () => ({ uid: over.uid || 'A' }),
    store,
    runProjectSync: async (e, a) => { calls.run.push(a); return { runId: 1, status: 'completed' }; },
    ...over.deps
  };
  return { deps, calls };
}
const req = (method, body, qs = '') =>
  new Request(`http://x/api/sync${qs}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

test('GET returns settings, runs, sources', async () => {
  const { deps } = mk();
  const res = await handleSyncRequest({ request: req('GET', null, '?projectId=p1'), env: {} }, deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.settings && body.runs && body.sources);
  assert.equal(body.runs[0].user_id, undefined);
});

test('GET other user project => 404', async () => {
  const { deps } = mk({ uid: 'B' });
  const res = await handleSyncRequest({ request: req('GET', null, '?projectId=p1'), env: {} }, deps);
  assert.equal(res.status, 404);
});

test('GET without session => 401', async () => {
  const { deps } = mk({ deps: { verifyAccessToken: async () => { const e = new Error('Unauthorized'); e.status = 401; throw e; } } });
  const res = await handleSyncRequest({ request: req('GET', null, '?projectId=p1'), env: {} }, deps);
  assert.equal(res.status, 401);
});

test('PUT merges onto existing and saves', async () => {
  const { deps, calls } = mk();
  const res = await handleSyncRequest({ request: req('PUT', { projectId: 'p1', settings: { frequency: '6h' } }), env: {} }, deps);
  assert.equal(res.status, 200);
  assert.equal(calls.save[0].frequency, '6h');
  assert.equal(calls.save[0].timezone, 'UTC');
});

test('PUT validation failure => 400', async () => {
  const { deps } = mk({ store: { saveSyncSettings: async () => ({ ok: false, errors: ['customIntervalMinutes must be at least 60'] }) } });
  const res = await handleSyncRequest({ request: req('PUT', { projectId: 'p1', settings: { frequency: 'custom', customIntervalMinutes: 30 } }), env: {} }, deps);
  assert.equal(res.status, 400);
});

test('PUT other user => 404', async () => {
  const { deps } = mk({ uid: 'B' });
  const res = await handleSyncRequest({ request: req('PUT', { projectId: 'p1', settings: {} }), env: {} }, deps);
  assert.equal(res.status, 404);
});

test('POST run while leased => 409', async () => {
  const { deps, calls } = mk({ store: { claimProjectNow: async () => false } });
  const res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run' }), env: {} }, deps);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'A sync is already running for this project.' });
  assert.equal(calls.run.length, 0);
});

test('POST run => 202 without awaiting, token reused, defaults', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const started = [];
  const { deps, calls } = mk({ deps: { runProjectSync: async (e, a) => { started.push(a); await gate; return {}; } } });
  const res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run', scope: 'gsc' }), env: {} }, deps);
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { queued: true, scope: 'gsc', mode: 'incremental' });
  assert.equal(started[0].trigger, 'manual');
  assert.equal(started[0].token, calls.claim[0]);
  release();
});

test('POST run other user => 404, never claims', async () => {
  const { deps, calls } = mk({ uid: 'B' });
  const res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run' }), env: {} }, deps);
  assert.equal(res.status, 404);
  assert.equal(calls.claim.length, 0);
});

test('POST invalid scope/mode/action => 400', async () => {
  for (const b of [{ action: 'run', scope: 'x' }, { action: 'run', mode: 'x' }, { action: 'nope' }]) {
    const { deps } = mk();
    const res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', ...b }), env: {} }, deps);
    assert.equal(res.status, 400);
  }
});

test('tick: configureDb called only after auth passes', async () => {
  let n = 0;
  const d = { configureDb: () => { n += 1; }, runSyncTick: async () => ({ claimed: 0, results: [] }) };
  await handleSyncJobsRequest({ request: jobsReq(), env: {} }, d);
  await handleSyncJobsRequest({ request: jobsReq({ 'x-sync-scheduler-token': 'bad' }), env: { SYNC_SCHEDULER_TOKEN: TOKEN } }, d);
  assert.equal(n, 0);
  await handleSyncJobsRequest({ request: jobsReq({ 'x-sync-scheduler-token': TOKEN }), env: { SYNC_SCHEDULER_TOKEN: TOKEN } }, d);
  assert.equal(n, 1);
});

test('POST run with no applicable source => 422, no claim', async () => {
  const { deps, calls } = mk({ store: { getSyncSettings: async () => ({ ...okSettings, gscEnabled: false }) } });
  const res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run' }), env: {} }, deps);
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { error: 'No sync source is enabled for this scope.' });
  assert.equal(calls.claim.length, 0);
});
