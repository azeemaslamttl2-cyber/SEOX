// Moz tokens: the administrator's shared one and each user's own. Stored encrypted, decrypted only here and only to
// be put into the request header. Nothing returned from this file to a browser contains a token.
import { sealSecret, openSecret } from './ai-secrets.js';
import { assertProjectAccess as realAssertProjectAccess } from './studio-access.js';
import { mozRpc } from './moz-client.js';
import { QUOTA_METHOD, parseQuota } from './moz-methods.js';
import * as store from './moz-store.js';

export const MESSAGES = {
  success: "Moz API connected successfully. Your API credentials are valid and your account's quota information has been retrieved successfully.",
  low: 'Moz API connected successfully, but your remaining API quota is low. Please monitor your usage or upgrade your Moz API subscription.',
  exhausted: 'Your Moz API credentials are valid, but your available quota has been exhausted. The integration is authenticated, but quota-consuming data requests cannot proceed until quota becomes available.',
  invalid: 'Connection failed. Moz did not accept the supplied API credentials. Please verify your API token and try again.',
  quotaUnavailable: 'Moz API authentication succeeded, but quota information could not be retrieved. Please check the API permissions and try again.',
  unconfirmed: 'Moz replied, but quota information could not be retrieved, so the connection is not confirmed. Please try again, and check the API permissions if it continues.',
  unavailable: 'Unable to connect to the Moz API service at this time. Your credentials have not been confirmed as invalid. Please try again later.',
  empty: 'Please enter your Moz API token before testing the connection.',
};

export class MozAccessError extends Error {
  constructor(message, status = 409, code = 'MOZ_NOT_AVAILABLE') {
    super(message);
    this.name = 'MozAccessError';
    this.status = status;
    this.code = code;
  }
}

const ownerIdFor = (scope, userId) => (scope === 'shared' ? '' : userId);

function assertScope(scope, user) {
  if (scope !== 'personal' && scope !== 'shared') throw new MozAccessError('Unknown credential type.', 400, 'MOZ_BAD_SCOPE');
  if (scope === 'shared' && !user.admin) throw new MozAccessError('Only an administrator can manage the shared Moz token.', 403, 'MOZ_FORBIDDEN');
}
const typeFor = (scope) => (scope === 'shared' ? 'shared' : 'user');
const deps = (d = {}) => ({
  db: d.db || store.defaultDb,
  now: d.now || (() => new Date()),
  fetchImpl: d.fetchImpl,
  sleep: d.sleep,
  assertProjectAccess: d.assertProjectAccess || realAssertProjectAccess,
});

/** What the browser may know about a stored credential. */
export function publicCredential(cred) {
  if (!cred || !cred.tokenCipher) {
    return {
      configured: false, enabled: false, status: 'not_configured', maskedToken: null, message: cred?.message || null,
      authStatus: null, quotaStatus: null, quota: null, monthlyLimit: cred?.monthlyLimit ?? null,
      lastAttemptAt: cred?.lastAttemptAt ?? null, lastSuccessAt: cred?.lastSuccessAt ?? null, quotaCheckedAt: null,
    };
  }
  return {
    configured: true,
    enabled: cred.enabled,
    status: cred.enabled ? cred.status : 'disabled',
    maskedToken: `••••••••${cred.tokenHint || ''}`,
    message: cred.message,
    authStatus: cred.authStatus,
    quotaStatus: cred.quotaStatus,
    quota: cred.quota,
    monthlyLimit: cred.monthlyLimit,
    lastAttemptAt: cred.lastAttemptAt,
    lastSuccessAt: cred.lastSuccessAt,
    quotaCheckedAt: cred.quotaCheckedAt,
  };
}

