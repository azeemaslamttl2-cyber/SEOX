import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEMANTIC_TOOLS, toolMeta, orderTools, statusChip, sourceBadge, retryableTools, canRetryTool,
  panelNotice, summarizeResult, isCurrentResponse, NO_KEY_TEXT
} from './studioSemanticModel.js';

test('tool order and metadata', () => {
  assert.deepEqual(SEMANTIC_TOOLS.map((t) => t.tool), ['entities_extractor', 'entities_generator', 'ngrams', 'nlp', 'grammar', 'unique_ngrams', 'skip_gram']);
  assert.equal(toolMeta('grammar').label, 'Grammar requirements');
  assert.equal(toolMeta('weird').label, 'weird');
});

test('orderTools fills missing tools as pending and keeps fixed order', () => {
  const out = orderTools([{ tool: 'nlp', status: 'done' }, { tool: 'bogus', status: 'done' }]);
  assert.equal(out.length, 7);
  assert.equal(out[3].tool, 'nlp');
  assert.equal(out[0].status, 'pending');
  assert.deepEqual(orderTools(null).map((t) => t.status), Array(7).fill('pending'));
});

test('statusChip tones', () => {
  assert.equal(statusChip('done').tone, 'success');
  assert.equal(statusChip('failed').tone, 'danger');
  assert.equal(statusChip('awaiting_config').tone, 'warning');
  assert.equal(statusChip('awaiting_config').label, 'awaiting configuration');
  assert.equal(statusChip('pending').tone, 'neutral');
  assert.equal(statusChip('zzz').tone, 'neutral');
});

test('sourceBadge', () => {
  assert.deepEqual(sourceBadge('deepseek'), { label: 'AI', tone: 'info' });
  assert.deepEqual(sourceBadge('local'), { label: 'local', tone: 'neutral' });
  assert.equal(sourceBadge(null), null);
});

test('retry availability', () => {
  assert.equal(canRetryTool({ status: 'failed' }), true);
  assert.equal(canRetryTool({ status: 'awaiting_config' }), true);
  assert.equal(canRetryTool({ status: 'done' }), false);
  assert.equal(canRetryTool({ status: 'pending' }), false);
  const tools = [{ tool: 'nlp', status: 'failed' }, { tool: 'grammar', status: 'done' }, { tool: 'skip_gram', status: 'failed' }];
  assert.deepEqual(retryableTools(tools, { blocked: false }), ['nlp', 'skip_gram']);
  assert.deepEqual(retryableTools(tools, { blocked: true }), []);
  assert.deepEqual(retryableTools(null), []);
  // awaiting_config tools are not re-run by "failed" button unless key is present: excluded
  assert.deepEqual(retryableTools([{ tool: 'grammar', status: 'awaiting_config' }]), []);
});

test('panelNotice', () => {
  assert.equal(panelNotice({ researchStatus: 'none' }).kind, 'blocked');
  assert.equal(panelNotice({ researchStatus: 'failed' }).kind, 'blocked');
  assert.equal(panelNotice({ researchStatus: 'done', tools: [{ status: 'awaiting_config' }] }).message, NO_KEY_TEXT);
  assert.equal(panelNotice({ researchStatus: 'done', tools: [{ status: 'done' }] }), null);
  assert.equal(panelNotice({ loadError: 'boom' }).kind, 'error');
});

test('summarizeResult: entities extractor', () => {
  const s = summarizeResult('entities_extractor', { entities: [{ entity: 'A', type: 'Org', salience: 0.5 }, { entity: 'B' }, null], averageSalience: 40 });
  assert.equal(s.kind, 'entities');
  assert.equal(s.rows.length, 2);
  assert.deepEqual(s.rows[0], { entity: 'A', type: 'Org', salience: 50 });
  assert.equal(s.rows[1].type, '—');
  assert.equal(s.rows[1].salience, null);
  assert.equal(summarizeResult('entities_extractor', {}).empty, true);
  assert.equal(summarizeResult('entities_extractor', null).empty, true);
});

test('summarizeResult: entities generator groups', () => {
  const s = summarizeResult('entities_generator', { groups: [{ keyword: 'k', entities: ['x', '', 'y'] }, { keyword: 'z' }] });
  assert.equal(s.kind, 'groups');
  assert.deepEqual(s.groups[0], { keyword: 'k', entities: ['x', 'y'] });
  assert.equal(s.groups[1].entities.length, 0);
  assert.equal(summarizeResult('entities_generator', { groups: [] }).empty, true);
});

test('summarizeResult: ngrams tables', () => {
  const s = summarizeResult('ngrams', { ngrams: { unigrams: [{ ngram: 'a', count: 3 }], bigrams: [], trigrams: [{ ngram: 'a b c', count: 1 }, 7] }, unique: { applied: true, ngrams: ['u1', { ngram: 'u2' }] } });
  assert.equal(s.kind, 'ngrams');
  assert.deepEqual(s.tables.map((t) => [t.label, t.rows.length]), [['1-grams', 1], ['2-grams', 0], ['3-grams', 1]]);
  assert.deepEqual(s.unique, ['u1', 'u2']);
  assert.equal(summarizeResult('ngrams', { ngrams: {} }).empty, true);
});

test('summarizeResult: nlp keywords', () => {
  const s = summarizeResult('nlp', { keywords: [{ keyword: 'k', relevance: 80, type: 'Concept', sentiment: 'Neutral' }, { keyword: 'q' }] });
  assert.equal(s.kind, 'keywords');
  assert.equal(s.rows[1].relevance, null);
  assert.equal(summarizeResult('nlp', { keywords: [] }).empty, true);
});

test('summarizeResult: grammar categories', () => {
  const s = summarizeResult('grammar', { relations: { synonyms: ['a', 'b'], antonyms: [], bogus: 'x' }, totalTerms: 2 });
  assert.equal(s.kind, 'categories');
  assert.deepEqual(s.categories.map((c) => c.label), ['Synonyms']);
  assert.equal(summarizeResult('grammar', { relations: {} }).empty, true);
});

test('summarizeResult: phrase lists and skip-gram', () => {
  assert.deepEqual(summarizeResult('unique_ngrams', { ngrams: ['a b', { phrase: 'c d' }, '', null] }), { kind: 'phrases', items: ['a b', 'c d'], empty: false });
  assert.equal(summarizeResult('skip_gram', { words: [] }).empty, true);
  assert.deepEqual(summarizeResult('skip_gram', { words: ['x', { word: 'y' }] }).items, ['x', 'y']);
  assert.equal(summarizeResult('unknown', { a: 1 }).empty, true);
});

test('isCurrentResponse', () => {
  assert.equal(isCurrentResponse({ seq: 2, current: 2, key: 'a:1', currentKey: 'a:1' }), true);
  assert.equal(isCurrentResponse({ seq: 1, current: 2, key: 'a:1', currentKey: 'a:1' }), false);
  assert.equal(isCurrentResponse({ seq: 2, current: 2, key: 'a:1', currentKey: 'b:1' }), false);
});
