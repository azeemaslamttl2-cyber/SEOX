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

import { buildBrandTerms, resolveBrandTerms } from '../functions/_lib/kw-brand.js';

test('buildBrandTerms: phrases, domain stem family, variations; drops lone tokens of multi-word names', () => {
  const context = { name: 'Acme Shoes', domain: 'https://www.acme-shoes.com/', brandTerms: ['acme shoes', 'acme', 'shoes', 'acme-shoes'] };
  const terms = buildBrandTerms({ context, brandVariations: ['AS', 'Acmee'] });
  assert.ok(terms.includes('acme shoes'));
  assert.ok(terms.includes('acme-shoes') || terms.includes('acme shoes'));
  assert.ok(terms.includes('acmeshoes'));
  assert.ok(terms.includes('acmee'));
  assert.ok(!terms.includes('shoes'));
  assert.ok(!terms.includes('acme'));
  assert.ok(!terms.includes('as'), 'under 3 letters dropped');
  assert.equal(isBrandedQuery('running shoes', terms), false);
  assert.equal(isBrandedQuery('acme shoes sale', terms), true);
  assert.equal(isBrandedQuery('acmeshoes reviews', terms), true);
});

test('stem alone counts as a brand (single-word project)', () => {
  const terms = buildBrandTerms({ context: { name: 'Acme', domain: 'acme.com' } });
  assert.equal(isBrandedQuery('acme running shoes', terms), true);
  assert.equal(isBrandedQuery('running shoes', terms), false);
});

test('resolveBrandTerms is mandatory', () => {
  assert.throws(() => resolveBrandTerms({}), /brand terms required/);
  assert.deepEqual(resolveBrandTerms({ brandTerms: [] }), []);
  assert.deepEqual(resolveBrandTerms({ brandTerms: ['Acme'], brandVariations: ['Globex'] }), ['acme', 'globex']);
  assert.ok(resolveBrandTerms({ context: { name: 'Acme', domain: 'acme.com' } }).includes('acme'));
});