export async function saveToken({ user, scope, token, env }, injected) {
  const { db, now } = deps(injected);
  assertScope(scope, user);
  const value = String(token || '').trim();
  if (!value) throw new MozAccessError(MESSAGES.empty, 400, 'MOZ_EMPTY_TOKEN');
  // No format rules are invented; this only keeps out text that cannot be an HTTP header value.
  if (value.length > 600 || !/^[\x21-\x7e]+$/.test(value)) {
    throw new MozAccessError('That token contains spaces or characters that cannot be sent to Moz. Copy it again.', 400, 'MOZ_BAD_TOKEN');
  }
  await store.saveCredential(db, typeFor(scope), ownerIdFor(scope, user.uid), {
    tokenCipher: await sealSecret(value, env),
    tokenHint: value.slice(-4),
    enabled: true,
    status: 'saved',
    authStatus: null,
    quotaStatus: null,
    message: 'Saved. Test the connection to confirm Moz accepts it.',
    quota: null,
    quotaCheckedAt: null,
    lastSuccessAt: null,
  }, now());
}

export async function disconnect({ user, scope }, injected) {
  const { db, now } = deps(injected);
  assertScope(scope, user);
  // The row stays so that a disconnected personal token is never silently replaced by the shared one.
  await store.saveCredential(db, typeFor(scope), ownerIdFor(scope, user.uid), {
    tokenCipher: null, tokenHint: null, status: 'not_configured', authStatus: null, quotaStatus: null,
    message: 'Disconnected.', quota: null, quotaCheckedAt: null, lastSuccessAt: null,
  }, now());
}

export async function setEnabled({ user, scope, enabled }, injected) {
  const { db, now } = deps(injected);
  assertScope(scope, user);
  await store.saveCredential(db, typeFor(scope), ownerIdFor(scope, user.uid), { enabled: enabled === true }, now());
}

export async function setMonthlyLimit({ user, scope, monthlyLimit }, injected) {
  const { db, now } = deps(injected);
  assertScope(scope, user);
  const n = Math.floor(Number(monthlyLimit));
  await store.saveCredential(db, typeFor(scope), ownerIdFor(scope, user.uid), {
    monthlyLimit: monthlyLimit === null || monthlyLimit === '' || !Number.isFinite(n) || n < 0 ? null : Math.min(n, 100_000_000),
  }, now());
}

/** Turns one quota.lookup outcome into the stored status. Used by "Test connection" and "Refresh quota". */
export function describeOutcome({ quota, error }, config) {
  if (quota) {
    if (!quota.recognised) {
      return { status: 'quota_unavailable', authStatus: 'accepted', quotaStatus: 'unavailable', message: MESSAGES.quotaUnavailable, quota };
    }
    if (quota.remaining <= 0) {
      return { status: 'quota_exhausted', authStatus: 'accepted', quotaStatus: 'exhausted', message: MESSAGES.exhausted, quota };
    }
    const low = quota.percentUsed !== null && quota.percentUsed >= config.lowQuotaPercentUsed;
    return { status: 'connected', authStatus: 'accepted', quotaStatus: low ? 'low' : 'ok', message: low ? MESSAGES.low : MESSAGES.success, quota };
  }
  switch (error.kind) {
    case 'auth':
      return { status: 'invalid_token', authStatus: 'rejected', quotaStatus: null, message: MESSAGES.invalid, quota: null };
    case 'quota':
      return { status: 'quota_exhausted', authStatus: 'accepted', quotaStatus: 'exhausted', message: MESSAGES.exhausted };
    case 'permission':
      return { status: 'insufficient_permissions', authStatus: 'accepted', quotaStatus: 'unavailable', message: MESSAGES.quotaUnavailable };
    case 'invalid_request':
    case 'bad_response':
      return { status: 'quota_unavailable', authStatus: 'unconfirmed', quotaStatus: 'unavailable', message: MESSAGES.unconfirmed };
    default:
      return { status: 'service_unavailable', quotaStatus: 'unavailable', message: MESSAGES.unavailable };
  }
}

