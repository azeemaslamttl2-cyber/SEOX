import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toSqlUtc, fromSqlUtc, backoffMinutes, getSyncSettings, saveSyncSettings,
  claimDueProjects, claimProjectNow, releaseLease, extendLease, createRun, finishRun,
  createSourceRun, finishSourceRun, listRuns, listOverview, countOverview, listLatestSources, setPaused, mergeSyncSettings,
  getModuleSchedules, ensureModuleSchedules, recordModuleRun, releaseModuleLease,
  __resetSyncSchemaMemoForTests
} from '../functions/_lib/sync-store.js';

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

const owns = (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : null);

test('toSqlUtc / fromSqlUtc round-trip as UTC', () => {
  const d = new Date('2026-03-04T05:06:07.890Z');
  assert.equal(toSqlUtc(d), '2026-03-04 05:06:07');
  assert.equal(fromSqlUtc('2026-03-04 05:06:07').toISOString(), '2026-03-04T05:06:07.000Z');
  assert.equal(fromSqlUtc(new Date(2026, 2, 4, 5, 6, 7)).toISOString(), '2026-03-04T05:06:07.000Z');
  assert.equal(fromSqlUtc(null), null);
  assert.equal(toSqlUtc(null), null);
});

test('backoffMinutes: 5,10,20 ... capped at 360', () => {
  assert.deepEqual([0, 1, 2, 10].map(backoffMinutes), [5, 10, 20, 360]);
});

test('saveSyncSettings for a project the user does not own runs no INSERT', async () => {
  const db = fakeDb();
  const r = await saveSyncSettings(1, 'p1', { enabled: true }, db);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length);
  assert.equal(db.calls.filter((c) => c.kind === 'insert' || c.kind === 'update').length, 0);
});

test('saveSyncSettings returns validation errors without touching the db', async () => {
  const db = fakeDb();
  const r = await saveSyncSettings(1, 'p1', { frequency: 'nope' }, db);
  assert.equal(r.ok, false);
  assert.equal(db.calls.length, 0);
});

test('saveSyncSettings upserts, scoped, with null next_run_at when disabled', async () => {
  const db = fakeDb({ queryOne: owns });
  const r = await saveSyncSettings(7, 'p1', { enabled: false }, db);
  assert.equal(r.ok, true);
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.match(ins.sql, /INSERT INTO project_sync_settings/);
  assert.match(ins.sql, /ON DUPLICATE KEY UPDATE/);
  assert.equal(ins.params[0], 7);
  assert.equal(ins.params[1], 'p1');
  assert.ok(ins.params.includes(null));
  const own = db.calls.find((c) => /FROM user_projects/.test(c.sql));
  assert.match(own.sql, /user_id = \? AND project_id = \?/);
});

test('saveSyncSettings computes a future next_run_at when enabled', async () => {
  const db = fakeDb({ queryOne: owns });
  const r = await saveSyncSettings(7, 'p1', { enabled: true, frequency: '1h' }, db);
  assert.equal(r.ok, true);
  const ins = db.calls.find((c) => c.kind === 'insert');
  const dates = ins.params.filter((p) => typeof p === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(p));
  assert.ok(dates.length >= 1);
  assert.ok(fromSqlUtc(dates[dates.length - 3]).getTime() > Date.now());
});

test("getSyncSettings seeds frequency 'weekly' and maxUrls from user_projects, no persist", async () => {
  const db = fakeDb({
    queryOne: (sql) => {
      if (/FROM project_sync_settings/.test(sql)) return null;
      if (/FROM user_projects/.test(sql)) return { schedule: 'weekly', url_limit: 1234 };
      return null;
    }
  });
  const s = await getSyncSettings(1, 'p1', db);
  assert.equal(s.frequency, 'weekly');
  assert.equal(s.maxUrls, 1234);
  assert.equal(s.enabled, false);
  assert.equal(db.calls.filter((c) => c.kind === 'insert' || c.kind === 'update').length, 0);
});

test('getSyncSettings: unknown schedule -> daily; missing project -> null', async () => {
  const db = fakeDb({
    queryOne: (sql) => (/FROM user_projects/.test(sql) ? { schedule: 'hourly', url_limit: null } : null)
  });
  assert.equal((await getSyncSettings(1, 'p1', db)).frequency, 'daily');
  assert.equal(await getSyncSettings(1, 'p1', fakeDb()), null);
});

test('getSyncSettings maps a stored row', async () => {
  const db = fakeDb({
    queryOne: () => ({
      enabled: 1, crawl_enabled: 1, gsc_enabled: 0, integrations_enabled: null, mode: 'full',
      frequency: 'custom', custom_interval_minutes: 90, start_at: '2026-01-01 00:00:00',
      timezone: 'UTC', options: '{"maxUrls":50,"respectRobots":false}', next_run_at: '2026-01-02 00:00:00',
      last_run_at: null, consecutive_failures: 2, paused_reason: null
    })
  });
  const s = await getSyncSettings(1, 'p1', db);
  assert.equal(s.enabled, true);
  assert.equal(s.crawlEnabled, true);
  assert.equal(s.mode, 'full');
  assert.equal(s.customIntervalMinutes, 90);
  assert.equal(s.maxUrls, 50);
  assert.equal(s.respectRobots, false);
  assert.equal(s.startAt, '2026-01-01T00:00:00.000Z');
  assert.equal(s.consecutiveFailures, 2);
});

