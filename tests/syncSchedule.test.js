import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FREQUENCIES,
  DEFAULT_SYNC_SETTINGS,
  nextRunAt,
  catchUpNextRunAt,
  validateSyncSettings,
  SYNC_INTEGRATION_KEYS
} from '../functions/_lib/sync-schedule.js';

const d = (s) => new Date(s);

test('1h from 10:30Z lands on the startAt grid', () => {
  const s = { frequency: '1h', startAt: '2026-11-01T00:00:00Z', timezone: 'UTC' };
  assert.equal(nextRunAt(s, d('2026-11-10T10:30:00Z')).toISOString(), '2026-11-10T11:00:00.000Z');
  const s2 = { frequency: '1h', startAt: '2026-11-01T00:30:00Z', timezone: 'UTC' };
  assert.equal(nextRunAt(s2, d('2026-11-10T10:30:00Z')).toISOString(), '2026-11-10T11:30:00.000Z');
});

test('1h falls back to from as anchor and is strictly after', () => {
  const s = { frequency: '1h', timezone: 'UTC' };
  assert.equal(nextRunAt(s, d('2026-11-10T10:30:00Z')).toISOString(), '2026-11-10T11:30:00.000Z');
});

test('startAt in the future is returned as first slot', () => {
  const s = { frequency: 'daily', startAt: '2026-12-01T00:00:00Z', timezone: 'UTC' };
  assert.equal(nextRunAt(s, d('2026-11-10T00:00:00Z')).toISOString(), '2026-12-01T00:00:00.000Z');
});

test('daily in Asia/Karachi keeps 03:00 PKT', () => {
  const s = { frequency: 'daily', startAt: '2026-11-01T03:00:00+05:00', timezone: 'Asia/Karachi' };
  assert.equal(nextRunAt(s, d('2026-11-10T10:30:00Z')).toISOString(), '2026-11-10T22:00:00.000Z');
  assert.equal(nextRunAt(s, d('2026-11-10T22:00:00Z')).toISOString(), '2026-11-11T22:00:00.000Z');
});

test('monthly clamps to month end at same local time', () => {
  const s = { frequency: 'monthly', timezone: 'UTC' };
  assert.equal(nextRunAt(s, d('2027-01-31T09:15:00Z')).toISOString(), '2027-02-28T09:15:00.000Z');
  assert.equal(nextRunAt(s, d('2028-01-31T09:15:00Z')).toISOString(), '2028-02-29T09:15:00.000Z');
});

test('monthly does not drift after clamping (anchored on startAt)', () => {
  const s = { frequency: 'monthly', startAt: '2027-01-31T09:15:00Z', timezone: 'UTC' };
  assert.equal(nextRunAt(s, d('2027-02-28T09:15:00Z')).toISOString(), '2027-03-31T09:15:00.000Z');
});

test('DST zone: daily 02:30 across spring-forward is never past or non-existent', () => {
  const s = { frequency: 'daily', startAt: '2026-03-01T02:30:00-05:00', timezone: 'America/New_York' };
  const from = d('2026-03-08T01:00:00-05:00');
  const n = nextRunAt(s, from);
  assert.ok(n > from);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', day: '2-digit'
  }).formatToParts(n);
  const get = (t) => parts.find((p) => p.type === t).value;
  assert.notEqual(`${get('hour')}:${get('minute')}`, '02:30'); // 02:30 does not exist on Mar 8
  assert.equal(get('day'), '08');
  // following day returns to 02:30 local
  const n2 = nextRunAt(s, n);
  assert.equal(n2.toISOString(), '2026-03-09T06:30:00.000Z');
});

test('catchUpNextRunAt returns single future slot after long outage', () => {
  const s = { frequency: 'daily', startAt: '2026-11-01T00:00:00Z', timezone: 'UTC' };
  const now = d('2026-11-10T12:00:00Z');
  const r = catchUpNextRunAt(s, d('2026-11-05T00:00:00Z'), now);
  assert.ok(r instanceof Date);
  assert.equal(r.toISOString(), '2026-11-11T00:00:00.000Z');
  assert.equal(catchUpNextRunAt(s, null, now).toISOString(), '2026-11-11T00:00:00.000Z');
});

