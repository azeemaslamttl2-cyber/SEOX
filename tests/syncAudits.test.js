import test from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT_SOURCE_KEYS, createAuditSources } from '../functions/_lib/sync-audits.js';
import { runServerAudit } from '../functions/_lib/server-audits.js';
import { runProjectSync, SOURCES, SYNC_SOURCE_KEYS } from '../functions/_lib/sync-runner.js';
import { SYNC_INTEGRATION_KEYS, validateSyncSettings } from '../functions/_lib/sync-schedule.js';
import { describeSpeedSchedule, isNewerStamp } from '../src/lib/speedSchedule.js';

const project = { user_id: 7, project_id: 'p1', full_url: 'https://example.com/' };
const KEYS = ['eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix'];

const fakeStore = () => {
  const calls = { save: [], fail: [] };
  return { calls, save: async (...a) => calls.save.push(a), fail: async (...a) => calls.fail.push(a) };
};
const sourcesWith = (deps) => Object.fromEntries(createAuditSources(deps).map((s) => [s.key, s]));

test('the five modules are schedulable sources and run only when ticked', () => {
  assert.deepEqual(AUDIT_SOURCE_KEYS, KEYS);
  for (const key of KEYS) {
    assert.ok(SYNC_INTEGRATION_KEYS.includes(key), key);
    assert.ok(SYNC_SOURCE_KEYS.includes(key), key);
    const source = SOURCES.find((s) => s.key === key);
    assert.equal(source.enabled({ integrations: [key] }), true, key);
    assert.equal(source.enabled({ integrations: ['pagespeed'] }), false, key);
  }
  assert.equal(validateSyncSettings({ integrations: ['pagespeed', ...KEYS] }).ok, true);
});

test('a successful audit is saved under the key its page reads, stamped and marked scheduled', async () => {
  const store = fakeStore();
  const sources = sourcesWith({ ...store, measure: async (key) => ({ checked: key }) });
  for (const [key, toolKey] of [['eeat', 'eeat'], ['semantic', 'semantic'], ['crawlOptimization', 'crawlOptimization'], ['w3c', 'w3c-validation']]) {
    const out = await sources[key].run({ env: {}, project, options: { budgetMs: 60000 } });
    assert.equal(out.status, 'completed', key);
    const [savedProject, savedKey, url, result] = store.calls.save.at(-1);
    assert.deepEqual([savedProject, savedKey, url], [project, toolKey, 'https://example.com/']);
    assert.equal(result.checked, key);
    assert.equal(result.source, 'scheduled');
    assert.ok(Date.parse(result.syncedAt));
  }
  assert.equal(store.calls.fail.length, 0);
});

test('a failed or too slow audit saves nothing and records why', async () => {
  const store = fakeStore();
  let out = await sourcesWith({ ...store, measure: async () => { throw new Error('The page returned HTTP 503'); } }).eeat.run({ env: {}, project, options: {} });
  assert.deepEqual([out.status, out.error], ['failed', 'The page returned HTTP 503']);
  out = await sourcesWith({ ...store, measure: () => new Promise(() => {}) }).w3c.run({ env: {}, project, options: { budgetMs: 30 } });
  assert.match(out.error, /too long/);
  assert.equal(store.calls.save.length, 0);
  assert.deepEqual(store.calls.fail.map((c) => c[1]), ['eeat', 'w3c-validation']);
});

test('GTmetrix is skipped without a connected key, otherwise one test is started', async () => {
  const started = [];
  const make = (connected) => sourcesWith({
    ...fakeStore(),
    gtmetrix: { getSettings: async () => ({ connected }), startAnalysis: async (a) => (started.push(a), { reused: false }) },
  }).gtmetrix;
  assert.equal((await make(false).run({ env: {}, project, options: {} })).summary.skipped, 'not_configured');
  assert.equal(started.length, 0);
  assert.equal((await make(true).run({ env: {}, project, options: {} })).status, 'completed');
  assert.deepEqual([started.length, started[0].userId, started[0].projectId], [1, 7, 'p1']);
});

