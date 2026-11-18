import test from 'node:test';
import assert from 'node:assert/strict';
import { w3cScore, PROJECT_TOOL_DEFS } from './projectToolChecks.js';

test('w3cScore: clean page is 100, errors cost more than warnings, never below 10', () => {
  assert.equal(w3cScore(0, 0), 100);
  assert.equal(w3cScore(0, 5), 95);
  assert.equal(w3cScore(10, 0), 70);
  assert.ok(w3cScore(10, 0) < w3cScore(0, 10));
  assert.equal(w3cScore(500, 500), 20);
  assert.ok(w3cScore(undefined, undefined) === 100);
});

test('W3C validation is part of the automatic project checks', () => {
  const def = PROJECT_TOOL_DEFS.find((d) => d.key === 'w3c');
  assert.ok(def);
  assert.equal(def.href, '/tech-seo/w3c');
});
