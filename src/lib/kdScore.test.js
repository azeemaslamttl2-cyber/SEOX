import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KD_VERSION, KD_WEIGHTS, backlinkScore, combine, containsKeyword, contentScore, domainScore, kdBand,
  onPageScore, readability, serpScore, topicalScore,
} from './kdScore.js';

const three = (value) => [value, value, value];

test('weights are the agreed ones and total 100', () => {
  assert.equal(KD_VERSION, 'kd-1');
  assert.deepEqual(KD_WEIGHTS, { domain: 20, backlinks: 20, content: 15, topical: 15, onPage: 15, serp: 15 });
});

test('bands', () => {
  assert.deepEqual([0, 20, 21, 40, 41, 60, 61, 80, 81, 100].map(kdBand),
    ['Very Easy', 'Very Easy', 'Easy', 'Easy', 'Medium', 'Medium', 'Hard', 'Hard', 'Very Hard', 'Very Hard']);
  assert.equal(kdBand(null), null);
});

test('keyword matching needs every word as a whole word, in any order', () => {
  assert.ok(containsKeyword('Best Solar Panel price in Lahore', 'solar panel lahore'));
  assert.ok(containsKeyword('https://x.com/solar-panel-price', 'solar panel'));
  assert.ok(!containsKeyword('solarpanels and lahores', 'solar panel lahore'));
  assert.ok(!containsKeyword('', 'solar'));
});

test('domain strength is the median and needs three values', () => {
  assert.equal(domainScore([10, 90, 40]), 40);
  assert.equal(domainScore([10, 20, 40, 90]), 30);
  assert.equal(domainScore([10, 90]), null);
  assert.equal(domainScore([null, undefined, 'x', 5, 6]), null);
});

test('backlink strength is log scaled: 10,000 referring domains is full', () => {
  assert.equal(backlinkScore(three(9999)), 100);
  assert.equal(backlinkScore(three(0)), 0);
  assert.equal(backlinkScore(three(99)), 50);
  assert.equal(backlinkScore(three(10_000_000)), 100);
  assert.equal(backlinkScore([5, 5]), null);
});

test('content quality', () => {
  const full = { words: 2500, subheadings: 10, lists: 1, tables: 1, images: 3, readability: 100 };
  const half = { words: 1000, subheadings: 4, lists: 0, tables: 0, images: 0, readability: 50 };
  assert.equal(contentScore(three(full)), 100);
  assert.equal(contentScore(three(half)), 43); // 20 + 12.5 + 0 + 10
  assert.equal(contentScore([full, full]), null);
});

test('readability is higher for short plain sentences', () => {
  const easy = readability('The sun is hot. We use it. It is good for us. ');
  const hard = readability('Notwithstanding considerable infrastructural complications, photovoltaic installations demonstrate extraordinarily advantageous characteristics.');
  assert.ok(easy > 80 && hard < 30, `${easy} ${hard}`);
  assert.equal(readability(''), 0);
});

test('topical coverage: average share of the common terms each page covers', () => {
  const terms = [{ term: 'inverter', pages: 3 }, { term: 'net metering', pages: 2 }, { term: 'rare', pages: 1 }];
  const pages = [{ text: 'inverter and net metering' }, { text: 'inverter only' }, { text: 'inverter plus net-metering' }];
  const result = topicalScore(pages, terms);
  assert.deepEqual(result.coreTerms, ['inverter', 'net metering']);
  assert.equal(result.score, 83); // (100 + 50 + 100) / 3
  assert.equal(topicalScore(pages, [{ term: 'rare', pages: 1 }]), null);
  assert.equal(topicalScore(pages.slice(0, 2), terms), null);
});

test('on-page: six equal checks', () => {
  const all = { title: 'solar panel', h1: 'Solar panel', url: 'https://a.com/solar-panel', metaDescription: 'solar panel', firstParagraph: 'A solar panel', subheadings: ['Solar panel cost'] };
  const none = { title: 'x', h1: '', url: 'https://a.com/', metaDescription: '', firstParagraph: '', subheadings: [] };
  assert.equal(onPageScore(three(all), 'solar panel'), 100);
  assert.equal(onPageScore([all, none, none], 'solar panel'), 33);
});

test('SERP competition: titles with the keyword (60%) and inner pages (40%)', () => {
  const results = [{ url: 'https://a.com/solar', title: 'solar' }, { url: 'https://b.com/', title: 'solar' }, { url: 'https://c.com/x', title: 'other' }, { url: 'https://d.com', title: 'other' }];
  assert.equal(serpScore(results, 'solar'), 50);
  assert.equal(serpScore(results.slice(0, 2), 'solar'), null);
});

const content = { score: 60, source: 'pages' };
const missing = { reason: 'no data' };

test('without API data the score is provisional, rescaled, and never counts missing as zero', () => {
  const result = combine({ domain: missing, backlinks: missing, content, topical: { score: 80, source: 'nlp' }, onPage: { score: 40, source: 'pages' }, serp: missing }, 8);
  assert.equal(result.overall, 60);
  assert.equal(result.contentDifficulty, 60);
  assert.equal(result.competitorDifficulty, null);
  assert.equal(result.serpCompetition, null);
  assert.equal(result.provisional, true);
  assert.equal(result.coverage, 45);
  assert.equal(result.confidence, 'Low');
  assert.equal(result.band, 'Medium');
  assert.deepEqual(result.weights, { content: 33.3, topical: 33.3, onPage: 33.3 });
});

test('complete data is not provisional, and confidence follows coverage and pages', () => {
  const all = { domain: { score: 90 }, backlinks: { score: 70 }, content, topical: content, onPage: content, serp: { score: 20 } };
  const result = combine(all, 8);
  assert.equal(result.overall, 62); // (90*20 + 70*20 + 60*45 + 20*15) / 100
  assert.equal(result.competitorDifficulty, 80);
  assert.equal(result.provisional, false);
  assert.equal(result.confidence, 'High');
  assert.equal(combine(all, 5).confidence, 'Medium');
  assert.equal(combine(all, 4).confidence, 'Low');
  assert.equal(combine({ ...all, backlinks: missing }, 8).confidence, 'Medium');
  assert.deepEqual(combine(all, 8), result);
});

test('fewer than three readable pages gives no overall score', () => {
  const result = combine({ domain: { score: 90 }, backlinks: missing, content: missing, topical: missing, onPage: missing, serp: missing }, 2);
  assert.equal(result.overall, null);
  assert.equal(result.band, null);
});
