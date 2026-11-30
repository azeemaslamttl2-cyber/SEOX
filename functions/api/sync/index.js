// GET  /api/sync?projectId=            -> { settings, runs, sources }
// PUT  /api/sync { projectId, settings } -> validated save (partial patch merged onto saved settings, per module)
// POST /api/sync { projectId, action: 'run', scope, mode } -> 202 { queued: true, scope, mode }
// GET  /api/sync?view=overview&limit&offset&status&automation&mode&failed=1 -> { projects, total }
// GET  /api/sync?projectId=&view=pages&state&limit&offset -> { pages, stats }
// PUT  /api/sync { projectId, pause: true|false } -> pause/resume automation
// GET  /api/sync?view=schedule&projectId=&module= -> { settings, stamp: { analyzedAt, failedAt } } (polled by module pages)
// All require a session and only touch the caller's own projects.

import { randomUUID } from 'node:crypto';
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { verifyAccessToken as realVerify } from '../../_lib/mysql-storage.js';
import * as realStore from '../../_lib/sync-store.js';
import { runStamp as realRunStamp } from '../../_lib/speed-report-store.js';
import * as realCrawlStore from '../../_lib/sync-crawl-store.js';
import { runProjectSync as realRunProjectSync, applicableSources, SOURCES, SYNC_SOURCE_KEYS } from '../../_lib/sync-runner.js';

const SCOPES = ['all', ...SYNC_SOURCE_KEYS];
const MODES = ['full', 'incremental'];

const clean = (msg) => String(msg || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300);

export async function handleSyncRequest({ request, env, waitUntil }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, PUT, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const store = { ...realStore, ...(deps.store || {}) };
  const crawlStore = { ...realCrawlStore, ...(deps.crawlStore || {}) };
  const verify = deps.verifyAccessToken || realVerify;
  const runProjectSync = deps.runProjectSync || realRunProjectSync;
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);

  try {
    const decoded = await verify(request, env);
    const userId = decoded.uid;

    if (request.method === 'GET') {
      const q = new URL(request.url).searchParams;
      const view = q.get('view');
      const limit = Math.max(1, Math.min(Number.parseInt(q.get('limit'), 10) || 50, 200));
      const offset = Math.max(0, Number.parseInt(q.get('offset'), 10) || 0);
      if (view === 'overview') {
        const filters = {
          status: q.get('status') || undefined,
          automation: q.get('automation') || undefined,
          mode: q.get('mode') || undefined,
          failed: q.get('failed') === '1'
        };
        const rows = await store.listOverview(userId, { limit, offset, ...filters });
        const total = store.countOverview ? await store.countOverview(userId, filters) : undefined;
        return jsonResponse({ projects: rows.map(({ user_id, ...rest }) => rest), total, limit, offset }, 200, headers);
      }
      const projectId = q.get('projectId');
      if (!projectId) return fail(400, 'projectId is required');
      const settings = await store.getSyncSettings(userId, projectId);
      if (!settings) return fail(404, 'Project not found');
      if (view === 'schedule') {
        const stamp = await (deps.runStamp || realRunStamp)(userId, projectId, q.get('module') || 'speed');
        return jsonResponse({ settings, stamp }, 200, headers);
      }
      if (view === 'pages') {
        const state = q.get('state') || undefined;
        if (state && !realCrawlStore.PAGE_STATES.includes(state)) return fail(400, `state must be one of: ${realCrawlStore.PAGE_STATES.join(', ')}`);
        const [pages, stats] = await Promise.all([
          crawlStore.listPages(userId, projectId, { state, limit, offset }),
          crawlStore.crawlStats(userId, projectId)
        ]);
        return jsonResponse({ pages: pages.map(({ user_id, ...rest }) => rest), stats }, 200, headers);
      }
      const { runs, sources } = await store.listRuns(userId, projectId, { limit: 20 });
      const crawlStats = await crawlStore.crawlStats(userId, projectId);
      const latestSources = store.listLatestSources ? await store.listLatestSources(userId, projectId) : [];
      return jsonResponse(
        { settings, runs: runs.map(({ user_id, ...rest }) => rest), sources, latestSources, crawlStats },
        200,
        headers
      );
    }

    if (request.method !== 'PUT' && request.method !== 'POST') return fail(405, 'Method not allowed');
    const body = await readJson(request);
    const projectId = body.projectId;
    if (!projectId || typeof projectId !== 'string') return fail(400, 'projectId is required');

    if (request.method === 'PUT') {
      if (body.pause !== undefined) {
        if (typeof body.pause !== 'boolean') return fail(400, 'pause must be true or false');
        const res = await store.setPaused(userId, projectId, body.pause, 'Paused by user');
        if (!res.ok) {
          if (res.errors?.includes('Project not found')) return fail(404, 'Project not found');
          return fail(400, (res.errors || ['Invalid settings']).join('; '), { errors: res.errors });
        }
        return jsonResponse({ settings: res.settings }, 200, headers);
      }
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

    if (!applicableSources(settings, scope, 'manual', deps.sources || SOURCES, true).length) {
      return fail(422, 'No sync source is enabled for this scope.');
    }

    const token = randomUUID();
    const claimed = await store.claimProjectNow(userId, projectId, token);
    if (!claimed) return fail(409, 'A sync is already running for this project.');

    const job = Promise.resolve()
      .then(() => runProjectSync(env, { userId, projectId, trigger: 'manual', scope, mode, token, settings, withFollowers: true }))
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