test('a failed audit does not back off or retry the rest of the project sync', async () => {
  const releases = [];
  const store = {
    extendLease: async () => true, createRun: async () => 1, createSourceRun: async () => 1,
    finishSourceRun: async () => {}, finishRun: async () => {},
    ensureModuleSchedules: async () => Object.fromEntries(['gsc', 'w3c', 'gtmetrix'].map((k) => [k, { enabled: true, frequency: 'daily', nextRunAt: new Date(Date.now() - 1000).toISOString(), consecutiveFailures: 0, resumeSources: [] }])),
    recordModuleRun: async (u, p, key, patch) => releases.push([key, patch]),
    releaseModuleLease: async () => {},
  };
  const src = (key, status) => ({ key, enabled: () => true, run: async () => ({ status }) });
  await runProjectSync({}, { userId: 7, projectId: 'p1', trigger: 'scheduled', token: 't', settings: { enabled: true, frequency: 'daily', nextRunAt: new Date().toISOString() } },
    { store, sources: [src('gsc', 'completed'), src('w3c', 'failed'), src('gtmetrix', 'failed')], loadProject: async () => project });
  assert.deepEqual(releases.map(([k]) => k), ['gsc', 'w3c', 'gtmetrix']);
  for (const [, patch] of releases) {
    assert.deepEqual(patch.resumeSources, []);
    assert.ok(Date.parse(patch.nextRunAt) > Date.now() + 3600000);
  }
});

test('server audits run the page code on server-fetched HTML', async () => {
  const html = '<!doctype html><html lang="en"><head><title>Solar panels in Pakistan</title><meta name="description" content="Solar panels and energy"><link rel="canonical" href="https://example.com/"></head>'
    + '<body><header><h1>Solar panels</h1></header><main><p>Solar panels cut energy bills. Solar energy is clean.</p><a href="/about">About us</a><img src="a.png" alt="panel"></main></body></html>';
  const fetchers = {
    fetchCrawlTarget: async (url) => ({ url, finalUrl: url, status: 200, audit: {}, links: [], resources: [], sitemaps: [], loadTime: 200, sizeKb: 2 }),
    fetchPageHtml: async () => html,
    fetchEntities: async () => null,
  };
  const semantic = await runServerAudit('semantic', 'https://example.com/', {}, fetchers);
  assert.ok(semantic.seoScore > 0);
  assert.ok(JSON.stringify(semantic).includes('Solar panels in Pakistan'));
  assert.ok(semantic.relevantKeywords.some((k) => /solar/i.test(k.keyword)));
  assert.ok((await runServerAudit('eeat', 'https://example.com/', {}, fetchers)).sections.length > 0);
  assert.ok((await runServerAudit('crawlOptimization', 'https://example.com/', {}, fetchers)).totalChecks > 0);

  for (const key of ['semantic', 'eeat', 'crawlOptimization']) {
    await assert.rejects(runServerAudit(key, 'https://example.com/', {}, { ...fetchers, fetchPageHtml: async () => '' }), /could not be read/, key);
    await assert.rejects(runServerAudit(key, 'https://example.com/', {}, { ...fetchers, fetchCrawlTarget: async () => ({ status: 503 }) }), /503/, key);
  }
});

test('each module describes its own schedule and notices its own newer results', () => {
  const on = { enabled: true, integrations: ['eeat'], frequency: 'weekly', nextRunAt: '2099-01-01T00:00:00Z', resumeScope: [] };
  assert.equal(describeSpeedSchedule(on, new Date(), { key: 'eeat', label: 'EEAT Audit' }).enabled, true);
  const off = describeSpeedSchedule(on, new Date(), { key: 'semantic', label: 'Semantic Audit' });
  assert.equal(off.enabled, false);
  assert.match(off.reason, /Semantic Audit is not selected/);
  assert.equal(isNewerStamp({ analyzedAt: '2026-11-28T00:00:00Z' }, { syncedAt: '2026-11-27T00:00:00Z' }), true);
  assert.equal(isNewerStamp({ analyzedAt: '2026-11-27T00:00:00Z' }, { generatedAt: '2026-11-27T00:00:00Z' }), false);
});
