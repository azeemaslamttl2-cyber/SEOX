// GET /api/studio/overview?projectId=   dashboard counts, run progress, integration status.
// Session auth; project ownership via user_projects (foreign / unknown project -> 404).

import { corsHeaders, emptyResponse, jsonResponse } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { StudioError } from '../../_lib/studio-access.js';
import { getOverview as realGetOverview, getKeywordSourcesDetail as realGetKeywordSourcesDetail } from '../../_lib/studio-overview.js';
import { defaultDb } from '../../_lib/studio-store.js';

export async function handleStudioOverviewRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  const db = deps.db || defaultDb;

  try {
    if (request.method !== 'GET') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const projectId = new URL(request.url).searchParams.get('projectId');
    if (!projectId || projectId.length > 255) return fail(400, 'projectId is required');
    // ?keywordTopic=<id>: the finalized keyword list of one topic (loaded on demand by the overview's keyword panel).
    const keywordTopic = new URL(request.url).searchParams.get('keywordTopic');
    if (keywordTopic) {
      const detail = await (deps.getKeywordSourcesDetail || realGetKeywordSourcesDetail)(userId, projectId, keywordTopic, { db, deps: deps.overviewDeps || {} });
      return jsonResponse(detail, 200, headers);
    }
    const data = await (deps.getOverview || realGetOverview)(userId, projectId, { db, env, deps: deps.overviewDeps || {} });
    return jsonResponse(data, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-overview] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioOverviewRequest(context);
