import test from 'node:test';
import assert from 'node:assert/strict';
import { kickoffInitialSync, backfillNeverSyncedProjects, runPostCrawlPagespeed } from '../functions/_lib/sync-kickoff.js';
import { __resetSyncSchemaMemoForTests } from '../functions/_lib/sync-store.js';

function fakeDb(handlers = {}) {
  const calls = [];
  const mk = (kind, dflt) => async (sql, params = []) => {
    calls.push({ kind, sql: sql.replace(/\s+/g, ' ').trim(), params });
    const h = handlers[kind];
    return h ? h(sql, params, calls) : dflt;
  };
  return {
    calls,
    query: mk('query', []),
    queryOne: mk('queryOne', null),
    insert: mk('insert', { insertId: 1, affectedRows: 1 }),
    update: mk('update', { affectedRows: 1 })
  };
}

const owned = (sql) => (/FROM user_projects/.test(sql) ? { schedule: 'weekly', url_limit: 500 } : null);
const NOW = new Date('2026-11-12T10:00:00.000Z');

test('kickoffInitialSync: seeds an enabled GSC row due now, never overwriting an existing schedule', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ queryOne: owned });
  const out = await kickoffInitialSync('7', 'proj_1', { now: NOW, db });
  assert.deepEqual(out, { started: true });
  const ins = db.calls.find((c) => c.kind === 'insert' && /project_sync_settings/.test(c.sql) && /next_run_at/.test(c.sql));
  assert.ok(ins, 'inserts a project_sync_settings row');
  assert.match(ins.sql, /INSERT IGNORE/, 'must not overwrite an existing schedule');
  assert.ok(ins.params.includes('2026-11-12 10:00:00'), 'next_run_at = now');
  assert.ok(ins.params.includes('weekly'), 'frequency seeded from the project');
  assert.ok(ins.params.includes('7') && ins.params.includes('proj_1'));
});

test('kickoffInitialSync: unknown project -> not started, nothing written', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb();
  const out = await kickoffInitialSync('7', 'nope', { now: NOW, db });
  assert.deepEqual(out, { started: false, reason: 'not_found' });
  assert.equal(db.calls.filter((c) => c.kind === 'insert' && /next_run_at/.test(c.sql)).length, 0);
});

test('kickoffInitialSync: a database failure is swallowed (project creation must never fail)', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ queryOne: () => { throw new Error('db down'); } });
  const out = await kickoffInitialSync('7', 'proj_1', { now: NOW, db });
  assert.equal(out.started, false);
  assert.equal(out.reason, 'error');
});

test('backfillNeverSyncedProjects: only rows that never ran and are scheduled in the future', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ update: () => ({ affectedRows: 3 }) });
  const out = await backfillNeverSyncedProjects({ now: NOW, db });
  assert.deepEqual(out, { updated: 3 });
  const upd = db.calls.find((c) => c.kind === 'update' && /project_sync_settings/.test(c.sql) && /next_run_at/.test(c.sql));
  assert.ok(upd);
  assert.match(upd.sql, /last_run_at IS NULL/);
  assert.match(upd.sql, /enabled = 1/);
  assert.match(upd.sql, /next_run_at > \?/);
  assert.ok(upd.params.includes('2026-11-12 10:00:00'));
});

test('kickoffInitialSync: with an env it starts the first sync immediately (claim lease, then a manual full run)', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ queryOne: owned });
  const runs = [];
  const order = [];
  const deps = {
    claimProjectNow: async (...a) => { order.push('claim'); runs.push({ claim: a }); return true; },
    runProjectSync: async (env, args) => { order.push('run'); runs.push({ env, args }); return { status: 'completed' }; }
  };
  const env = { MYSQL_HOST: 'x' };
  const out = await kickoffInitialSync('7', 'proj_1', { now: NOW, db, env, deps });
  assert.deepEqual(out, { started: true, immediate: true, passes: 1 });
  assert.deepEqual(order, ['claim', 'run']);
  const run = runs.find((r) => r.args).args;
  assert.equal(run.userId, '7');
  assert.equal(run.projectId, 'proj_1');
  assert.equal(run.trigger, 'manual');
  assert.equal(run.scope, 'all');
  assert.ok(run.token, 'the leased token is passed to the run');
  assert.equal(runs.find((r) => r.args).env, env);
});

test('kickoffInitialSync: lease busy -> no immediate run (the scheduler picks it up); sync errors never throw', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ queryOne: owned });
  let ran = 0;
  const busy = await kickoffInitialSync('7', 'proj_1', { now: NOW, db, env: { MYSQL_HOST: 'x' }, deps: { claimProjectNow: async () => false, runProjectSync: async () => { ran += 1; } } });
  assert.deepEqual(busy, { started: true });
  assert.equal(ran, 0);
  const boom = await kickoffInitialSync('7', 'proj_1', { now: NOW, db, env: { MYSQL_HOST: 'x' }, deps: { claimProjectNow: async () => true, runProjectSync: async () => { throw new Error('gsc down'); } } });
  assert.equal(boom.started, true);
});

