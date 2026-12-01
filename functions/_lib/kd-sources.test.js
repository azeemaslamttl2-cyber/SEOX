import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePageForKd } from './kd-page.js';
import { createDataForSeo, openPageRank } from './kd-sources.js';

const HTML = `<!doctype html><html><head><title>Solar Panel Price</title>
<meta name="description" content="Prices of solar panels."></head><body>
<nav><a href="/">Home menu words</a></nav><header>Header words</header>
<script>var ignored = "script words";</script><style>.x{}</style>
<main><h1>Solar panel price in Lahore</h1><p>The price depends on size.</p>
<h2>Cost per watt</h2><ul><li>One</li></ul><h3>Brands</h3><table><tr><td>A</td></tr></table><img src="a.png"></main>
<footer>Footer words</footer></body></html>`;

test('a competitor page is reduced to what the factors need', () => {
  const page = parsePageForKd(HTML, 'https://a.com/solar');
  assert.equal(page.title, 'Solar Panel Price');
  assert.equal(page.h1, 'Solar panel price in Lahore');
  assert.equal(page.metaDescription, 'Prices of solar panels.');
  assert.equal(page.firstParagraph, 'The price depends on size.');
  assert.deepEqual(page.subheadings, ['Cost per watt', 'Brands']);
  assert.deepEqual([page.lists, page.tables, page.images], [1, 1, 1]);
  assert.doesNotMatch(page.text, /menu|Header|script|Footer/);
  assert.ok(page.words > 10 && page.readability > 0);
});

const creds = { dataforseo_login: 'me@x.com', dataforseo_password: 'sekret', openpagerank_api_key: 'opr_live_abc' };
const getAdminSetting = async (key) => creds[key] || '';
const dfs = (call, settings = getAdminSetting) => createDataForSeo({ env: {}, deps: { getAdminSetting: settings, callDataForSEO: call } });

test('DataForSEO answers are read from the documented fields', async () => {
  const calls = [];
  const api = dfs(async (url, body, auth) => {
    calls.push([url, body[0]]);
    assert.match(auth, /^Basic /);
    if (url.includes('bulk_ranks')) return { tasks: [{ result: [{ items: [{ target: 'a.com', rank: 55 }] }] }] };
    if (url.includes('bulk_referring_domains')) return { tasks: [{ result: [{ items: [{ target: 'https://a.com/x', referring_domains: 12 }] }] }] };
    if (url.includes('keyword_difficulty')) return { tasks: [{ result: [{ items: [{ keyword: 'solar', keyword_difficulty: 37 }] }] }] };
    if (url.includes('search_volume')) return { tasks: [{ result: [{ keyword: 'solar', search_volume: 900, cpc: 0.4 }] }] };
    return { tasks: [{ result: [{ items: [{ type: 'organic', rank_group: 1, url: 'https://en.wikipedia.org/wiki/Solar', title: 'Solar' }] }] }] };
  });
  assert.deepEqual((await api.domainRanks(['a.com'])).data, { 'a.com': 55 });
  assert.deepEqual((await api.referringDomains(['https://a.com/x'])).data, { 'https://a.com/x': 12 });
  assert.equal((await api.keywordDifficulty('solar', 'Pakistan')).data, 37);
  assert.deepEqual((await api.searchVolume('solar', 'Pakistan')).data, { volume: 900, cpc: 0.4 });
  const serp = await api.serp('solar', 'Pakistan', 'own.com');
  assert.equal(serp.data.length, 1, 'reference sites stay: they are real competitors for difficulty');
  assert.equal(calls[0][1].rank_scale, 'one_hundred');
  assert.deepEqual([calls[2][1].location_name, calls[2][1].language_code], ['Pakistan', 'en']);
  assert.equal(calls[4][1].location_name, 'Pakistan');
});

test('an empty account is reported once and not called again', async () => {
  let calls = 0;
  const api = dfs(async () => { calls += 1; throw Object.assign(new Error('Payment Required for sekret'), { status: 402 }); });
  const first = await api.serp('solar', 'Pakistan');
  assert.equal(first.ok, false);
  assert.match(first.reason, /DataForSEO/);
  assert.match(first.reason, /balance/i);
  assert.doesNotMatch(first.reason, /sekret|me@x\.com/);
  const second = await api.domainRanks(['a.com']);
  assert.equal(second.reason, first.reason);
  assert.equal(calls, 1);
});

test('without credentials nothing is called', async () => {
  const api = dfs(async () => assert.fail('must not call'), async () => '');
  assert.match((await api.searchVolume('x', 'Pakistan')).reason, /not configured/);
});

test('Open PageRank scores become 0-100 and unknown domains are left out', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return { ok: true, status: 200, json: async () => ({ results: [{ domain: 'a.com', found: true, open_page_rank: 4.5, referring_domains: 80 }, { domain: 'b.com', found: false, open_page_rank: null }] }) };
  };
  const result = await openPageRank(['a.com', 'b.com', 'a.com'], { env: {}, deps: { getAdminSetting, fetchImpl } });
  assert.deepEqual(result.data, { 'a.com': { rank: 45, referringDomains: 80 } });
  assert.equal(sent.url, 'https://openpagerank.keywordseverywhere.com/v1/domains/bulk');
  assert.equal(sent.init.headers.Authorization, 'Bearer opr_live_abc');
  assert.deepEqual(sent.body, { domains: ['a.com', 'b.com'], include_history: false });
});

test('Open PageRank failures explain themselves without leaking the key', async () => {
  const at = (status) => openPageRank(['a.com'], { env: {}, deps: { getAdminSetting, fetchImpl: async () => ({ ok: false, status, json: async () => ({}) }) } });
  assert.match((await at(403)).reason, /IP address/);
  assert.match((await at(429)).reason, /limit/);
  assert.doesNotMatch((await at(401)).reason, /opr_live/);
  const none = await openPageRank(['a.com'], { env: {}, deps: { getAdminSetting: async () => '' } });
  assert.match(none.reason, /key is not set/);
});
