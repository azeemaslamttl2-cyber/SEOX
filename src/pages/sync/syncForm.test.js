import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsToForm, formToSettings, validateForm, applyToAll, FREQUENCY_OPTIONS } from './syncForm.js';
import { isoToZonedInput, zonedInputToIso } from '../../lib/zonedTime.js';

const settings = {
  enabled: true, frequency: 'custom', customIntervalMinutes: 90, startAt: '2026-11-12T09:00:00.000Z',
  timezone: 'Asia/Karachi', mode: 'full', crawlEnabled: true, gscEnabled: false, integrations: ['pagespeed'],
  respectRobots: false, maxUrls: 1200, maxDepth: 4, concurrency: 2, delayMs: 500, timeoutMs: 20000,
  includePatterns: ['/blog/*', '/shop/*'], excludePatterns: ['/admin/*'],
  nextRunAt: 'x', lastRunAt: 'y'
};
const base = () => settingsToForm(settings);

const MODULES = Object.fromEntries(['crawl', 'gsc', 'pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix'].map((k) => [k, {
  enabled: k !== 'gtmetrix', frequency: k === 'gtmetrix' ? 'weekly' : 'daily', customIntervalMinutes: null,
  startAt: '2026-12-01T04:00:00.000Z', nextRunAt: '2026-12-02T04:00:00.000Z',
}]));
const withModules = () => settingsToForm({ ...settings, modules: MODULES });

test('the picked time is read in the website timezone, whatever the browser timezone is', () => {
  const before = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    assert.equal(zonedInputToIso('2026-12-01T09:00', 'Asia/Karachi'), '2026-12-01T04:00:00.000Z');
    assert.equal(isoToZonedInput('2026-12-01T04:00:00.000Z', 'Asia/Karachi'), '2026-12-01T09:00');
    assert.equal(zonedInputToIso('2026-07-01T09:00', 'America/New_York'), '2026-07-01T13:00:00.000Z');
    assert.equal(zonedInputToIso('', 'Asia/Karachi'), null);
    assert.equal(zonedInputToIso('2026-12-01T09:00', 'Nowhere/City'), null);
    assert.equal(isoToZonedInput(null, 'Asia/Karachi'), '');
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
});

test('each module has its own schedule in the form and in what is saved', () => {
  const form = withModules();
  assert.equal(form.modules.eeat.start, '2026-12-01T09:00');
  form.modules.eeat = { ...form.modules.eeat, frequency: 'weekly', start: '2026-12-03T18:30' };
  const out = formToSettings(form);
  assert.deepEqual(out.modules.eeat, { enabled: true, frequency: 'weekly', customIntervalMinutes: null, startAt: '2026-12-03T13:30:00.000Z' });
  assert.deepEqual(out.modules.gsc, { enabled: true, frequency: 'daily', customIntervalMinutes: null, startAt: '2026-12-01T04:00:00.000Z' });
  assert.equal(formToSettings(settingsToForm(settings)).modules, undefined);
});

test('apply to all copies the schedule but never makes GTmetrix run more than daily', () => {
  const next = applyToAll(withModules(), { frequency: '1h', customIntervalMinutes: '', start: '2026-12-05T07:00' });
  assert.deepEqual([next.modules.eeat.frequency, next.modules.eeat.start, next.modules.eeat.enabled], ['1h', '2026-12-05T07:00', true]);
  assert.deepEqual([next.modules.gtmetrix.frequency, next.modules.gtmetrix.start, next.modules.gtmetrix.enabled], ['daily', '2026-12-05T07:00', false]);
});

test('module custom intervals are checked, with a higher minimum for GTmetrix', () => {
  const form = withModules();
  form.modules.eeat = { ...form.modules.eeat, frequency: 'custom', customIntervalMinutes: '30' };
  form.modules.gtmetrix = { ...form.modules.gtmetrix, frequency: 'custom', customIntervalMinutes: '600' };
  const { ok, errors } = validateForm(form);
  assert.equal(ok, false);
  assert.match(errors.module_eeat, /EEAT Audit.*60/);
  assert.match(errors.module_gtmetrix, /GTmetrix.*1,440/);
  form.modules.gtmetrix = { ...form.modules.gtmetrix, frequency: '12h' };
  assert.match(validateForm(form).errors.module_gtmetrix, /once a day/);
});

