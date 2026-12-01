// Findings from the review of the first version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PAGE_BYTES, fetchKdPage } from './kd-fetch.js';
import { runKdAnalysis } from './kd-analyze.js';
import { createDataForSeo } from './kd-sources.js';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const response = (body, { status = 200, type = 'text/html; charset=utf-8', headers = {} } = {}) => new Response(body, { status, headers: { 'content-type': type, ...headers } });
const get = (url, fetchImpl, extra = {}) => fetchKdPage(url, { lookup: publicLookup, fetchImpl, ...extra });

test('an endless page is cut off at the size limit instead of filling memory', async () => {
  let pulled = 0;
  const endless = new ReadableStream({ pull(c) { pulled += 1; c.enqueue(new Uint8Array(64 * 1024).fill(97)); } });
  const html = await get('https://a.com/x', async () => response(endless));
  assert.ok(html.length <= MAX_PAGE_BYTES);
  assert.ok(pulled * 64 * 1024 < MAX_PAGE_BYTES + 256 * 1024);
});

test('a page that stops sending is abandoned', async () => {
  const stalls = async (url, init) => response(new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(init.signal.reason)); } }));
  await assert.rejects(() => get('https://a.com/x', stalls, { timeoutMs: 50 }), /too long|timeout|abort/i);
});

test('only web pages are read', async () => {
  await assert.rejects(() => get('https://a.com/x.zip', async () => response('x', { type: 'application/zip' })), /not a web page/i);
});

test('names that resolve to private addresses are refused, also after a redirect', async () => {
  const never = async () => assert.fail('must not be fetched');
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.5', '172.20.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) {
    await assert.rejects(() => fetchKdPage('https://sneaky.example/', { lookup: async () => [{ address }], fetchImpl: never }), /private|not allowed/i, address);
  }
  const calls = [];
  const lookup = async (host) => [{ address: host === 'inner.example' ? '10.0.0.9' : '93.184.216.34' }];
  await assert.rejects(() => fetchKdPage('https://ok.example/', { lookup, fetchImpl: async (url) => { calls.push(url); return response('', { status: 302, headers: { location: 'https://inner.example/admin' } }); } }), /private|not allowed/i);
  assert.equal(calls.length, 1);
});

const html = `<html><head><title>solar</title></head><body><p>${'solar panels and net metering for homes. '.repeat(30)}</p></body></html>`;
const input = { userId: 1, projectId: 'p', keyword: 'solar', country: 'Pakistan', competitorUrls: ['https://a.com/p', 'https://b.com/p', 'https://c.com/p'] };
const spy = (calls) => Object.fromEntries(['serp', 'domainRanks', 'referringDomains', 'keywordDifficulty', 'searchVolume']
  .map((name) => [name, async () => { calls.push(name); return { ok: false, reason: 'DataForSEO: no' }; }]));
const deps = (over) => ({ openPageRank: async () => ({ ok: false, reason: 'none', data: {} }), fetchHtml: async () => html, analyzeViaNlp: async () => null, googleSuggestions: async () => [], gscRows: async () => [], ...over });

test('paid calls are not made when they cannot change anything', async () => {
  const two = [];
  await runKdAnalysis({ ...input, competitorUrls: input.competitorUrls.slice(0, 2) }, { deps: deps({ dataForSeo: spy(two) }) });
  assert.deepEqual(two, ['serp']);
});

test('Search Console rows with no impressions are not presented as measurements', async () => {
  const result = await runKdAnalysis(input, { deps: deps({
    dataForSeo: spy([]),
    gscRows: async () => [{ keyword: 'solar', clicks: 0, impressions: 0, position: 0 }, { keyword: 'solar lost', impressions: 0 }, { keyword: 'solar rate', impressions: 4 }],
  }) });
  assert.equal(result.gsc, null);
  assert.deepEqual(result.supporting.filter((s) => s.source === 'Search Console').map((s) => s.keyword), ['solar rate']);
});

test('the exact Search Console keyword is looked up directly', async () => {
  const sql = [];
  const db = { query: async (text, params) => { sql.push([text, params]); return text.includes('k.normalized_keyword = ?') ? [{ keyword: 'solar', clicks: 1, impressions: 9, ctr: 11, position: 3, window_days: 28 }] : []; } };
  const { gscRows, ...rest } = deps({ dataForSeo: spy([]) });
  const result = await runKdAnalysis(input, { db, deps: rest });
  assert.equal(result.gsc.impressions, 9);
});

test('the first NLP failure switches to built-in terms without trying the other pages', async () => {
  let calls = 0;
  const analyzeViaNlp = async () => { calls += 1; return calls === 1 ? { stats: {}, ngrams: {} } : null; };
  const result = await runKdAnalysis(input, { deps: deps({ dataForSeo: spy([]), analyzeViaNlp }) });
  assert.equal(calls, 2);
  assert.match(result.factors.topical.source, /built-in/);
});

test('an account refusal reported inside a SERP task also stops later paid calls', async () => {
  let calls = 0;
  const api = createDataForSeo({ env: {}, deps: {
    getAdminSetting: async () => 'x',
    callDataForSEO: async () => { calls += 1; throw Object.assign(new Error('You are not authorized.'), { status: 400, data: { tasks: [{ status_code: 40100 }] } }); },
  } });
  assert.match((await api.serp('solar', 'Pakistan')).reason, /refused/);
  await api.keywordDifficulty('solar', 'Pakistan');
  assert.equal(calls, 1);
});

test('every factor from real page parsing is a finite number, so the overall score is too', async () => {
  const rich = `<html><head><title>solar guide</title></head><body><main><h1>solar</h1><h2>One</h2><h2>Two</h2><h3>Three</h3><ul><li>a</li></ul><p>${'solar panels and net metering for homes. '.repeat(40)}</p></main></body></html>`;
  const result = await runKdAnalysis(input, { deps: deps({ dataForSeo: spy([]), fetchHtml: async () => rich }) });
  for (const id of ['content', 'topical', 'onPage']) assert.ok(Number.isFinite(result.factors[id].score), `${id}: ${result.factors[id].score}`);
  assert.ok(Number.isFinite(result.scores.overall));
});

test('a value that is not a number is never counted or labelled', async () => {
  const { combine, kdBand } = await import('../../src/lib/kdScore.js');
  const result = combine({ content: { score: Number.NaN }, topical: { score: 50 }, onPage: { score: 50 } }, 5);
  assert.deepEqual([result.overall, result.coverage], [50, 30]);
  assert.equal(kdBand(Number.NaN), null);
});

test('DataForSEO code 40201 is treated as an account problem', async () => {
  let calls = 0;
  const api = createDataForSeo({ env: {}, deps: {
    getAdminSetting: async () => 'x',
    callDataForSEO: async () => { calls += 1; throw Object.assign(new Error('refused'), { status: 400, data: { tasks: [{ status_code: 40201 }] } }); },
  } });
  assert.match((await api.domainRanks(['a.com'])).reason, /account/);
  await api.serp('solar', 'Pakistan');
  assert.equal(calls, 1);
});
