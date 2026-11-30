import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, loadModuleResult } from './sources.js';
import { MODULES, getModule, pruneForPrompt } from './registry.js';

const at = new Date('2026-11-18T08:00:00Z');

const research = {
  search: { id: 1, mode: 'keyword', query: 'solar panels', location_code: 2586, language_code: 'en', source: 'dataforseo', estimated: true, created_at: at },
  results: [
    { keyword: 'solar panel price', search_volume: 1900, cpc: 0.8, competition: 'LOW', competition_index: 12, monthly_searches: [{ month: 1, search_volume: 1 }] },
    { keyword: 'best solar inverter', search_volume: 5400, cpc: 1.2, competition: 'MEDIUM', competition_index: 44, monthly_searches: [] },
    { keyword: 'zero volume phrase', search_volume: 0, cpc: 0, competition: null, competition_index: null, monthly_searches: [] },
  ],
};
const gscRow = (i, over = {}) => ({ keyword: `kw ${i}`, clicks: i, impressions: i * 20, ctr: 1.5, position: 11 + i / 10, prevClicks: i + 2, prevImpressions: i * 25, prevPosition: 9, lostStatus: null, lastSeenDate: '2026-11-10', topPage: `https://example.com/p${i}`, relevanceCategory: 'relevant', isBranded: false, ...over });
const ready = (rows, total = rows.length) => ({ rows, total, syncState: 'ready', syncing: false, lastSyncedAt: at.toISOString() });

test('research: top keywords by volume, estimate flag kept, totals counted from the data, monthly series dropped', async () => {
  const r = await SOURCES['keyword-research']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordSearch: async () => research } });
  assert.equal(r.result.query, 'solar panels');
  assert.equal(r.result.volumesAreEstimates, true);
  assert.equal(r.result.totalKeywords, 3);
  assert.equal(r.result.withVolume, 2);
  assert.deepEqual(r.result.keywords.map((k) => k.keyword), ['best solar inverter', 'solar panel price', 'zero volume phrase']);
  assert.ok(!JSON.stringify(r.result).includes('monthly'));
  assert.equal(r.updatedAt, at.toISOString());
  assert.equal(await SOURCES['keyword-research']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordSearch: async () => null } }), null);
  assert.equal(await SOURCES['keyword-research']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordSearch: async () => ({ search: research.search, results: [] }) } }), null);
});

test('suggest and ubersuggest: only non-empty groups, capped, and an explicit note that there is no volume data', async () => {
  const suggest = { search: { id: 2, keyword: 'solar', region_code: 'pk', created_at: at }, suggestions: ['solar panel', 'solar inverter'], letters: { A: ['solar a1', 'solar a2'], B: [] }, numbers: { 1: [] } };
  const s = await SOURCES['keyword-suggest']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordSuggestSearch: async () => suggest } });
  assert.deepEqual(Object.keys(s.result.byLetter), ['A']);
  assert.equal(s.result.totalSuggestions, 4);
  assert.match(s.result.note, /no search volume/i);
  const none = { ...suggest, suggestions: [], letters: { A: [] }, numbers: {} };
  assert.equal(await SOURCES['keyword-suggest']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordSuggestSearch: async () => none } }), null);

  const uber = { search: { id: 3, keyword: 'solar', region_code: 'pk', created_at: at }, results: { questions: { how: Array.from({ length: 25 }, (_, i) => `how solar ${i}`), why: [] }, comparisons: { vs: [] } } };
  const u = await SOURCES['keyword-ubersuggest']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordUbersuggestSearch: async () => uber } });
  assert.deepEqual(Object.keys(u.result.categories), ['questions']);
  assert.equal(u.result.categories.questions.how.length, 10);
  assert.equal(u.result.totalSuggestions, 25);
  assert.equal(await SOURCES['keyword-ubersuggest']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordUbersuggestSearch: async () => null } }), null);
});

