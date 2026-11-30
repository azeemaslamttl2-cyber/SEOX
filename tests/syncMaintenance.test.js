import test from "node:test";
import assert from "node:assert/strict";
import { reapStaleRuns, pruneOldRuns } from "../functions/_lib/sync-maintenance.js";

const now = new Date("2026-11-10T12:00:00Z");

function fakeDb({ selects = [], updates = [] } = {}) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => { calls.push({ sql, params }); return selects.shift() ?? []; },
    update: async (sql, params) => { calls.push({ sql, params }); return updates.shift() ?? { affectedRows: 0 }; },
    queryOne: async () => null,
    insert: async () => ({}),
  };
}

test("reapStaleRuns only targets running rows older than cutoff, bound params", async () => {
  const db = fakeDb({
    selects: [[{ id: 1 }, { id: 2 }]],
    updates: [{ affectedRows: 3 }, { affectedRows: 2 }],
  });
  const r = await reapStaleRuns({ olderThanMinutes: 30, now, db });
  assert.deepEqual(r, { runs: 2, sources: 3 });
  const sel = db.calls[0];
  assert.match(sel.sql, /status = 'running'/);
  assert.match(sel.sql, /started_at < \?/);
  assert.match(sel.sql, /LIMIT 500/);
  assert.deepEqual(sel.params, ["2026-11-10 11:30:00"]);
  const srcUpd = db.calls[1];
  assert.match(srcUpd.sql, /project_sync_source_runs/);
  assert.match(srcUpd.sql, /status = 'running'/);
  const runUpd = db.calls[2];
  assert.match(runUpd.sql, /project_sync_runs/);
  assert.match(runUpd.sql, /status = 'running'/);
  assert.deepEqual(srcUpd.params, ["2026-11-10 12:00:00", "Interrupted (service restart or timeout).", 1, 2]);
  assert.deepEqual(runUpd.params, ["2026-11-10 12:00:00", "Interrupted (service restart or timeout).", 1, 2]);
  assert.equal(db.calls.length, 4); // select, source update, run update, orphan pass
});

test("reapStaleRuns does nothing when nothing is stale", async () => {
  const db = fakeDb({ selects: [[]] });
  assert.deepEqual(await reapStaleRuns({ now, db }), { runs: 0, sources: 0 });
  assert.equal(db.calls.length, 2); // select + orphan pass only
  assert.match(db.calls[1].sql, /project_sync_source_runs/);
});

test("reapStaleRuns marks orphaned running source rows whose parent already finished", async () => {
  const db = fakeDb({ selects: [[]], updates: [{ affectedRows: 4 }] });
  const r = await reapStaleRuns({ now, db });
  assert.deepEqual(r, { runs: 0, sources: 4 });
  const c = db.calls[1];
  assert.match(c.sql, /UPDATE project_sync_source_runs/);
  assert.match(c.sql, /status = 'running' AND started_at < ?/);
  assert.match(c.sql, /LIMIT 500/);
  // recent sources are excluded by the cutoff param
  assert.deepEqual(c.params, ["2026-11-10 12:00:00", "Interrupted (service restart or timeout).", "2026-11-10 11:30:00"]);
});

test("both functions work with an injected db (ready is a no-op for non-default db)", async () => {
  const db = fakeDb();
  await reapStaleRuns({ now, db });
  await pruneOldRuns({ now, db });
  assert.ok(db.calls.length >= 2);
});

test("reapStaleRuns loops over full batches", async () => {
  const full = Array.from({ length: 500 }, (_, i) => ({ id: i + 1 }));
  const db = fakeDb({
    selects: [full, [{ id: 900 }]],
    updates: [{ affectedRows: 0 }, { affectedRows: 500 }, { affectedRows: 0 }, { affectedRows: 1 }],
  });
  assert.deepEqual(await reapStaleRuns({ now, db }), { runs: 501, sources: 0 });
});

test("pruneOldRuns deletes in batches of 500 and returns total", async () => {
  const db = fakeDb({ updates: [{ affectedRows: 500 }, { affectedRows: 120 }] });
  const n = await pruneOldRuns({ olderThanDays: 90, now, db });
  assert.equal(n, 620);
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[0].sql, /DELETE FROM project_sync_runs/);
  assert.match(db.calls[0].sql, /started_at < \?/);
  assert.match(db.calls[0].sql, /status <> 'running'/);
  assert.match(db.calls[0].sql, /LIMIT 500/);
  assert.deepEqual(db.calls[0].params, ["2026-08-12 12:00:00"]);
});
