import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { allKeywords, fetchQuestionSuggestions, groupSuggestions, regionForCountry, savedSuggestionsFor } from './writerQuestionKeywords.js';

const seed = 'best solar company in lahore';
const results = {
  questions: {
    who: [seed, 'best solar company in lahore pakistan', 'who is the best solar company in pakistan'],
    what: [seed, 'best solar company in lahore pakistan', 'what is the best solar company'],
    where: ['best solar company in lahore with price'],
  },
  prepositions: { with: ['best solar company in lahore with price'], for: ['solar company in lahore for home'] },
  comparisons: { and: ['solar company and net metering'] },
};
const find = (sections, label) => sections.find((s) => s.label === label)?.groups || [];

test('each keyword appears once, under the group it really fits', () => {
  const sections = groupSuggestions(results, seed);
  const all = sections.flatMap((s) => s.groups.flatMap((g) => g.keywords));
  assert.equal(new Set(all).size, all.length);
  assert.ok(!all.includes(seed), 'the keyword itself is not a suggestion');
  assert.deepEqual(find(sections, 'Questions'), [
    { name: 'who', keywords: ['who is the best solar company in pakistan'] },
    { name: 'what', keywords: ['what is the best solar company'] },
  ]);
  assert.deepEqual(find(sections, 'Prepositions'), [
    { name: 'with', keywords: ['best solar company in lahore with price'] },
    { name: 'for', keywords: ['solar company in lahore for home'] },
  ]);
  assert.deepEqual(find(sections, 'Comparisons'), [{ name: 'and', keywords: ['solar company and net metering'] }]);
  assert.deepEqual(find(sections, 'More suggestions'), [{ name: 'related', keywords: ['best solar company in lahore pakistan'] }]);
  assert.equal(allKeywords(sections).length, 6);
  assert.deepEqual(groupSuggestions(null, seed), []);
});

test('country picks the Google region', () => {
  assert.equal(regionForCountry('Pakistan').gl, 'PK');
  assert.equal(regionForCountry('Saudi Arabia').gl, 'US');
});

test('fetching asks every modifier and keeps the grouping of the Ubersuggest page', async () => {
  const asked = [];
  const out = await fetchQuestionSuggestions(seed, 'Pakistan', { fetchBatch: async (tasks) => {
    asked.push(...tasks);
    return Object.fromEntries(tasks.map((t) => [t.key, [`${t.query} x`]]));
  } });
  assert.ok(asked.some((t) => t.query === `who ${seed}`) && asked.some((t) => t.query === `${seed} with`) && asked.some((t) => t.query === `how much ${seed}`));
  assert.equal(asked[0].region.gl, 'PK');
  assert.deepEqual(out.questions.who, [`who ${seed} x`]);
});

test('a saved Ubersuggest search is reused only for the same keyword', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ found: true, keyword: ' Best Solar Company in Lahore ', data: results }) });
  try {
    assert.deepEqual(await savedSuggestionsFor('p1', seed), results);
    assert.equal(await savedSuggestionsFor('p1', 'other keyword'), null);
    assert.equal(await savedSuggestionsFor('', seed), null);
  } finally { globalThis.fetch = real; }
});

test('the writer shows them in the Auto-Suggest step and "Select all" keeps their ticks', () => {
  const source = fs.readFileSync(new URL('../pages/content/SemanticContentWriter.jsx', import.meta.url), 'utf8');
  assert.match(source, /case 8: return \(\s*<div className="space-y-6">\s*<QuestionKeywordsPanel/);
  assert.match(source, /setCheckedKeywords\(\(prev\) => new Set\(\[\.\.\.prev, \.\.\.allAutoSuggestKeywords\]\)\)/);
});
