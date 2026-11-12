// POST /api/studio/editor  { projectId, articleId, action: 'open' | 'pull' } (action defaults to open)
//   open -> { url, editorArticleId }          writes the Semantic Writer editor state for the article (idempotent)
//   pull -> { changed, versionId }            stores editor-side edits as a new 'editor' version (no-op when unchanged)
// Session auth; the article must belong to the user AND the project (foreign/unknown -> 404); bad input -> 400.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { defaultDb, ready } from '../../_lib/studio-store.js';
import { openInEditor, pullFromEditor } from '../../_lib/studio-editor-bridge.js';
import '../../_lib/studio-handlers.js';

const ACTIONS = ['open', 'pull'];
const articleIdOk = (v) => typeof v === 'string' && v.length > 0 && v.length <= 36 && /^[A-Za-z0-9-]+$/.test(v);

export async function handleStudioEditorRequest({ request, env }, deps = {}) {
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
    if (typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Body must be a JSON object');
    const { projectId, articleId } = body;
    const action = body.action === undefined ? 'open' : body.action; // "open" is the default action
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    if (!ACTIONS.includes(action)) return fail(400, `action must be one of: ${ACTIONS.join(', ')}`);
    if (!articleIdOk(articleId)) return fail(400, 'articleId is invalid');
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);
    await ready(db);
    const run = action === 'open' ? openInEditor : pullFromEditor;
    const result = await run({ db, env, userId, projectId, articleId, ...(action === 'open' ? { review: body.review === true } : {}), deps });
    if (action === 'open') return jsonResponse({ url: result.url, editorArticleId: result.editorArticleId }, 200, headers);
    return jsonResponse({ changed: result.changed, versionId: result.versionId }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-editor] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, String(error?.message || 'Request failed'), error?.code ? { code: error.code } : {});
  }
}

export const onRequest = (context) => handleStudioEditorRequest(context);