test('validation: custom interval bounds', () => {
  assert.equal(validateSyncSettings({ frequency: 'custom', customIntervalMinutes: 59 }).ok, false);
  const ok = validateSyncSettings({ frequency: 'custom', customIntervalMinutes: 60 });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.customIntervalMinutes, 60);
  assert.equal(validateSyncSettings({ frequency: 'custom', customIntervalMinutes: 525601 }).ok, false);
  assert.equal(validateSyncSettings({ frequency: 'custom', customIntervalMinutes: 90.5 }).ok, false);
});

test('validation: rejects bad frequency, timezone, caps, patterns', () => {
  assert.equal(validateSyncSettings({ frequency: 'every-minute' }).ok, false);
  assert.equal(validateSyncSettings({ timezone: 'Mars/Olympus' }).ok, false);
  assert.equal(validateSyncSettings({ maxUrls: 0 }).ok, false);
  assert.equal(validateSyncSettings({ mode: 'sideways' }).ok, false);
  assert.equal(validateSyncSettings({ includePatterns: Array(51).fill('/a/*') }).ok, false);
  assert.equal(validateSyncSettings({ excludePatterns: ['x'.repeat(201)] }).ok, false);
  assert.equal(validateSyncSettings({ excludePatterns: [5] }).ok, false);
});

test('validation: defaults, coercion, frequencies table', () => {
  const r = validateSyncSettings({ enabled: 'true' });
  assert.equal(r.ok, true);
  assert.equal(r.value.enabled, true);
  assert.equal(r.value.frequency, 'daily');
  assert.equal(r.value.timezone, 'Asia/Karachi');
  assert.equal(DEFAULT_SYNC_SETTINGS.enabled, false);
  assert.equal(FREQUENCIES['1h'], 60);
  assert.equal(FREQUENCIES.monthly, null);
  assert.equal(FREQUENCIES.custom, null);
});

test('2d: in frequency table and accepted by validation', () => {
  assert.equal(FREQUENCIES['2d'], 2880);
  assert.equal(validateSyncSettings({ frequency: '2d' }).ok, true);
});

test('2d in Asia/Karachi advances exactly two local days', () => {
  const s = { frequency: '2d', startAt: '2026-11-01T03:00:00+05:00', timezone: 'Asia/Karachi' };
  assert.equal(nextRunAt(s, d('2026-11-01T22:00:00Z')).toISOString(), '2026-11-02T22:00:00.000Z');
  assert.equal(nextRunAt(s, d('2026-11-02T22:00:00Z')).toISOString(), '2026-11-04T22:00:00.000Z');
});

test('2d across DST keeps local wall-clock time', () => {
  const s = { frequency: '2d', startAt: '2026-03-06T09:00:00-05:00', timezone: 'America/New_York' };
  // Mar 8 09:00 EDT = 13:00Z (DST began that morning)
  assert.equal(nextRunAt(s, d('2026-03-06T14:00:00Z')).toISOString(), '2026-03-08T13:00:00.000Z');
  assert.equal(nextRunAt(s, d('2026-03-08T13:00:00Z')).toISOString(), '2026-03-10T13:00:00.000Z');
});

test('validateSyncSettings: crawl/gsc flags and integrations', () => {
  const def = validateSyncSettings({});
  assert.equal(def.value.crawlEnabled, false);
  assert.equal(def.value.gscEnabled, true);
  assert.deepEqual(def.value.integrations, []);
  for (const t of ['yes', 'on', 'true', 1, true]) {
    assert.equal(validateSyncSettings({ crawlEnabled: t }).value.crawlEnabled, true);
  }
  assert.equal(validateSyncSettings({ gscEnabled: 'off' }).value.gscEnabled, false);
  assert.deepEqual(SYNC_INTEGRATION_KEYS, ['pagespeed', 'gbp', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix']);
  assert.deepEqual(validateSyncSettings({ integrations: ['gbp', 'gbp', 'pagespeed'] }).value.integrations, ['gbp', 'pagespeed']);
  assert.equal(validateSyncSettings({ integrations: ['evil'] }).ok, false);
  assert.equal(validateSyncSettings({ integrations: 'gbp' }).ok, false);
  assert.equal(validateSyncSettings({ integrations: new Array(11).fill('gbp') }).ok, false);
});
