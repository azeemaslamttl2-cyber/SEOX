import test from 'node:test';
import assert from 'node:assert/strict';
import { isBrandedQuery } from '../functions/_lib/kw-brand.js';

test('single-word brand matches on word boundaries only', () => {
  assert.equal(isBrandedQuery('tower login', ['tower']), true);
  assert.equal(isBrandedQuery('the tower', ['Tower']), true);
  assert.equal(isBrandedQuery('towering inferno', ['tower']), false);
  assert.equal(isBrandedQuery('watchtower', ['tower']), false);
  assert.equal(isBrandedQuery('tower-bridge', ['tower']), true);
});

test('multi-word brand matches as a token sequence and as compact form', () => {
  assert.equal(isBrandedQuery('buy acme tools online', ['Acme Tools']), true);
  assert.equal(isBrandedQuery('acmetools review', ['acme tools']), true);
  assert.equal(isBrandedQuery('acme hammer tools', ['acme tools']), false);
  assert.equal(isBrandedQuery('tools acme', ['acme tools']), false);
});

test('case, punctuation, unicode and empty inputs', () => {
  assert.equal(isBrandedQuery('  ACME!! ', ['acme']), true);
  assert.equal(isBrandedQuery('café münchen', ['münchen']), true);
  assert.equal(isBrandedQuery('', ['acme']), false);
  assert.equal(isBrandedQuery(null, ['acme']), false);
  assert.equal(isBrandedQuery('acme', []), false);
  assert.equal(isBrandedQuery('acme', undefined), false);
  assert.equal(isBrandedQuery('acme', ['', '  ', 'x']), false);
  assert.equal(isBrandedQuery('x marks', ['x']), false); // 1-char brand ignored
  assert.equal(isBrandedQuery('seo tools', 'acme'), false); // non-array guarded
});

test('any of several terms is enough', () => {
  assert.equal(isBrandedQuery('globex pricing', ['acme', 'globex']), true);
});