test('claimDueProjects: single guarded UPDATE with LIMIT then SELECT by token', async () => {
  const now = new Date('2026-05-05T10:00:00Z');
  const db = fakeDb({
    query: () => [{ user_id: 3, project_id: 'a', enabled: 1, frequency: 'daily', options: null }]
  });
  const out = await claimDueProjects('tok', 5, now, db);
  const up = db.calls.find((c) => c.kind === 'update');
  assert.match(up.sql, /UPDATE project_sync_settings SET lease_token = \?, lease_expires_at = \?/);
  assert.match(up.sql, /WHERE enabled = 1 AND next_run_at <= \? AND \(lease_expires_at IS NULL OR lease_expires_at < \?\)/);
  assert.match(up.sql, /LIMIT 5$/);
  assert.doesNotMatch(up.sql, /NOW\(\)|CURRENT_TIMESTAMP/);
  assert.equal(up.params[0], 'tok');
  assert.equal(up.params[1], '2026-05-05 10:15:00');
  const sel = db.calls.find((c) => c.kind === 'query');
  assert.match(sel.sql, /WHERE lease_token = \?/);
  assert.equal(out.length, 1);
  assert.equal(out[0].userId, 3);
  assert.equal(out[0].projectId, 'a');
  assert.equal(out[0].settings.frequency, 'daily');
});

test('claimDueProjects sanitises limit', async () => {
  const db = fakeDb();
  await claimDueProjects('t', 99999, new Date(), db);
  assert.match(db.calls[0].sql, /LIMIT 500$/);
  for (const bad of [0, -1, 'abc']) {
    const db2 = fakeDb();
    assert.deepEqual(await claimDueProjects('t', bad, new Date(), db2), []);
    assert.equal(db2.calls.length, 0);
  }
});

test('claimDueProjects returns [] when nothing claimed', async () => {
  const db = fakeDb({ update: () => ({ affectedRows: 0 }) });
  assert.deepEqual(await claimDueProjects('t', 3, new Date(), db), []);
  assert.equal(db.calls.filter((c) => c.kind === 'query').length, 0);
});

test('claimProjectNow true/false by affectedRows, scoped', async () => {
  const ok = fakeDb();
  assert.equal(await claimProjectNow(1, 'p', 'tok', new Date(), ok), true);
  const up = ok.calls.filter((c) => c.kind === 'update').pop();
  assert.match(up.sql, /WHERE user_id = \? AND project_id = \? AND \(lease_expires_at IS NULL OR lease_expires_at < \?\)/);
  const busy = fakeDb({ update: () => ({ affectedRows: 0 }) });
  assert.equal(await claimProjectNow(1, 'p', 'tok', new Date(), busy), false);
});

const NOW = new Date('2026-05-05T10:00:00Z');
const NEXT = new Date('2026-05-05T11:00:00Z');

test('releaseLease failure: token guard, disabled->NULL, keeps re-saved slot, backoff<=slot, >= now+1m', async () => {
  const db = fakeDb({ update: () => ({ affectedRows: 0 }) });
  await releaseLease(1, 'p', 'wrong', { nextRunAt: NEXT, failed: true }, NOW, db);
  const up = db.calls[0];
  assert.match(up.sql, /WHERE user_id = \? AND project_id = \? AND lease_token = \?/);
  assert.match(up.sql, /lease_token = NULL, lease_expires_at = NULL/);
  assert.match(up.sql, /CASE WHEN enabled = 0 THEN NULL WHEN next_run_at IS NOT NULL AND next_run_at > \? THEN next_run_at/);
  assert.match(up.sql, /GREATEST\(LEAST\(\?, DATE_ADD\(\?, INTERVAL LEAST\(5 \* POW\(2, LEAST\(consecutive_failures, 20\)\), 360\) MINUTE\)\), \?\)/);
  assert.match(up.sql, /consecutive_failures = consecutive_failures \+ 1/);
  assert.doesNotMatch(up.sql, /NOW\(\)/);
  assert.ok(up.params.includes('2026-05-05 11:00:00'));
  assert.ok(up.params.includes('2026-05-05 10:01:00'));
  assert.equal(up.params[up.params.length - 1], 'wrong');
});

test('releaseLease success: resets failures, same CASE guards, GREATEST(slot, now+1m)', async () => {
  const db = fakeDb();
  await releaseLease(1, 'p', 'tok', { nextRunAt: NEXT, failed: false }, NOW, db);
  const up = db.calls[0];
  assert.match(up.sql, /consecutive_failures = 0/);
  assert.match(up.sql, /CASE WHEN enabled = 0 THEN NULL WHEN next_run_at IS NOT NULL AND next_run_at > \? THEN next_run_at ELSE GREATEST\(\?, \?\) END/);
  assert.ok(up.params.includes('2026-05-05 11:00:00'));
  assert.ok(up.params.includes('2026-05-05 10:01:00'));
});

