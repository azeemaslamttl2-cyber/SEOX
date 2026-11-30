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
    listRuns: async () => ({ runs: [{ id: 1, user_id: 'A' }], sources: [] }),
    claimProjectNow: async (u, p, t) => { calls.claim.push(t); return true; },
    listLatestSources: async (u, p) => [{ id: 9, run_id: 3, source: 'gsc', status: 'completed', started_at: '2026-03-04T05:06:07.000Z' }],
    listOverview: async (u, o) => { calls.overview = { u, o }; return u === 'A' ? [{ project_id: 'p1', user_id: 'A', crawl_stats: { total: 0, byState: {} } }] : []; },
    countOverview: async (u, filters) => { calls.count = { u, filters }; return u === 'A' ? 73 : 0; },
    setPaused: async (u, p, paused, reason) => {
      calls.pause = { u, p, paused, reason };
      return u === 'A' && p === 'p1' ? { ok: true, settings: { enabled: !paused } } : { ok: false, errors: ['Project not found'] };
    },
    ...over.store
  };
  const deps = {
    verifyAccessToken: async () => ({ uid: over.uid || 'A' }),
    store,
    crawlStore: {
      crawlStats: async () => ({ total: 2, byState: { new: 2 }, lastCrawledAt: null }),
      listPages: async (u, p, o) => { calls.pages = { u, p, o }; return [{ id: 1, user_id: u, url: 'https://a.com/' }]; },
      ...over.crawlStore
    },
    runProjectSync: async (e, a) => { calls.run.push(a); return { runId: 1, status: 'completed' }; },
    ...over.deps
  };
  return { deps, calls };
}
const req = (method, body, qs = '') =>
  new Request(`http://x/api/sync${qs}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

const twoModules = { eeat: { enabled: true, frequency: 'daily', startAt: '2030-01-01T09:00:00Z' }, w3c: { enabled: false, frequency: 'daily', startAt: null } };

test('PUT merges one module change without touching the others or its other fields', async () => {
  const { deps, calls } = mk({ store: { getSyncSettings: async () => ({ timezone: 'UTC', frequency: 'daily', modules: twoModules }) } });
  const res = await handleSyncRequest({ request: req('PUT', { projectId: 'p1', settings: { modules: { eeat: { frequency: 'weekly' } } } }), env: {} }, deps);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.save[0].modules, { eeat: { ...twoModules.eeat, frequency: 'weekly' }, w3c: twoModules.w3c });
});

test('PUT without modules does not resend the saved ones, so older callers still apply', async () => {
  const { deps, calls } = mk({ store: { getSyncSettings: async () => ({ timezone: 'UTC', frequency: 'daily', modules: twoModules }) } });
  await handleSyncRequest({ request: req('PUT', { projectId: 'p1', settings: { frequency: 'weekly' } }), env: {} }, deps);
  assert.equal(calls.save[0].modules, undefined);
});

test('POST run of a module also runs the sources that belong to it', async () => {
  const { deps, calls } = mk();
  await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run', scope: 'gsc' }), env: {} }, deps);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.run[0].withFollowers, true);
});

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

test('GET existing also returns crawlStats', async () => {
  const { deps } = mk();
  const body = await (await handleSyncRequest({ request: req('GET', null, '?projectId=p1'), env: {} }, deps)).json();
  assert.equal(body.crawlStats.total, 2);
});

test('GET overview: scoped to caller, bounded paging, filters, user_id stripped', async () => {
  const { deps, calls } = mk();
  const res = await handleSyncRequest({ request: req('GET', null, '?view=overview&limit=9999&offset=-5&status=failed&automation=on&mode=full&failed=1'), env: {} }, deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.projects[0].user_id, undefined);
  assert.equal(body.total, 73);
  assert.deepEqual(calls.count, { u: 'A', filters: { status: 'failed', automation: 'on', mode: 'full', failed: true } });
  assert.deepEqual(calls.overview, { u: 'A', o: { limit: 200, offset: 0, status: 'failed', automation: 'on', mode: 'full', failed: true } });
  const other = mk({ uid: 'B' });
  const b2 = await (await handleSyncRequest({ request: req('GET', null, '?view=overview'), env: {} }, other.deps)).json();
  assert.deepEqual(b2.projects, []);
  assert.equal(other.calls.overview.o.limit, 50);
});

test('GET overview: unknown status filter => 400', async () => {
  const { deps } = mk({ store: { listOverview: async () => { const e = new Error('status must be one of: x'); e.status = 400; throw e; } } });
  const res = await handleSyncRequest({ request: req('GET', null, '?view=overview&status=bogus'), env: {} }, deps);
  assert.equal(res.status, 400);
});

test('GET pages: returns pages and stats; other user => 404; bad state => 400', async () => {
  const { deps, calls } = mk();
  const res = await handleSyncRequest({ request: req('GET', null, '?projectId=p1&view=pages&state=new&limit=10&offset=20'), env: {} }, deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.pages[0].user_id, undefined);
  assert.equal(body.stats.total, 2);
  assert.deepEqual(calls.pages.o, { state: 'new', limit: 10, offset: 20 });
  const b = mk({ uid: 'B' });
  assert.equal((await handleSyncRequest({ request: req('GET', null, '?projectId=p1&view=pages'), env: {} }, b.deps)).status, 404);
  assert.equal((await handleSyncRequest({ request: req('GET', null, '?projectId=p1&view=pages&state=zzz'), env: {} }, deps)).status, 400);
});

test('PUT pause true/false calls setPaused; foreign project 404; non-boolean 400', async () => {
  const { deps, calls } = mk();
  let res = await handleSyncRequest({ request: req('PUT', { projectId: 'p1', pause: true }), env: {} }, deps);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.pause, { u: 'A', p: 'p1', paused: true, reason: 'Paused by user' });
  assert.equal(calls.save.length, 0);
  res = await handleSyncRequest({ request: req('PUT', { projectId: 'p1', pause: false }), env: {} }, deps);
  assert.equal((await res.json()).settings.enabled, true);
  const b = mk({ uid: 'B' });
  assert.equal((await handleSyncRequest({ request: req('PUT', { projectId: 'p1', pause: true }), env: {} }, b.deps)).status, 404);
  assert.equal((await handleSyncRequest({ request: req('PUT', { projectId: 'p1', pause: 'yes' }), env: {} }, deps)).status, 400);
});

test('POST run accepts crawl/pagespeed scope, bypasses flag; 422 when nothing applies; bad scope 400', async () => {
  const { deps } = mk();
  let res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run', scope: 'crawl' }), env: {} }, deps);
  assert.equal(res.status, 202);
  res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run', scope: 'pagespeed' }), env: {} }, deps);
  assert.equal(res.status, 202);
  res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run', scope: 'keywords' }), env: {} }, deps);
  assert.equal(res.status, 202);
  res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run', scope: 'bogus' }), env: {} }, deps);
  assert.equal(res.status, 400);
  const none = mk({ store: { getSyncSettings: async () => ({ ...okSettings, gscEnabled: false, crawlEnabled: false }) } });
  res = await handleSyncRequest({ request: req('POST', { projectId: 'p1', action: 'run', scope: 'all' }), env: {} }, none.deps);
  assert.equal(res.status, 422);
});

test('tick: body limit is clamped to exactly 1', async () => {
  for (const body of ['{}', '{"limit":10}', '{"limit":0}', '{"limit":"5"}']) {
    let got;
    const res = await handleSyncJobsRequest(
      { request: new Request('http://x/api/sync/jobs', { method: 'POST', headers: { 'x-sync-scheduler-token': TOKEN }, body }), env: { SYNC_SCHEDULER_TOKEN: TOKEN } },
      { runSyncTick: async (e, o) => { got = o; return { claimed: 0, results: [] }; }, configureDb: () => {} }
    );
    assert.equal(res.status, 200);
    assert.equal(got.limit, 1);
  }
});

test('GET project returns latestSources', async () => {
  const { deps } = mk();
  const body = await (await handleSyncRequest({ request: req('GET', null, '?projectId=p1'), env: {} }, deps)).json();
  assert.equal(body.latestSources[0].source, 'gsc');
});
