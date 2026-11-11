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
    getSyncSettings: async () => ({ enabled: false, gscEnabled: false, frequency: 'weekly' }),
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