test('releaseLease throws on missing/invalid nextRunAt before any SQL', async () => {
  for (const bad of [undefined, null, new Date('nope')]) {
    const db = fakeDb();
    await assert.rejects(() => releaseLease(1, 'p', 'tok', { nextRunAt: bad, failed: false }, NOW, db), /nextRunAt/);
    assert.equal(db.calls.length, 0);
  }
});

test('fromSqlUtc reinterprets a local-built Date as UTC wall-clock', () => {
  assert.equal(fromSqlUtc(new Date(2026, 10, 10, 12, 0, 0)).toISOString(), '2026-11-10T12:00:00.000Z');
});

test('claimProjectNow seeds skeleton row from user_projects, only when owned', async () => {
  const db = fakeDb({
    queryOne: (sql) => (/FROM user_projects/.test(sql) ? { schedule: 'weekly', url_limit: 777 } : null)
  });
  assert.equal(await claimProjectNow(1, 'p', 'tok', NOW, db), true);
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.match(ins.sql, /INSERT IGNORE INTO project_sync_settings/);
  assert.match(ins.sql, /SELECT user_id, project_id, 0, 0, \?, \?, \?, \?, \? FROM user_projects WHERE user_id = \? AND project_id = \?/);
  assert.equal(ins.params[0], 1);
  assert.equal(ins.params[1], 'weekly');
  assert.equal(JSON.parse(ins.params[2]).maxUrls, 777);
});

test('claimProjectNow without a user_projects row: no insert, false', async () => {
  const db = fakeDb({ update: () => ({ affectedRows: 0 }) });
  assert.equal(await claimProjectNow(1, 'nope', 'tok', NOW, db), false);
  assert.equal(db.calls.filter((c) => c.kind === 'insert').length, 0);
});

test('saveSyncSettings stores validated flags/integrations; rejects unknown integration', async () => {
  const db = fakeDb({ queryOne: owns });
  const r = await saveSyncSettings(7, 'p1', { enabled: true, crawlEnabled: 'yes', integrations: ['gbp', 'gbp'] }, db);
  assert.equal(r.ok, true);
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.equal(ins.params[3], 1);
  assert.equal(ins.params[4], 1);
  assert.equal(ins.params[5], '["gbp"]');
  const bad = fakeDb({ queryOne: owns });
  assert.equal((await saveSyncSettings(7, 'p1', { integrations: ['x'] }, bad)).ok, false);
});

test('mergeSyncSettings shallow-merges a patch over saved settings', () => {
  const m = mergeSyncSettings({ enabled: true, frequency: 'daily', integrations: ['gbp'] }, { frequency: '6h', integrations: [] });
  assert.deepEqual(m, { enabled: true, frequency: '6h', integrations: [] });
});

test('run create/finish and source runs', async () => {
  const db = fakeDb({ insert: () => ({ insertId: 42 }) });
  assert.equal(await createRun({ userId: 1, projectId: 'p', trigger: 'manual', mode: 'full', scope: 'all' }, db), 42);
  assert.match(db.calls[0].sql, /INSERT INTO project_sync_runs/);
  assert.equal(await createSourceRun(42, 'crawl', db), 42);
  await finishRun(42, { status: 'ok', summary: { a: 1 }, error: 'x'.repeat(2000) }, db);
  const fr = db.calls.find((c) => /UPDATE project_sync_runs/.test(c.sql));
  assert.equal(fr.params.find((p) => typeof p === 'string' && p.startsWith('xx')).length, 1000);
  assert.ok(fr.params.includes('{"a":1}'));
  await finishSourceRun(5, { status: 'ok', recordsProcessed: 3, recordsChanged: 1 }, db);
  assert.match(db.calls.pop().sql, /UPDATE project_sync_source_runs/);
});

test('listRuns: scoped, newest first, no JSON ordering, inline limit', async () => {
  const db = fakeDb({
    query: (sql) => (/FROM project_sync_source_runs/.test(sql) ? [{ id: 1, run_id: 9 }] : [{ id: 9 }, { id: 8 }])
  });
  const out = await listRuns(1, 'p', { limit: 10, offset: 5 }, db);
  const q = db.calls[0];
  assert.match(q.sql, /WHERE user_id = \? AND project_id = \?/);
  assert.match(q.sql, /ORDER BY started_at DESC, id DESC LIMIT 10 OFFSET 5$/);
  assert.doesNotMatch(q.sql, /ORDER BY[^)]*(summary|options|integrations)/);
  assert.equal(out.runs.length, 2);
  assert.equal(out.sources.length, 1);
  assert.match(db.calls[1].sql, /run_id IN \(\?, \?\)/);
});

test('listOverview scoped by user', async () => {
  const db = fakeDb();
  await listOverview(4, { limit: 20, offset: 0 }, db);
  assert.match(db.calls[0].sql, /WHERE s\.user_id = \?/);
  assert.match(db.calls[0].sql, /LIMIT 20 OFFSET 0$/);
});

