import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'rolldown';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { aggregateWriterResults } from '../functions/_lib/writer-nlp.js';

// Renders the real NlpResearchPanel (bundled with the app's own toolchain) with REAL aggregation output, in every state a
// writer can see, so a runtime error in the UI on actual data fails here instead of in the browser.

let Panel;
before(async () => {
  const dir = path.resolve('node_modules/.cache/panel-render');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `panel-${process.pid}.mjs`);
  await build({
    input: 'src/components/content/NlpResearchPanel.jsx',
    platform: 'node',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/server'],
    output: { file: out, format: 'esm' },
    transform: { jsx: { runtime: 'automatic' } },
    logLevel: 'silent',
  });
  Panel = (await import(pathToFileURL(out).href)).default;
});

const g = (phrase, n, count) => ({ phrase, n, count, percent: 1, context: `${phrase} in a sentence.` });
const page = (extra = {}) => ({
  stats: { words: 500 },
  ngrams: { unigrams: [g('solar', 1, 9)], bigrams: [g('solar panels', 2, 6)], trigrams: [g('solar panel cost', 3, 3)], '4grams': [] },
  skipGrams: [{ phrase: 'solar … cost', n: 2, count: 3, context: 'solar panel cost' }],
  nounPhrases: [{ phrase: 'solar panel', count: 5 }], lemmas: [{ lemma: 'panel', count: 8, pos: 'NOUN' }],
  questions: ['How much do solar panels cost?'],
  entities: [{ entity: 'Huawei', type: 'Organization', mentions: 3, confidence: 0.99 }, { entity: 'Lahore', type: 'Location', mentions: 2 }],
  entityEngine: 'hybrid', config: { skipDistance: 2 },
  libraries: { spacy: '3.8.18', nltk: '3.10.4', spacy_model: 'en_core_web_sm', transformers_model: 'dslim/bert-base-NER' },
  ...extra,
});
const RESULTS = aggregateWriterResults([{ ref: 'https://a.example', results: page() }, { ref: 'https://b.example', results: page() }], { keyword: 'solar panels' });
const base = { canRun: true, onRun() {}, isExcluded: () => false, onToggleExclude() {}, checked: new Set(), onToggleChecked() {} };
const html = (props) => renderToStaticMarkup(React.createElement(Panel, { ...base, ...props }));
const completed = { status: 'completed', results: RESULTS, version: 2, completedAt: '2026-11-24 10:00:00', progress: { done: 2, total: 2 } };

test('every kind renders its real results without error, with a status, the models used and a table', () => {
  for (const kind of ['entities', 'ngrams', 'keywords', 'skipGrams', 'suggestions']) {
    const out = html({ kind, nlp: completed });
    assert.match(out, /Completed/, kind);
    assert.match(out, /spaCy 3\.8\.18/, kind);
    assert.match(out, /NLTK 3\.10\.4/, kind);
    assert.match(out, /<table/, kind);
    assert.match(out, /Export CSV/, kind);
    assert.match(out, /version 2/, kind);
  }
});

test('entities show type, frequency, pages, confidence and the engine that found them', () => {
  const out = html({ kind: 'entities', nlp: completed });
  assert.match(out, /Huawei/);
  assert.match(out, /Organization/);
  assert.match(out, /2\/2/); // pages
  assert.match(out, /99%/); // model confidence
  assert.match(out, /spaCy \+ Hugging Face BERT/);
});

test('n-grams: multi-word rows can be included/excluded, single words are reference only', () => {
  const out = html({ kind: 'ngrams', nlp: completed });
  assert.match(out, /aria-label="Include solar panels"/);
  assert.doesNotMatch(out, /aria-label="Include solar"/, 'a unigram has no include box');
  assert.match(out, /Single words are shown for reference/);
});

test('an excluded item is dimmed and unticked, matching the chips in the step', () => {
  const out = html({ kind: 'entities', nlp: completed, isExcluded: (cat, item) => cat === 'competitorEntities' && item === 'Huawei' });
  assert.match(out, /<tr class="border-t border-white\/5 opacity-50"[^>]*><td[^>]*><input type="checkbox" aria-label="Include Huawei"/);
});

