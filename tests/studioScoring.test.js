import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCORING_VERSION, LABEL, scoreArticle, scoreTermCoverage, scoreStructure, scoreOnPage,
  scoreKeywords, scoreGrammar, scoreSupporting, renormalizeWeights, parseArticle
} from '../functions/_lib/studio-scoring.js';

const KEYS = ['searchIntent', 'topicRelevance', 'entityCoverage', 'nlpCoverage', 'ngramCoverage', 'uniqueNgramCoverage',
  'skipGramContextual', 'supportingCoverage', 'completeness', 'structure', 'grammar', 'keywordOptimization', 'onPageSeo'];

const natural = `<h1>Boiler repair guide for homeowners</h1>
<p>When your boiler stops heating the house, a qualified engineer can usually find the fault within an hour. This guide explains how boiler repair works and what to expect from the visit.</p>
<h2>Common boiler faults</h2>
<p>Low water pressure is the most common reason a boiler stops working in winter. A faulty thermostat can also prevent the heating from switching on at the right time.</p>
<h2>How much does a repair cost</h2>
<p>The cost of a repair depends on the part that failed and the time the engineer needs on site. Most simple repairs cost less than a service contract for the whole year.</p>
<h2>Frequently asked questions</h2>
<h3>Is boiler servicing worth it?</h3>
<p>Annual servicing helps catch small problems early, so a regular service usually pays for itself over several winters.</p>
<h2>Conclusion</h2>
<p>A prompt boiler repair keeps your home warm and avoids bigger bills later. Contact us today to book an engineer visit.</p>`;

const stuffed = `<h1>Boiler repair boiler repair boiler repair</h1>
<p>Boiler repair, boiler repair cost, boiler repair near me, boiler servicing, thermostat, water pressure, boiler repair.</p>
<p>Boiler repair boiler repair boiler repair boiler repair boiler repair boiler repair boiler repair.</p>
<h2>Boiler repair</h2>
<p>Boiler repair, boiler servicing, thermostat, water pressure, boiler repair, boiler repair cost.</p>`;

const semantic = {
  entities_extractor: { entities: [{ name: 'thermostat' }, { name: 'water pressure' }] },
  entities_generator: { keywords: ['boiler servicing', 'engineer'] },
  nlp: { terms: ['heating', 'fault'] },
  ngrams: { items: ['boiler repair', 'repair cost'] },
  unique_ngrams: { ngrams: ['qualified engineer'] },
  skip_gram: { skip_grams: ['boiler fault', 'engineer visit'] }
};
const topic = { name: 'Boiler repair', primaryKeyword: 'boiler repair' };
const meta = { seoTitle: 'Boiler Repair Guide: Faults and Costs', metaDescription: 'Learn how boiler repair works, what common faults look like, how much a repair costs and when a service is worth paying for.', slug: 'boiler-repair-guide', h1: 'Boiler repair guide for homeowners' };
const noAi = { callStudioAi: async () => { const e = new Error('no key'); e.code = 'no_key'; throw e; } };
const aiOk = (over = {}) => ({ callStudioAi: async () => ({ json: { searchIntent: 80, topicRelevance: 90, completeness: 70, factualRisks: [], missingSections: [], recommendations: [], ...over } }) });

test('version and label present', async () => {
  const r = await scoreArticle({ html: natural, meta, topic, semantic, deps: noAi });
  assert.equal(r.label, 'Internal content-quality score — not a Google ranking score');
  assert.equal(r.methodology.version, SCORING_VERSION);
  assert.ok(LABEL.includes('not a Google'));
  assert.ok(r.methodology.notes.length > 0);
});

test('all 13 breakdown keys present', async () => {
  const r = await scoreArticle({ html: natural, meta, topic, semantic, deps: aiOk() });
  for (const k of KEYS) assert.ok(k in r.breakdown, k);
  assert.equal(Object.keys(r.breakdown).length, 13);
  assert.equal(Object.keys(r.dimensions).length, 9);
  assert.equal(r.partial, false);
});

test('stuffed text scores lower than natural on keyword optimisation and coverage', () => {
  const kn = scoreKeywords(parseArticle(natural), meta, 'boiler repair');
  const ks = scoreKeywords(parseArticle(stuffed), meta, 'boiler repair');
  assert.ok(kn.score > ks.score, `${kn.score} vs ${ks.score}`);
  const terms = ['thermostat', 'water pressure', 'boiler servicing', 'engineer'];
  const cn = scoreTermCoverage(parseArticle(natural), terms);
  const cs = scoreTermCoverage(parseArticle(stuffed), terms);
  assert.ok(cn.score > cs.score, `${cn.score} vs ${cs.score}`);
});

test('mere appearance in a short list gives no coverage credit', () => {
  const c = scoreTermCoverage(parseArticle('<p>thermostat, water pressure, engineer.</p>'), ['thermostat', 'water pressure', 'engineer']);
  assert.equal(c.score, 0);
});

test('repeating a term past the cap earns nothing extra', () => {
  const one = '<p>A faulty thermostat can stop the heating from switching on at the right time.</p>';
  const many = one.repeat(12);
  const a = scoreTermCoverage(parseArticle(one), ['thermostat']);
  const b = scoreTermCoverage(parseArticle(many), ['thermostat']);
  assert.ok(b.score <= a.score);
});