test('low hanging / lost: same engine call the page makes (kind, 90-day range, relevant-only user role), nothing real until synced', async () => {
  const calls = [];
  const deps = { listKeywords: async (...args) => { calls.push(args); return ready(Array.from({ length: 50 }, (_, i) => gscRow(i + 1)), 120); } };
  const db = { marker: 'db' };
  const low = await SOURCES['low-hanging']({ db, userId: 7, projectId: 'p', deps });
  const lost = await SOURCES['lost-keywords']({ db, userId: 7, projectId: 'p', deps: { listKeywords: async (...a) => { calls.push(a); return ready([gscRow(1, { lostStatus: 'lost' })]); } } });
  assert.deepEqual([calls[0][0], calls[0][1], calls[0][2], calls[0][3].range, calls[0][4], calls[0][5]], [7, 'p', 'low-hanging', '3m', 'user', db]);
  assert.equal(calls[1][2], 'lost');
  assert.equal(low.result.lowHangingKeywords.length, 40);
  assert.equal(low.result.totalKeywords, 120);
  assert.equal(low.result.sampleIsPartial, true);
  assert.equal(lost.result.lostKeywords[0].lostStatus, 'lost');
  assert.equal(lost.result.sampleIsPartial, false);
  for (const id of ['low-hanging', 'lost-keywords']) {
    assert.equal(await SOURCES[id]({ db, userId: 7, projectId: 'p', deps: { listKeywords: async () => ({ rows: [], total: 0, syncState: 'syncing' }) } }), null);
    assert.equal(await SOURCES[id]({ db, userId: 7, projectId: 'p', deps: { listKeywords: async () => ({ rows: [], total: 0, syncState: 'no_gsc' }) } }), null);
  }
});

test('cannibalization: likely cases only, with status counts, nothing until synced', async () => {
  const calls = [];
  const rows = [{ keyword: 'solar panels', status: 'likely', pageCount: 2, totalClicks: 4, totalImpressions: 900, pages: [{ page: 'https://example.com/a', clicks: 3 }, { page: 'https://example.com/b', clicks: 1 }] }];
  const deps = { listCannibalization: async (...a) => { calls.push(a); return { rows, total: 1, statusCounts: { all: 9, likely: 1, possible: 3, normal: 5 }, syncState: 'ready', lastSyncedAt: at.toISOString() }; } };
  const r = await SOURCES.cannibalization({ db: 'DB', userId: 7, projectId: 'p', deps });
  assert.equal(calls[0][2].status, 'likely');
  assert.deepEqual(calls[0][3], { isAdmin: false, db: 'DB' });
  assert.equal(r.result.likelyCannibalizing, 1);
  assert.deepEqual(r.result.statusCounts, { all: 9, likely: 1, possible: 3, normal: 5 });
  assert.equal(r.result.keywords[0].pages.length, 2);
  assert.equal(await SOURCES.cannibalization({ db: 'DB', userId: 7, projectId: 'p', deps: { listCannibalization: async () => ({ rows: [], total: 0, syncState: 'no_gsc' }) } }), null);
});

test('every keyword module has a source; modules that existed before keep the old tool-result lookup unchanged', async () => {
  const keywordModules = MODULES.filter((m) => m.category === 'keywords').map((m) => m.id);
  assert.equal(keywordModules.length, 6);
  for (const id of keywordModules) assert.equal(typeof SOURCES[id], 'function', id);
  const older = MODULES.filter((m) => m.category !== 'keywords' && m.id !== 'gtmetrix'); // GTmetrix is new and has its own source
  for (const m of older) assert.equal(SOURCES[m.id], undefined, `${m.id} must not get a custom source`);
  const db = { queryOne: async (sql, params) => (/FROM tool_results/.test(sql) && params.includes('w3c-validation') ? { result: JSON.stringify({ totalErrors: 3 }), updated_at: 'u' } : null) };
  const got = await loadModuleResult(db, 1, 'p', getModule('w3c'));
  assert.deepEqual(got, { result: { totalErrors: 3 }, updatedAt: 'u' });
  assert.equal(await loadModuleResult({ queryOne: async () => null }, 1, 'p', getModule('speed')), null);
});

test('loader output survives the same pruner the service uses: valid JSON inside the prompt budget with the headline keys', async () => {
  const big = Array.from({ length: 40 }, (_, i) => gscRow(i + 1, { topPage: `https://example.com/${'x'.repeat(200)}${i}` }));
  const cases = [
    ['low-hanging', await SOURCES['low-hanging']({ db: {}, userId: 1, projectId: 'p', deps: { listKeywords: async () => ready(big, 500) } }), 'lowHangingKeywords'],
    ['keyword-research', await SOURCES['keyword-research']({ userId: 1, projectId: 'p', deps: { loadLatestKeywordSearch: async () => ({ ...research, results: Array.from({ length: 300 }, (_, i) => ({ keyword: `k${i}`, search_volume: 300 - i, cpc: 1, competition: 'LOW', competition_index: 5, monthly_searches: [] })) }) } }), 'keywords'],
  ];
  for (const [id, loaded, headline] of cases) {
    const pruned = pruneForPrompt(loaded.result, getModule(id));
    const out = JSON.parse(pruned.json);
    assert.ok(pruned.json.length <= 24000, `${id} pruned size ${pruned.json.length}`);
    assert.ok(Array.isArray(out[headline]) && out[headline].length > 0, `${id} keeps ${headline}`);
  }
});

