import test from 'node:test';
import assert from 'node:assert/strict';

import { extractContentNlpKeywords } from './nlpService.js';

const TEXT = 'Google improves search quality. Google search quality updates change ranking. Search quality raters review Google results every month.';

const engine = (entities, name = 'hybrid') => {
  const out = entities.map((e) => ({ mentions: 1, ...e }));
  out.engine = name;
  return async () => out;
};

test('keeps the local result and labels the engine when no NLP engine is given', async () => {
  const result = await extractContentNlpKeywords({ mode: 'text', text: TEXT });
  assert.equal(result.engine, 'local');
  assert.ok(result.keywordCount > 0);
  assert.ok(result.keywords.every((k) => k.keyword && k.type && k.sentiment));
});

test('uses NLP entities (with their real types) plus n-gram concepts when the engine answers', async () => {
  const nlp = engine([
    { entity: 'Google', type: 'Organization', salience: 1 },
    { entity: 'Mountain View', type: 'Location', salience: 0.4 },
  ]);
  const result = await extractContentNlpKeywords({ mode: 'text', text: TEXT, nlp });
  assert.equal(result.engine, 'hybrid');
  const byKeyword = new Map(result.keywords.map((k) => [k.keyword, k]));
  assert.equal(byKeyword.get('Google').type, 'Organization');
  assert.equal(byKeyword.get('Google').relevance, 100);
  assert.equal(byKeyword.get('Mountain View').type, 'Location');
  assert.equal(byKeyword.get('Mountain View').relevance, 40);
  assert.ok(result.keywords.some((k) => k.type === 'Concept'), 'bigram concepts are still included');
  assert.ok(result.types.includes('Location'));
  assert.ok(result.keywords.length <= 30);
  const lower = result.keywords.map((k) => k.keyword.toLowerCase());
  assert.equal(new Set(lower).size, lower.length, 'no duplicate keywords');
});

test('falls back to the local extractor when the NLP engine returns null, nothing, or throws', async () => {
  for (const nlp of [async () => null, async () => [], async () => { throw new Error('down'); }]) {
    const result = await extractContentNlpKeywords({ mode: 'text', text: TEXT, nlp });
    assert.equal(result.engine, 'local');
    assert.ok(result.keywordCount > 0);
  }
});