const stored = (key, over = {}) => ({
  module_key: key, enabled: 1, frequency: 'daily', custom_interval_minutes: null, start_at: '2030-01-01 09:00:00',
  next_run_at: '2030-01-02 09:00:00', last_run_at: null, last_status: null, last_error: null, consecutive_failures: 0,
  resume_sources: null, normal_next_run_at: null, ...over
});
const KEYS = ['crawl', 'gsc', 'pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix'];
const settingsRow = (over = {}) => ({
  enabled: 1, crawl_enabled: 1, gsc_enabled: 1, integrations_enabled: '["gbp","eeat"]', frequency: 'daily',
  timezone: 'UTC', mode: 'incremental', next_run_at: '2030-01-01 09:00:00', ...over
});
const moduleDb = (rows, row = settingsRow()) => fakeDb({
  queryOne: (sql) => (/FROM project_sync_settings/.test(sql) ? row : /FROM user_projects/.test(sql) ? { project_id: 'p1' } : null),
  query: (sql) => (/FROM project_sync_module_schedules/.test(sql) ? rows : [])
});
const moduleWrites = (db) => db.calls.filter((c) => c.kind === 'insert' && /INTO project_sync_module_schedules/.test(c.sql));
const projectWrite = (db) => db.calls.find((c) => c.kind === 'insert' && /INTO project_sync_settings/.test(c.sql));
const allStored = () => KEYS.map((k) => stored(k, k === 'eeat' || k === 'crawl' || k === 'gsc' ? {} : { enabled: 0, next_run_at: null }));
const patchOf = (settings, key, patch) => ({ ...settings, modules: { ...settings.modules, [key]: { ...settings.modules[key], ...patch } } });

test('getModuleSchedules lays stored rows over the seeded ones without writing', async () => {
  const db = moduleDb([stored('eeat', { frequency: 'weekly' })]);
  const m = await getModuleSchedules(1, 'p1', { enabled: true, gscEnabled: true, frequency: 'daily', integrations: [] }, db);
  assert.deepEqual([m.eeat.frequency, m.eeat.enabled, m.eeat.nextRunAt], ['weekly', true, '2030-01-02T09:00:00.000Z']);
  assert.deepEqual([m.gsc.enabled, m.semantic.enabled], [true, false]);
  assert.equal(db.calls.filter((c) => c.kind !== 'query').length, 0);
});

test('ensureModuleSchedules inserts all eight without overwriting', async () => {
  const db = moduleDb([]);
  await ensureModuleSchedules(1, 'p1', { gscEnabled: true, frequency: 'daily', integrations: [] }, db);
  assert.equal(moduleWrites(db).length, 8);
  for (const c of moduleWrites(db)) assert.match(c.sql, /^INSERT IGNORE/);
});

test('saving one module change writes only that module and keeps the others', async () => {
  const db = moduleDb(allStored());
  const current = await getSyncSettings(1, 'p1', db);
  db.calls.length = 0;
  const r = await saveSyncSettings(1, 'p1', patchOf(current, 'eeat', { frequency: 'weekly', startAt: '2031-05-05T08:00:00Z' }), db);
  assert.equal(r.ok, true);
  assert.deepEqual(moduleWrites(db).map((c) => c.params[2]), ['eeat']);
  assert.equal(r.settings.modules.eeat.nextRunAt, '2031-05-05T08:00:00.000Z');
  assert.equal(r.settings.modules.gsc.nextRunAt, '2030-01-02T09:00:00.000Z');
  assert.equal(r.settings.nextRunAt, '2030-01-02T09:00:00.000Z');
});

test('saving mirrors the module switches onto the project row and keeps gbp', async () => {
  const db = moduleDb(allStored());
  const current = await getSyncSettings(1, 'p1', db);
  db.calls.length = 0;
  await saveSyncSettings(1, 'p1', patchOf(patchOf(current, 'crawl', { enabled: false }), 'w3c', { enabled: true }), db);
  const p = projectWrite(db).params;
  assert.equal(p[3], 0);
  assert.equal(p[4], 1);
  assert.deepEqual(JSON.parse(p[5]), ['gbp', 'eeat', 'w3c']);
});

test('a timezone change recalculates every switched-on module', async () => {
  const db = moduleDb(allStored());
  const current = await getSyncSettings(1, 'p1', db);
  db.calls.length = 0;
  await saveSyncSettings(1, 'p1', { ...current, timezone: 'Asia/Karachi' }, db);
  assert.ok(['crawl', 'gsc', 'eeat'].every((k) => moduleWrites(db).some((c) => c.params[2] === k)));
});

test('a save without modules (older callers) applies a changed frequency and switches to the modules', async () => {
  const db = moduleDb(allStored());
  const r = await saveSyncSettings(1, 'p1', { enabled: true, timezone: 'UTC', frequency: 'weekly', crawlEnabled: false, gscEnabled: true, integrations: ['semantic'] }, db);
  const m = r.settings.modules;
  assert.deepEqual([m.crawl.enabled, m.gsc.enabled, m.eeat.enabled, m.semantic.enabled], [false, true, false, true]);
  assert.equal(m.gsc.frequency, 'weekly');
});

test('an invalid module schedule saves nothing', async () => {
  const db = moduleDb(allStored());
  const current = await getSyncSettings(1, 'p1', db);
  db.calls.length = 0;
  const r = await saveSyncSettings(1, 'p1', patchOf(current, 'gtmetrix', { enabled: true, frequency: '1h' }), db);
  assert.equal(r.ok, false);
  assert.equal(db.calls.filter((c) => c.kind === 'insert' || c.kind === 'update').length, 0);
});

