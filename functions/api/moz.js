// Moz data for the signed-in user. Session auth; the Moz token never leaves the server.
//   GET  /api/moz?projectId=                 saved metric snapshots (spends nothing)
//   POST /api/moz { action, projectId, input, refresh, cacheOnly }
//        action: site-metrics | competitors | brand-authority | history | backlinks | linking-domains | anchor-text |
//                link-intersect | keywords | keyword-intent | keyword-suggestions | estimate | ai-analysis
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import { assertProjectAccess as realAssertProjectAccess } from '../_lib/studio-access.js';
import { consumeRateLimit as realConsumeRateLimit } from '../_lib/rate-limit.js';
import { secretKeyError } from '../_lib/moz-errors.js';
import { fetchMoz, estimateRows } from '../_lib/moz-data.js';
import { analyze } from '../_lib/moz-ai.js';
import * as store from '../_lib/moz-store.js';

export const ACTIONS = {
  'site-metrics': 'siteMetrics',
  competitors: 'siteMetricsMultiple',
  'brand-authority': 'brandAuthority',
  history: 'metricHistory',
  backlinks: 'links',
  'linking-domains': 'linkingDomains',
  'anchor-text': 'anchorText',
  'link-intersect': 'linkIntersect',
  keywords: 'keywordMetrics',
  'keyword-intent': 'keywordIntent',
  'keyword-suggestions': 'keywordSuggestions',
};

export async function handleMozData({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (code, error, extra = {}) => jsonResponse({ error, ...extra }, code, headers);
  try {
    if (request.method !== 'GET' && request.method !== 'POST') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    if (!user?.uid) return fail(401, 'Unauthorized');
    const db = deps.db || store.defaultDb;
    const owns = deps.assertProjectAccess || realAssertProjectAccess;

    if (request.method === 'GET') {
      const projectId = String(new URL(request.url).searchParams.get('projectId') || '').trim();
      if (!projectId) return fail(400, 'projectId is required.');
      await owns(db, user.uid, projectId);
      return jsonResponse({ source: 'Moz API', snapshots: await store.readSnapshots(db, user.uid, projectId) }, 200, headers);
    }

    const body = await readJson(request);
    const projectId = String(body.projectId || '').trim();
    const input = body.input && typeof body.input === 'object' ? body.input : {};
    const limit = deps.consumeRateLimit || realConsumeRateLimit;

    if (body.action === 'ai-analysis') {
      await limit(user.uid, 'ai:generate');
      return jsonResponse(await analyze({ user, projectId, kind: input.kind, targets: input.targets || {}, env }, deps), 200, headers);
    }
    if (body.action === 'estimate') {
      return jsonResponse({ rows: estimateRows(ACTIONS[input.action], input.input || {}) }, 200, headers);
    }
    if (!Object.hasOwn(ACTIONS, body.action)) return fail(400, 'Unknown action.');
    const cacheOnly = body.cacheOnly === true;
    if (!cacheOnly) await limit(user.uid, 'moz:request');
    const result = await fetchMoz({
      user, projectId, method: ACTIONS[body.action], input, refresh: body.refresh === true, cacheOnly, env,
    }, deps);
    return jsonResponse({ result }, 200, headers);
  } catch (error) {
    const known = secretKeyError(error);
    const code = Number.isInteger(error?.status) ? error.status : 500;
    // Errors raised by this integration carry wording that is safe to show; anything else does not.
    const safe = /^(Moz|Studio)/.test(error?.name || '') || error?.name === 'AiProviderError' || error?.code === 'RATE_LIMITED';
    if (code >= 500 && !known) console.error('Moz data request failed:', error?.message || error);
    return fail(code, known || (safe ? error.message : 'The Moz request could not be completed.'), { code: error?.code });
  }
}

export const onRequest = (context) => handleMozData(context);
