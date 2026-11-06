import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODULES, CATEGORIES, getModule, pruneForPrompt } from './registry.js';

const mod = (o = {}) => ({ omitKeys: ['html'], maxItems: 5, ...o });

test('registry has 11 unique modules with toolKeys', () => {
  assert.equal(MODULES.length, 11);
  assert.equal(new Set(MODULES.map((m) => m.id)).size, 11);
  for (const m of MODULES) assert.ok(m.toolKey && m.pagePath && m.promptFocus);
});

test('CATEGORIES groups 6/2/3 in registry order', () => {
  assert.equal(CATEGORIES.length, 3);
  assert.deepEqual(CATEGORIES.map((c) => c.modules.length), [6, 2, 3]);
  assert.deepEqual(CATEGORIES.flatMap((c) => c.modules.map((m) => m.id)), MODULES.map((m) => m.id));
});

test('getModule', () => {
  assert.equal(getModule('nope'), null);
  assert.equal(getModule('crawl').toolKey, 'crawlOptimization');
});

test('prune: small input unchanged', () => {
  const input = { a: 1, b: ['x', 'y'], c: { d: 'z' } };
  const r = pruneForPrompt(input, mod());
  assert.equal(r.truncated, false);
  assert.deepEqual(JSON.parse(r.json), input);
});

test('prune: large input fits budget and flags truncated', () => {
  const big = { items: Array.from({ length: 5000 }, (_, i) => ({ i, t: 'x'.repeat(100) })) };
  const r = pruneForPrompt(big, mod({ maxItems: 4000 }));
  assert.ok(r.json.length <= 24000);
  assert.equal(r.truncated, true);
});

test('prune: caps arrays at maxItems', () => {
  const r = pruneForPrompt({ l: [1, 2, 3, 4, 5, 6, 7, 8] }, mod());
  assert.equal(JSON.parse(r.json).l.length, 5);
  assert.equal(r.truncated, true);
});

test('prune: omits keys at any depth', () => {
  const r = pruneForPrompt({ html: 'a', n: { html: 'b', k: [{ html: 'c', v: 1 }] } }, mod());
  assert.deepEqual(JSON.parse(r.json), { n: { k: [{ v: 1 }] } });
});

test('prune: caps long strings at 500 chars', () => {
  const r = pruneForPrompt({ s: 'a'.repeat(2000) }, mod());
  assert.ok(JSON.parse(r.json).s.length <= 520);
  assert.equal(r.truncated, true);
});
