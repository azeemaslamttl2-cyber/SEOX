import { SignJWT, jwtVerify } from 'jose';
import { appOrigin, isLoopbackHostname } from './google-redirects.js';

const RP_NAME = 'PGC';

function challengeSecret(env = process.env) {
  const value = String(env?.AUTH_JWT_SECRET || '');
  if (value.length < 32) throw new Error('AUTH_JWT_SECRET must be at least 32 characters.');
  return new TextEncoder().encode(value);
}

function badChallenge(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/** Relying party for WebAuthn: the request's own host when loopback, else the public app origin. */
export function passkeyRp(request, env = process.env) {
  const requestUrl = new URL(request.url);
  const url = isLoopbackHostname(requestUrl.hostname) ? requestUrl : new URL(appOrigin(request, env));
  return { rpID: url.hostname, rpName: RP_NAME, origin: url.origin };
}

export async function createChallengeToken({ challenge, type, userId }, env = process.env) {
  const claims = { challenge, type };
  if (userId) claims.userId = userId;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(challengeSecret(env));
}

export async function readChallengeToken(token, expectedType, env = process.env) {
  let payload;
  try {
    ({ payload } = await jwtVerify(String(token || ''), challengeSecret(env), { algorithms: ['HS256'] }));
  } catch {
    throw badChallenge('Passkey challenge is invalid or has expired.');
  }
  if (payload.type !== expectedType || typeof payload.challenge !== 'string') {
    throw badChallenge('Passkey challenge is invalid or has expired.');
  }
  const result = { challenge: payload.challenge };
  if (payload.userId) result.userId = String(payload.userId);
  return result;
}
