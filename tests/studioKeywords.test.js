import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import { getKeywordContext } from '../functions/_lib/studio-keywords.js';
import '../functions/_lib/studio-handlers.js';

const ALL = [
  { keyword: 'running shoes', clicks: 10, impressions: 100, position: 5, ctr: 10, isBranded: false, kinds: ['new'] },
  { keyword: 'acme store', clicks: 5, impressions: 50, position: 1, ctr: 10, isBranded: true, kinds: [] }
];
// The fake service mimics the server: default relevance never returns irrelevant rows.
function fakeService() {
  const rows = (kind) => ({ rows: kind === 'all' ? ALL : kind === 'new' ? [ALL[0]] : [], total: kind === 'all' ? 2 : kind === 'new' ? 1 : 0 });
  return {
    listKeywords: async (u, p, kind) => rows(kind),
    keywordCounts: async () => ({ counts: { totalRelevant: 2, new: 1, lowHanging: 0, lostTotal: 0, branded: 1, nonBranded: 1 } }),
    listCannibalization: async () => ({ rows: [{ keyword: 'running shoes', pages: 2 }] })
  };
}

async function setup(status, extra = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs[0].status = 'done';
  const run = db.t.runs[0];
  await enqueueStageJob({ db }, run, { jobType: 'studio.gsc', stage: 'gsc' });
  const state = { status, saved: [] };
  const deps = {
    getGscStatus: async () => state.status,
    keywordService: fakeService(),
    getProfile: async () => ({ profile: { products_services: ['shoes'], categories: [] } }),
    getSyncSettings: async () => ({ enabled: false, gscEnabled: false, frequency: 'weekly', modules: { gsc: { enabled: false } } }),
    saveSyncSettings: async (u, p, s) => { state.saved.push(s); return { ok: true, settings: s }; },
    ...extra
  };
  return { db, deps, state, run };
}
const stage = (db, name) => db.t.stages.find((s) => s.stage === name);
const tick = async (db, deps, n = 1) => { for (let i = 0; i < n; i += 1) await runDueJobs({ db, deps, limit: 1 }); };
const dueAll = (db) => db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });

test('handlers are registered', () => {
  assert.equal(typeof HANDLERS['studio.gsc'], 'function');
  assert.equal(typeof HANDLERS['studio.keywords'], 'function');
});

test('GSC missing: gsc stage awaiting (no failure), degraded keywords context, recheck scheduled', async () => {
  const { db, deps } = await setup({ connected: false, synced: false });
  await tick(db, deps, 2);
  assert.equal(stage(db, 'gsc').status, 'awaiting');
  assert.match(stage(db, 'gsc').error, /Google Search Console is not connected/);
  assert.equal(stage(db, 'keywords').status, 'done');
  const ctx = await getKeywordContext(1, 'p1', { db });
  assert.equal(ctx.source, 'profile_only');
  assert.deepEqual(ctx.context.keywords, []);
  assert.deepEqual(ctx.context.seeds.products_services, ['shoes']);
  const recheck = db.t.jobs.find((j) => j.idempotency_key.endsWith(':c1'));
  assert.ok(recheck);
  assert.ok(new Date(String(recheck.run_after).replace(' ', 'T') + 'Z') > new Date(Date.now() + 10 * 60000));
  assert.equal(db.t.jobs.filter((j) => j.status === 'dead').length, 0);
});

test('connected but no sync yet: waits with a re-check, enables sources keeping cadence', async () => {
  const { db, deps, state } = await setup({ connected: true, synced: false });
  await tick(db, deps, 2);
  assert.equal(state.saved.length, 1);
  assert.equal(state.saved[0].gscEnabled, true);
  assert.equal(state.saved[0].modules, undefined);
  assert.equal(state.saved[0].enabled, true);
  assert.equal(state.saved[0].frequency, 'weekly');
  assert.equal(stage(db, 'gsc').status, 'pending');
  assert.ok(db.t.jobs.some((j) => j.idempotency_key.endsWith(':c1') && j.status === 'pending'));
  assert.equal((await getKeywordContext(1, 'p1', { db })).source, 'profile_only');
});

