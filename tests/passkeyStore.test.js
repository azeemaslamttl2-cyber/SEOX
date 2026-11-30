import test from 'node:test';
import assert from 'node:assert/strict';

import {
  listCredentials,
  saveCredential,
  findCredential,
  findActiveUserById,
  touchCredential,
  encodeTransports,
  decodeTransports,
  userHandleFor,
  userHandleMatches,
} from '../functions/_lib/passkey-store.js';
import {
  passkeyRegisterOptions,
  passkeyRegisterVerify,
  passkeyLoginOptions,
  passkeyLoginVerify,
} from '../functions/_lib/passkey-routes.js';
import { createChallengeToken, readChallengeToken } from '../functions/_lib/passkeys.js';

// In-memory fake of the few statements passkey-store issues, keyed by SQL kind.
function fakePool({ users = [], missingStatusColumns = false } = {}) {
  const calls = [];
  const passkeys = [];
  return {
    calls,
    passkeys,
    async query(sql, params = []) {
      calls.push({ sql, params });
      const text = sql.replace(/\s+/g, ' ').trim();
      if (/^INSERT INTO user_passkeys/i.test(text)) {
        const [userId, credentialId, publicKey, counter, transports, label, createdAt] = params;
        // Mirror the general_ci unique key: case-insensitive collision.
        if (passkeys.some((row) => row.credential_id.toLowerCase() === String(credentialId).toLowerCase())) {
          const error = new Error(`Duplicate entry '${credentialId}' for key 'uq_user_passkeys_credential'`);
          error.code = 'ER_DUP_ENTRY';
          throw error;
        }
        passkeys.push({ user_id: userId, credential_id: credentialId, public_key: Buffer.from(publicKey), counter, transports, label, created_at: createdAt, last_used_at: null });
        return [{ insertId: passkeys.length, affectedRows: 1 }];
      }
      if (/^SELECT .* FROM user_passkeys WHERE credential_id = \?/i.test(text)) {
        // general_ci comparison is case-insensitive.
        const found = passkeys.filter((row) => row.credential_id.toLowerCase() === String(params[0]).toLowerCase());
        return [found.slice(0, 1).map((row) => ({ ...row, public_key: Buffer.from(row.public_key) }))];
      }
      if (/^SELECT .* FROM user_passkeys WHERE user_id = \?/i.test(text)) {
        return [passkeys.filter((row) => row.user_id === params[0])];
      }
      if (/^UPDATE user_passkeys SET counter = \?/i.test(text)) {
        const [counter, lastUsedAt, credentialId] = params;
        let affectedRows = 0;
        for (const row of passkeys) {
          if (row.credential_id === credentialId) { row.counter = counter; row.last_used_at = lastUsedAt; affectedRows += 1; }
        }
        return [{ affectedRows }];
      }
      if (/^SELECT .* FROM users WHERE id = \?/i.test(text)) {
        if (/is_active|deleted_at/.test(text)) {
          if (missingStatusColumns) {
            const error = new Error("Unknown column 'is_active' in 'where clause'");
            error.code = 'ER_BAD_FIELD_ERROR';
            throw error;
          }
          return [users.filter((u) => u.id === params[0] && u.is_active === 1 && u.deleted_at === null).slice(0, 1)];
        }
        return [users.filter((u) => u.id === params[0]).slice(0, 1)];
      }
      throw new Error(`fakePool: unexpected SQL: ${text}`);
    },
  };
}

const NOW = '2026-11-10 12:00:00';
const credential = {
  id: 'AbC-123_xyz',
  publicKey: new Uint8Array([1, 2, 3, 250, 0, 255]),
  counter: 5,
  transports: ['internal', 'hybrid'],
  label: '  My laptop  ',
};

test('saveCredential then findCredential round-trips publicKey bytes and counter', async () => {
  const pool = fakePool();
  await saveCredential(pool, 7, credential, NOW);
  const found = await findCredential(pool, 'AbC-123_xyz');
  assert.ok(found);
  assert.equal(found.userId, 7);
  assert.equal(found.credentialId, 'AbC-123_xyz');
  assert.ok(found.publicKey instanceof Uint8Array);
  assert.deepEqual([...found.publicKey], [1, 2, 3, 250, 0, 255]);
  assert.equal(found.counter, 5);
  assert.deepEqual(found.transports, ['internal', 'hybrid']);
});