// ---------------------------------------------------------------- GTmetrix module

const gtLatest = {
  id: 9, url: 'https://example.com/', gtReportId: 'rep9', grade: 'B', gtmetrixScore: 85, performanceScore: 78, structureScore: 91,
  reportCreated: '2026-11-19T10:00:00Z', createdAt: '2026-11-19T10:01:00Z', config: { location: 2, browser: 3 },
  metrics: { lcp: 3100, tbt: 700, cls: 0.05, fcp: 1200, speedIndex: 2000, tti: null, ttfb: 400, onload: 3000, fullyLoaded: 5200, pageBytes: 2048000, pageRequests: 64, htmlBytes: null },
  summary: { metrics: { lcp: { status: 'needs-improvement' }, tbt: { status: 'poor' }, cls: { status: 'good' } } },
  resources: { source: 'gtmetrix', rows: [{ type: 'image', label: 'Images', count: 20, transferred: 1000000 }, { type: 'script', label: 'JavaScript', count: 8, transferred: 400000 }] },
};
const gtPrevious = { ...gtLatest, id: 8, gtReportId: 'rep8', performanceScore: 65, structureScore: 85, reportCreated: '2026-11-01T10:00:00Z', metrics: { ...gtLatest.metrics, lcp: 4000, pageBytes: 3000000 } };
const gtRecs = [
  { id: 1, title: 'Efficiently encode images', category: 'load-opportunities', severity: 'high', displayValue: 'Potential savings of 300 KiB', resourceUrl: 'https://example.com/a.png', savingsMs: 450, savingsBytes: 307200 },
  { id: 2, title: 'Reduce unused JavaScript', category: 'diagnostics', severity: 'info', displayValue: null, resourceUrl: null, savingsMs: null, savingsBytes: 90000 },
];
const gtSlow = { rows: [{ url: 'https://example.com/a.png', resourceType: 'image', status: 200, durationMs: 1500, transferBytes: 390000 }] };
const gtStore = (over = {}) => ({
  listReports: async () => [{ id: 9, p: gtLatest }, { id: 8, p: gtPrevious }],
  presentReport: (r) => r.p,
  listRecommendations: async () => gtRecs,
  listWaterfall: async () => gtSlow,
  ...over,
});

test('gtmetrix source: grade, scores, bands, resources, failing audits (not info), slowest requests, change since the previous test', async () => {
  const r = await SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p', deps: { gtmetrixStore: gtStore() } });
  assert.equal(r.updatedAt, '2026-11-19T10:00:00.000Z');
  const x = r.result;
  assert.equal(x.grade, 'B');
  assert.deepEqual(x.scores, { gtmetrix: 85, performance: 78, structure: 91 });
  const lcp = x.metrics.find((m) => m.metric === 'largestContentfulPaint');
  assert.deepEqual(lcp, { metric: 'largestContentfulPaint', value: 3100, unit: 'ms', status: 'needs-improvement' });
  assert.equal(x.metrics.find((m) => m.metric === 'cumulativeLayoutShift').unit, undefined);
  assert.deepEqual([...x.notProvided].sort(), ['htmlSizeBytes', 'timeToInteractive']);
  assert.ok(!x.metrics.some((m) => /inp|interactionToNextPaint/i.test(m.metric)), 'INP is never invented');
  assert.equal(x.failingAudits.length, 1);
  assert.equal(x.failingAudits[0].audit, 'Efficiently encode images');
  assert.equal(x.totalFailingAudits, 1);
  assert.deepEqual(x.pageResources[0], { type: 'Images', requests: 20, transferredBytes: 1000000 });
  assert.equal(x.slowestRequests[0].durationMs, 1500);
  const perf = x.previousTest.changes.find((c) => c.metric === 'performanceScore');
  assert.deepEqual(perf, { metric: 'performanceScore', before: 65, after: 78, change: 13 });
  assert.equal(x.previousTest.changes.find((c) => c.metric === 'lcp').change, -900);
  assert.equal(x.previousTest.changes.find((c) => c.metric === 'pageBytes').change, -952000);
  assert.match(x.note, /does not report INP/);
});

