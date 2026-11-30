import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterRows, fingerprint, htmlToPlainText, keywordDataFromResults, splitCompetitorSources, toCsv, waitForNlp, LIST_LIMITS,
} from './writerNlp.js';

const LONG = 'Solar panel installation in Pakistan has grown quickly as electricity prices rise across the country. ';

test('competitor HTML is split back into pages using the writer\'s own "Extracted from" markers', () => {
  const html = `<h1>Page one</h1><p>${LONG}</p>\n\n<hr/><p><em>--- Extracted from: https://b.example/solar ---</em></p>\n\n<p>${LONG} Second page.</p>\n\n<hr/><p><em>--- Extracted from: https://c.example/solar ---</em></p>\n\n<p>${LONG} Third page.</p>`;
  const sources = splitCompetitorSources({ competitorContent: html });
  assert.deepEqual(sources.map((s) => s.url), ['Competitor content (first page)', 'https://b.example/solar', 'https://c.example/solar']);
  assert.ok(sources.every((s) => !/[<>]/.test(s.text) && s.text.includes('Solar panel installation')));
  assert.match(sources[1].text, /Second page/);
});

test('pasted content is its own source; headings are only a last resort; short text is ignored', () => {
  assert.deepEqual(splitCompetitorSources({ manualCompetitorContent: `<p>${LONG}</p>` }).map((s) => s.url), ['Pasted competitor content']);
  assert.deepEqual(splitCompetitorSources({ competitorContent: '<p>too short</p>' }), []);
  const outlines = { 'https://x.example': { headings: [{ text: LONG }, { text: 'More headings about solar panels and inverters' }] } };
  assert.deepEqual(splitCompetitorSources({ outlines }).map((s) => s.url), ['https://x.example']);
  assert.deepEqual(splitCompetitorSources({ competitorContent: `<p>${LONG}</p>`, outlines }).map((s) => s.url), ['Competitor content (first page)'], 'headings are not mixed in when real text exists');
});

test('htmlToPlainText strips markup and entities', () => {
  assert.equal(htmlToPlainText('<p>A &amp; B</p><script>x()</script><p>C&nbsp;D</p>'), 'A & B. C D.');
});

test('the fingerprint changes when the keyword or any page changes', () => {
  const a = [{ url: 'u', text: 'aaa' }];
  assert.equal(fingerprint('Solar Panels ', a), fingerprint('solar panels', a));
  assert.notEqual(fingerprint('solar', a), fingerprint('wind', a));
  assert.notEqual(fingerprint('solar', a), fingerprint('solar', [{ url: 'u', text: 'aaaa' }]));
});

const RESULTS = {
  entities: [{ entity: 'Tesla', relevance: 90 }, { entity: 'Tesla', relevance: 80 }, { entity: 'Weak Co', relevance: 5 }, { entity: 'Lahore', relevance: 40 }],
  ngrams: [{ phrase: 'solar', n: 1, relevance: 99 }, { phrase: 'solar panels', n: 2, relevance: 80 }, { phrase: 'solar panel cost', n: 3, relevance: 95 }],
  keywords: [{ keyword: 'panel' }, { keyword: 'solar panel' }],
  skipGrams: [{ phrase: 'solar … cost' }],
  suggestions: [{ keyword: 'solar panels near me' }, { keyword: 'Solar Panels near me' }],
};

test('results become the writer\'s plain lists: deduplicated, ranked, multi-word n-grams only, weak entities dropped', () => {
  const lists = keywordDataFromResults(RESULTS);
  assert.deepEqual(lists.competitorEntities, ['Tesla', 'Lahore']);
  assert.deepEqual(lists.competitorNgrams, ['solar panel cost', 'solar panels'], 'unigram excluded, best phrase first');
  assert.deepEqual(lists.nlpKeywords, ['panel', 'solar panel']);
  assert.deepEqual(lists.skipGrams, ['solar … cost']);
  assert.deepEqual(lists.autoSuggest, ['solar panels near me'], 'case-insensitive duplicate removed');
  assert.equal(keywordDataFromResults(null), null);
});

