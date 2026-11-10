import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';

import { passkeyRp, createChallengeToken, readChallengeToken } from '../functions/_lib/passkeys.js';

const env = { AUTH_JWT_SECRET: 'x'.repeat(40), APP_URL: 'https://aismart.thetowertech.com' };

test('passkeyRp uses the request host for loopback', () => {
  const rp = passkeyRp(new Request('http://localhost:3000/x'), env);
  assert.deepEqual(rp, { rpID: 'localhost', rpName: 'PGC', origin: 'http://localhost:3000' });
});

test('passkeyRp uses the app origin for a public host', () => {
  const rp = passkeyRp(new Request('https://aismart.thetowertech.com/x'), env);
  assert.equal(rp.rpID, 'aismart.thetowertech.com');
  assert.equal(rp.origin, 'https://aismart.thetowertech.com');
  assert.equal(rp.rpName, 'PGC');
});

test('challenge token round-trips', async () => {
  const token = await createChallengeToken({ challenge: 'abc', type: 'login', userId: 'u1' }, env);
  assert.deepEqual(await readChallengeToken(token, 'login', env), { challenge: 'abc', userId: 'u1' });
});

test('challenge token of the wrong type is rejected', async () => {
  const token = await createChallengeToken({ challenge: 'abc', type: 'login' }, env);
  await assert.rejects(readChallengeToken(token, 'register', env), (e) => e.status === 400);
});

test('altered challenge token is rejected', async () => {
  const token = await createChallengeToken({ challenge: 'abc', type: 'login' }, env);
  const last = token.slice(-1);
  const altered = token.slice(0, -1) + (last === 'A' ? 'B' : 'A');
  await assert.rejects(readChallengeToken(altered, 'login', env), (e) => e.status === 400);
});

test('expired challenge token is rejected', async () => {
  const expired = await new SignJWT({ challenge: 'abc', type: 'login' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
    .setExpirationTime(Math.floor(Date.now() / 1000) - 1)
    .sign(new TextEncoder().encode(env.AUTH_JWT_SECRET));
  await assert.rejects(readChallengeToken(expired, 'login', env), (e) => e.status === 400);
});
