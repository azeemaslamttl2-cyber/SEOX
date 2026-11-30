import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN_WORDS_TO_SCORE, localKeywordScore, wordCount } from './articleScore.js';

const filler = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

test('text that is too short to judge is not scored', () => {
  assert.equal(localKeywordScore('solar panels', ['solar panels']), 0);
  assert.equal(localKeywordScore(filler(MIN_WORDS_TO_SCORE - 1), []), 0);
  assert.equal(wordCount('  a  b\nc '), 3);
});

test('the score is the generation formula: 60 + 2 per keyword used, first 20 keywords only, capped at 95', () => {
  const text = `${filler(60)} solar panels net metering battery storage`;
  assert.equal(localKeywordScore(text, []), 60, 'no keywords known: the base score');
  assert.equal(localKeywordScore(text, ['solar panels', 'net metering', 'not present']), 64, 'two of three found');
  assert.equal(localKeywordScore(text.toUpperCase(), ['Solar Panels']), 62, 'case-insensitive');
  const many = Array.from({ length: 40 }, (_, i) => `word${i}`);
  assert.equal(localKeywordScore(text, many), 95, '20 found = 100, capped at 95');
  const beyondTwenty = [...Array.from({ length: 20 }, (_, i) => `absent${i}`), 'solar panels'];
  assert.equal(localKeywordScore(text, beyondTwenty), 60, 'only the first 20 keywords count');
});

test('empty keyword entries and missing input are safe', () => {
  assert.equal(localKeywordScore(undefined, undefined), 0);
  assert.equal(localKeywordScore(filler(60), ['', null, undefined]), 60);
});