test('saveCredential stores public_key as a Buffer, transports joined, label trimmed', async () => {
  const pool = fakePool();
  await saveCredential(pool, 7, credential, NOW);
  const insert = pool.calls.find((c) => /INSERT INTO user_passkeys/i.test(c.sql));
  assert.ok(Buffer.isBuffer(insert.params[2]));
  assert.equal(insert.params[4], 'internal,hybrid');
  assert.equal(insert.params[5], 'My laptop');
  assert.equal(insert.params[6], NOW);
});

test('saveCredential maps a duplicate credential to a 409 error, not a raw DB error', async () => {
  const pool = fakePool();
  await saveCredential(pool, 7, credential, NOW);
  await assert.rejects(saveCredential(pool, 8, credential, NOW), (error) => {
    assert.equal(error.status, 409);
    assert.doesNotMatch(error.message, /Duplicate entry/);
    return true;
  });
});

test('saveCredential rejects a missing or oversized credential id with status 400', async () => {
  const pool = fakePool();
  await assert.rejects(saveCredential(pool, 7, { ...credential, id: '' }, NOW), (e) => e.status === 400);
  await assert.rejects(saveCredential(pool, 7, { ...credential, id: 'a'.repeat(513) }, NOW), (e) => e.status === 400);
  assert.equal(pool.calls.length, 0);
});

test('findCredential returns null for unknown, empty, or case-variant ids', async () => {
  const pool = fakePool();
  await saveCredential(pool, 7, credential, NOW);
  assert.equal(await findCredential(pool, 'nope'), null);
  assert.equal(await findCredential(pool, 'abc-123_XYZ'), null);
  const callsBefore = pool.calls.length;
  assert.equal(await findCredential(pool, ''), null);
  assert.equal(await findCredential(pool, undefined), null);
  assert.equal(pool.calls.length, callsBefore);
});

test('listCredentials returns credential ids with decoded transports', async () => {
  const pool = fakePool();
  await saveCredential(pool, 7, credential, NOW);
  await saveCredential(pool, 7, { ...credential, id: 'second', transports: undefined }, NOW);
  await saveCredential(pool, 9, { ...credential, id: 'other-user' }, NOW);
  assert.deepEqual(await listCredentials(pool, 7), [
    { credentialId: 'AbC-123_xyz', transports: ['internal', 'hybrid'] },
    { credentialId: 'second', transports: [] },
  ]);
});

test('touchCredential writes the new counter and last_used_at', async () => {
  const pool = fakePool();
  await saveCredential(pool, 7, credential, NOW);
  await touchCredential(pool, 'AbC-123_xyz', 42, '2026-11-10 13:00:00');
  const update = pool.calls.find((c) => /^UPDATE user_passkeys/i.test(c.sql.trim()));
  assert.deepEqual(update.params, [42, '2026-11-10 13:00:00', 'AbC-123_xyz']);
  assert.equal(pool.passkeys[0].counter, 42);
  assert.equal(pool.passkeys[0].last_used_at, '2026-11-10 13:00:00');
  assert.equal((await findCredential(pool, 'AbC-123_xyz')).counter, 42);
});

test('findActiveUserById filters on is_active = 1 and deleted_at IS NULL', async () => {
  const users = [
    { id: 1, email: 'a@x.com', is_active: 1, deleted_at: null, profile_completed_at: null },
    { id: 2, email: 'b@x.com', is_active: 0, deleted_at: null, profile_completed_at: null },
    { id: 3, email: 'c@x.com', is_active: 1, deleted_at: '2026-01-01 00:00:00', profile_completed_at: null },
  ];
  const pool = fakePool({ users });
  assert.equal((await findActiveUserById(pool, 1)).email, 'a@x.com');
  assert.equal(await findActiveUserById(pool, 2), null);
  assert.equal(await findActiveUserById(pool, 3), null);
  assert.equal(await findActiveUserById(pool, 99), null);
  const sql = pool.calls[0].sql;
  assert.match(sql, /is_active = 1/);
  assert.match(sql, /deleted_at IS NULL/);
  assert.match(sql, /profile_completed_at/);
  assert.doesNotMatch(sql, /password_hash/);
});

test('findActiveUserById falls back when the account-status columns do not exist', async () => {
  const pool = fakePool({ users: [{ id: 1, email: 'a@x.com' }], missingStatusColumns: true });
  assert.equal((await findActiveUserById(pool, 1)).email, 'a@x.com');
});