test('kickoffInitialSync: keeps going immediately while a source reports more work (no waiting for the 5-minute tick)', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ queryOne: owned });
  const scopes = [];
  const pendingByRun = { r1: ['gsc'], r2: ['keywords'], r3: ['keywords'], r4: [] };
  let n = 0;
  const deps = {
    claimProjectNow: async () => true,
    runProjectSync: async (env, args) => { scopes.push(args.scope); n += 1; return { runId: `r${n}`, status: 'completed' }; },
    pendingSources: async (runId) => pendingByRun[runId] || []
  };
  const out = await kickoffInitialSync('7', 'proj_1', { now: NOW, db, env: { MYSQL_HOST: 'x' }, deps });
  assert.deepEqual(scopes, ['all', 'gsc', 'keywords', 'keywords']);
  assert.deepEqual(out, { started: true, immediate: true, passes: 4 });
});

test('kickoffInitialSync: follow-up passes are capped and stop when the lease is lost', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ queryOne: owned });
  let runs = 0;
  const forever = { claimProjectNow: async () => true, runProjectSync: async () => { runs += 1; return { runId: `x${runs}` }; }, pendingSources: async () => ['keywords'] };
  const capped = await kickoffInitialSync('7', 'proj_1', { now: NOW, db, env: { MYSQL_HOST: 'x' }, deps: forever });
  assert.ok(runs <= 8 && runs >= 2, `bounded passes (${runs})`);
  assert.equal(capped.immediate, true);

  let claims = 0;
  let ran2 = 0;
  const lost = await kickoffInitialSync('7', 'proj_1', { now: NOW, db, env: { MYSQL_HOST: 'x' }, deps: {
    claimProjectNow: async () => { claims += 1; return claims === 1; },
    runProjectSync: async () => { ran2 += 1; return { runId: 'a' }; },
    pendingSources: async () => ['keywords']
  } });
  assert.equal(ran2, 1);
  assert.equal(lost.immediate, true);
});

test('kickoffInitialSync: new schedules include the PageSpeed integration so the recurring sync audits speed too', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb({ queryOne: owned });
  await kickoffInitialSync('7', 'proj_1', { now: NOW, db });
  const ins = db.calls.find((c) => c.kind === 'insert' && /INSERT IGNORE INTO project_sync_settings/.test(c.sql));
  assert.match(ins.sql, /integrations_enabled/);
  assert.ok(ins.params.includes('["pagespeed","eeat","semantic","crawlOptimization","w3c"]'));
});

test('runPostCrawlPagespeed: after the crawl, leases the project and runs a manual pagespeed pass, repeating while it reports more', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb();
  const scopes = [];
  const pending = { r1: ['pagespeed'], r2: ['pagespeed'], r3: [] };
  let n = 0;
  const out = await runPostCrawlPagespeed({ userId: '7', projectId: 'p1', env: { MYSQL_HOST: 'x' }, db, deps: {
    claimProjectNow: async () => true,
    runProjectSync: async (env, args) => { scopes.push([args.scope, args.trigger]); n += 1; return { runId: `r${n}` }; },
    pendingSources: async (runId) => pending[runId] || [],
    sleep: async () => {}
  } });
  assert.deepEqual(scopes, [['pagespeed', 'manual'], ['pagespeed', 'manual'], ['pagespeed', 'manual']]);
  assert.deepEqual(out, { started: true, passes: 3 });
});

test('runPostCrawlPagespeed: waits for a busy lease (first sync still finishing), then gives up quietly; no env -> skipped; errors never throw', async () => {
  __resetSyncSchemaMemoForTests();
  const db = fakeDb();
  let claims = 0;
  let ran = 0;
  const late = await runPostCrawlPagespeed({ userId: '7', projectId: 'p1', env: { MYSQL_HOST: 'x' }, db, deps: {
    claimProjectNow: async () => { claims += 1; return claims >= 3; },
    runProjectSync: async () => { ran += 1; return { runId: 'a' }; }, pendingSources: async () => [], sleep: async () => {}
  } });
  assert.equal(claims, 3);
  assert.equal(ran, 1);
  assert.equal(late.started, true);

  const never = await runPostCrawlPagespeed({ userId: '7', projectId: 'p1', env: { MYSQL_HOST: 'x' }, db, deps: { claimProjectNow: async () => false, runProjectSync: async () => { throw new Error('should not run'); }, sleep: async () => {} } });
  assert.deepEqual(never, { started: false, reason: 'lease_busy' });

  assert.deepEqual(await runPostCrawlPagespeed({ userId: '7', projectId: 'p1', env: {}, db }), { started: false, reason: 'no_env' });

  const boom = await runPostCrawlPagespeed({ userId: '7', projectId: 'p1', env: { MYSQL_HOST: 'x' }, db, deps: { claimProjectNow: async () => true, runProjectSync: async () => { throw new Error('psi down'); }, sleep: async () => {} } });
  assert.equal(boom.started, false);
  assert.equal(boom.reason, 'error');
});
