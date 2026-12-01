import test from 'node:test';
import assert from 'node:assert/strict';
import { runKdAnalysis } from './kd-analyze.js';

const page = (i) => `<html><head><title>Solar panel price ${i}</title><meta name="description" content="solar panel price"></head><body><main>
<h1>Solar panel price</h1><p>Solar panel price depends on net metering and inverter size.</p><h2>Net metering rules</h2>
<p>${'The inverter size and net metering rules change the final cost for homes. '.repeat(12)}</p></main></body></html>`;
const urls = ['https://a.com/p', 'https://b.com/p', 'https://c.com/p', 'https://d.com/p'];
const input = { userId: 1, projectId: 'p', keyword: 'solar panel price', country: 'Pakistan', competitorUrls: urls, ownDomain: 'own.com' };
const no = (reason) => async () => ({ ok: false, reason });
const noDfs = () => ({ serp: no('DataForSEO: balance'), domainRanks: no('DataForSEO: balance'), referringDomains: no('DataForSEO: balance'), keywordDifficulty: no('DataForSEO: balance'), searchVolume: no('DataForSEO: balance') });
const deps = (over = {}) => ({
  dataForSeo: noDfs(),
  openPageRank: no('Open PageRank: the free API key is not set (Settings).'),
  fetchHtml: async (url) => page(url[8]),
  analyzeViaNlp: async () => null,
  googleSuggestions: async () => [{ keyword: 'solar panel price today' }],
  gscRows: async () => [{ keyword: 'solar panel price', clicks: 2, impressions: 50, ctr: 4, position: 9.5, window_days: 28 }, { keyword: 'solar panel rate in lahore', impressions: 3 }],
  ...over,
});
const run = (over, extra = {}) => runKdAnalysis({ ...input, ...extra }, { deps: deps(over) });

test('with no paid or keyed source the pages alone give a provisional score and say why', async () => {
  const result = await run();
  assert.equal(typeof result.scores.overall, 'number');
  assert.equal(result.scores.provisional, true);
  assert.equal(result.scores.coverage, 45);
  assert.equal(result.competitorListSource, 'user');
  assert.equal(result.externalKd, null);
  assert.equal(result.volume, null);
  assert.match(result.factors.domain.reason, /balance.*Open PageRank/s);
  assert.match(result.factors.serp.reason, /balance/);
  assert.match(result.factors.topical.source, /built-in/);
  assert.ok(result.supporting.some((s) => s.source === 'Search Console'));
  assert.ok(result.supporting.some((s) => s.source === 'Google autocomplete'));
  assert.equal(result.gsc.impressions, 50);
  assert.ok(result.explanation.length >= 4);
  assert.equal(JSON.stringify(result).includes('change the final cost for homes'), false, 'page text is not stored');
});

test('API data wins over the upload, the typed value and the free source', async () => {
  const all = (value) => async (targets) => ({ ok: true, data: Object.fromEntries(targets.map((t) => [t, value])) });
  const result = await run({
    dataForSeo: {
      serp: async () => ({ ok: true, data: urls.map((url, i) => ({ rank: i + 1, url, title: 'solar panel price', domain: new URL(url).hostname })) }),
      domainRanks: all(60), referringDomains: all(99),
      keywordDifficulty: async () => ({ ok: true, data: 33 }),
      searchVolume: async () => ({ ok: true, data: { volume: 1000, cpc: 0.2 } }),
    },
    openPageRank: async () => assert.fail('not needed'),
  }, { competitorUrls: [], backlinks: { 'a.com': 5, 'b.com': 5, 'c.com': 5 }, external: { value: 80, tool: 'Ubersuggest' } });
  assert.equal(result.competitorListSource, 'serp');
  assert.deepEqual([result.factors.domain.score, result.factors.backlinks.score], [60, 50]);
  assert.match(result.factors.backlinks.source, /DataForSEO/);
  assert.deepEqual(result.externalKd, { value: 33, source: 'DataForSEO' });
  assert.deepEqual([result.volume, result.cpc], [1000, 0.2]);
  assert.equal(result.scores.provisional, false);
  assert.notEqual(result.scores.serpCompetition, null);
});

test('fallbacks: CSV before Open PageRank for backlinks, typed External KD kept separate', async () => {
  const opr = async () => ({ ok: true, data: Object.fromEntries(['a.com', 'b.com', 'c.com', 'd.com'].map((d) => [d, { rank: 40, referringDomains: 9999 }])) });
  const withCsv = await run({ openPageRank: opr }, { backlinks: { 'https://a.com/p': 99, 'b.com': 99, 'c.com/': 99 }, external: { value: 71, tool: 'Ubersuggest' } });
  assert.deepEqual([withCsv.factors.domain.score, withCsv.factors.domain.source], [40, 'Open PageRank']);
  assert.deepEqual([withCsv.factors.backlinks.score, withCsv.factors.backlinks.source], [50, 'Uploaded CSV']);
  assert.deepEqual(withCsv.externalKd, { value: 71, source: 'Ubersuggest' });
  assert.notEqual(withCsv.scores.overall, 71);
  const noCsv = await run({ openPageRank: opr });
  assert.deepEqual([noCsv.factors.backlinks.score, noCsv.factors.backlinks.source], [100, 'Open PageRank (domain level)']);
});

test('unreadable pages are listed, and fewer than three gives no number', async () => {
  const result = await run({
    fetchHtml: async (url) => {
      if (url.includes('c.com')) throw new Error('Failed to fetch page content (HTTP 403)');
      if (url.includes('d.com')) return 'not a web page';
      return page(1);
    },
  });
  assert.equal(result.scores.overall, null);
  assert.match(result.message, /Only 2 .*at least 3/);
  assert.match(result.competitors.find((c) => c.url.includes('c.com')).error, /403/);
  assert.equal(result.competitors.find((c) => c.url.includes('d.com')).readable, false);
});

test('your own site, duplicates and bad URLs are not competitors; ten at most', async () => {
  const seen = [];
  const many = ['https://own.com/x', 'https://www.own.com/y', 'not a url', urls[0], urls[0], ...Array.from({ length: 15 }, (_, i) => `https://s${i}.com/p`)];
  const result = await run({ fetchHtml: async (url) => { seen.push(url); return page(1); } }, { competitorUrls: many });
  assert.equal(result.competitors.length, 10);
  assert.equal(seen.filter((u) => u === urls[0]).length, 1);
  assert.ok(!seen.some((u) => u.includes('own.com')));
});

test('the NLP service is used when it answers', async () => {
  const analyzeViaNlp = async () => ({
    stats: {}, ngrams: { bigrams: [{ phrase: 'net metering', count: 3 }] }, entities: [{ entity: 'Lahore', type: 'GPE', mentions: 2 }],
    nounPhrases: [], lemmas: [], skipGrams: [], questions: [],
  });
  const result = await run({ analyzeViaNlp });
  assert.match(result.factors.topical.source, /NLP/);
  assert.deepEqual(result.entities, [{ entity: 'Lahore', pages: 4 }]);
});