test('an unknown module name is rejected', async () => {
  const db = moduleDb(allStored());
  const r = await saveSyncSettings(1, 'p1', { enabled: true, modules: { evil: { enabled: true } } }, db);
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /Unknown module/);
});

test('listOverview gives each project its switched-on module frequencies in one query', async () => {
  const db = fakeDb({
    query: (sql) => (/FROM project_sync_module_schedules/.test(sql) ? [{ project_id: 'p1', frequency: 'weekly', custom_interval_minutes: null }]
      : /FROM project_sync_settings s/.test(sql) ? [{ project_id: 'p1' }, { project_id: 'p2' }] : [])
  });
  const rows = await listOverview(1, {}, db);
  assert.deepEqual(rows.map((r) => r.modules), [[{ enabled: true, frequency: 'weekly', customIntervalMinutes: null }], []]);
  assert.equal(db.calls.filter((c) => /project_sync_module_schedules/.test(c.sql)).length, 1);
});

test('pause keeps module times; resume moves only past ones forward', async () => {
  const rows = allStored().map((r) => (r.module_key === 'eeat' ? { ...r, start_at: '2020-01-01 09:00:00', next_run_at: '2020-01-02 09:00:00' } : r));
  let db = moduleDb(rows);
  await setPaused(1, 'p1', true, 'why', db);
  assert.equal(moduleWrites(db).length, 0);
  assert.equal(projectWrite(db).params[12], null);
  db = moduleDb(rows, settingsRow({ enabled: 0, next_run_at: null }));
  const r = await setPaused(1, 'p1', false, undefined, db);
  assert.deepEqual(moduleWrites(db).map((c) => c.params[2]), ['eeat']);
  assert.ok(Date.parse(r.settings.modules.eeat.nextRunAt) > Date.now());
});

test('recordModuleRun never overwrites a time saved during the run', async () => {
  const patch = { nextRunAt: '2030-02-01T00:00:00Z', normalNextRunAt: null, resumeSources: [], consecutiveFailures: 0, lastRunAt: '2030-01-01T00:00:00Z', lastStatus: 'completed', lastError: null };
  let db = fakeDb();
  await recordModuleRun(1, 'p1', 'eeat', patch, { claimedAt: new Date('2030-01-01T00:00:00Z') }, db);
  assert.match(db.calls[0].sql, /next_run_at = IF\(next_run_at <= \?, \?, next_run_at\)/);
  assert.ok(db.calls[0].sql.indexOf('resume_sources = IF') < db.calls[0].sql.indexOf('next_run_at = IF(next_run_at'));
  db = fakeDb();
  await recordModuleRun(1, 'p1', 'eeat', patch, { keepSchedule: true }, db);
  assert.doesNotMatch(db.calls[0].sql, /next_run_at|consecutive_failures/);
  assert.match(db.calls[0].sql, /last_run_at = \?, last_status = \?, last_error = \?/);
});

test('releaseModuleLease is token guarded and takes the earliest module time', async () => {
  const db = fakeDb();
  await releaseModuleLease(1, 'p1', 'tok', new Date('2030-01-01T00:00:00Z'), db);
  const c = db.calls[0];
  assert.match(c.sql, /GREATEST\(MIN\(m\.next_run_at\), \?\)/);
  assert.match(c.sql, /WHEN s\.enabled = 0 THEN NULL/);
  assert.match(c.sql, /MAX\(m\.consecutive_failures\)/);
  assert.match(c.sql, /GROUP_CONCAT\(m\.resume_sources\)/);
  assert.match(c.sql, /WHERE s\.user_id = \? AND s\.project_id = \? AND s\.lease_token = \?$/);
  assert.ok(c.params.includes('2030-01-01 00:01:00'));
  assert.equal(c.params.at(-1), 'tok');
});

test('schema memo reset hook exists', () => {
  assert.equal(typeof __resetSyncSchemaMemoForTests, 'function');
  __resetSyncSchemaMemoForTests();
});

test('extendLease: token-guarded UTC update, true/false by affectedRows', async () => {
  const now = new Date('2026-03-04T05:06:07Z');
  let db = fakeDb({ update: () => ({ affectedRows: 1 }) });
  assert.equal(await extendLease(1, 'p', 'tok', now, db), true);
  const c = db.calls.find((x) => x.kind === 'update');
  assert.match(c.sql, /SET lease_expires_at = \? WHERE user_id = \? AND project_id = \? AND lease_token = \? AND lease_expires_at > \?/);
  assert.deepEqual(c.params, ['2026-03-04 05:21:07', 1, 'p', 'tok', '2026-03-04 05:06:07']);
  db = fakeDb({ update: () => ({ affectedRows: 0 }) });
  assert.equal(await extendLease(1, 'p', 'tok', now, db), false);
});

