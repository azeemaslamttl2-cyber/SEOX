import test from 'node:test';
import assert from 'node:assert/strict';
import { describeSpeedSchedule, formatReportTime, isNewerStamp } from '../src/lib/speedSchedule.js';
import { startSpeedRun, speedRunState } from '../src/lib/speedRun.js';
import { handleSyncRequest } from '../functions/api/sync/index.js';

const now = new Date('2026-11-27T10:00:00Z');
const on = { enabled: true, integrations: ['pagespeed'], frequency: 'weekly', nextRunAt: '2026-12-02T06:12:00Z', resumeScope: [] };

test('an active schedule gives its frequency and next time', () => {
  assert.deepEqual(describeSpeedSchedule(on, now), { enabled: true, reason: '', frequency: 'Every week', nextAt: on.nextRunAt, due: false });
  assert.equal(describeSpeedSchedule({ ...on, frequency: 'daily' }, now).frequency, 'Every 24 hours');
  assert.equal(describeSpeedSchedule({ ...on, frequency: 'custom', customIntervalMinutes: 120 }, now).frequency, 'Every 2 hours');
  assert.equal(describeSpeedSchedule({ ...on, frequency: 'custom', customIntervalMinutes: 90 }, now).frequency, 'Every 90 minutes');
});

test('disabled, paused or without PageSpeed means automatic testing is off', () => {
  for (const settings of [{ ...on, enabled: false }, { ...on, pausedReason: 'Paused by user' }, { ...on, integrations: [] }, { ...on, integrations: null }]) {
    const out = describeSpeedSchedule(settings, now);
    assert.equal(out.enabled, false);
    assert.ok(out.reason);
    assert.equal(out.nextAt, null);
  }
});

test('an overdue run is "due", and a resume slice without PageSpeed shows the normal slot', () => {
  assert.equal(describeSpeedSchedule({ ...on, nextRunAt: '2026-11-27T09:00:00Z' }, now).due, true);
  const resume = { ...on, nextRunAt: '2026-11-27T10:04:00Z', resumeScope: ['crawl'], normalNextRunAt: '2026-12-03T00:00:00Z' };
  assert.equal(describeSpeedSchedule(resume, now).nextAt, resume.normalNextRunAt);
  assert.equal(describeSpeedSchedule({ ...resume, resumeScope: ['pagespeed'] }, now).nextAt, resume.nextRunAt);
});

test('times are readable in the given zone', () => {
  assert.equal(formatReportTime('2026-11-27T09:45:00Z', 'Asia/Karachi'), 'November 27, 2026 at 2:45 PM GMT+5');
  assert.equal(formatReportTime('', 'Asia/Karachi'), '');
  assert.equal(formatReportTime('nonsense'), '');
});

test('only a newer report or a new failure counts as a change', () => {
  const shown = { analyzedAt: '2026-11-27T09:00:00.000Z' };
  assert.equal(isNewerStamp({ analyzedAt: '2026-11-27T09:30:00.000Z' }, shown), true);
  assert.equal(isNewerStamp({ analyzedAt: '2026-11-20T00:00:00.000Z' }, shown), false);
  assert.equal(isNewerStamp({ analyzedAt: shown.analyzedAt }, shown), false);
  assert.equal(isNewerStamp({ analyzedAt: shown.analyzedAt, failedAt: '2026-11-27T09:40:00.000Z' }, shown), true);
  assert.equal(isNewerStamp({ analyzedAt: shown.analyzedAt, failedAt: '2026-11-27T09:40:00.000Z' }, { ...shown, lastFailure: { at: '2026-11-27T09:40:00.000Z' } }), false);
  assert.equal(isNewerStamp({ analyzedAt: null }, {}), false);
});

test('one test per website at a time; a failure is kept for the page to show', async () => {
  let started = 0;
  let release;
  const task = () => { started += 1; return new Promise((resolve) => { release = resolve; }); };
  const first = startSpeedRun('p1', task);
  const second = startSpeedRun('p1', task);
  assert.equal(first, second);
  assert.equal(started, 1);
  assert.equal(speedRunState('p1').running, true);
  assert.equal(speedRunState('p2').running, false);
  release();
  await first;
  assert.deepEqual([speedRunState('p1').running, speedRunState('p1').finished], [false, 1]);
  await startSpeedRun('p1', async () => { throw new Error('PageSpeed quota'); });
  assert.equal(speedRunState('p1').error, 'PageSpeed quota');
});

test('each module shows its own next run and frequency', () => {
  const base = { enabled: true, integrations: ['eeat', 'semantic'], frequency: 'daily', nextRunAt: '2099-01-01T00:00:00Z', modules: {
    eeat: { enabled: true, frequency: 'monthly', nextRunAt: '2099-03-01T00:00:00Z' },
    semantic: { enabled: true, frequency: '6h', nextRunAt: '2099-02-01T00:00:00Z' },
    pagespeed: { enabled: false, frequency: 'daily', nextRunAt: null },
  } };
  const eeat = describeSpeedSchedule(base, new Date(), { key: 'eeat', label: 'EEAT Audit' });
  assert.deepEqual([eeat.enabled, eeat.frequency, eeat.nextAt], [true, 'Every month', '2099-03-01T00:00:00Z']);
  const semantic = describeSpeedSchedule(base, new Date(), { key: 'semantic', label: 'Semantic Audit' });
  assert.deepEqual([semantic.frequency, semantic.nextAt], ['Every 6 hours', '2099-02-01T00:00:00Z']);
  assert.match(describeSpeedSchedule(base).reason, /PageSpeed is not selected/);
  assert.equal(describeSpeedSchedule({ ...base, enabled: false }, new Date(), { key: 'eeat', label: 'EEAT Audit' }).enabled, false);
});

test('GET view=schedule returns the settings and the stored report stamp for the owner only', async () => {
  const deps = {
    verifyAccessToken: async () => ({ uid: 7 }),
    store: { getSyncSettings: async (u, p) => (p === 'mine' ? on : null) },
    runStamp: async () => ({ analyzedAt: 'a', failedAt: null }),
  };
  const get = (id) => handleSyncRequest({ request: new Request(`http://x/api/sync?view=schedule&projectId=${id}`), env: {} }, deps);
  const res = await get('mine');
  assert.deepEqual(await res.json(), { settings: on, stamp: { analyzedAt: 'a', failedAt: null } });
  assert.equal((await get('theirs')).status, 404);
});
