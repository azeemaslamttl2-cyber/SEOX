import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { getRun } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import '../functions/_lib/studio-handlers.js';

const scope = { userId: 1, projectId: 'p1' };
const project = { user_id: 1, project_id: 'p1', domain: 'example.com', full_url: 'https://example.com/' };

function makeDeps(crawlResults, extra = {}) {
  const calls = { crawl: 0, saved: [] };
  const queue = [...crawlResults];
  return {
    calls,
    deps: {
      loadProject: async () => project,
      getSyncSettings: async () => ({ enabled: true, crawlEnabled: false, frequency: 'weekly', maxUrls: 50, modules: { crawl: { enabled: false } } }),
      saveSyncSettings: async (u, p, s) => { calls.saved.push(s); return { ok: true, settings: s }; },
      crawlProject: async () => { calls.crawl += 1; const r = queue.shift(); if (r instanceof Error) throw r; return r; },
      ...extra
    }
  };
}
const completed = (hasMore, pages = 10) => ({ status: 'completed', summary: { hasMore, pagesThisCycle: pages } });
const types = (db) => db.t.jobs.map((j) => `${j.job_type}:${j.status}`);

test('project save enqueues exactly one run; a second save adds no duplicate', async () => {
  const db = createFakeStudioDb();
  const a = await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  const b = await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  assert.equal(a.started, true);
  assert.equal(db.t.runs.length, 1);
  assert.equal(db.t.jobs.length, 1);
  assert.equal(b.created, false);
});

test('kickoff skips foreign projects and never throws', async () => {
  const db = createFakeStudioDb();
  const r = await maybeStartStudioRun({ db, userId: 9, projectId: 'p1' });
  assert.equal(r.started, false);
  assert.equal(db.t.runs.length, 0);
  const boom = await maybeStartStudioRun({ db, userId: 1, projectId: 'p1', deps: { startRun: async () => { throw new Error('db down'); } } });
  assert.equal(boom.started, false);
  assert.match(boom.error, /db down/);
});

test('init enables crawl keeping cadence, then crawl resumes until done and enqueues profile', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps([completed(true), completed(true), completed(false, 42)]);
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  for (let i = 0; i < 6; i += 1) await runDueJobs({ db, deps, limit: 1 });
  assert.equal(calls.crawl, 3);
  assert.equal(calls.saved.length, 1);
  assert.equal(calls.saved[0].crawlEnabled, true);
  assert.equal(calls.saved[0].frequency, 'weekly');
  assert.equal(calls.saved[0].enabled, true);
  assert.equal(calls.saved[0].modules, undefined); // saved module rows would override the switch
  const crawlJobs = db.t.jobs.filter((j) => j.job_type === 'studio.crawl');
  assert.equal(crawlJobs.length, 3);
  assert.equal(new Set(crawlJobs.map((j) => j.idempotency_key)).size, 3);
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.profile').length, 1);
  const data = await getRun({ db }, scope);
  assert.equal(data.stages.find((s) => s.stage === 'crawl').status, 'done');
});

test('crawl failure is retried, then recorded as failed once attempts run out', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps([{ status: 'failed', error: 'Crawl failed (INTERNAL)' }, { status: 'failed', error: 'Crawl failed (INTERNAL)' }, { status: 'failed', error: 'Crawl failed (INTERNAL)' }]);
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  await runDueJobs({ db, deps, limit: 1 }); // init
  for (let i = 0; i < 3; i += 1) {
    await runDueJobs({ db, deps, limit: 1 });
    for (const j of db.t.jobs) if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00';
  }
  assert.equal(calls.crawl, 3);
  const crawl = db.t.jobs.find((j) => j.job_type === 'studio.crawl');
  assert.equal(crawl.status, 'dead');
  const data = await getRun({ db }, scope);
  assert.equal(data.stages.find((s) => s.stage === 'crawl').status, 'failed');
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.profile').length, 1, 'profile still runs after crawl failure');
});