test('connected waiting longer than 48 h stays awaiting without failing or re-queueing', async () => {
  const { db, deps } = await setup({ connected: true, synced: false });
  deps.now = () => new Date(Date.now() + 49 * 3600000);
  db.t.jobs.find((j) => j.job_type === 'studio.gsc').payload = JSON.stringify({ n: 5, since: new Date().toISOString(), degradedSent: true, stage: 'gsc' });
  await tick(db, deps);
  assert.equal(stage(db, 'gsc').status, 'awaiting');
  assert.equal(db.t.jobs.filter((j) => j.idempotency_key.endsWith(':c6')).length, 0);
});

test('connected with data: context has only relevant keywords and source gsc; topics queued once a handler exists', async () => {
  const { db, deps } = await setup({ connected: true, synced: true, syncRunId: 7 });
  HANDLERS['studio.topics'] = async () => ({ outcome: 'done' });
  try {
    await tick(db, deps, 2);
  } finally { delete HANDLERS['studio.topics']; }
  assert.equal(stage(db, 'gsc').status, 'done');
  const ctx = await getKeywordContext(1, 'p1', { db });
  assert.equal(ctx.source, 'gsc');
  assert.deepEqual(ctx.context.keywords.map((k) => k.keyword), ['running shoes', 'acme store']);
  assert.equal(ctx.context.counts.relevant, 2);
  assert.equal(ctx.context.brandedCount, 1);
  assert.equal(ctx.context.cannibalization.length, 1);
  assert.deepEqual(JSON.parse(stage(db, 'keywords').result_ref), { source: 'gsc', keywords: 2, new: 1, lowHanging: 0, lost: 0 });
  assert.ok(db.t.jobs.some((j) => j.job_type === 'studio.topics'));
});

test('irrelevant keywords never reach the context (service returns only visible rows)', async () => {
  const { db, deps } = await setup({ connected: true, synced: true, syncRunId: 7 });
  const asked = [];
  deps.keywordService = { ...fakeService(), listKeywords: async (u, p, kind, opts, role) => { asked.push({ opts, role }); return { rows: ALL, total: 2 }; } };
  await tick(db, deps, 2);
  assert.ok(asked.length >= 4);
  assert.ok(asked.every((a) => a.opts.relevance === undefined && a.role === 'user'));
  const ctx = await getKeywordContext(1, 'p1', { db });
  assert.ok(ctx.context.keywords.every((k) => !('relevanceCategory' in k)));
});

test('no topics job is queued while no topics handler is registered', async () => {
  const { db, deps } = await setup({ connected: true, synced: true, syncRunId: 7 });
  await tick(db, deps, 2);
  assert.ok(!db.t.jobs.some((j) => j.job_type === 'studio.topics'));
});

test('late-connected GSC is picked up: refresh keywords job with :r<run id> upgrades the context', async () => {
  const { db, deps, state } = await setup({ connected: false, synced: false });
  await tick(db, deps, 2);
  assert.equal((await getKeywordContext(1, 'p1', { db })).source, 'profile_only');
  state.status = { connected: true, synced: true, syncRunId: 42 };
  dueAll(db);
  await tick(db, deps, 2);
  assert.ok(db.t.jobs.some((j) => /:keywords:0:r42$/.test(j.idempotency_key)));
  assert.equal(stage(db, 'gsc').status, 'done');
  assert.equal((await getKeywordContext(1, 'p1', { db })).source, 'gsc');
});

test('idempotent: rebuild keeps one row and a degraded rerun never downgrades gsc data', async () => {
  const { db, deps, state } = await setup({ connected: true, synced: true, syncRunId: 7 });
  await tick(db, deps, 2);
  const run = db.t.runs[0];
  await enqueueStageJob({ db }, run, { jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: 'again-1' });
  await enqueueStageJob({ db }, run, { jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: 'again-1' });
  assert.equal(db.t.jobs.filter((j) => j.idempotency_key === 'again-1').length, 1);
  await tick(db, deps);
  assert.equal(db.t.kwctx.length, 1);
  state.status = { connected: false, synced: false };
  await enqueueStageJob({ db }, run, { jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: 'again-2' });
  await tick(db, deps);
  assert.equal((await getKeywordContext(1, 'p1', { db })).source, 'gsc');
});

