// GET  /api/studio/semantic?projectId=&topicId=  -> { topicId, tools: [{ tool, status, result, error, source, toolVersion, analyzedAt }], overall }
// POST /api/studio/semantic { projectId, topicId, action: 'retry', tools?: [...] } -> 202 { queued, runId }
// Session auth; ownership via user_projects; foreign / unknown project or topic -> 404.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { defaultDb } from '../../_lib/studio-store.js';
import { loadTopic } from '../../_lib/studio-competitors.js';
import { TOOLS, loadSemanticRows, presentTools, requestSemanticRetry } from '../../_lib/studio-semantic.js';

export async function handleStudioSemanticRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  const db = deps.db || defaultDb;
  try {
    if (!['GET', 'POST'].includes(request.method)) return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const url = new URL(request.url);
    let body = {};
    if (request.method === 'POST') {
      body = (await readJson(request)) || {};
      if (typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Body must be a JSON object');
    }
    const projectId = url.searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    const topicId = Number(url.searchParams.get('topicId') || body.topicId);
    if (!Number.isInteger(topicId) || topicId <= 0) return fail(400, 'topicId is required');
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);
    if (!(await loadTopic(db, userId, projectId, topicId))) return fail(404, 'Topic not found');

    if (request.method === 'GET') {
      return jsonResponse({ topicId, ...presentTools(await loadSemanticRows(db, topicId)) }, 200, headers);
    }
    if (body.action !== 'retry') return fail(400, 'Unknown action');
    let tools = null;
    if (body.tools !== undefined) {
      if (!Array.isArray(body.tools) || !body.tools.length || body.tools.some((t) => !TOOLS.includes(t))) return fail(400, `tools must be a non-empty subset of ${TOOLS.join(', ')}`);
      tools = [...new Set(body.tools)];
    }
    const res = await requestSemanticRetry({ db, userId, projectId, topicId, tools });
    if (!res.ok) return fail(res.status, res.reason);
    return jsonResponse({ queued: true, runId: res.runId }, 202, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-semantic] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioSemanticRequest(context);
