// POST /api/studio/publish?projectId=  { projectId?, articleId, mode?: 'draft' | 'publish' }
//   -> 200 { confirmed, status: 'draft_saved'|'published', remoteUrl, cmsPostId, publication, warning? }
//   -> 502 { confirmed:false, status:'error', error, publication }      WordPress failed or did not confirm; NEVER shown as success
//   -> 400 prepublish_failed { failingChecks } | 404 foreign/unknown project or article | 403 owner_required (mode 'publish')
//   -> 409 approval_required | illegal_status | in_progress | validation_required | 503 encryption_not_configured
// Default mode is 'draft'. mode 'publish' = an explicit action by the project owner (the button is the authorization).
// Session auth; ownership via user_projects; every query scoped by user + project.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { publishArticle as realPublish, PublishError } from '../../_lib/studio-publish.js';
import { defaultDb } from '../../_lib/studio-store.js';

const articleIdOk = (v) => typeof v === 'string' && v.length > 0 && v.length <= 36 && /^[A-Za-z0-9-]+$/.test(v);

export async function handleStudioPublishRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;

  try {
    if (request.method !== 'POST') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const body = (await readJson(request)) || {};
    const projectId = new URL(request.url).searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    if (!articleIdOk(body.articleId)) return fail(400, 'articleId is required');
    const mode = body.mode == null ? 'draft' : body.mode;
    if (!['draft', 'publish'].includes(mode)) return fail(400, 'mode must be "draft" or "publish"');
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);

    const r = await (deps.publishArticle || realPublish)({ db, env, userId, projectId, articleId: body.articleId, mode, deps: deps.publishDeps || {} });
    if (!r.ok) return jsonResponse({ confirmed: false, status: 'error', error: r.error, errorCode: r.errorCode || null, publication: r.publication }, r.httpStatus || 502, headers);
    return jsonResponse({ confirmed: r.confirmed, status: r.status, remoteUrl: r.remoteUrl, publishedUrl: r.remoteUrl, cmsPostId: r.cmsPostId, publication: r.publication, ...(r.warning ? { warning: r.warning } : {}) }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (error instanceof PublishError || error instanceof StudioError) {
      return fail(status, error.message, { ...(error.code ? { code: error.code } : {}), ...(error.failingChecks ? { failingChecks: error.failingChecks } : {}), ...(error.articleStatus ? { articleStatus: error.articleStatus } : {}) });
    }
    console.error('[studio-publish] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').replace(/Basic\s+\S+/gi, '[redacted]').slice(0, 300));
    return fail(status >= 500 ? 500 : status, status >= 500 ? 'Internal server error' : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioPublishRequest(context);
