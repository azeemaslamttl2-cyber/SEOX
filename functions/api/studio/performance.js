// GET  /api/studio/performance?projectId=&list=published
//        -> { rows: [{ articleId, title, remoteUrl, cms, publishedAt, mainTopic, supportingTopic, targetKeywords[], lastGscSync,
//                      metrics: { periodStart, periodEnd, clicks, impressions, ctr, position, previous, deltas }|null, flags|null }],
//             total, gsc: { connected, lastSyncedAt, dataThrough } }          (ONLY articles with a CMS-confirmed published record)
// GET  /api/studio/performance?projectId=&articleId=
//        -> { article, gsc, history[], latest, synced, flags, insufficientData, newQueries[], contentGaps[], refresh }   404 when not published
// POST /api/studio/performance?projectId=  { action: 'sync', articleId }  -> 202 { queued:true } | 409 gsc_not_connected | 404
// Session auth; ownership via user_projects (foreign / unknown project or article -> 404); every query is scoped by user + project.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { defaultDb, ready } from '../../_lib/studio-store.js';
import { loadTopicRows } from '../../_lib/studio-topics.js';
import {
  listPublishedArticles, readArticlePerformance, enqueueArticleSync, gscStatus
} from '../../_lib/studio-performance.js';
import '../../_lib/studio-handlers.js';

const articleIdOk = (v) => typeof v === 'string' && v.length > 0 && v.length <= 36 && /^[A-Za-z0-9-]+$/.test(v);

export async function handleStudioPerformanceRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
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
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);
    await ready(db);
    const perfDeps = deps.performanceDeps || {};

    if (request.method === 'GET') {
      if (url.searchParams.get('list') === 'published') {
        const topics = await loadTopicRows(db, userId, projectId);
        const { rows, gsc } = await listPublishedArticles({ db, userId, projectId, topics, deps: perfDeps });
        return jsonResponse({ rows, total: rows.length, gsc }, 200, headers);
      }
      const articleId = url.searchParams.get('articleId');
      if (!articleId) return fail(400, 'list=published or articleId is required');
      if (!articleIdOk(articleId)) return fail(400, 'articleId is invalid');
      const detail = await readArticlePerformance({ db, userId, projectId, articleId, deps: perfDeps });
      if (!detail) return fail(404, 'Published article not found');
      return jsonResponse(detail, 200, headers);
    }

    if (body.action !== 'sync') return fail(400, 'action must be "sync"');
    if (!articleIdOk(body.articleId)) return fail(400, 'articleId is required');
    const detail = await readArticlePerformance({ db, userId, projectId, articleId: body.articleId, deps: perfDeps });
    if (!detail) return fail(404, 'Published article not found');
    const gsc = await gscStatus(db, userId, projectId, perfDeps);
    if (!gsc.connected) return fail(409, 'Google Search Console is not connected or has not synced yet, so there is nothing to sync.', { code: 'gsc_not_connected' });
    const job = await (deps.enqueueArticleSync || enqueueArticleSync)({ db, userId, projectId, articleId: body.articleId, now: deps.now ? new Date(deps.now()) : new Date() });
    return jsonResponse({ ok: true, queued: true, jobId: job?.id ?? null }, 202, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-performance] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError ? error.message : String(error?.message || 'Request failed'));
  }
}

export const onRequest = (context) => handleStudioPerformanceRequest(context);
