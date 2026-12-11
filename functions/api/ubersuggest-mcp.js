// Ubersuggest MCP connection API (one route, several actions; see functions/_lib/ubersuggest-mcp.js).
// The connection is application-wide (one Ubersuggest account) and managed by administrators; tokens never leave the server.
//
//  GET                          connection status for Settings (any signed-in user)
//  GET  /callback?code&state    OAuth redirect from Ubersuggest (no session: bound to the admin by `state`), then back to Settings
//  POST { action: 'connect', redirectUri }   administrators: returns the Ubersuggest sign-in URL
//  POST { action: 'test' }                   administrators: auth_status + user_limits (free tools)
//  DELETE                                    administrators: disconnect (saved metrics history is kept)
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import { defaultDb } from '../_lib/studio-store.js';
import * as ub from '../_lib/ubersuggest-mcp.js';

export async function onRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, DELETE, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
  const svc = deps.service || ub;
  const common = { db, env, fetchImpl: deps.fetchImpl };
  const url = new URL(request.url);

  try {
    if (request.method === 'GET' && url.pathname.endsWith('/callback')) {
      const origin = await svc.redirectOrigin(common);
      const back = (flag, extra = '') => new Response(null, { status: 302, headers: { Location: `${origin}/settings?tab=ubersuggest&${flag}=1${extra}`, 'Cache-Control': 'no-store' } });
      if (url.searchParams.get('error')) return back('ubersuggest_error', `&reason=${encodeURIComponent(String(url.searchParams.get('error')).slice(0, 80))}`);
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (!code || !state) return back('ubersuggest_error', '&reason=missing_code');
      try {
        await svc.completeConnect({ ...common, code, state });
        return back('ubersuggest_connected');
      } catch (error) {
        return back('ubersuggest_error', `&reason=${encodeURIComponent(String(error?.message || 'failed').slice(0, 120))}`);
      }
    }

    if (!['GET', 'POST', 'DELETE'].includes(request.method)) return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    if (!user?.uid) return fail(401, 'Unauthorized');

    if (request.method === 'GET') return jsonResponse({ status: await svc.getStatus(common) }, 200, headers);

    // Per-keyword KD for the Content Writer suggestions (any signed-in user; one provider call per new keyword).
    if (request.method === 'POST') {
      const peek = await readJson(request.clone());
      if (peek.action === 'keyword-kd' || peek.action === 'keyword-kd-lookup') {
        const country = String(peek.country || '').slice(0, 60);
        if (!country) return fail(400, 'country is required');
        if (peek.action === 'keyword-kd-lookup') {
          const keywords = Array.isArray(peek.keywords) ? peek.keywords.filter((k) => typeof k === 'string' && k.length <= 255).slice(0, 300) : [];
          return jsonResponse({ results: await svc.cachedKeywordKd({ keywords, country }, { db }) }, 200, headers);
        }
        const keyword = String(peek.keyword || '').trim();
        if (!keyword || keyword.length > 255) return fail(400, 'keyword is required');
        const result = await svc.keywordKd({ keyword, country, userId: user.uid, projectId: String(peek.projectId || '').slice(0, 255), refresh: peek.refresh === true }, common);
        return jsonResponse(result, 200, headers);
      }
    }

    if (!user.admin) return fail(403, 'Only an administrator can change the Ubersuggest connection.');

    if (request.method === 'DELETE') {
      await svc.disconnect(common);
      return jsonResponse({ status: await svc.getStatus(common) }, 200, headers);
    }

    const body = (await readJson(request)) || {};
    if (body.action === 'connect') {
      const { authorizeUrl } = await svc.beginConnect({ ...common, userId: user.uid, redirectUri: String(body.redirectUri || '') });
      return jsonResponse({ authorizeUrl }, 200, headers);
    }
    if (body.action === 'test') {
      const result = await svc.testConnection(common);
      return jsonResponse({ result, status: await svc.getStatus(common) }, 200, headers);
    }
    return fail(400, 'Unknown action');
  } catch (error) {
    return fail(error?.status || 500, error?.status && error.status < 500 ? error.message : (error?.message || 'Ubersuggest request failed'));
  }
}

export default onRequest;