test('listRuns/listOverview return ISO strings for DATETIME fields (host-TZ independent)', async () => {
  const local = new Date(2026, 2, 4, 5, 6, 7); // mysql2 builds local-zone Dates from UTC wall clock
  const iso = '2026-03-04T05:06:07.000Z';
  let db = fakeDb({
    query: (sql) => (/FROM project_sync_source_runs/.test(sql)
      ? [{ id: 1, run_id: 9, started_at: local, finished_at: null }]
      : [{ id: 9, started_at: local, finished_at: '2026-03-04 05:06:07' }])
  });
  const out = await listRuns(1, 'p', {}, db);
  assert.equal(out.runs[0].started_at, iso);
  assert.equal(out.runs[0].finished_at, iso);
  assert.equal(out.sources[0].started_at, iso);
  assert.equal(out.sources[0].finished_at, null);
  db = fakeDb({ query: () => [{ project_id: 'p', next_run_at: local, last_run_at: null, last_run_started_at: local, last_run_finished_at: local }] });
  const ov = await listOverview(1, {}, db);
  assert.equal(ov[0].next_run_at, iso);
  assert.equal(ov[0].last_run_at, null);
  assert.equal(ov[0].last_run_finished_at, iso);
});

test('listOverview whitelisted filters are bound params; unknown values throw 400', async () => {
  const db = fakeDb();
  await listOverview(4, { status: 'failed', automation: 'on', mode: 'full', failed: true }, db);
  const c = db.calls.find((x) => /FROM project_sync_settings s/.test(x.sql));
  assert.match(c.sql, /r\.status = \?/);
  assert.match(c.sql, /s\.enabled = \?/);
  assert.match(c.sql, /s\.mode = \?/);
  assert.deepEqual(c.params, [4, 'failed', 1, 'full']);
  assert.doesNotMatch(c.sql, /ORDER BY[^L]*(options|summary|integrations)/);
  for (const bad of [{ status: 'x; DROP' }, { automation: 'maybe' }, { mode: 'turbo' }]) {
    await assert.rejects(() => listOverview(4, bad, db), (e) => e.status === 400);
  }
});

test('listOverview does one grouped crawl-stats query for the page, no N+1', async () => {
  const db = fakeDb({
    query: (sql) => (/project_crawl_pages/.test(sql)
      ? [{ project_id: 'a', state: 'new', n: 3 }, { project_id: 'a', state: 'error', n: 1 }]
      : [{ project_id: 'a' }, { project_id: 'b' }])
  });
  const out = await listOverview(4, {}, db);
  assert.equal(db.calls.filter((c) => /project_crawl_pages/.test(c.sql)).length, 1);
  assert.match(db.calls[db.calls.length - 1].sql, /project_id IN \(\?, \?\)/);
  assert.equal(out[0].crawl_stats.total, 4);
  assert.equal(out[0].crawl_stats.byState.new, 3);
  assert.equal(out[1].crawl_stats.total, 0);
});

test('setPaused: pause disables, clears next_run_at, scoped; unknown project not ok', async () => {
  const db = fakeDb({ queryOne: (sql) => (/FROM project_sync_settings/.test(sql) ? { user_id: 4, project_id: 'p1', enabled: 1, frequency: 'daily', mode: 'incremental', timezone: 'UTC', gsc_enabled: 1 } : owns(sql)) });
  const r = await setPaused(4, 'p1', true, 'Paused by user', db);
  assert.equal(r.ok, true);
  assert.equal(r.settings.enabled, false);
  const upd = db.calls.filter((c) => c.kind === 'update').pop();
  assert.match(upd.sql, /enabled = 0, next_run_at = NULL, paused_reason = \?/);
  assert.match(upd.sql, /WHERE user_id = \? AND project_id = \?/);
  assert.equal(upd.params[0], 'Paused by user');
  assert.deepEqual(upd.params.slice(2), [4, 'p1']);
  const none = await setPaused(4, 'zz', true, 'x', fakeDb());
  assert.equal(none.ok, false);
});

test('setPaused: resume enables and recomputes next_run_at', async () => {
  const db = fakeDb({ queryOne: (sql) => (/FROM project_sync_settings/.test(sql) ? { user_id: 4, project_id: 'p1', enabled: 0, frequency: 'daily', mode: 'incremental', timezone: 'UTC', gsc_enabled: 1, paused_reason: 'Paused by user' } : owns(sql)) });
  const r = await setPaused(4, 'p1', false, null, db);
  assert.equal(r.ok, true);
  assert.equal(r.settings.enabled, true);
  assert.ok(r.settings.nextRunAt);
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.match(ins.sql, /paused_reason = NULL/);
  assert.equal(ins.params[2], 1);
});

test('rowToSettings exposes resumeScope array and normalNextRunAt ISO', async () => {
  const db = fakeDb({ queryOne: () => ({ user_id: 1, project_id: 'p', enabled: 1, resume_scope: 'crawl,pagespeed', normal_next_run_at: '2026-03-04 05:06:07' }) });
  const s = await getSyncSettings(1, 'p', db);
  assert.deepEqual(s.resumeScope, ['crawl', 'pagespeed']);
  assert.equal(s.normalNextRunAt, '2026-03-04T05:06:07.000Z');
});