test('an invalid project URL fails the init stage permanently without retries', async () => {
  const db = createFakeStudioDb();
  const { deps } = makeDeps([], { loadProject: async () => ({ ...project, full_url: 'ftp://nope', domain: '' }) });
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  await runDueJobs({ db, deps, limit: 1 });
  assert.equal(db.t.jobs[0].status, 'dead');
  assert.equal(db.t.jobs.length, 1);
});

test('registers init and crawl handlers', () => {
  assert.equal(typeof HANDLERS['studio.init'], 'function');
  assert.equal(typeof HANDLERS['studio.crawl'], 'function');
});

test('permanent crawl failure still enqueues profile once', async () => {
  const db = createFakeStudioDb();
  const { deps } = makeDeps([{ status: 'failed', error: 'Project URL is missing, invalid or not a public address' }]);
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  await runDueJobs({ db, deps, limit: 1 });
  await runDueJobs({ db, deps, limit: 1 });
  assert.equal(db.t.jobs.find((j) => j.job_type === 'studio.crawl').status, 'dead');
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.profile').length, 1);
});

test('continue enqueues next before completing; a crash between is idempotent on rerun', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps([completed(true), completed(true), completed(false)]);
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  await runDueJobs({ db, deps, limit: 1 }); // init
  let armed = true;
  const realUpdate = db.update.bind(db);
  db.update = async (sql, p) => {
    if (armed && /^\s*UPDATE studio_jobs SET status = \?, last_error/.test(sql) && p[0] === 'done') { armed = false; throw new Error('crash'); }
    return realUpdate(sql, p);
  };
  await runDueJobs({ db, deps, limit: 1 }); // slice 1: next enqueued, then completeJob crashes
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.crawl').length, 2);
  for (const j of db.t.jobs) if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00';
  for (let i = 0; i < 5; i += 1) await runDueJobs({ db, deps, limit: 1 });
  const keys = db.t.jobs.filter((j) => j.job_type === 'studio.crawl').map((j) => j.idempotency_key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.profile').length, 1);
  assert.ok(calls.crawl >= 3);
});

test('when the crawl completes the audit (PageSpeed) starts once, in parallel; not while pages remain; never blocks or fails the stage', async () => {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  const audits = [];
  const { deps } = makeDeps([completed(true), completed(false, 138)], { postCrawlAudit: async (args) => { audits.push(args); } });
  for (let i = 0; i < 6; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) break;
  }
  assert.equal(audits.length, 1, 'exactly one audit start, only after the last crawl slice');
  assert.equal(audits[0].userId, 1);
  assert.equal(audits[0].projectId, 'p1');
  assert.ok(db.t.stages.find((s) => s.stage === 'crawl' && s.status === 'done'));

  // a throwing audit start never fails the crawl stage
  const db2 = createFakeStudioDb();
  await maybeStartStudioRun({ db: db2, userId: 1, projectId: 'p1' });
  const d2 = makeDeps([completed(false)], { postCrawlAudit: async () => { throw new Error('psi exploded'); } }).deps;
  for (let i = 0; i < 4; i += 1) {
    db2.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db: db2, deps: d2, limit: 1 });
    if (!res.claimed) break;
  }
  assert.ok(db2.t.stages.find((s) => s.stage === 'crawl' && s.status === 'done'));
});

test('kickoff seeds starter prompt rules only for a newly created run', async () => {
  const { maybeStartStudioRun: kick } = await import('../functions/_lib/studio-kickoff.js');
  const saved = [];
  const mk = (created, rules) => ({
    getStudioSettings: async () => ({ autoStart: true, promptRules: rules }),
    startRun: async () => ({ created, run: { id: 1 } }),
    saveStudioSettings: async (u, p, patch) => { saved.push(patch); return { ok: true }; }
  });
  await kick({ userId: 1, projectId: 'p', deps: mk(true, []) });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].promptRules.length, 6);
  assert.ok(saved[0].promptRules.every((r) => r.enabled && r.text));
  await kick({ userId: 1, projectId: 'p', deps: mk(false, []) });
  await kick({ userId: 1, projectId: 'p', deps: mk(true, [{ id: 'a', text: 'x', enabled: true }]) });
  assert.equal(saved.length, 1);
});
