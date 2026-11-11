// GET  /api/studio/runs?projectId=   latest run with stages + logs (run: null when none)
// POST /api/studio/runs?projectId=   { action: 'start'|'pause'|'resume'|'cancel'|'retry', stage?, topicId? }
// Session auth; project ownership via user_projects (foreign / unknown project -> 404).

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import * as realWorkflow from '../../_lib/studio-workflow.js';
import { defaultDb } from '../../_lib/studio-store.js';

const ACTIONS = ['start', 'pause', 'resume', 'cancel', 'retry'];

export async function handleStudioRunsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  const db = deps.db || defaultDb;
  const wf = { ...realWorkflow, ...(deps.workflow || {}) };
  const assertAccess = deps.assertProjectAccess || realAssert;

  try {
    if (request.method !== 'GET' && request.method !== 'POST') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');

    const url = new URL(request.url);
    let body = {};
    if (request.method === 'POST') body = (await readJson(request)) || {};
    const projectId = url.searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    await assertAccess(db, userId, projectId);
    const scope = { userId, projectId };

    if (request.method === 'GET') {
      const data = await wf.getRun({ db }, scope);
      return jsonResponse(data || { run: null, stages: [], logs: [] }, 200, headers);
    }

    const action = body.action;
    if (!ACTIONS.includes(action)) return fail(400, `action must be one of: ${ACTIONS.join(', ')}`);
    if (action === 'start') {
      const { run, created } = await wf.startRun({ db }, { ...scope, trigger: 'manual' });
      return jsonResponse({ created, ...(await wf.getRun({ db }, { ...scope, runId: run.id })) }, created ? 201 : 200, headers);
    }
    if (action === 'retry') {
      const topicId = body.topicId == null ? null : Number(body.topicId);
      if (topicId !== null && !Number.isSafeInteger(topicId)) return fail(400, 'topicId must be an integer');
      return jsonResponse(await wf.retryStage({ db }, { ...scope, stage: body.stage, topicId }), 200, headers);
    }
    const fn = { pause: wf.pauseRun, resume: wf.resumeRun, cancel: wf.cancelRun }[action];
    const run = await fn({ db }, scope);
    return jsonResponse(await wf.getRun({ db }, { ...scope, runId: run.id }), 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-runs] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioRunsRequest(context);