test('releaseLease resume: set first, cleared when disabled or re-saved; null clears; undefined untouched', async () => {
  const NEXT = new Date('2026-03-04T05:11:07Z');
  const NORMAL = new Date('2026-03-05T05:06:07Z');
  const NOWD = new Date('2026-03-04T05:06:07Z');
  let db = fakeDb();
  await releaseLease(1, 'p', 'tok', { nextRunAt: NEXT, failed: false, resume: { scope: ['crawl', 'pagespeed'], normalNextRunAt: NORMAL } }, NOWD, db);
  let c = db.calls.find((x) => x.kind === 'update');
  assert.match(c.sql, /SET resume_scope = CASE WHEN \(enabled = 0 OR \(next_run_at IS NOT NULL AND next_run_at > \?\)\) THEN NULL ELSE \? END, normal_next_run_at = CASE/);
  assert.ok(c.sql.indexOf('resume_scope') < c.sql.indexOf('next_run_at = CASE WHEN enabled = 0'));
  assert.deepEqual(c.params.slice(0, 4), ['2026-03-04 05:06:07', 'crawl,pagespeed', '2026-03-04 05:06:07', '2026-03-05 05:06:07']);
  db = fakeDb();
  await releaseLease(1, 'p', 'tok', { nextRunAt: NEXT, failed: true, resume: null }, NOWD, db);
  c = db.calls.find((x) => x.kind === 'update');
  assert.match(c.sql, /SET resume_scope = NULL, normal_next_run_at = NULL,/);
  db = fakeDb();
  await releaseLease(1, 'p', 'tok', { nextRunAt: NEXT, failed: false }, NOWD, db);
  assert.doesNotMatch(db.calls.find((x) => x.kind === 'update').sql, /resume_scope/);
  await assert.rejects(() => releaseLease(1, 'p', 'tok', { nextRunAt: NEXT, resume: { scope: [], normalNextRunAt: NORMAL } }, NOWD, fakeDb()), /resume/);
});

test('listOverview failed filter SQL and resuming flag', async () => {
  let db = fakeDb();
  await listOverview(4, { failed: '1' }, db);
  assert.match(db.calls.find((x) => /FROM project_sync_settings s/.test(x.sql)).sql, /\(r\.status IN \('failed', 'completed_with_errors'\) OR s\.consecutive_failures > 0\)/);
  db = fakeDb();
  await listOverview(4, { failed: false }, db);
  assert.doesNotMatch(db.calls.find((x) => /FROM project_sync_settings s/.test(x.sql)).sql, /consecutive_failures > 0/);
  db = fakeDb({ query: (sql) => (/project_crawl_pages/.test(sql) ? [] : [{ project_id: 'a', resume_scope: 'crawl' }, { project_id: 'b', resume_scope: null }]) });
  const out = await listOverview(4, {}, db);
  assert.equal(out[0].resuming, true);
  assert.deepEqual(out[0].resume_scope, ['crawl']);
  assert.equal(out[1].resuming, false);
});

test('setPaused resume resets failures and resume state; pause clears resume state', async () => {
  const row = { user_id: 4, project_id: 'p1', enabled: 0, frequency: 'daily', mode: 'incremental', timezone: 'UTC', gsc_enabled: 1, consecutive_failures: 7, resume_scope: 'crawl' };
  let db = fakeDb({ queryOne: (sql) => (/FROM project_sync_settings/.test(sql) ? row : owns(sql)) });
  const r = await setPaused(4, 'p1', false, null, db);
  assert.equal(r.settings.consecutiveFailures, 0);
  const upd = db.calls.filter((c) => c.kind === 'update').pop();
  assert.match(upd.sql, /consecutive_failures = 0, resume_scope = NULL, normal_next_run_at = NULL/);
  assert.match(upd.sql, /WHERE user_id = \? AND project_id = \?/);
  db = fakeDb({ queryOne: (sql) => (/FROM project_sync_settings/.test(sql) ? row : owns(sql)) });
  await setPaused(4, 'p1', true, 'Paused by user', db);
  assert.match(db.calls.filter((c) => c.kind === 'update').pop().sql, /resume_scope = NULL, normal_next_run_at = NULL/);
});