test('lists are capped so the prompt is never flooded', () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ entity: `Entity ${i}`, relevance: 99 - (i % 50), phrase: `phrase number ${i}`, n: 2, keyword: `kw ${i}` }));
  const lists = keywordDataFromResults({ entities: many, ngrams: many, keywords: many, skipGrams: many.map((m) => ({ phrase: m.phrase })), suggestions: many });
  assert.equal(lists.competitorEntities.length, LIST_LIMITS.entities);
  assert.equal(lists.competitorNgrams.length, LIST_LIMITS.ngrams);
  assert.equal(lists.nlpKeywords.length, LIST_LIMITS.keywords);
  assert.equal(lists.skipGrams.length, LIST_LIMITS.skipGrams);
  assert.equal(lists.autoSuggest.length, LIST_LIMITS.suggestions);
});

test('table search, type filter and sorting', () => {
  const rows = [
    { phrase: 'solar panels', type: 'Bigram', relevance: 80, frequency: 14, coverage: 100 },
    { phrase: 'panel efficiency', type: 'Bigram', relevance: 60, frequency: 3, coverage: 50 },
    { phrase: 'solar panel cost', type: 'Trigram', relevance: 95, frequency: 6, coverage: 100 },
  ];
  const base = { textKey: 'phrase', typeKey: 'type' };
  assert.deepEqual(filterRows(rows, { ...base }).map((r) => r.phrase), ['solar panel cost', 'solar panels', 'panel efficiency']);
  assert.deepEqual(filterRows(rows, { ...base, sort: 'frequency' }).map((r) => r.phrase)[0], 'solar panels');
  assert.deepEqual(filterRows(rows, { ...base, type: 'Trigram' }).map((r) => r.phrase), ['solar panel cost']);
  assert.deepEqual(filterRows(rows, { ...base, query: 'EFFIC' }).map((r) => r.phrase), ['panel efficiency']);
  assert.deepEqual(filterRows(rows, { ...base, sort: 'alpha' }).map((r) => r.phrase)[0], 'panel efficiency');
});

test('CSV export quotes cells and joins lists', () => {
  const csv = toCsv([{ a: 'x, "y"', b: ['u1', 'u2'], c: null }], [{ label: 'A', key: 'a' }, { label: 'B', key: 'b' }, { label: 'C', value: (r) => r.c }]);
  assert.equal(csv, 'A,B,C\r\n"x, ""y""",u1 | u2,');
});

test('waitForNlp polls until the run finishes and reports every state', async () => {
  const states = [{ status: 'processing', progress: { done: 0, total: 2 } }, { status: 'processing', progress: { done: 1, total: 2 } }, { status: 'completed', results: {} }];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => states.shift() });
  const seen = [];
  try {
    const final = await waitForNlp({ projectId: 'p', articleId: 'a', onUpdate: (s) => seen.push(s.status), sleep: async () => {} });
    assert.equal(final.status, 'completed');
    assert.deepEqual(seen, ['processing', 'processing', 'completed']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('waitForNlp gives up with "needs refresh" instead of polling forever', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'processing' }) });
  try {
    const final = await waitForNlp({ projectId: 'p', articleId: 'a', maxMs: -1, sleep: async () => {} });
    assert.equal(final.status, 'needs_refresh');
  } finally {
    globalThis.fetch = realFetch;
  }
});

import { applyBulk } from './writerNlp.js';

test('bulk select adds or removes exactly the given items and never mutates the input', () => {
  const before = new Set(['keep', 'a']);
  const added = applyBulk(before, ['a', 'b', 'c'], true, 'select');
  assert.deepEqual([...added].sort(), ['a', 'b', 'c', 'keep']);
  assert.deepEqual([...before].sort(), ['a', 'keep'], 'input untouched');
  assert.deepEqual([...applyBulk(added, ['a', 'b'], false, 'select')].sort(), ['c', 'keep']);
  assert.deepEqual([...applyBulk(undefined, ['x'], true)], ['x']);
});

test('bulk include/exclude works on an EXCLUDED set: including removes, excluding adds', () => {
  const excluded = new Set(['out1']);
  assert.deepEqual([...applyBulk(excluded, ['out1', 'b'], true, 'exclude')], [], 'include all removes them from the excluded set');
  assert.deepEqual([...applyBulk(excluded, ['b', 'c'], false, 'exclude')].sort(), ['b', 'c', 'out1'], 'exclude all adds them');
});