test('ownership: foreign project jobs die without writing, context reads are scoped', async () => {
  const { db, deps, run } = await setup({ connected: true, synced: true, syncRunId: 1 });
  assert.equal(await getKeywordContext(2, 'p1', { db }), null);
  await enqueueStageJob({ db }, run, { jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: 'x' });
  db.t.jobs.find((j) => j.idempotency_key === 'x').user_id = 9;
  await tick(db, deps, 3);
  assert.equal(db.t.jobs.find((j) => j.idempotency_key === 'x').status, 'dead');
  assert.equal(db.t.kwctx.filter((r) => String(r.user_id) === '9').length, 0);
});

test('context upgrade profile_only -> gsc enqueues one topics refresh keyed by the sync run; run is reopened', async () => {
  const { db, deps, state } = await setup({ connected: false, synced: false });
  const saved = HANDLERS['studio.topics'];
  HANDLERS['studio.topics'] = async () => ({ outcome: 'done' });
  try {
    await tick(db, deps, 3); // gsc (awaiting) + degraded keywords + topics (stub)
    state.status = { connected: true, synced: true, syncRunId: 42 };
    dueAll(db);
    await tick(db, deps, 2); // gsc re-check -> keywords :r42
    dueAll(db);
    await tick(db, deps, 1);
    const refresh = db.t.jobs.filter((j) => /:topics:0:k42:s0$/.test(j.idempotency_key));
    assert.equal(refresh.length, 1);
    assert.equal(JSON.parse(refresh[0].payload).gen, 'k42');
    assert.equal(stage(db, 'topics').status, 'done'); // refresh ran (stub) and settled
    // a second late keywords run for the same context version must not enqueue another refresh
    await enqueueStageJob({ db }, db.t.runs[0], { jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: 'again' });
    await tick(db, deps, 1);
    assert.equal(db.t.jobs.filter((j) => /:topics:0:k42:s0$/.test(j.idempotency_key)).length, 1);
  } finally { if (saved) HANDLERS['studio.topics'] = saved; else delete HANDLERS['studio.topics']; }
});

test('after the 7-day cap the gsc wait stops with a resume hint; Start re-enqueues studio.gsc', async () => {
  const { db, deps, state } = await setup({ connected: false, synced: false });
  deps.now = () => new Date(Date.now() + 8 * 86400000);
  db.t.jobs.find((j) => j.job_type === 'studio.gsc').payload = JSON.stringify({ n: 3, since: new Date().toISOString(), degradedSent: true, stage: 'gsc' });
  await tick(db, deps, 1);
  assert.equal(stage(db, 'gsc').status, 'awaiting');
  assert.match(stage(db, 'gsc').error, /click Start\/Refresh to resume/);
  assert.equal(db.t.jobs.filter((j) => j.idempotency_key.endsWith(':c4')).length, 0);
  const { startRun } = await import('../functions/_lib/studio-workflow.js');
  const before = db.t.jobs.length;
  const res = await startRun({ db }, { userId: 1, projectId: 'p1' });
  assert.equal(res.created, false);
  const added = db.t.jobs.slice(before).filter((j) => j.job_type === 'studio.gsc');
  assert.equal(added.length, 1);
  assert.equal(stage(db, 'gsc').status, 'pending');
  state.status = { connected: true, synced: true, syncRunId: 5 };
  deps.now = () => new Date();
  await tick(db, deps, 2);
  assert.equal(stage(db, 'gsc').status, 'done');
  assert.equal((await getKeywordContext(1, 'p1', { db })).source, 'gsc');
});

