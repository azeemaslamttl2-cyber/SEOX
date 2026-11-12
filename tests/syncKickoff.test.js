import test from 'node:test';
import assert from 'node:assert/strict';
import { kickoffInitialSync, backfillNeverSyncedProjects } from '../functions/_lib/sync-kickoff.js';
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
