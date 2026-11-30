import test from 'node:test';
import assert from 'node:assert/strict';
import { loadProfile, saveProfile } from '../functions/_lib/profile-store.js';

function fakePool(rows = []) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      return [rows];
    },
  };
}

const valid = { companySize: '2-10', jobRole: 'Developer', referralSource: ' Google ', newsletterOptIn: true };

test('saveProfile issues one UPDATE preserving original completion time', async () => {
  const pool = fakePool();
  const result = await saveProfile(pool, 7, valid, '2026-01-01 00:00:00');
  assert.equal(result.ok, true);
  assert.equal(pool.calls.length, 1);
  assert.match(pool.calls[0].sql, /COALESCE\(profile_completed_at/);
  assert.deepEqual(pool.calls[0].params, ['2-10', 'Developer', 'Google', 1, '2026-01-01 00:00:00', '2026-01-01 00:00:00', 7]);
  assert.equal(result.profile.profileCompleted, true);
  assert.equal(result.profile.referralSource, 'Google');
});

test('saveProfile rejects invalid input without querying', async () => {
  const pool = fakePool();
  const result = await saveProfile(pool, 7, { ...valid, companySize: 'bogus' }, '2026-01-01 00:00:00');
  assert.equal(result.ok, false);
  assert.ok(result.error);
  assert.equal(pool.calls.length, 0);
});

test('loadProfile reports incomplete when profile_completed_at is null', async () => {
  const pool = fakePool([{ company_size: null, job_role: null, referral_source: null, newsletter_opt_in: 0, profile_completed_at: null }]);
  const profile = await loadProfile(pool, 7);
  assert.equal(profile.profileCompleted, false);
  assert.equal(profile.newsletterOptIn, false);
  assert.equal(profile.companySize, null);
});

test('loadProfile maps a completed row', async () => {
  const pool = fakePool([{ company_size: '1', job_role: 'Other', referral_source: 'x', newsletter_opt_in: 1, profile_completed_at: '2026-01-01 00:00:00' }]);
  const profile = await loadProfile(pool, 7);
  assert.deepEqual(profile, { profileCompleted: true, companySize: '1', jobRole: 'Other', referralSource: 'x', newsletterOptIn: true });
});