test('releaseLease keepSchedule: no next_run_at change, no resume columns, no nextRunAt needed, failures still updated', async () => {
  const NOWD = new Date('2026-03-04T05:06:07Z');
  let db = fakeDb();
  await releaseLease(1, 'p', 'tok', { failed: false, keepSchedule: true, resume: { scope: ['crawl'], normalNextRunAt: NOWD } }, NOWD, db);
  let c = db.calls.find((x) => x.kind === 'update');
  assert.match(c.sql, /next_run_at = CASE WHEN enabled = 0 THEN NULL ELSE next_run_at END/);
  assert.doesNotMatch(c.sql, /resume_scope|GREATEST|LEAST/);
  assert.match(c.sql, /consecutive_failures = 0/);
  assert.match(c.sql, /lease_token = \?$/);
  assert.equal(c.params[c.params.length - 1], 'tok');
  db = fakeDb();
  await releaseLease(1, 'p', 'tok', { failed: true, keepSchedule: true }, NOWD, db);
  c = db.calls.find((x) => x.kind === 'update');
  assert.doesNotMatch(c.sql, /GREATEST|LEAST\(\?/);
  assert.match(c.sql, /consecutive_failures = consecutive_failures \+ 1/);
  await assert.rejects(() => releaseLease(1, 'p', 'tok', { failed: false }, NOWD, fakeDb()), /nextRunAt/);
});

test('releaseLease keepFailures keeps the counter on success only', async () => {
  const NOWD = new Date('2026-03-04T05:06:07Z');
  const NEXT = new Date('2026-03-04T05:11:07Z');
  let db = fakeDb();
  await releaseLease(1, 'p', 'tok', { nextRunAt: NEXT, failed: false, keepFailures: true }, NOWD, db);
  assert.match(db.calls.find((x) => x.kind === 'update').sql, /consecutive_failures = consecutive_failures,/);
  db = fakeDb();
  await releaseLease(1, 'p', 'tok', { nextRunAt: NEXT, failed: true, keepFailures: true }, NOWD, db);
  assert.match(db.calls.find((x) => x.kind === 'update').sql, /consecutive_failures = consecutive_failures \+ 1/);
});

test('listOverview attaches latest source row per (project, source) from one grouped, user-scoped query', async () => {
  const db = fakeDb({
    query: (sql) => (/FROM project_sync_settings s/.test(sql)
      ? [{ project_id: 'a', last_run_id: 7 }, { project_id: 'b', last_run_id: null }]
      : /FROM project_sync_source_runs/.test(sql)
        ? [
          { project_id: 'a', source: 'gsc', status: 'completed', records_processed: '5', summary: '{"hasMore":true}', started_at: '2026-03-04 05:06:07', finished_at: null },
          { project_id: 'a', source: 'crawl', status: 'failed', records_processed: 0, summary: 'not json', error: 'x', started_at: '2026-03-04 06:00:00', finished_at: '2026-03-04 06:01:00' }
        ]
        : [])
  });
  const out = await listOverview(1, {}, db);
  const q = db.calls.filter((x) => /FROM project_sync_source_runs/.test(x.sql));
  assert.equal(q.length, 1);
  assert.match(q[0].sql, /MAX\(sr2\.id\) AS max_id/);
  assert.match(q[0].sql, /WHERE r\.user_id = \? AND r\.project_id IN \(\?, \?\)/);
  assert.match(q[0].sql, /GROUP BY r\.project_id, sr2\.source\) m ON m\.max_id = sr\.id/);
  assert.doesNotMatch(q[0].sql, /ORDER BY/);
  assert.deepEqual(q[0].params, [1, 'a', 'b']);
  assert.deepEqual(out[0].last_run_sources, [
    { source: 'gsc', status: 'completed', recordsProcessed: 5, summary: { hasMore: true }, error: null, started_at: '2026-03-04T05:06:07.000Z', finished_at: null },
    { source: 'crawl', status: 'failed', recordsProcessed: 0, summary: null, error: 'x', started_at: '2026-03-04T06:00:00.000Z', finished_at: '2026-03-04T06:01:00.000Z' }
  ]);
  assert.deepEqual(out[1].last_run_sources, []);
});

test('listLatestSources: scoped query for one project, no project_id in rows', async () => {
  const db = fakeDb({ query: () => [{ project_id: 'p1', source: 'gsc', status: 'completed', summary: '{}', started_at: '2026-03-04 05:06:07', finished_at: null }] });
  const out = await listLatestSources(7, 'p1', db);
  assert.deepEqual(db.calls[0].params, [7, 'p1']);
  assert.equal(out[0].project_id, undefined);
  assert.equal(out[0].started_at, '2026-03-04T05:06:07.000Z');
  assert.deepEqual(await listLatestSources(7, 'p1', fakeDb()), []);
});

test('listOverview joins user_projects collation-explicitly (sync tables may be 0900_ai_ci, legacy is general_ci)', async () => {
  const db = fakeDb();
  await listOverview(1, {}, db);
  const sql = db.calls.find((c) => /FROM project_sync_settings s/.test(c.sql)).sql;
  assert.match(sql, /p\.project_id = s\.project_id COLLATE utf8mb4_general_ci/);
});

test('source scan: every sync-*.js join against user_projects/users on a string column carries a COLLATE', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = path.resolve('functions/_lib');
  const files = fs.readdirSync(dir).filter((f) => /^sync-.*\.js$/.test(f) && !f.endsWith('.test.js'));
  const apiFile = path.resolve('functions/api/sync/index.js');
  const sources = [...files.map((f) => path.join(dir, f)), apiFile];
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/JOIN\s+(user_projects|users)\b[^`'"]*/gi)) {
      const clause = m[0].split(/\bWHERE\b|\bLEFT\s+JOIN\b|\bORDER\b/i)[0];
      if (/\.(project_id|domain|project_name|email)\s*=/.test(clause)) {
        assert.match(clause, /COLLATE\s+utf8mb4_general_ci/, `${path.basename(file)}: ${clause.trim()}`);
      }
    }
  }
});

test('countOverview applies the same filters as listOverview and returns a number', async () => {
  const calls = [];
  const db = {
    query: async () => [],
    queryOne: async (sql, params) => { calls.push({ sql: sql.replace(/\s+/g, ' '), params }); return { n: '73' }; },
    insert: async () => ({}), update: async () => ({})
  };
  assert.equal(await countOverview(4, { status: 'failed', automation: 'on' }, db), 73);
  const call = calls.at(-1);
  assert.match(call.sql, /SELECT COUNT\(\*\) AS n FROM project_sync_settings s .*WHERE s\.user_id = \? AND r\.status = \? AND s\.enabled = \?/);
  assert.doesNotMatch(call.sql, /LIMIT \d+ OFFSET/);
  assert.deepEqual(call.params, [4, 'failed', 1]);
});