test('gtmetrix source: one report means no previousTest; no report, or no tables yet, means nothing to analyse; real errors surface', async () => {
  const one = await SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p', deps: { gtmetrixStore: gtStore({ listReports: async () => [{ id: 9, p: gtLatest }] }) } });
  assert.equal('previousTest' in one.result, false);
  assert.equal(await SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p', deps: { gtmetrixStore: gtStore({ listReports: async () => [] }) } }), null);
  const noTable = gtStore({ listReports: async () => { throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); } });
  assert.equal(await SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p', deps: { gtmetrixStore: noTable } }), null);
  const broken = gtStore({ listReports: async () => { throw Object.assign(new Error('db down'), { code: 'ECONNREFUSED' }); } });
  await assert.rejects(SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p', deps: { gtmetrixStore: broken } }), /db down/);
});

test('gtmetrix source: reads only this user and project, and survives the prompt pruner with its headline keys', async () => {
  const seen = [];
  const store = gtStore({ listReports: async (db, userId, projectId, n) => { seen.push([userId, projectId, n]); return [{ id: 9, p: gtLatest }, { id: 8, p: gtPrevious }]; } });
  const many = Array.from({ length: 80 }, (_, i) => ({ ...gtRecs[0], id: i, title: `Audit ${i} ${'x'.repeat(200)}` }));
  const r = await SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p1', deps: { gtmetrixStore: { ...store, listRecommendations: async () => many } } });
  assert.deepEqual(seen, [[7, 'p1', 2]]);
  assert.equal(r.result.failingAudits.length, 25);
  assert.equal(r.result.totalFailingAudits, 80);
  assert.equal(r.result.sampleIsPartial, true);
  const pruned = pruneForPrompt(r.result, getModule('gtmetrix'));
  assert.ok(pruned.json.length <= 24000, `pruned size ${pruned.json.length}`);
  const out = JSON.parse(pruned.json);
  assert.ok(out.grade === 'B' && out.metrics.length > 0 && out.failingAudits.length > 0);
  assert.ok(!('gtReportId' in out), 'internal report id is not sent to the model');
});

test('loadModuleResult dispatches the GTmetrix module to its own source, not tool_results', async () => {
  const db = { queryOne: async () => { throw new Error('must not read tool_results'); }, query: async () => [] };
  const got = await loadModuleResult(db, 1, 'p', getModule('gtmetrix'), { gtmetrixStore: gtStore() });
  assert.equal(got.result.grade, 'B');
});

test('gtmetrix source: security observations are passed to the model with their caveat; none when the report has no security analysis', async () => {
  const sec = { counts: { pass: 5, warn: 2, fail: 0, info: 2 }, checks: [
    { id: 'hsts', label: 'HTTP Strict Transport Security (HSTS)', status: 'warn', detail: 'No Strict-Transport-Security header.', fix: 'Send Strict-Transport-Security.' },
    { id: 'csp', label: 'Content Security Policy (CSP)', status: 'warn', detail: 'No Content-Security-Policy header.' },
    { id: 'https', label: 'Page served over HTTPS', status: 'pass', detail: 'ok' },
  ] };
  const store = gtStore({ listReports: async () => [{ id: 9, p: { ...gtLatest, summary: { ...gtLatest.summary, security: sec } } }] });
  const r = await SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p', deps: { gtmetrixStore: store } });
  const so = r.result.securityObservations;
  assert.match(so.source, /not a security scan/);
  assert.equal(so.passed, 5);
  assert.deepEqual(so.needAttention.map((c) => c.check), ['HTTP Strict Transport Security (HSTS)', 'Content Security Policy (CSP)']);
  assert.equal(so.needAttention[0].fix, 'Send Strict-Transport-Security.');
  assert.ok(!so.needAttention.some((c) => c.status === 'pass'));
  const none = await SOURCES.gtmetrix({ db: {}, userId: 7, projectId: 'p', deps: { gtmetrixStore: gtStore() } });
  assert.equal(none.result.securityObservations, null);
  assert.match(getModule('gtmetrix').promptFocus, /never call the site secure or insecure overall/);
});