test('encodeTransports keeps only known transports, de-duplicated', () => {
  assert.equal(encodeTransports(['usb', 'nfc', 'usb', 'bogus', 42, 'internal']), 'usb,nfc,internal');
  assert.equal(encodeTransports([]), null);
  assert.equal(encodeTransports(undefined), null);
  assert.equal(encodeTransports('usb'), null);
});

test('decodeTransports parses stored values and drops unknown entries', () => {
  assert.deepEqual(decodeTransports('usb,nfc'), ['usb', 'nfc']);
  assert.deepEqual(decodeTransports('usb,,bogus'), ['usb']);
  assert.deepEqual(decodeTransports(null), []);
});

test('userHandleFor encodes the user id as bytes', () => {
  const handle = userHandleFor(42);
  assert.ok(handle instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(handle), '42');
});

test('userHandleMatches compares a base64url userHandle with the credential owner', () => {
  const handle = Buffer.from('42').toString('base64url');
  assert.equal(userHandleMatches(handle, 42), true);
  assert.equal(userHandleMatches(handle, '42'), true);
  assert.equal(userHandleMatches(handle, 43), false);
  assert.equal(userHandleMatches(Buffer.from('4').toString('base64url'), 42), false);
  assert.equal(userHandleMatches(undefined, 42), false);
  assert.equal(userHandleMatches('', 42), false);
  assert.equal(userHandleMatches(123, 42), false);
});

// ---------------------------------------------------------------------------
// Route handlers (functions/_lib/passkey-routes.js), with a fake WebAuthn lib.
// ---------------------------------------------------------------------------

const env = { AUTH_JWT_SECRET: 'y'.repeat(40) };
const rp = { rpID: 'localhost', rpName: 'PGC', origin: 'http://localhost:3000' };
const activeUser = { id: 7, email: 'a@x.com', display_name: 'A', provider: 'email', is_active: 1, deleted_at: null, profile_completed_at: null, created_at: NOW, updated_at: NOW };

function fakeWebauthn(overrides = {}) {
  const calls = {};
  const record = (name, impl) => async (opts) => { calls[name] = opts; return impl(opts); };
  return {
    calls,
    generateRegistrationOptions: record('generateRegistrationOptions', overrides.generateRegistrationOptions || (async () => ({ challenge: 'reg-challenge', rp: {} }))),
    verifyRegistrationResponse: record('verifyRegistrationResponse', overrides.verifyRegistrationResponse || (async () => ({
      verified: true,
      registrationInfo: { credential: { id: 'new-cred', publicKey: new Uint8Array([9, 8, 7]), counter: 0, transports: ['internal'] } },
    }))),
    generateAuthenticationOptions: record('generateAuthenticationOptions', overrides.generateAuthenticationOptions || (async () => ({ challenge: 'login-challenge' }))),
    verifyAuthenticationResponse: record('verifyAuthenticationResponse', overrides.verifyAuthenticationResponse || (async () => ({
      verified: true,
      authenticationInfo: { newCounter: 6, credentialID: 'AbC-123_xyz' },
    }))),
  };
}

const fakeSerializeUser = async (row) => ({ id: row.id, email: row.email, profileCompleted: Boolean(row.profile_completed_at), accessToken: 'token' });

async function body(response) {
  return { status: response.status, json: await response.json() };
}

function assertionFor(credentialId, userId = 7) {
  return { id: credentialId, rawId: credentialId, type: 'public-key', response: { userHandle: Buffer.from(String(userId)).toString('base64url') } };
}

test('register options exclude existing credentials and bind the challenge token to the user', async () => {
  const pool = fakePool({ users: [activeUser] });
  await saveCredential(pool, 7, credential, NOW);
  const webauthn = fakeWebauthn();
  const { status, json } = await body(await passkeyRegisterOptions({ pool, user: { id: 7, email: 'a@x.com', displayName: 'A' }, rp, env, webauthn }));
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.options.challenge, 'reg-challenge');
  const opts = webauthn.calls.generateRegistrationOptions;
  assert.equal(opts.rpID, 'localhost');
  assert.equal(opts.rpName, 'PGC');
  assert.equal(opts.userName, 'a@x.com');
  assert.equal(new TextDecoder().decode(opts.userID), '7');
  assert.deepEqual(opts.excludeCredentials, [{ id: 'AbC-123_xyz', transports: ['internal', 'hybrid'] }]);
  assert.equal(opts.authenticatorSelection.residentKey, 'required');
  assert.deepEqual(await readChallengeToken(json.challengeToken, 'register', env), { challenge: 'reg-challenge', userId: '7' });
});