test('connected but the sync failed on authorization: action-needed message, keeps re-checking, nothing dead', async () => {
  const recent = new Date(Date.now() - 5 * 60000).toISOString(); // failed 5 minutes ago: too early for a timed retry
  const { db, deps } = await setup({ connected: true, synced: false, syncFailed: true, syncError: 'Request had insufficient authentication scopes', email: 'a@b.com',
    syncFailedAt: recent, connectionUpdatedAt: '2026-11-17T09:00:00.000Z' });
  let syncs = 0;
  deps.runGscSync = async () => { syncs += 1; };
  await tick(db, deps, 2);
  assert.equal(stage(db, 'gsc').status, 'awaiting');
  assert.match(stage(db, 'gsc').error, /Action needed/);
  assert.match(stage(db, 'gsc').error, /insufficient authentication scopes/);
  assert.match(stage(db, 'gsc').error, /connected as a@b.com/);
  assert.match(stage(db, 'gsc').error, /continues automatically/);
  assert.equal(stage(db, 'keywords').status, 'done');
  assert.ok(db.t.jobs.some((j) => j.idempotency_key.endsWith(':c1') && j.status === 'pending'));
  assert.equal(syncs, 0, 'no reconnect yet: no sync is attempted');
  assert.equal(db.t.jobs.filter((j) => j.status === 'dead').length, 0);
});

test('after the user reconnects, the next re-check retries the sync and the stage completes by itself', async () => {
  const { db, deps, state } = await setup({ connected: true, synced: false, syncFailed: true, syncError: 'Request had insufficient authentication scopes', email: 'a@b.com',
    syncFailedAt: new Date(Date.now() - 5 * 60000).toISOString(), connectionUpdatedAt: '2026-11-17T09:00:00.000Z' });
  deps.runGscSync = async () => {};
  await tick(db, deps, 2);
  assert.equal(stage(db, 'gsc').status, 'awaiting');
  let syncs = 0;
  deps.runGscSync = async () => {
    syncs += 1;
    state.status = { connected: true, synced: true, syncRunId: 99, lastSyncedAt: '2026-11-18T06:00:00.000Z' };
  };
  state.status = { ...state.status, connectionUpdatedAt: new Date().toISOString() }; // reconnected after the failure
  dueAll(db);
  await tick(db, deps, 3);
  assert.equal(syncs, 1);
  assert.equal(stage(db, 'gsc').status, 'done');
  assert.equal((await getKeywordContext(1, 'p1', { db })).source, 'gsc');
});

test('reconnectedSinceFailure compares connection time with the failed sync time', async () => {
  const { reconnectedSinceFailure: r } = await import('../functions/_lib/studio-keywords.js');
  assert.equal(r({ connectionUpdatedAt: '2026-11-18T05:00:00Z', syncFailedAt: '2026-11-17T10:00:00Z' }), true);
  assert.equal(r({ connectionUpdatedAt: '2026-11-17T09:00:00Z', syncFailedAt: '2026-11-17T10:00:00Z' }), false);
  assert.equal(r({ connectionUpdatedAt: null, syncFailedAt: '2026-11-17T10:00:00Z' }), false);
});

test('latestGscFailure: authorization failures stop the wait, transient ones do not', async () => {
  const { latestGscFailure } = await import('../functions/_lib/studio-keywords.js');
  const mk = (status, error) => ({ queryOne: async () => ({ status, error }) });
  assert.equal((await latestGscFailure(mk('failed', 'Request had insufficient authentication scopes.'), 1, 'p')).syncFailed, true);
  assert.equal((await latestGscFailure(mk('failed', 'fetch failed ETIMEDOUT'), 1, 'p')).syncFailed, undefined);
  assert.equal((await latestGscFailure(mk('completed', null), 1, 'p')).syncFailed, undefined);
  assert.deepEqual(await latestGscFailure({ queryOne: async () => { throw new Error('no table'); } }, 1, 'p'), {});
});

