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

const validWithin = (r, max) => {
  assert.doesNotThrow(() => JSON.parse(r.json));
  assert.ok(r.json.length <= max);
};

test('prune: cyclic object does not throw', () => {
  const a = { n: 1 }; a.self = a; a.list = [a];
  const r = pruneForPrompt(a, mod());
  validWithin(r, 24000);
  assert.equal(JSON.parse(r.json).self, '[Circular]');
});

test('prune: depth-100 nesting does not throw', () => {
  let o = { leaf: 1 };
  for (let i = 0; i < 100; i++) o = { c: o };
  const r = pruneForPrompt(o, mod());
  validWithin(r, 24000);
  assert.equal(r.truncated, true);
  assert.ok(r.json.includes('[Truncated]'));
});

test('prune: BigInt converted to string', () => {
  const r = pruneForPrompt({ b: 10n }, mod());
  assert.deepEqual(JSON.parse(r.json), { b: '10' });
});

test('prune: null and undefined', () => {
  for (const v of [null, undefined]) {
    const r = pruneForPrompt(v, mod());
    assert.equal(r.json, 'null');
    assert.equal(r.truncated, false);
  }
});

test('prune: throwing toJSON does not throw', () => {
  const r = pruneForPrompt({ toJSON() { throw new Error('x'); } }, mod());
  validWithin(r, 24000);
});

test('prune: wide object capped at 50 keys', () => {
  const o = {};
  for (let i = 0; i < 5000; i++) o['k' + i] = i;
  const r = pruneForPrompt(o, mod());
  validWithin(r, 24000);
  assert.equal(Object.keys(JSON.parse(r.json)).length, 50);
  assert.equal(r.truncated, true);
});

test('prune: tiny maxChars yields valid JSON within budget', () => {
  const big = { items: Array.from({ length: 500 }, (_, i) => ({ i, t: 'q"\n'.repeat(50) })) };
  const r = pruneForPrompt(big, mod({ maxItems: 500 }), 120);
  validWithin(r, 120);
  assert.equal(r.truncated, true);
});

test('prune: single huge string value', () => {
  const r = pruneForPrompt({ s: 'x'.repeat(1e6) }, mod(), 300);
  validWithin(r, 300);
  assert.equal(r.truncated, true);
});

test('registry.js is valid UTF-8 and ASCII-only', async () => {
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(new URL('./registry.js', import.meta.url));
  assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  assert.deepEqual([...bytes].filter((x) => x >= 128), []);
});

test('prune: long string truncated with exact ellipsis suffix', () => {
  const r = pruneForPrompt({ s: 'a'.repeat(600) }, mod());
  assert.equal(JSON.parse(r.json).s, 'a'.repeat(500) + '\u2026');
});

test('prune: getter that throws does not throw', () => {
  const o = { ok: 1 };
  Object.defineProperty(o, 'bad', { enumerable: true, get() { throw new Error('x'); } });
  const r = pruneForPrompt(o, mod());
  validWithin(r, 24000);
});