test('absent irrelevant entity is not penalised', () => {
  const base = scoreTermCoverage(parseArticle(natural), ['thermostat', 'water pressure']);
  const withIrrelevant = scoreTermCoverage(parseArticle(natural), ['thermostat', 'water pressure', { name: 'cryptocurrency', relevant: false }, { name: 'volcano', relevance: 0.05 }]);
  assert.equal(withIrrelevant.score, base.score);
  assert.ok(!withIrrelevant.missing.includes('cryptocurrency'));
});

test('weights configurable and renormalised', async () => {
  const r1 = await scoreArticle({ html: natural, meta, topic, semantic, deps: noAi });
  const r2 = await scoreArticle({ html: natural, meta, topic, semantic, deps: noAi, settings: { scoreWeights: { intent: 0, entities: 50, semantic: 0, supporting: 0, completeness: 0, structure: 50, grammar: 0, keywords: 0, onpage: 0 } } });
  const exp = Math.min((r2.dimensions.entities * 50 + r2.dimensions.structure * 50) / 100, 100 * r2.methodology.wordCount / 300);
  assert.ok(Math.abs(r2.overall - exp) < 0.06);
  assert.equal(r2.methodology.weights.entities, 50);
  assert.equal(r2.methodology.weights.intent, 0);
  assert.notDeepEqual(r1.methodology.weights, r2.methodology.weights);
  const w = renormalizeWeights({ a: 10, b: 30, c: 60 }, { a: 50, b: null, c: 20 });
  assert.ok(Math.abs(w.a - 10 / 70 * 100) < 1e-9 && w.b === 0);
});

test('AI missing gives partial, null AI dims, renormalised weights, no inflation', async () => {
  const r = await scoreArticle({ html: natural, meta, topic, semantic, deps: noAi });
  assert.equal(r.partial, true);
  assert.equal(r.aiAssessment, null);
  assert.equal(r.breakdown.searchIntent, null);
  assert.equal(r.breakdown.completeness, null);
  assert.equal(r.dimensions.intent, null);
  const sum = Object.values(r.methodology.weights).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 100) < 0.1);
  assert.equal(r.methodology.weights.intent, 0);
  assert.ok(r.overall <= 100 && r.overall > 0);
});

test('AI scores are clamped and invalid output degrades to null', async () => {
  const hi = await scoreArticle({ html: natural, meta, topic, semantic, deps: aiOk({ searchIntent: 400, topicRelevance: -5 }) });
  assert.equal(hi.breakdown.searchIntent, 100);
  assert.equal(hi.breakdown.topicRelevance, 0);
  const bad = await scoreArticle({ html: natural, meta, topic, semantic, deps: { callStudioAi: async () => ({ json: { nonsense: true } }) } });
  assert.equal(bad.partial, true);
});

test('deterministic', async () => {
  const a = await scoreArticle({ html: natural, meta, topic, semantic, deps: noAi });
  const b = await scoreArticle({ html: natural, meta, topic, semantic, deps: noAi });
  assert.deepEqual(a, b);
});

test('empty and very short articles score low', async () => {
  const e = await scoreArticle({ html: '', meta: {}, topic, semantic, deps: aiOk() });
  assert.ok(e.overall < 20, String(e.overall));
  const s = await scoreArticle({ html: '<h1>Boiler repair</h1><p>Fix it.</p>', meta, topic, semantic, deps: aiOk({ searchIntent: 95, topicRelevance: 95, completeness: 95 }) });
  assert.ok(s.overall < 30, String(s.overall));
});

test('natural article scores well above stuffed one overall', async () => {
  const a = await scoreArticle({ html: natural, meta, topic, semantic, deps: noAi });
  const b = await scoreArticle({ html: stuffed, meta, topic, semantic, deps: noAi });
  assert.ok(a.overall > b.overall + 10, `${a.overall} vs ${b.overall}`);
});

test('heading-structure defects detected', () => {
  const good = scoreStructure(parseArticle(natural), { faqs: ['What is a boiler?'] });
  const bad = scoreStructure(parseArticle('<h1>A</h1><h1>B</h1><h4>Skipped</h4><p>text text text.</p>'), { faqs: ['What?'] });
  assert.ok(good.score > bad.score + 30);
  const issues = bad.issues.join(' ');
  assert.match(issues, /H1/);
  assert.match(issues, /skip/i);
  assert.match(issues, /FAQ/);
});

test('on-page SEO checks', () => {
  assert.equal(scoreOnPage(meta, 'boiler repair', parseArticle(natural)).score, 100);
  const bad = scoreOnPage({ seoTitle: 'x'.repeat(80), metaDescription: 'short', slug: 'Bad_Slug', h1: 'Welcome' }, 'boiler repair', parseArticle('<h1>Welcome</h1>'));
  assert.ok(bad.score < 30);
});

test('grammar proxy and supporting coverage', () => {
  const g = scoreGrammar(parseArticle(natural));
  assert.ok(g.score > 60);
  assert.ok(Number.isFinite(g.flesch));
  const sup = scoreSupporting(parseArticle(natural), ['Common boiler faults', 'Boiler insurance claims']);
  assert.ok(sup.score > 0 && sup.score < 100);
  assert.deepEqual(sup.missing, ['Boiler insurance claims']);
  assert.equal(scoreSupporting(parseArticle(natural), []).score, null);
});
