// GET  /api/sync?projectId=            -> { settings, runs, sources }
// PUT  /api/sync { projectId, settings } -> validated save (partial patch merged onto saved settings)
// POST /api/sync { projectId, action: 'run', scope, mode } -> 202 { queued: true, scope, mode }
// All require a session and only touch the caller's own projects.

import { randomUUID } from 'node:crypto';
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { verifyAccessToken as realVerify } from '../../_lib/mysql-storage.js';
import * as realStore from '../../_lib/sync-store.js';
import { runProjectSync as realRunProjectSync, applicableSources, SOURCES } from '../../_lib/sync-runner.js';

const SCOPES = ['all', 'gsc'];
const MODES = ['full', 'incremental'];

const clean = (msg) => String(msg || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300);

export async function handleSyncRequest({ request, env, waitUntil }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, PUT, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const store = { ...realStore, ...(deps.store || {}) };
  const verify = deps.verifyAccessToken || realVerify;
  const runProjectSync = deps.runProjectSync || realRunProjectSync;
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);

  try {
    const decoded = await verify(request, env);
    const userId = decoded.uid;

    if (request.method === 'GET') {
      const projectId = new URL(request.url).searchParams.get('projectId');
      if (!projectId) return fail(400, 'projectId is required');
      const settings = await store.getSyncSettings(userId, projectId);
      if (!settings) return fail(404, 'Project not found');
      const { runs, sources } = await store.listRuns(userId, projectId, { limit: 20 });
      return jsonResponse(
        { settings, runs: runs.map(({ user_id, ...rest }) => rest), sources },
        200,
        headers
      );
    }

    if (request.method !== 'PUT' && request.method !== 'POST') return fail(405, 'Method not allowed');
    const body = await readJson(request);
    const projectId = body.projectId;
    if (!projectId || typeof projectId !== 'string') return fail(400, 'projectId is required');

    if (request.method === 'PUT') {
      const existing = await store.getSyncSettings(userId, projectId);
      if (!existing) return fail(404, 'Project not found');
      const patch = body.settings && typeof body.settings === 'object' ? body.settings : {};
      const saved = await store.saveSyncSettings(userId, projectId, store.mergeSyncSettings(existing, patch));
      if (!saved.ok) {
        if (saved.errors?.includes('Project not found')) return fail(404, 'Project not found');
        return fail(400, (saved.errors || ['Invalid settings']).join('; '), { errors: saved.errors });
      }
      return jsonResponse({ settings: saved.settings }, 200, headers);
    }

    // POST
    if (body.action !== 'run') return fail(400, 'Unknown action');
    const settings = await store.getSyncSettings(userId, projectId);
    if (!settings) return fail(404, 'Project not found');
    const scope = body.scope === undefined ? 'all' : body.scope;
    const mode = body.mode === undefined ? settings.mode : body.mode;
    if (!SCOPES.includes(scope)) return fail(400, `scope must be one of: ${SCOPES.join(', ')}`);
    if (!MODES.includes(mode)) return fail(400, `mode must be one of: ${MODES.join(', ')}`);

    if (!applicableSources(settings, scope, 'manual', deps.sources || SOURCES).length) {
      return fail(422, 'No sync source is enabled for this scope.');
    }

    const token = randomUUID();
    const claimed = await store.claimProjectNow(userId, projectId, token);
    if (!claimed) return fail(409, 'A sync is already running for this project.');

    const job = Promise.resolve()
      .then(() => runProjectSync(env, { userId, projectId, trigger: 'manual', scope, mode, token, settings }))
      .catch((error) => console.error('[sync] manual run failed:', clean(error?.message)));
    if (typeof waitUntil === 'function') waitUntil(job);
    return jsonResponse({ queued: true, scope, mode }, 202, headers);
  } catch (error) {
    const status = error?.status && error.status < 500 ? error.status : 500;
    if (status >= 500) console.error('[sync] request failed:', clean(error?.message));
    return fail(status, status >= 500 ? 'Internal server error' : error.message);
  }
}

export const onRequest = (context) => handleSyncRequest(context);
