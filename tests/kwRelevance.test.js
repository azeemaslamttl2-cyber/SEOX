import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContext } from '../functions/_lib/kw-context.js';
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
  assert.equal(RELEVANCE_VERSION, 2);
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
  // unreviewed keywords stay visible (real GSC data awaiting AI review) so a DeepSeek outage never hides them
  assert.equal(isVisible({ category: 'needs_review' }), true);
  assert.equal(isVisible({ category: 'needs_review', override_state: 'irrelevant' }), false);
  assert.equal(isVisible({ category: 'irrelevant' }), false);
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
  const long = scoreByRules('running shoes ' + 'word '.repeat(12), rich);
  assert.equal(long.final, false); // overlaps the business: only penalised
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

// ---- realistic agency / tax contexts (built from page titles) ----
const agencyTitles = [
  'Web Development Company in Lahore | Acme Digital', 'Ecommerce Website Development Services', 'Digital Marketing Agency | SEO Services',
  'Laravel Development Company', 'React Native App Development Agency', 'WordPress Website Design and Development',
  'Shopify Store Development and Setup', 'UI UX Design Services', 'Node JS Development Company', 'Custom Software Development Services',
  'Mobile App Development Company', 'Hire Dedicated Developers', 'Our Portfolio | Acme Digital', 'SEO Services and Social Media Marketing',
  'Contact Acme Digital', 'About Acme Digital Software House'
];
const agency = buildContext({
  project: { project_name: 'Acme Digital', domain: 'acmedigital.com' },
  description: 'Software house offering web development, ecommerce, mobile apps and digital marketing',
  pages: agencyTitles.map((t, i) => ({ title: t, h1: t, meta_description: null, last_crawled_at: `2026-01-${10 + i}` }))
});
const taxFirm = buildContext({
  project: { project_name: 'Fast Tax', domain: 'fasttax.com' },
  description: 'Tax preparation, 1099 form filing and payroll for small business',
  pages: ['Tax Preparation Services', 'File 1099 Form Online', 'Payroll and Tax Filing', 'Small Business Tax Help', 'Tax Return Form W2 Help', 'Contact Fast Tax']
    .map((t, i) => ({ title: t, h1: t, meta_description: null, last_crawled_at: `2026-01-${10 + i}` }))
});
const isFinalIrrelevant = (k, c) => { const r = scoreByRules(k, c); return r.final && r.score <= 10; };

test('agency context: legitimate queries are never final-irrelevant', () => {
  assert.equal(agency.thin, false);
  const queries = [
    'ecommerce website', 'digital marketing agency', 'laravel developer', 'react native agency', 'node js developer',
    'wordpress website price', 'shopify store setup', 'ui ux design', 'c# developer', 'apple',
    'asp.net development company', 'socket.io developer', 'ویب ڈویلپمنٹ لاہور',
    'we need a custom software development partner for our retail business now'
  ];
  for (const q of queries) assert.equal(isFinalIrrelevant(q, agency), false, q);
  assert.equal(scoreByRules('ویب ڈویلپمنٹ لاہور', agency).final, false);
});

test('tax context: numbers that belong to the business are allowed', () => {
  assert.equal(isFinalIrrelevant('1099 form 2024', taxFirm), false);
  assert.equal(isFinalIrrelevant('w2 form', taxFirm), false);
});

test('agency context: clear junk is final-irrelevant', () => {
  for (const q of ['free movie download', 'casino bonus', 'youtube', 'youtube login', 'www.example-site.com', '0000 1111 2222']) {
    assert.equal(isFinalIrrelevant(q, agency), true, q);
  }
  // youtube with real words is only soft
  assert.equal(scoreByRules('youtube channel marketing agency for video seo', agency).final, false);
});

test('brand queries score >= 80 even when long', () => {
  const r = scoreByRules('acme digital customer service phone number for support complaints', agency);
  assert.ok(r.score >= 80);
  assert.equal(scoreByRules('acme digital', agency).category !== 'irrelevant', true);
});

test('domain stem needs a whole-token match', () => {
  const ctx = { ...agency, domain: 'shop.com', brandTerms: [], name: null };
  assert.ok(scoreByRules('photoshop tutorial', ctx).score < 80);
});

test('zero overlap and soft flags are never final', () => {
  assert.equal(scoreByRules('quantum physics lecture', agency).final, false);
  assert.equal(scoreByRules('купить кроссовки недорого', agency).final, false);
});

test('long tail with overlap is not final; long without overlap is; spam needs no overlap', () => {
  assert.equal(scoreByRules('best digital marketing agency in karachi for small business startups ecommerce brands growth', agency).final, false);
  assert.equal(scoreByRules('zebra giraffe lion tiger monkey elephant hippo rhino cheetah leopard panther jaguar wolf', agency).final, true);
  const cosmetics = { ...agency, name: 'Glow', domain: 'glowbeauty.com', brandTerms: [], phrases: ['lipstick shades'], terms: ['lipstick', 'makeup', 'beauty', 'foundation', 'mascara', 'skincare', 'eyeshadow', 'blush', 'concealer', 'serum', 'cosmetics'] };
  assert.equal(scoreByRules('nude lipstick', cosmetics).final, false);
  assert.equal(scoreByRules('nude videos', cosmetics).final, true);
});

test('nav brand and URL exemptions consult context phrases', () => {
  const social = { ...agency, phrases: [...agency.phrases, 'facebook ads'], terms: [...agency.terms, 'facebook'] };
  assert.equal(scoreByRules('facebook', social).final, false);
  assert.equal(scoreByRules('facebook', agency).final, true);
});
