import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultCountry, countTerm, measureTerms, pickResults, parseManualUrls, serpErrorMessage, keywordCoverage,
} from '../src/lib/semanticCompetitors.js';

test('country defaults from the domain ending', () => {
  assert.equal(defaultCountry('https://zerocarbon.com.pk'), 'Pakistan');
  assert.equal(defaultCountry('https://example.co.uk/x'), 'United Kingdom');
  assert.equal(defaultCountry('https://example.com'), 'United States');
});

test('terms are counted as whole words, ignoring case', () => {
  const text = 'Solar panels. SOLAR power, solarium and zero  carbon solar.';
  assert.equal(countTerm(text, 'solar'), 3);
  assert.equal(countTerm(text, 'zero carbon'), 1);
  const m = measureTerms(text, ['solar', 'wind']);
  assert.deepEqual(m.perTerm, { solar: 3, wind: 0 });
  assert.equal(m.matches, 3);
  assert.equal(m.words, 9);
});

test('Google results: own site is reported by position, not listed as a competitor', () => {
  const picked = pickResults(
    [
      { url: 'https://a.com/1', rank: 1, title: 'A' },
      { url: 'https://www.mine.pk/', rank: 2, title: 'Me' },
      { url: 'https://a.com/1', rank: 3 },
      { url: 'https://b.com/', rank: 4, title: 'B' },
    ],
    'https://mine.pk',
  );
  assert.equal(picked.ownPosition, 2);
  assert.deepEqual(picked.competitors.map((c) => [c.position, c.url]), [[1, 'https://a.com/1'], [4, 'https://b.com/']]);
});

test('manual URLs: one per line, https added, duplicates, junk and own site dropped, max 10', () => {
  const list = parseManualUrls('a.com/x\nhttps://b.com\n\nnot a url\nb.com/\nmine.pk/page', 'https://mine.pk');
  assert.deepEqual(list, ['https://a.com/x', 'https://b.com/']);
  assert.equal(parseManualUrls(Array.from({ length: 15 }, (_, i) => `s${i}.com`).join('\n'), '').length, 10);
});

test('a low DataForSEO balance is explained in plain words', () => {
  assert.match(serpErrorMessage(402, {}), /balance/i);
  assert.match(serpErrorMessage(400, { status_message: 'Payment Required.' }), /balance/i);
  assert.equal(serpErrorMessage(400, { status_message: 'Invalid field' }), 'Google search failed: Invalid field');
});

test('coverage lists every keyword with how many competitors use it', () => {
  const rows = keywordCoverage(['solar', 'wind'], { solar: 5, wind: 0 }, [{ perTerm: { solar: 2, wind: 1 } }, { perTerm: { solar: 0, wind: 3 } }, { error: 'x' }]);
  assert.deepEqual(rows, [
    { term: 'solar', yours: 5, usedBy: 1, of: 2, average: 1 },
    { term: 'wind', yours: 0, usedBy: 2, of: 2, average: 2 },
  ]);
});