test('suggestions never show invented volume or difficulty and note why', () => {
  const out = html({ kind: 'suggestions', nlp: completed });
  assert.match(out, /Search volume/);
  assert.match(out, /not produced by NLP/);
  assert.match(out, /competitor question/);
  // the last two cells of every row (search volume, difficulty) are "-": there is no data source for them
  const rows = out.split('<tbody>')[1].split('</tr>').filter((r) => r.includes('<td'));
  assert.equal(rows.length, 4);
  for (const row of rows) assert.match(row, />-<\/td><td[^>]*>-<\/td>$/, 'volume and difficulty are never invented');
  assert.doesNotMatch(out, /opacity-50/, 'an unticked suggestion is simply not used yet, not excluded');
});

test('status states: not started, processing with page progress, failed with the reason, needs refresh, stale', () => {
  assert.match(html({ kind: 'entities', nlp: { status: 'idle' } }), /Not started[\s\S]*Run NLP analysis/);
  const busy = html({ kind: 'entities', nlp: { status: 'processing', progress: { done: 1, total: 4 } } });
  assert.match(busy, /Processing - page 2 of 4/);
  assert.match(busy, /disabled=""/, 'the run button is disabled while processing');
  const failed = html({ kind: 'entities', nlp: { status: 'failed', error: 'NLP service unavailable' } });
  assert.match(failed, /Failed/);
  assert.match(failed, /NLP service unavailable/);
  assert.match(failed, /Nothing was generated in its place/);
  assert.match(html({ kind: 'entities', nlp: { status: 'needs_refresh', error: 'Too slow' } }), /Needs refresh[\s\S]*Too slow/);
  assert.match(html({ kind: 'entities', nlp: { ...completed, stale: true } }), /Competitor content changed - refresh/);
});

test('without competitor content the run is blocked with the reason, and the AI-fallback notice is explicit', () => {
  const blocked = html({ kind: 'keywords', nlp: { status: 'idle' }, canRun: false, blockedReason: 'Extract or paste competitor content first.' });
  assert.match(blocked, /Extract or paste competitor content first\./);
  assert.match(blocked, /disabled=""/);
  const fallback = html({ kind: 'keywords', nlp: { status: 'idle' }, canRun: false, blockedReason: 'x', notice: 'These were generated by AI from the topic alone' });
  assert.match(fallback, /generated by AI from the topic alone/);
});

test('an empty result says so instead of showing an empty table', () => {
  const empty = aggregateWriterResults([{ ref: 'u', results: page({ skipGrams: [] }) }], { keyword: 'solar' });
  assert.match(html({ kind: 'skipGrams', nlp: { ...completed, results: empty } }), /did not contain enough repeated skip-grams to report/);
});

test('suggestions offer Select all / Clear selection and a header checkbox over the rows shown', () => {
  const out = html({ kind: 'suggestions', nlp: completed, onBulk() {} });
  assert.match(out, /Select all \(4\)/);
  assert.match(out, /Clear selection/);
  assert.match(out, /aria-label="Select all shown"/);
  assert.match(out, /0 selected/);
  // nothing is selected yet: "Clear selection" has nothing to clear, "Select all" is available
  assert.match(out, /disabled=""[^>]*>Clear selection/);
  assert.doesNotMatch(out, /disabled=""[^>]*>Select all/);
});

test('when every shown suggestion is selected the header box is ticked and Select all is disabled', () => {
  const all = new Set(RESULTS.suggestions.map((s) => s.keyword));
  const out = html({ kind: 'suggestions', nlp: completed, onBulk() {}, checked: all });
  assert.match(out, /4 selected/);
  assert.match(out, /checked=""[^>]*aria-label="Clear all shown"|aria-label="Clear all shown"[^>]*checked=""/);
  assert.match(out, /disabled=""[^>]*>Select all/);
});

test('the other tables get Include all / Exclude all, counting only rows that can be included', () => {
  const entities = html({ kind: 'entities', nlp: completed, onBulk() {} });
  assert.match(entities, /Include all \(2\)/);
  assert.match(entities, /Exclude all/);
  assert.match(entities, /2 included/);
  const ngrams = html({ kind: 'ngrams', nlp: completed, onBulk() {} });
  assert.match(ngrams, /Include all \(2\)/, 'the single word is reference-only and not counted');
  assert.match(html({ kind: 'entities', nlp: completed, isExcluded: () => true, onBulk() {} }), /0 included/);
});

test('without a bulk handler the panel shows no bulk controls (back-compatible)', () => {
  const out = html({ kind: 'suggestions', nlp: completed });
  assert.doesNotMatch(out, /Select all/);
  assert.match(out, />Use</);
});
