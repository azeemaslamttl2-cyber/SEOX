// PUT /api/content-writer-merge   body: { contentWriterStates_<id>: {...}, contentWriterArticles: [...] }  (only what changed)
// Merges those keys into the signed-in user's Content Writer profile on the server, atomically. A null value deletes a key.
// Unlike PUT /api/content-writer (which replaces the whole profile), a save here can neither be as large as the whole
// profile, nor overwrite a concurrent save, nor erase other articles.
import { requireUser } from '../_lib/auth-token.js';
import { mergeMySqlProfile } from '../_lib/mysql-repository.js';
import { validateProfileFields } from '../_lib/content-writer-profile.js';
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';

export async function onRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('PUT, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'PUT') return jsonResponse({ error: 'Method not allowed' }, 405, headers);

  try {
    const user = await (deps.requireUser || requireUser)(request, env);
    const userId = user?.id || user?.uid;
    if (!userId) return jsonResponse({ error: 'Unauthorized' }, 401, headers);

    const fields = validateProfileFields(await readJson(request));
    const result = await (deps.merge || mergeMySqlProfile)(env, String(userId), fields);
    return jsonResponse({ ok: true, success: true, merged: Object.keys(fields), bytes: result?.bytes ?? null }, 200, headers);
  } catch (error) {
    const status = error?.status || 500;
    if (status >= 500) console.error('content-writer-merge failed:', error?.message || error);
    return jsonResponse({ error: status >= 500 ? `The article could not be stored: ${error?.message || 'database error'}` : error.message }, status, headers);
  }
}

export default onRequest;
