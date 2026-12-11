// JavaScript rendering results for a project. Session auth; only the project's own website can be queued.
//   GET  /api/render?projectId=[&url=]   progress and raw-vs-rendered rows, or one page's rendered text and links
//   POST /api/render { projectId, pages? }  queue pages (from the browser crawl), or from the saved scheduled crawl
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import { assertProjectAccess as realAssertProjectAccess } from '../_lib/studio-access.js';
import { consumeRateLimit as realConsumeRateLimit, getHeartbeat as realGetHeartbeat } from '../_lib/rate-limit.js';
import { pickCandidates } from '../_lib/render-page.js';
import * as store from '../_lib/render-store.js';

export async function handleRender({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (code, error) => jsonResponse({ error }, code, headers);
  try {
    if (request.method !== 'GET' && request.method !== 'POST') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    if (!user?.uid) return fail(401, 'Unauthorized');
    const db = deps.db || store.defaultDb;
    const params = new URL(request.url).searchParams;
    const body = request.method === 'POST' ? await readJson(request) : {};
    const projectId = String(body.projectId || params.get('projectId') || '').trim();
    if (!projectId) return fail(400, 'projectId is required.');
    await (deps.assertProjectAccess || realAssertProjectAccess)(db, user.uid, projectId);

    if (request.method === 'GET') {
      if (params.get('url')) {
        const page = await store.getRender(db, user.uid, projectId, params.get('url'));
        return page ? jsonResponse(page, 200, headers) : fail(404, 'That page has not been rendered.');
      }
      let renderer = { running: false, lastSeenAt: null };
      try {
        const beat = await (deps.getHeartbeat || realGetHeartbeat)('render');
        renderer = { running: beat.everRan && !beat.stale, lastSeenAt: beat.lastSeenAt };
      } catch { /* the list is still useful without the heartbeat */ }
      return jsonResponse({ ...(await store.listRenders(db, user.uid, projectId)), renderer }, 200, headers);
    }

    await (deps.consumeRateLimit || realConsumeRateLimit)(user.uid, 'render:enqueue');
    const project = await db.queryOne('SELECT domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [user.uid, projectId]);
    const siteUrl = project?.full_url || project?.domain || '';
    const queued = Array.isArray(body.pages) && body.pages.length
      ? await store.enqueue(db, { userId: user.uid, projectId, source: 'auditor', urls: pickCandidates(body.pages.slice(0, 5000), siteUrl) })
      : await store.enqueueFromSavedCrawl(db, { userId: user.uid, projectId, siteUrl, source: 'manual' });
    return jsonResponse({ queued }, 200, headers);
  } catch (error) {
    const code = Number.isInteger(error?.status) ? error.status : 500;
    if (code >= 500) console.error('Render API failed:', error?.message || error);
    return fail(code, code >= 500 ? 'The rendering request could not be completed.' : error.message);
  }
}

export const onRequest = (context) => handleRender(context);
