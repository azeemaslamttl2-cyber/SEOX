// Real-user Core Web Vitals (Chrome UX Report) for a project. Session auth; the Google key never leaves the server.
//   GET /api/crux?projectId=<id>[&url=<page address>][&refresh=1]
// Returns { devices: { mobile, desktop } } where each device is the CrUX record (URL level, or origin level flagged as a
// fallback), the last saved snapshot marked `stale` when Google could not be reached, or an explicit unavailable status.
import { corsHeaders, emptyResponse, jsonResponse } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import { getVitals } from '../_lib/crux-service.js';

export async function handleCruxRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  try {
    if (request.method !== 'GET') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const q = new URL(request.url).searchParams;
    const projectId = String(q.get('projectId') || '').trim();
    if (!projectId) return fail(400, 'projectId is required.');
    const result = await (deps.getVitals || getVitals)({
      userId, projectId, url: q.get('url') || '', refresh: q.get('refresh') === '1', env, fetchImpl: deps.fetchImpl,
    });
    return jsonResponse(result, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (status >= 500) console.error('CrUX API failed:', error?.message || error);
    return fail(status, status >= 500 ? 'Real-user data could not be loaded.' : error.message);
  }
}

export const onRequest = (context) => handleCruxRequest(context);