test('a gsc context that was still empty (rollups not built yet) triggers the topics refresh once keywords appear', async () => {
  const empty = { listKeywords: async () => ({ rows: [], total: 0 }), keywordCounts: async () => ({ counts: {} }), listCannibalization: async () => ({ rows: [] }) };
  const { db, deps } = await setup({ connected: true, synced: true, syncRunId: 7 }, { keywordService: empty });
  const saved = HANDLERS['studio.topics'];
  HANDLERS['studio.topics'] = async () => ({ outcome: 'done' });
  try {
    await tick(db, deps, 2); // gsc done -> keywords builds an EMPTY gsc context
    assert.equal((await getKeywordContext(1, 'p1', { db })).source, 'gsc');
    assert.equal((await getKeywordContext(1, 'p1', { db })).context.keywords.length, 0);
    const before = db.t.jobs.filter((j) => j.job_type === 'studio.topics' && /:k\d+/.test(j.idempotency_key)).length;
    deps.keywordService = fakeService(); // rollups built: real keywords now
    await enqueueStageJob({ db }, db.t.runs[0], { jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: 'rebuilt' });
    dueAll(db);
    await tick(db, deps, 3);
    assert.equal((await getKeywordContext(1, 'p1', { db })).context.keywords.length, 2);
    assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.topics' && /:k7:s0$/.test(j.idempotency_key)).length, 1);
    assert.equal(before, 0);
    // same data again: no second refresh
    await enqueueStageJob({ db }, db.t.runs[0], { jobType: 'studio.keywords', stage: 'keywords', idempotencyKey: 'rebuilt2' });
    dueAll(db);
    await tick(db, deps, 2);
    assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.topics' && /:k7:s0$/.test(j.idempotency_key)).length, 1);
  } finally { if (saved) HANDLERS['studio.topics'] = saved; else delete HANDLERS['studio.topics']; }
});

test('site-not-found is a user-fixable failure, retried on a timer (no reconnect needed) and completes once the property exists', async () => {
  const { latestGscFailure, shouldRetryFailedSync } = await import('../functions/_lib/studio-keywords.js');
  const mk = (status, error) => ({ queryOne: async () => ({ status, error, finished_at: '2026-11-18 06:11:44' }) });
  const f = await latestGscFailure(mk('failed', 'No Google Search Console property matched zerocarbon.com.pk.'), 1, 'p');
  assert.equal(f.syncFailed, true);
  assert.match(f.syncError, /property matched/);
  const failedAt = '2026-11-18T06:11:44.000Z';
  assert.equal(shouldRetryFailedSync({ syncFailedAt: failedAt, connectionUpdatedAt: '2026-11-18T05:00:00.000Z' }, new Date('2026-11-18T06:20:00Z')), false);
  assert.equal(shouldRetryFailedSync({ syncFailedAt: failedAt, connectionUpdatedAt: '2026-11-18T05:00:00.000Z' }, new Date('2026-11-18T07:12:00Z')), true);
  assert.equal(shouldRetryFailedSync({ syncFailedAt: failedAt, connectionUpdatedAt: '2026-11-18T06:20:00.000Z' }, new Date('2026-11-18T06:21:00Z')), true);
  assert.equal(shouldRetryFailedSync({}, new Date()), false);

  const { db, deps, state } = await setup({ connected: true, synced: false, syncFailed: true, syncError: 'No Google Search Console property matched zerocarbon.com.pk', syncFailedAt: failedAt, connectionUpdatedAt: '2026-11-18T05:00:00.000Z' });
  let syncs = 0;
  deps.runGscSync = async () => { syncs += 1; state.status = { connected: true, synced: true, syncRunId: 5 }; };
  deps.now = () => new Date('2026-11-18T06:20:00Z'); // 8 minutes after the failure: too early, keeps waiting
  await tick(db, deps, 2);
  assert.equal(syncs, 0);
  assert.equal(stage(db, 'gsc').status, 'awaiting');
  assert.match(stage(db, 'gsc').error, /Add this site as a property/);
  deps.now = () => new Date('2026-11-18T07:20:00Z'); // more than an hour later: retried, property exists now
  dueAll(db);
  await tick(db, deps, 3);
  assert.equal(syncs, 1);
  assert.equal(stage(db, 'gsc').status, 'done');
});