test('register verify stores the credential using the server-side origin and RP ID', async () => {
  const pool = fakePool({ users: [activeUser] });
  const webauthn = fakeWebauthn();
  const challengeToken = await createChallengeToken({ challenge: 'reg-challenge', type: 'register', userId: '7' }, env);
  const { status, json } = await body(await passkeyRegisterVerify({
    pool, user: { id: 7 }, body: { response: { id: 'new-cred' }, challengeToken, label: 'Phone', expectedOrigin: 'https://evil.example' }, rp, env, now: NOW, webauthn,
  }));
  assert.equal(status, 200);
  assert.deepEqual(json, { ok: true });
  const opts = webauthn.calls.verifyRegistrationResponse;
  assert.equal(opts.expectedChallenge, 'reg-challenge');
  assert.equal(opts.expectedOrigin, 'http://localhost:3000');
  assert.equal(opts.expectedRPID, 'localhost');
  assert.equal(opts.requireUserVerification, true);
  const stored = await findCredential(pool, 'new-cred');
  assert.equal(stored.userId, 7);
  assert.deepEqual([...stored.publicKey], [9, 8, 7]);
  assert.equal(pool.passkeys[0].label, 'Phone');
});

test('register verify rejects a challenge token minted for another user', async () => {
  const pool = fakePool({ users: [activeUser] });
  const webauthn = fakeWebauthn();
  const challengeToken = await createChallengeToken({ challenge: 'reg-challenge', type: 'register', userId: '8' }, env);
  const { status, json } = await body(await passkeyRegisterVerify({ pool, user: { id: 7 }, body: { response: { id: 'x' }, challengeToken }, rp, env, now: NOW, webauthn }));
  assert.equal(status, 400);
  assert.equal(json.ok, false);
  assert.equal(webauthn.calls.verifyRegistrationResponse, undefined);
  assert.equal(pool.passkeys.length, 0);
});

test('register verify rejects a token without userId, a login token, and a garbage token', async () => {
  const pool = fakePool({ users: [activeUser] });
  const webauthn = fakeWebauthn();
  const tokens = [
    await createChallengeToken({ challenge: 'c', type: 'register' }, env),
    await createChallengeToken({ challenge: 'c', type: 'login', userId: '7' }, env),
    'not-a-token',
  ];
  for (const challengeToken of tokens) {
    const { status } = await body(await passkeyRegisterVerify({ pool, user: { id: 7 }, body: { response: { id: 'x' }, challengeToken }, rp, env, now: NOW, webauthn }));
    assert.equal(status, 400);
  }
  assert.equal(webauthn.calls.verifyRegistrationResponse, undefined);
  assert.equal(pool.passkeys.length, 0);
});

test('register verify hides library errors and does not store unverified credentials', async () => {
  const pool = fakePool({ users: [activeUser] });
  const challengeToken = await createChallengeToken({ challenge: 'c', type: 'register', userId: '7' }, env);
  const originalError = console.error;
  console.error = () => {};
  try {
    const throwing = fakeWebauthn({ verifyRegistrationResponse: async () => { throw new Error('Unexpected registration response origin "https://evil"'); } });
    const thrown = await body(await passkeyRegisterVerify({ pool, user: { id: 7 }, body: { response: { id: 'x' }, challengeToken }, rp, env, now: NOW, webauthn: throwing }));
    assert.equal(thrown.status, 400);
    assert.doesNotMatch(thrown.json.error, /origin|evil/);
    const unverified = fakeWebauthn({ verifyRegistrationResponse: async () => ({ verified: false }) });
    const notOk = await body(await passkeyRegisterVerify({ pool, user: { id: 7 }, body: { response: { id: 'x' }, challengeToken }, rp, env, now: NOW, webauthn: unverified }));
    assert.equal(notOk.status, 400);
  } finally {
    console.error = originalError;
  }
  assert.equal(pool.passkeys.length, 0);
});

test('register verify returns 409 JSON for an already registered credential', async () => {
  const pool = fakePool({ users: [activeUser] });
  await saveCredential(pool, 7, { ...credential, id: 'new-cred' }, NOW);
  const challengeToken = await createChallengeToken({ challenge: 'c', type: 'register', userId: '7' }, env);
  const { status, json } = await body(await passkeyRegisterVerify({ pool, user: { id: 7 }, body: { response: { id: 'new-cred' }, challengeToken }, rp, env, now: NOW, webauthn: fakeWebauthn() }));
  assert.equal(status, 409);
  assert.equal(json.ok, false);
  assert.doesNotMatch(json.error, /Duplicate entry/);
});

