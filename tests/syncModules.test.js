import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULE_KEYS, moduleOf, seedModules, validateModules, scheduleChanged, dueModules, afterRun } from '../functions/_lib/sync-modules.js';

const NOW = new Date('2026-06-01T10:00:00Z');
const NEXT_DAY = '2026-06-02T09:00:00.000Z';
const at = (minutes) => new Date(NOW.getTime() + minutes * 60000).toISOString();
const mod = (over = {}) => ({
  enabled: true, frequency: 'daily', customIntervalMinutes: null, startAt: '2026-05-01T09:00:00.000Z',
  nextRunAt: '2026-06-01T09:00:00.000Z', lastRunAt: null, lastStatus: null, lastError: null,
  consecutiveFailures: 0, resumeSources: [], normalNextRunAt: null, ...over,
});
const run = (module, key, results) => afterRun(module, key, results, { timezone: 'UTC', now: NOW });
const ok = (source, summary = {}) => ({ source, status: 'completed', summary });

test('eight modules; keywords belongs to Search Console', () => {
  assert.deepEqual(MODULE_KEYS, ['crawl', 'gsc', 'pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix']);
  assert.equal(moduleOf('keywords'), 'gsc');
  assert.equal(moduleOf('eeat'), 'eeat');
});

test('seed copies the project schedule and keeps an unfinished chain', () => {
  const m = seedModules({
    crawlEnabled: false, gscEnabled: true, integrations: ['eeat', 'gtmetrix'], frequency: '6h', startAt: null,
    nextRunAt: '2026-06-01T10:04:00.000Z', resumeScope: ['keywords'], normalNextRunAt: '2026-06-01T16:00:00.000Z',
  });
  assert.deepEqual([m.gsc.enabled, m.crawl.enabled, m.eeat.enabled, m.semantic.enabled], [true, false, true, false]);
  assert.deepEqual([m.gsc.nextRunAt, m.gsc.resumeSources], ['2026-06-01T10:04:00.000Z', ['keywords']]);
  assert.equal(m.eeat.nextRunAt, '2026-06-01T16:00:00.000Z');
  assert.equal(m.eeat.startAt, '2026-06-01T16:00:00.000Z');
  assert.equal(m.semantic.nextRunAt, null);
  assert.equal(m.gtmetrix.frequency, 'daily');
  assert.equal(m.eeat.frequency, '6h');
});

test('seed keeps earlier failures so a failing site does not retry sooner after the change', () => {
  const m = seedModules({ gscEnabled: true, crawlEnabled: false, frequency: 'daily', consecutiveFailures: 6 });
  assert.deepEqual([m.gsc.consecutiveFailures, m.crawl.consecutiveFailures], [6, 0]);
});

test('GTmetrix cannot run more than daily', () => {
  const bad = validateModules({ gtmetrix: { enabled: true, frequency: '12h' } });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /GTmetrix.*once a day/);
  assert.equal(validateModules({ gtmetrix: { enabled: true, frequency: 'custom', customIntervalMinutes: 1439 } }).ok, false);
  assert.equal(validateModules({ gtmetrix: { enabled: true, frequency: 'daily' } }).ok, true);
  assert.equal(validateModules({ eeat: { enabled: true, frequency: 'hourly' } }).ok, false);
  assert.equal(validateModules({ evil: {} }).ok, false);
});

test('only a real change of schedule counts', () => {
  assert.equal(scheduleChanged(mod(), mod({ nextRunAt: null, lastStatus: 'failed' })), false);
  assert.equal(scheduleChanged(mod(), mod({ frequency: 'weekly' })), true);
  assert.equal(scheduleChanged(mod(), mod({ startAt: '2026-05-01T08:00:00.000Z' })), true);
  assert.equal(scheduleChanged(mod(), mod({ enabled: false })), true);
  // The page's date-time box has no seconds.
  assert.equal(scheduleChanged(mod({ startAt: '2026-05-01T09:00:37.000Z' }), mod({ startAt: '2026-05-01T09:00:00.000Z' })), false);
});

test('only switched-on modules whose time has come are due', () => {
  const modules = { eeat: mod(), semantic: mod({ nextRunAt: at(1) }), w3c: mod({ enabled: false }), crawl: mod({ nextRunAt: null }) };
  assert.deepEqual(dueModules(modules, NOW), ['eeat']);
});

test('a completed run moves to the next slot', () => {
  const p = run(mod({ consecutiveFailures: 3 }), 'eeat', [ok('eeat')]);
  assert.deepEqual([p.nextRunAt, p.resumeSources, p.consecutiveFailures, p.normalNextRunAt], [NEXT_DAY, [], 0, null]);
  assert.deepEqual([p.lastStatus, p.lastRunAt, p.lastError], ['completed', NOW.toISOString(), null]);
});

test('a failed module check waits for its next slot; a failed PageSpeed retries with backoff', () => {
  const eeat = run(mod(), 'eeat', [{ source: 'eeat', status: 'failed', error: 'HTTP 503' }]);
  assert.deepEqual([eeat.nextRunAt, eeat.consecutiveFailures, eeat.lastStatus, eeat.lastError], [NEXT_DAY, 1, 'failed', 'HTTP 503']);
  const speed = run(mod(), 'pagespeed', [{ source: 'pagespeed', status: 'failed', error: 'x' }]);
  assert.deepEqual([speed.nextRunAt, speed.normalNextRunAt, speed.resumeSources, speed.consecutiveFailures], [at(5), NEXT_DAY, ['pagespeed'], 1]);
});

test('unfinished work comes back in 4.5 minutes and only for the unfinished source', () => {
  const more = run(mod(), 'gsc', [ok('gsc'), ok('keywords', { hasMore: true })]);
  assert.deepEqual([more.nextRunAt, more.resumeSources, more.normalNextRunAt], [at(4.5), ['keywords'], NEXT_DAY]);
  const done = run(mod({ resumeSources: ['keywords'], normalNextRunAt: '2026-06-01T18:00:00.000Z' }), 'gsc', [ok('keywords')]);
  assert.deepEqual([done.nextRunAt, done.resumeSources, done.normalNextRunAt], ['2026-06-01T18:00:00.000Z', [], null]);
});

test('a module that had no time to start stays pending and keeps its last result', () => {
  const p = run(mod({ lastRunAt: '2026-05-31T09:00:00.000Z', lastStatus: 'completed' }), 'w3c', [{ source: 'w3c', status: 'skipped', summary: { skipped: 'deadline' } }]);
  assert.deepEqual([p.nextRunAt, p.resumeSources], [at(4.5), ['w3c']]);
  assert.deepEqual([p.lastRunAt, p.lastStatus], ['2026-05-31T09:00:00.000Z', 'completed']);
});
