import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeKeyword, matchGscKeywords } from './gscKeywordMatch.js';

const gsc = [
  { keyword: 'Seo Tools', impressions: 120, clicks: 4 },
  { keyword: 'best crm', impressions: 50, clicks: 1 }
];

test('normalizeKeyword lowercases and collapses whitespace', () => {
  assert.equal(normalizeKeyword('  SEO   Tools '), 'seo tools');
  assert.equal(normalizeKeyword(null), '');
});

test('matches exact, case-insensitive and whitespace-normalised keywords', () => {
  const m = matchGscKeywords(['seo tools', 'BEST  CRM', ' best crm'], gsc);
  assert.equal(m.get('seo tools').impressions, 120);
  assert.equal(m.get('best crm').impressions, 50);
  assert.equal(m.size, 2);
});

test('accepts objects with a keyword field', () => {
  const m = matchGscKeywords([{ keyword: 'SEO TOOLS' }], gsc);
  assert.equal(m.get('seo tools').clicks, 4);
});

test('no partial matches', () => {
  const m = matchGscKeywords(['seo', 'seo tools free', 'tools'], gsc);
  assert.equal(m.size, 0);
});

test('missing or empty GSC rows / items yield an empty map', () => {
  assert.equal(matchGscKeywords(['seo tools'], null).size, 0);
  assert.equal(matchGscKeywords(['seo tools'], []).size, 0);
  assert.equal(matchGscKeywords(null, gsc).size, 0);
  assert.equal(matchGscKeywords(['', null], gsc).size, 0);
});
