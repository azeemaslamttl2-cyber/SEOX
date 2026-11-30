import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreArticle } from '../functions/_lib/studio-scoring.js';

const SHORT_HTML = '<h1>Solar Report Guide</h1><p>A solar performance report lands in your inbox and shows the yield figure for the month.</p><h2>Yield basics</h2><p>The yield figure tells you how much energy the panels produced during the period.</p><h2>Conclusion</h2><p>Contact us to review your report today.</p>';
const longPara = 'Reading a solar performance report starts with the generation total, because the inverter records how much energy the array produced. '.repeat(1);
const LONG_HTML = `<h1>Solar Report Guide</h1><p>${longPara.repeat(12)}</p><h2>Yield basics</h2><p>${longPara.repeat(12)}</p><h2>Performance ratio</h2><p>${longPara.repeat(12)}</p><h2>Conclusion</h2><p>${longPara.repeat(4)} Contact us today.</p>`;
const META = { seoTitle: 'Solar Report Guide', metaDescription: 'Learn how to read a solar performance report in plain language with clear steps for homeowners.', slug: 'solar-report-guide', h1: 'Solar Report Guide' };
const TOPIC = { name: 'Solar report', primaryKeyword: 'solar performance report' };
const SEMANTIC = { entities_extractor: { entities: [{ entity: 'inverter' }, { entity: 'yield' }, { entity: 'kilowatt' }] } };
const deps = { callStudioAi: async () => ({ json: null }) };
const run = (html) => scoreArticle({ html, meta: META, topic: TOPIC, semantic: SEMANTIC, research: {}, settings: {}, deps });

test('details: entities missing list, structure issues, word count', async () => {
  const s = await run(SHORT_HTML);
  assert.ok(s.details, 'details present');
  assert.deepEqual(s.details.entities.missing, s.missingEntities.filter((e) => s.details.entities.missing.includes(e)));
  assert.ok(Array.isArray(s.details.structure.issues));
  assert.equal(s.details.wordCount, s.methodology.wordCount);
});

test('details.capApplied reflects the short-article cap', async () => {
  assert.equal((await run(SHORT_HTML)).details.capApplied, true);
  assert.equal((await run(LONG_HTML)).details.capApplied, false);
});

test('regression: adding details never changes overall, breakdown or dimensions', async () => {
  const s = await run(SHORT_HTML);
  assert.equal(s.overall, 12.3);
  assert.deepEqual(s.dimensions, { intent: null, entities: 33.3, semantic: null, supporting: null, completeness: null, structure: 76.4, grammar: 37, keywords: 56.8, onpage: 64.8 });
  assert.equal(s.breakdown.keywordOptimization, 56.8);
  const l = await run(LONG_HTML);
  assert.equal(l.overall, 50.2);
  assert.deepEqual(l.dimensions, { intent: null, entities: 16.7, semantic: null, supporting: null, completeness: null, structure: 100, grammar: 78.2, keywords: 8.5, onpage: 64.8 });
});
