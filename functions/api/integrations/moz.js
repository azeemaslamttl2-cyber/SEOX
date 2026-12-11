// Moz connection settings. Session auth. Tokens are accepted here and never returned: responses carry a masked hint.
//   GET  /api/integrations/moz[?projectId=]              status, quota, preference, usage
//   POST /api/integrations/moz { action, scope, ... }    save | test | refreshQuota | disconnect | setEnabled |
//                                                        setLimit | setPreference | saveConfig
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssertProjectAccess } from '../../_lib/studio-access.js';
import { consumeRateLimit as realConsumeRateLimit } from '../../_lib/rate-limit.js';
import { secretKeyError } from '../../_lib/moz-errors.js';
import * as creds from '../../_lib/moz-credentials.js';
import * as store from '../../_lib/moz-store.js';

async function status(user, projectId, deps) {
  const db = deps.db || store.defaultDb;
  const choice = await creds.resolveChoice({ user, projectId }, deps);
  const config = await store.getConfig(db);
  const shared = await store.getCredential(db, 'shared', '');
  const mayShare = creds.sharedAllowed(user, config);
  return {
    isAdmin: Boolean(user.admin),
    personal: creds.publicCredential(choice.personal),
    personalUsage: await store.usageReport(db, { ownerType: 'user', ownerId: user.uid }),
    // A non-admin learns only whether shared access works for them, nothing about the token or its quota.
    shared: user.admin
      ? creds.publicCredential(shared)
      : { available: Boolean(mayShare && shared?.tokenCipher && shared.enabled && shared.status !== 'invalid_token') },
    sharedUsage: user.admin
      ? await store.usageReport(db, { ownerType: 'shared', ownerId: '' })
      : await store.usageReport(db, { ownerType: 'shared', ownerId: '', userId: user.uid }),
    config: user.admin ? config : { warnThresholds: config.warnThresholds, perUserMonthlyLimit: config.perUserMonthlyLimit },
    preference: { project: choice.projectPreference, account: choice.accountPreference, effective: choice.scope },
  };
}

export async function handleMozSettings({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (code, error, extra = {}) => jsonResponse({ error, ...extra }, code, headers);
  try {
    if (request.method !== 'GET' && request.method !== 'POST') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    if (!user?.uid) return fail(401, 'Unauthorized');

    if (request.method === 'GET') {
      const projectId = String(new URL(request.url).searchParams.get('projectId') || '').trim();
      return jsonResponse(await status(user, projectId, deps), 200, headers);
    }

    const body = await readJson(request);
    const { action, scope } = body;
    const projectId = String(body.projectId || '').trim();
    const db = deps.db || store.defaultDb;
    const now = (deps.now || (() => new Date()))();
    const limit = deps.consumeRateLimit || realConsumeRateLimit;
    let message = null;

    switch (action) {
      case 'save':
        await creds.saveToken({ user, scope, token: body.token, env }, deps);
        message = 'Token saved.';
        break;
      case 'test':
      case 'refreshQuota': {
        await limit(user.uid, 'moz:test');
        if (body.token) await creds.saveToken({ user, scope, token: body.token, env }, deps);
        const cred = await creds.testConnection({ user, scope, env }, deps);
        message = cred.message;
        break;
      }
      case 'disconnect':
        await creds.disconnect({ user, scope }, deps);
        message = 'Moz token disconnected.';
        break;
      case 'setEnabled':
        await creds.setEnabled({ user, scope, enabled: body.enabled }, deps);
        break;
      case 'setLimit':
        await creds.setMonthlyLimit({ user, scope, monthlyLimit: body.monthlyLimit }, deps);
        break;
      case 'setPreference': {
        if (!['inherit', 'shared', 'personal'].includes(body.preference)) return fail(400, 'Unknown choice.');
        if (projectId) await (deps.assertProjectAccess || realAssertProjectAccess)(db, user.uid, projectId);
        await store.savePreference(db, user.uid, projectId, body.preference, now);
        break;
      }
      case 'saveConfig':
        if (!user.admin) return fail(403, 'Only an administrator can change these settings.');
        await store.saveConfig(db, body.config || {}, user.uid, now);
        message = 'Settings saved.';
        break;
      default:
        return fail(400, 'Unknown action.');
    }
    return jsonResponse({ ...(await status(user, projectId, deps)), message }, 200, headers);
  } catch (error) {
    const known = secretKeyError(error);
    const code = Number.isInteger(error?.status) ? error.status : 500;
    if (code >= 500 && !known) console.error('Moz settings failed:', error?.message || error);
    return fail(code, known || (code >= 500 ? 'The Moz settings request could not be completed.' : error.message), { code: error?.code });
  }
}

export const onRequest = (context) => handleMozSettings(context);