test('round-trips every editable field', () => {
  const out = formToSettings(base());
  const expected = { ...settings };
  delete expected.nextRunAt; delete expected.lastRunAt;
  assert.deepEqual(out, expected);
});

test('pattern text parses one per line, trims and drops blanks', () => {
  const f = { ...base(), includePatterns: ' /a \r\n\n/b\n  ' };
  assert.deepEqual(formToSettings(f).includePatterns, ['/a', '/b']);
});

test('empty startAt becomes null; non-custom drops interval', () => {
  const out = formToSettings({ ...base(), startAt: '  ', frequency: 'daily' });
  assert.equal(out.startAt, null);
  assert.equal(out.customIntervalMinutes, null);
});

test('numbers coerced from strings', () => {
  const out = formToSettings({ ...base(), maxUrls: '77', delayMs: '0' });
  assert.equal(out.maxUrls, 77);
  assert.equal(out.delayMs, 0);
});

test('valid form passes', () => assert.deepEqual(validateForm(base()), { ok: true, errors: {} }));

test('custom interval bounds', () => {
  assert.ok(validateForm({ ...base(), customIntervalMinutes: '59' }).errors.customIntervalMinutes);
  assert.ok(validateForm({ ...base(), customIntervalMinutes: '525601' }).errors.customIntervalMinutes);
  assert.equal(validateForm({ ...base(), customIntervalMinutes: '60' }).ok, true);
  assert.equal(validateForm({ ...base(), frequency: 'daily', customIntervalMinutes: '' }).ok, true);
});

test('numeric bounds', () => {
  const cases = [
    ['maxUrls', 0, 1, 100000, 100001], ['maxDepth', 0, 1, 20, 21], ['concurrency', 0, 1, 5, 6],
    ['delayMs', -1, 0, 10000, 10001], ['timeoutMs', 999, 1000, 60000, 60001]
  ];
  for (const [key, lowBad, lowOk, highOk, highBad] of cases) {
    assert.ok(validateForm({ ...base(), [key]: String(lowBad) }).errors[key], `${key} low`);
    assert.ok(validateForm({ ...base(), [key]: String(highBad) }).errors[key], `${key} high`);
    assert.equal(validateForm({ ...base(), [key]: String(lowOk) }).ok, true);
    assert.equal(validateForm({ ...base(), [key]: String(highOk) }).ok, true);
  }
  assert.ok(validateForm({ ...base(), maxUrls: '1.5' }).errors.maxUrls);
  assert.ok(validateForm({ ...base(), maxUrls: '' }).errors.maxUrls);
});

test('pattern limits', () => {
  const many = Array.from({ length: 51 }, (_, i) => `/p${i}`).join('\n');
  assert.ok(validateForm({ ...base(), includePatterns: many }).errors.includePatterns);
  assert.ok(validateForm({ ...base(), excludePatterns: 'x'.repeat(201) }).errors.excludePatterns);
  assert.equal(validateForm({ ...base(), excludePatterns: 'x'.repeat(200) }).ok, true);
});

test('timezone, startAt, frequency, mode', () => {
  assert.ok(validateForm({ ...base(), timezone: 'Mars/Base' }).errors.timezone);
  assert.ok(validateForm({ ...base(), startAt: 'not a date' }).errors.startAt);
  assert.ok(validateForm({ ...base(), frequency: 'yearly' }).errors.frequency);
  assert.ok(validateForm({ ...base(), mode: 'x' }).errors.mode);
  assert.ok(FREQUENCY_OPTIONS.some((o) => o.value === 'custom'));
});

test('missing settings yield defaults', () => {
  const f = settingsToForm(null);
  assert.equal(f.frequency, 'daily');
  assert.equal(validateForm(f).ok, true);
});

test('startAt requires explicit offset or Z', () => {
  for (const ok of ['', '2026-11-12T09:00:00Z', '2026-11-12T09:00:00+05:00', '2026-11-12T09:00+0500']) {
    assert.equal(validateForm({ ...base(), startAt: ok }).ok, true, ok);
  }
  for (const bad of ['2026-11-12T09:00:00', '2026-11-12', '12345', 'junk', '2026-13-45T09:00:00Z']) {
    assert.ok(validateForm({ ...base(), startAt: bad }).errors.startAt, bad);
  }
});

test('concurrency 6-10 gets a specific hint', () => {
  assert.match(validateForm({ ...base(), concurrency: '8' }).errors.concurrency, /above the form maximum of 5/);
});
