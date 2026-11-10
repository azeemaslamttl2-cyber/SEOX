// WebAuthn passkey route handlers. auth.js wires them to POST routes and
// supplies the pool, the authenticated user and the relying party; the WebAuthn
// library is injectable for tests.
//
// Rules: origin and RP ID come only from `rp` (passkeyRp on the server), the
// signed-in user comes only from the stored credential, and library error text
// is logged server-side, never returned to the client.

import * as simpleWebauthn from '@simplewebauthn/server';
import { createChallengeToken, readChallengeToken } from './passkeys.js';
import {
  listCredentials,
  saveCredential,
  findCredential,
  findActiveUserById,
  touchCredential,
  userHandleFor,
  userHandleMatches,
} from './passkey-store.js';

const CHALLENGE_INVALID = 'Passkey challenge is invalid or has expired.';
const REGISTER_FAILED = 'Passkey registration failed.';
const LOGIN_FAILED = 'Passkey sign-in failed.';
const NO_PASSKEY = 'No passkey found for this device.';

function fail(status, error) {
  return Response.json({ ok: false, error }, { status });
}

async function readChallenge(token, type, env) {
  try {
    return await readChallengeToken(token, type, env);
  } catch {
    return null;
  }
}

function isResponseObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export async function passkeyRegisterOptions({ pool, user, rp, env, webauthn = simpleWebauthn }) {
  const existing = await listCredentials(pool, user.id);
  const options = await webauthn.generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userName: String(user.email || user.id),
    userDisplayName: String(user.displayName || user.email || ''),
    userID: userHandleFor(user.id),
    attestationType: 'none',
    excludeCredentials: existing.map((item) => ({ id: item.credentialId, transports: item.transports })),
    // Discoverable credential: login offers no allowCredentials list.
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  const challengeToken = await createChallengeToken({ challenge: options.challenge, type: 'register', userId: String(user.id) }, env);
  return Response.json({ ok: true, options, challengeToken });
}

export async function passkeyRegisterVerify({ pool, user, body, rp, env, now, webauthn = simpleWebauthn }) {
  const expected = await readChallenge(body?.challengeToken, 'register', env);
  // The token must have been minted for this same signed-in user.
  if (!expected || !expected.userId || expected.userId !== String(user.id)) {
    return fail(400, CHALLENGE_INVALID);
  }
  if (!isResponseObject(body?.response)) return fail(400, REGISTER_FAILED);

  let verification;
  try {
    verification = await webauthn.verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: expected.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
  } catch (error) {
    console.error('Passkey registration verification failed:', error?.message || error);
    return fail(400, REGISTER_FAILED);
  }
  const credential = verification?.verified ? verification.registrationInfo?.credential : null;
  if (!credential) return fail(400, REGISTER_FAILED);

  try {
    await saveCredential(pool, user.id, {
      id: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: credential.transports,
      label: body.label,
    }, now);
  } catch (error) {
    if (error?.status === 409) return fail(409, error.message);
    if (error?.status === 400) return fail(400, REGISTER_FAILED);
    throw error;
  }
  return Response.json({ ok: true });
}

export async function passkeyLoginOptions({ rp, env, webauthn = simpleWebauthn }) {
  const options = await webauthn.generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required' });
  const challengeToken = await createChallengeToken({ challenge: options.challenge, type: 'login' }, env);
  return Response.json({ ok: true, options, challengeToken });
}

export async function passkeyLoginVerify({ pool, body, rp, env, now, serializeUser, webauthn = simpleWebauthn }) {
  const expected = await readChallenge(body?.challengeToken, 'login', env);
  if (!expected) return fail(400, CHALLENGE_INVALID);
  const response = body?.response;
  if (!isResponseObject(response) || typeof response.id !== 'string' || !response.id) return fail(400, LOGIN_FAILED);

  const stored = await findCredential(pool, response.id);
  if (!stored) return fail(401, NO_PASSKEY);

  let verification;
  try {
    verification = await webauthn.verifyAuthenticationResponse({
      response,
      expectedChallenge: expected.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      credential: {
        id: stored.credentialId,
        publicKey: stored.publicKey,
        counter: stored.counter,
        transports: stored.transports,
      },
      requireUserVerification: true,
    });
  } catch (error) {
    console.error('Passkey authentication verification failed:', error?.message || error);
    return fail(401, LOGIN_FAILED);
  }
  if (!verification?.verified) return fail(401, LOGIN_FAILED);
  // Discoverable login: the returned user handle must belong to the credential owner.
  if (!userHandleMatches(response.response?.userHandle, stored.userId)) return fail(401, LOGIN_FAILED);

  const row = await findActiveUserById(pool, stored.userId);
  if (!row) return fail(401, LOGIN_FAILED);

  await touchCredential(pool, stored.credentialId, verification.authenticationInfo?.newCounter, now);
  return Response.json({ ok: true, user: await serializeUser(row, env) });
}
