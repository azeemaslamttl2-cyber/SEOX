// GET /api/studio/profile?projectId=   -> { profile|null, userEdited[], status, builtAt }
// PUT /api/studio/profile?projectId=   { profile: {...partial editable fields} } -> same shape (400 { error, errors } when invalid);
//   edited fields are flagged user_edited and preserved when the profile is rebuilt.
// Session auth; project ownership via user_projects (foreign / unknown project -> 404).

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import * as realProfile from '../../_lib/studio-profile.js';
import { defaultDb } from '../../_lib/studio-store.js';

const shape = (p) => ({ profile: p?.profile ?? null, userEdited: p?.userEdited ?? [], status: p?.status ?? null, builtAt: p?.builtAt ?? null });

export async function handleStudioProfileRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, PUT, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
  const store = { ...realProfile, ...(deps.profile || {}) };
  const assertAccess = deps.assertProjectAccess || realAssert;

  try {
    if (request.method !== 'GET' && request.method !== 'PUT') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');

    const url = new URL(request.url);
    let body = {};
    if (request.method === 'PUT') body = (await readJson(request)) || {};
    const projectId = url.searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    await assertAccess(db, userId, projectId);

    if (request.method === 'GET') {
      return jsonResponse(shape(await store.getProfile(userId, projectId, { db })), 200, headers);
    }

    const result = await store.saveProfileEdits(userId, projectId, body.profile, { db });
    if (!result.ok) {
      if (result.errors?.includes('Project not found')) return fail(404, 'Project not found');
      return fail(400, 'Invalid profile', { errors: result.errors });
    }
    return jsonResponse(shape(await store.getProfile(userId, projectId, { db })), 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-profile] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioProfileRequest(context);