/** Asks Moz about the stored token (quota.lookup) and records the answer. */
export async function checkCredential({ ownerType, ownerId, env }, injected) {
  const { db, now, fetchImpl, sleep } = deps(injected);
  const cred = await store.getCredential(db, ownerType, ownerId);
  if (!cred?.tokenCipher) throw new MozAccessError(MESSAGES.empty, 400, 'MOZ_EMPTY_TOKEN');
  const config = await store.getConfig(db);
  let outcome;
  try {
    const result = await mozRpc({
      token: await openSecret(cred.tokenCipher, env),
      method: QUOTA_METHOD.rpc, data: QUOTA_METHOD.data, fetchImpl, sleep,
      paceKey: `${ownerType}:${ownerId}`, minIntervalMs: config.minIntervalMs,
    });
    outcome = describeOutcome({ quota: parseQuota(result) }, config);
  } catch (error) {
    if (!error?.kind) throw error;
    outcome = describeOutcome({ error }, config);
  }
  const at = now();
  const fields = { ...outcome, lastAttemptAt: at };
  if (outcome.authStatus === 'accepted') fields.lastSuccessAt = at;
  if (outcome.quota) fields.quotaCheckedAt = at;
  await store.saveCredential(db, ownerType, ownerId, fields, at);
  if (outcome.quota?.recognised) await store.addQuotaSnapshot(db, ownerType, ownerId, outcome.quota, at);
  return store.getCredential(db, ownerType, ownerId);
}

export async function testConnection({ user, scope, env }, injected) {
  assertScope(scope, user);
  return checkCredential({ ownerType: typeFor(scope), ownerId: ownerIdFor(scope, user.uid), env }, injected);
}

export const sharedAllowed = (user, config) => Boolean(user.admin || (config.sharedAccessEnabled && config.commercialApprovalConfirmed));

/**
 * Which token a request must use. The user's choice is followed exactly: a missing, rejected or exhausted token is an
 * error, never a switch to the other one.
 */
export async function resolveChoice({ user, projectId }, injected) {
  const { db, assertProjectAccess } = deps(injected);
  if (projectId) await assertProjectAccess(db, user.uid, projectId);
  const projectPreference = projectId ? await store.getPreference(db, user.uid, projectId) : 'inherit';
  const accountPreference = await store.getPreference(db, user.uid, '');
  const personal = await store.getCredential(db, 'user', user.uid);
  let scope = projectPreference !== 'inherit' ? projectPreference : accountPreference;
  if (scope === 'inherit') scope = personal ? 'personal' : 'shared';
  return { scope, projectPreference, accountPreference, personal };
}

export async function resolveCredential({ user, projectId }, injected) {
  const { db } = deps(injected);
  const { scope, personal } = await resolveChoice({ user, projectId }, injected);
  const config = await store.getConfig(db);
  if (scope === 'shared' && !sharedAllowed(user, config)) {
    throw new MozAccessError('The shared Moz access is not available to your account. Add your own Moz API token in Settings > Moz API.', 403, 'MOZ_SHARED_OFF');
  }
  const cred = scope === 'shared' ? await store.getCredential(db, 'shared', '') : personal;
  const whose = scope === 'shared' ? 'The shared Moz token' : 'Your Moz token';
  if (!cred?.tokenCipher) {
    throw new MozAccessError(
      scope === 'shared' ? 'No shared Moz token is set up yet. Add one in Settings > Moz API.' : 'Your personal Moz token is not connected. Add it in Settings > Moz API, or choose the administrator API for this project.',
      409, 'MOZ_NOT_CONFIGURED');
  }
  if (!cred.enabled) throw new MozAccessError(`${whose} is disabled.`, 409, 'MOZ_DISABLED');
  if (cred.status === 'invalid_token') throw new MozAccessError(`${whose} was rejected by Moz. Replace it in Settings > Moz API.`, 409, 'MOZ_INVALID_TOKEN');
  return { scope, ownerType: cred.ownerType, ownerId: cred.ownerId, cred, config };
}
