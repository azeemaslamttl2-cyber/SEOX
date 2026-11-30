import test from 'node:test';
import assert from 'node:assert/strict';
import { needsProfile } from './profileGate.js';

test('needsProfile is true only when profileCompleted is explicitly false', () => {
  assert.equal(needsProfile({ profileCompleted: false }), true);
  assert.equal(needsProfile({ profileCompleted: true }), false);
  assert.equal(needsProfile({}), false);
  assert.equal(needsProfile(null), false);
  assert.equal(needsProfile(undefined), false);
});
