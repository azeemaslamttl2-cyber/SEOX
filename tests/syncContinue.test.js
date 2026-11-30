import test from 'node:test';
import assert from 'node:assert/strict';
import { continueIncompleteSyncs, listIncompleteSyncs } from '../functions/_lib/sync-continue.js';

const mk = (candidates, over = {}) => {
  const runs = [];
  const deps = {
    listIncomplete: async () => candidates,
    claimProjectNow: async () => true,
    runProjectSync: async (env, args) => { runs.push(args); return { runId: 9, status: 'completed' }; },
    ...over
  };
  return { deps, runs };
};

test('continues the source that stopped early, one pass, as a manual-scope run with its own lease', async () => {
  const { deps, runs } = mk([{ user_id: 2, project_id: 'p1', source: 'keywords' }]);
  const res = await continueIncompleteSyncs({ env: {}, deps });
  assert.deepEqual(res, { projectId: 'p1', source: 'keywords', status: 'completed' });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].scope, 'keywords');
  assert.equal(runs[0].trigger, 'manual');
  assert.ok(runs[0].token);
});

test('a project whose lease is busy is skipped and the next one is continued; nothing to do is reported', async () => {
  const claimed = [];
  const { deps, runs } = mk([{ user_id: 2, project_id: 'busy', source: 'gsc' }, { user_id: 3, project_id: 'free', source: 'keywords' }], {
    claimProjectNow: async (u, p) => { claimed.push(p); return p === 'free'; }
  });
  assert.equal((await continueIncompleteSyncs({ env: {}, deps })).projectId, 'free');
  assert.deepEqual(claimed, ['busy', 'free']);
  assert.equal(runs.length, 1);
  assert.deepEqual(await continueIncompleteSyncs({ env: {}, deps: mk([]).deps }), { skipped: 'nothing_incomplete' });
  assert.deepEqual(await continueIncompleteSyncs({ env: {}, deps: mk([{ user_id: 2, project_id: 'b', source: 'gsc' }], { claimProjectNow: async () => false }).deps }), { skipped: 'busy' });
});

test('never throws', async () => {
  assert.deepEqual(await continueIncompleteSyncs({ env: {}, deps: mk([{ user_id: 2, project_id: 'p', source: 'gsc' }], { runProjectSync: async () => { throw new Error('boom'); } }).deps }), { error: 'unexpected' });
  assert.deepEqual(await continueIncompleteSyncs({ env: {}, deps: { listIncomplete: async () => { throw new Error('db'); } } }), { error: 'unexpected' });
});

test('listIncompleteSyncs: asks only for the last 24 h, drops unknown sources, puts gsc before keywords', async () => {
  const seen = [];
  const db = { query: async (sql, params) => { seen.push({ sql, params }); return [
    { user_id: 2, project_id: 'a', source: 'keywords' }, { user_id: 2, project_id: 'b', source: 'crawl' }, { user_id: 2, project_id: 'c', source: 'gsc' }]; } };
  const rows = await listIncompleteSyncs(db, new Date('2026-11-18T12:00:00Z'));
  assert.deepEqual(rows.map((r) => r.project_id), ['c', 'a']);
  assert.equal(seen[0].params[0], '2026-11-17 12:00:00');
  assert.match(seen[0].sql, /hasMore/);
  assert.match(seen[0].sql, /resume_scope/);
  assert.match(seen[0].sql, /NOT EXISTS/);
});
