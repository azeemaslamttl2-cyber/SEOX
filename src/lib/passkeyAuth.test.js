import test from 'node:test';
import assert from 'node:assert/strict';
import { signInWithPasskey, registerPasskey, passkeyErrorMessage } from './auth.js';
import { fetchProfile, saveProfile } from './mysqlAuth.js';

function fakeFetch(responses) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const next = responses.shift();
    return { ok: next.ok !== false, status: next.status || 200, async json() { return next.body; } };
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('signInWithPasskey runs options, browser ceremony and verify, returning the user', async () => {
  const f = fakeFetch([
    { body: { ok: true, options: { challenge: 'c1' }, challengeToken: 'tok-1' } },
    { body: { ok: true, user: { id: 'u1', email: 'a@b.co' } } },
  ]);
  const seen = [];
  try {
    const user = await signInWithPasskey({
      startAuthentication: async ({ optionsJSON }) => { seen.push(optionsJSON); return { id: 'cred-1' }; },
    });
    assert.deepEqual(user, { id: 'u1', email: 'a@b.co' });
    assert.deepEqual(seen, [{ challenge: 'c1' }]);
    assert.equal(f.calls[0].url, '/api/auth/passkey/login/options');
    assert.equal(f.calls[1].url, '/api/auth/passkey/login/verify');
    assert.deepEqual(JSON.parse(f.calls[1].init.body), { response: { id: 'cred-1' }, challengeToken: 'tok-1' });
  } finally { f.restore(); }
});

test('registerPasskey sends the session token as a Bearer header', async () => {
  const f = fakeFetch([
    { body: { ok: true, options: { challenge: 'c2' }, challengeToken: 'tok-2' } },
    { body: { ok: true } },
  ]);
  const origWindow = globalThis.window;
  globalThis.window = {
    localStorage: { getItem: () => JSON.stringify({ accessToken: 'sess-tok' }) },
    sessionStorage: { getItem: () => '' },
  };
  try {
    const token = 'sess-tok';
    const result = await registerPasskey({ startRegistration: async () => ({ id: 'new' }) });
    assert.equal(result, undefined);
    assert.equal(f.calls[0].url, '/api/auth/passkey/register/options');
    assert.equal(f.calls[1].url, '/api/auth/passkey/register/verify');
    assert.equal(f.calls[0].init.headers.Authorization, `Bearer ${token}`);
    assert.equal(f.calls[1].init.headers.Authorization, `Bearer ${token}`);
    assert.deepEqual(JSON.parse(f.calls[1].init.body), { response: { id: 'new' }, challengeToken: 'tok-2' });
  } finally { f.restore(); if (origWindow === undefined) delete globalThis.window; else globalThis.window = origWindow; }
});

test('fetchProfile uses GET and saveProfile POSTs with Bearer token', async () => {
  const profile = { profileCompleted: true };
  const f = fakeFetch([{ body: { ok: true, profile } }, { body: { ok: true, profile } }]);
  try {
    await fetchProfile('t');
    await saveProfile({ jobRole: 'x' }, 't');
    assert.equal(f.calls[0].url, '/api/auth/profile');
    assert.equal(f.calls[0].init.method, 'GET');
    assert.equal(f.calls[0].init.body, undefined);
    assert.equal(f.calls[0].init.headers.Authorization, 'Bearer t');
    assert.equal(f.calls[1].init.method, 'POST');
    assert.deepEqual(JSON.parse(f.calls[1].init.body), { jobRole: 'x' });
  } finally { f.restore(); }
});

test('passkeyErrorMessage maps ceremony errors', () => {
  assert.equal(passkeyErrorMessage({ name: 'NotAllowedError' }), 'Passkey sign-in was cancelled.');
  assert.equal(passkeyErrorMessage({ name: 'InvalidStateError' }), 'This device already has a passkey for your account.');
  assert.equal(passkeyErrorMessage(new Error('boom')), 'boom');
  assert.equal(passkeyErrorMessage({}), 'Passkey sign-in failed.');
  assert.equal(
    passkeyErrorMessage({ status: 401, message: 'No passkey found for this device.' }),
    'No passkey found for this device. Sign in with email, then add one in Settings.',
  );
});
