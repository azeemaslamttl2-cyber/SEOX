import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEVANCE_VERSION, HIGHLY_RELEVANT_MIN, normalizeKeyword, keywordHash, scoreByRules, categoryForScore, isVisible
} from '../functions/_lib/kw-relevance.js';

const rich = {
  name: 'Acme Shoes', domain: 'acmeshoes.com', description: 'Running shoes shop',
  terms: ['running', 'shoes', 'trainers', 'sneakers', 'marathon', 'footwear', 'sole', 'cushioning', 'laces', 'insoles', 'trail'],
  phrases: ['running shoes', 'trail running'], brandTerms: ['acmeshoes', 'acme shoes', 'acme', 'shoes'],
  topics: ['running shoes'], thin: false
};

test('constants and categories', () => {
  assert.equal(RELEVANCE_VERSION, 1);
  assert.equal(HIGHLY_RELEVANT_MIN, 80);
  const s = { visibleMinScore: 60, partialMinScore: 40 };
  assert.equal(categoryForScore(80, s), 'highly_relevant');
  assert.equal(categoryForScore(79, s), 'relevant');
  assert.equal(categoryForScore(60, s), 'relevant');
  assert.equal(categoryForScore(59, s), 'partially_relevant');
  assert.equal(categoryForScore(40, s), 'partially_relevant');
  assert.equal(categoryForScore(39, s), 'irrelevant');
  assert.equal(categoryForScore(70, { visibleMinScore: 75, partialMinScore: 50 }), 'partially_relevant');
});

test('isVisible: override wins', () => {
  assert.equal(isVisible({ category: 'irrelevant', override_state: 'relevant' }), true);
  assert.equal(isVisible({ category: 'highly_relevant', override_state: 'irrelevant' }), false);
  assert.equal(isVisible({ category: 'relevant', override_state: null }), true);
  assert.equal(isVisible({ category: 'partially_relevant' }), false);
  assert.equal(isVisible({ category: 'needs_review' }), false);
});

test('normalizeKeyword and keywordHash', () => {
  assert.equal(normalizeKeyword('  "Ｒunning   SHOES!!" '), 'running shoes');
  assert.equal(keywordHash('Running  Shoes'), keywordHash('running shoes!'));
  assert.match(keywordHash('x'), /^[0-9a-f]{64}$/);
});

test('obvious match is final and highly relevant', () => {
  const r = scoreByRules('Running Shoes', rich);
  assert.equal(r.final, true);
  assert.ok(r.score >= 85);
  assert.equal(r.category, 'highly_relevant');
});

test('branded queries are relevant (>= 80) as whole words', () => {
  const r = scoreByRules('acme shoes login', rich);
  assert.ok(r.score >= 80);
  assert.equal(scoreByRules('acmeshoes.com', rich).final, true);
  assert.ok(scoreByRules('macmillan', rich).score < 80);
});

test('single word of a multi-word name is not a brand hit', () => {
  const r = scoreByRules('cheap shoes', { ...rich, terms: [], phrases: [] });
  assert.ok(r.score < 80);
});

test('junk: other site URL, spam, symbols, too long', () => {
  for (const k of ['www.example-store.com', 'free casino bonus', '12345 6789 000', '!!! ### $$$']) {
    const r = scoreByRules(k, rich);
    assert.equal(r.final, true, k);
    assert.ok(r.score <= 10, k);
    assert.equal(r.category, 'irrelevant');
  }
  const long = scoreByRules('running shoes ' + 'word '.repeat(10), rich);
  assert.ok(long.score < 85);
});

test('non-Latin text is junk for a Latin context', () => {
  const r = scoreByRules('купить кроссовки недорого', rich);
  assert.equal(r.final, true);
  assert.ok(r.score <= 10);
});

test('zero overlap is final-irrelevant only with a rich, non-thin context', () => {
  assert.equal(scoreByRules('quantum physics lecture', rich).final, true);
  const poor = { ...rich, terms: ['shoes'], phrases: [] };
  assert.equal(scoreByRules('quantum physics lecture', poor).final, false);
});

test('thin context never yields final-irrelevant', () => {
  const thin = { ...rich, thin: true };
  assert.equal(scoreByRules('free casino bonus', thin).final, false);
  assert.equal(scoreByRules('quantum physics lecture', thin).final, false);
});

test('partial overlap is uncertain (not final)', () => {
  const r = scoreByRules('shoe repair near me', rich);
  assert.equal(r.final, false);
});

test('deterministic', () => {
  assert.deepEqual(scoreByRules('trail running gear', rich), scoreByRules('trail running gear', rich));
});