test('login options are discoverable (no allowCredentials) with a login challenge token', async () => {
  const webauthn = fakeWebauthn();
  const { status, json } = await body(await passkeyLoginOptions({ rp, env, webauthn }));
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(webauthn.calls.generateAuthenticationOptions.rpID, 'localhost');
  assert.equal(webauthn.calls.generateAuthenticationOptions.allowCredentials, undefined);
  assert.deepEqual(await readChallengeToken(json.challengeToken, 'login', env), { challenge: 'login-challenge' });
});

test('login verify signs in the credential owner and bumps the counter', async () => {
  const pool = fakePool({ users: [activeUser] });
  await saveCredential(pool, 7, credential, NOW);
  const webauthn = fakeWebauthn();
  const challengeToken = await createChallengeToken({ challenge: 'login-challenge', type: 'login' }, env);
  const { status, json } = await body(await passkeyLoginVerify({
    pool, body: { response: assertionFor('AbC-123_xyz'), challengeToken, userId: 99 }, rp, env, now: '2026-11-10 13:00:00', webauthn, serializeUser: fakeSerializeUser,
  }));
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.user.id, 7);
  const opts = webauthn.calls.verifyAuthenticationResponse;
  assert.equal(opts.expectedChallenge, 'login-challenge');
  assert.equal(opts.expectedOrigin, 'http://localhost:3000');
  assert.equal(opts.expectedRPID, 'localhost');
  assert.equal(opts.requireUserVerification, true);
  assert.equal(opts.credential.id, 'AbC-123_xyz');
  assert.equal(opts.credential.counter, 5);
  assert.deepEqual([...opts.credential.publicKey], [1, 2, 3, 250, 0, 255]);
  assert.equal(pool.passkeys[0].counter, 6);
  assert.equal(pool.passkeys[0].last_used_at, '2026-11-10 13:00:00');
});

test('login verify returns the no-passkey message for an unknown credential', async () => {
  const pool = fakePool({ users: [activeUser] });
  const challengeToken = await createChallengeToken({ challenge: 'c', type: 'login' }, env);
  const { status, json } = await body(await passkeyLoginVerify({ pool, body: { response: assertionFor('missing'), challengeToken }, rp, env, now: NOW, webauthn: fakeWebauthn(), serializeUser: fakeSerializeUser }));
  assert.equal(status, 401);
  assert.equal(json.error, 'No passkey found for this device.');
});

test('login verify rejects a register token', async () => {
  const pool = fakePool({ users: [activeUser] });
  await saveCredential(pool, 7, credential, NOW);
  const webauthn = fakeWebauthn();
  const challengeToken = await createChallengeToken({ challenge: 'c', type: 'register', userId: '7' }, env);
  const { status } = await body(await passkeyLoginVerify({ pool, body: { response: assertionFor('AbC-123_xyz'), challengeToken }, rp, env, now: NOW, webauthn, serializeUser: fakeSerializeUser }));
  assert.equal(status, 400);
  assert.equal(webauthn.calls.verifyAuthenticationResponse, undefined);
});

test('login verify failures are generic 401s and leave the counter untouched', async () => {
  const challengeToken = await createChallengeToken({ challenge: 'c', type: 'login' }, env);
  const originalError = console.error;
  console.error = () => {};
  try {
    const cases = [
      { name: 'library throws', users: [activeUser], webauthn: fakeWebauthn({ verifyAuthenticationResponse: async () => { throw new Error('Response counter value 1 was lower than expected 5'); } }), response: assertionFor('AbC-123_xyz') },
      { name: 'not verified', users: [activeUser], webauthn: fakeWebauthn({ verifyAuthenticationResponse: async () => ({ verified: false, authenticationInfo: { newCounter: 9 } }) }), response: assertionFor('AbC-123_xyz') },
      { name: 'inactive user', users: [{ ...activeUser, is_active: 0 }], webauthn: fakeWebauthn(), response: assertionFor('AbC-123_xyz') },
      { name: 'deleted user', users: [{ ...activeUser, deleted_at: NOW }], webauthn: fakeWebauthn(), response: assertionFor('AbC-123_xyz') },
      { name: 'userHandle of another user', users: [activeUser], webauthn: fakeWebauthn(), response: assertionFor('AbC-123_xyz', 8) },
      { name: 'missing userHandle', users: [activeUser], webauthn: fakeWebauthn(), response: { ...assertionFor('AbC-123_xyz'), response: {} } },
    ];
    for (const item of cases) {
      const pool = fakePool({ users: item.users });
      await saveCredential(pool, 7, credential, NOW);
      const { status, json } = await body(await passkeyLoginVerify({ pool, body: { response: item.response, challengeToken }, rp, env, now: NOW, webauthn: item.webauthn, serializeUser: fakeSerializeUser }));
      assert.equal(status, 401, item.name);
      assert.equal(json.error, 'Passkey sign-in failed.', item.name);
      assert.equal(pool.passkeys[0].counter, 5, item.name);
      assert.equal(pool.passkeys[0].last_used_at, null, item.name);
    }
  } finally {
    console.error = originalError;
  }
});

test('options routes work with the real @simplewebauthn/server library', async () => {
  const pool = fakePool({ users: [activeUser] });
  await saveCredential(pool, 7, credential, NOW);
  const reg = await body(await passkeyRegisterOptions({ pool, user: { id: 7, email: 'a@x.com', displayName: 'A' }, rp, env }));
  assert.equal(reg.status, 200);
  assert.equal(reg.json.options.rp.id, 'localhost');
  assert.equal(reg.json.options.user.id, Buffer.from('7').toString('base64url'));
  assert.equal(reg.json.options.authenticatorSelection.residentKey, 'required');
  assert.deepEqual(reg.json.options.excludeCredentials.map((c) => c.id), ['AbC-123_xyz']);
  const regToken = await readChallengeToken(reg.json.challengeToken, 'register', env);
  assert.equal(regToken.challenge, reg.json.options.challenge);
  assert.equal(regToken.userId, '7');

  const login = await body(await passkeyLoginOptions({ rp, env }));
  assert.equal(login.status, 200);
  assert.equal(login.json.options.rpId, 'localhost');
  assert.equal(login.json.options.allowCredentials, undefined);
  assert.equal((await readChallengeToken(login.json.challengeToken, 'login', env)).challenge, login.json.options.challenge);
});

test('real library rejects a forged registration and assertion with generic errors', async () => {
  const pool = fakePool({ users: [activeUser] });
  await saveCredential(pool, 7, credential, NOW);
  const originalError = console.error;
  console.error = () => {};
  try {
    const regToken = await createChallengeToken({ challenge: 'c', type: 'register', userId: '7' }, env);
    const forgedClientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: 'c', origin: 'https://evil.example' })).toString('base64url');
    const reg = await body(await passkeyRegisterVerify({
      pool, user: { id: 7 }, rp, env, now: NOW,
      body: { challengeToken: regToken, response: { id: 'forged', rawId: 'forged', type: 'public-key', response: { clientDataJSON: forgedClientData, attestationObject: 'AA' } } },
    }));
    assert.equal(reg.status, 400);
    assert.equal(reg.json.error, 'Passkey registration failed.');

    const loginToken = await createChallengeToken({ challenge: 'c', type: 'login' }, env);
    const forgedGet = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: 'c', origin: 'http://localhost:3000' })).toString('base64url');
    const login = await body(await passkeyLoginVerify({
      pool, rp, env, now: NOW, serializeUser: fakeSerializeUser,
      body: { challengeToken: loginToken, response: { ...assertionFor('AbC-123_xyz'), response: { clientDataJSON: forgedGet, authenticatorData: 'AA', signature: 'AA', userHandle: Buffer.from('7').toString('base64url') } } },
    }));
    assert.equal(login.status, 401);
    assert.equal(login.json.error, 'Passkey sign-in failed.');
    assert.equal(pool.passkeys[0].counter, 5);
  } finally {
    console.error = originalError;
  }
});

test('login verify rejects a missing response with 400', async () => {
  const pool = fakePool({ users: [activeUser] });
  const challengeToken = await createChallengeToken({ challenge: 'c', type: 'login' }, env);
  const { status } = await body(await passkeyLoginVerify({ pool, body: { challengeToken }, rp, env, now: NOW, webauthn: fakeWebauthn(), serializeUser: fakeSerializeUser }));
  assert.equal(status, 400);
});
