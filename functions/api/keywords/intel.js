// GET /api/keywords/intel?view=dashboard|new|low-hanging|lost|all|counts|detail|settings&projectId=
//     &range=7d|28d|3m|6m|12m|custom | from=&to=&limit&offset&sort&dir&relevance&brand&q&keywordId
//     view=all also takes scope=gsc|gsc-relevant (every Search Console keyword seen in the range)
//     view=cannibalization also takes status=all|likely|possible|normal&minImpressions (sort: severity|impressions|clicks|pages|keyword)
// PUT /api/keywords/intel { projectId, keywordId, state: 'relevant'|'irrelevant'|null }  (admin) override
// PUT /api/keywords/intel { projectId, settings: {...} }                                  (admin) settings
// Session auth; only the caller's own projects; hidden keywords / reasons / overrides are admin only.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { verifyAccessToken as realVerify } from '../../_lib/mysql-storage.js';
import * as realService from '../../_lib/keyword-intelligence.js';
import { runPageChanges as realPageChanges } from '../../_lib/gsc-page-changes.js';
import { listCannibalization as realCannibalization, STATUSES as CANNIBALIZATION_STATUSES } from '../../_lib/kw-cannibalization.js';

const LIST_VIEWS = ['new', 'low-hanging', 'lost', 'all'];
const VIEWS = ['dashboard', ...LIST_VIEWS, 'counts', 'detail', 'settings', 'cannibalization', 'page-changes'];
const clean = (msg) => String(msg || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300);

export async function handleKeywordIntelRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, PUT, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const svc = { pageChanges: realPageChanges, listCannibalization: realCannibalization, ...realService, ...(deps.service || {}) };
  const verify = deps.verifyAccessToken || realVerify;
  const fail = (status, error) => jsonResponse({ error }, status, headers);

  try {
    const user = await verify(request, env);
    const userId = user?.uid;
    if (!userId || !Number.isSafeInteger(Number(userId))) return fail(401, 'Unauthorized');
    const isAdmin = user.admin === true;
    const role = isAdmin ? 'admin' : 'user';

    if (request.method === 'GET') {
      const q = new URL(request.url).searchParams;
      const view = q.get('view') || 'dashboard';
      if (!VIEWS.includes(view)) return fail(400, `view must be one of: ${VIEWS.join(', ')}`);
      const projectId = q.get('projectId');
      if (!projectId || projectId.length > 255) return fail(400, 'projectId is required');
      const range = { range: q.get('range') || undefined, from: q.get('from') || undefined, to: q.get('to') || undefined };

      if (view === 'settings') return jsonResponse({ settings: await svc.getSettings(userId, projectId, role) }, 200, headers);
      if (view === 'detail') {
        if (!isAdmin) return fail(403, 'You do not have admin access.');
        return jsonResponse({ detail: await svc.relevanceDetail(userId, projectId, q.get('keywordId'), role) }, 200, headers);
      }
      // Per-page Search Console figures, current vs previous 28 days (Auditor "Other" report).
      if (view === 'page-changes') {
        const outcome = await svc.pageChanges({ userId, projectId, env });
        if (!outcome.ok) return jsonResponse({ error: outcome.error, code: outcome.code }, outcome.status, headers);
        return jsonResponse(outcome.body, 200, headers);
      }
      if (view === 'cannibalization') {
        const status = q.get('status') || undefined;
        if (status && !CANNIBALIZATION_STATUSES.includes(status)) return fail(400, `status must be one of: ${CANNIBALIZATION_STATUSES.join(', ')}`);
        const copts = { ...range, limit: q.get('limit') ?? undefined, offset: q.get('offset') ?? undefined, sort: q.get('sort') ?? undefined, relevance: q.get('relevance') ?? undefined, q: q.get('q') ?? undefined, status, minImpressions: q.get('minImpressions') ?? undefined };
        return jsonResponse(await svc.listCannibalization(userId, projectId, copts, { isAdmin }), 200, headers);
      }
      if (view === 'dashboard') return jsonResponse(await svc.dashboardSummary(userId, projectId, range), 200, headers);
      const opts = {
        ...range,
        limit: q.get('limit') ?? undefined, offset: q.get('offset') ?? undefined,
        sort: q.get('sort') ?? undefined, dir: q.get('dir') ?? undefined,
        relevance: q.get('relevance') ?? undefined, brand: q.get('brand') ?? undefined, q: q.get('q') ?? undefined,
        scope: q.get('scope') ?? undefined
      };
      if (view === 'counts') return jsonResponse(await svc.keywordCounts(userId, projectId, opts, role), 200, headers);
      return jsonResponse(await svc.listKeywords(userId, projectId, view, opts, role), 200, headers);
    }

    if (request.method !== 'PUT') return fail(405, 'Method not allowed');
    if (!isAdmin) return fail(403, 'You do not have admin access.');
    const body = await readJson(request);
    const projectId = body?.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    const hasSettings = body.settings !== undefined;
    const hasOverride = body.keywordId !== undefined;
    if (hasSettings === hasOverride) return fail(400, 'Provide either settings or keywordId with state');
    if (hasSettings) {
      if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) return fail(400, 'settings must be an object');
      return jsonResponse({ settings: await svc.saveSettings(userId, projectId, body.settings, role) }, 200, headers);
    }
    if (!Object.prototype.hasOwnProperty.call(body, 'state')) return fail(400, "state is required ('relevant', 'irrelevant' or null)");
    const result = await svc.setOverride(userId, projectId, body.keywordId, body.state, { role, actorId: Number(userId) });
    return jsonResponse({ keyword: result }, 200, headers);
  } catch (error) {
    // Propagate the status of expected failures (4xx and a 503 from the auth lookup); the message of any 5xx stays generic.
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) console.error('[keyword-intel] request failed:', clean(error?.message));
    if (status >= 500) return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    return fail(status, String(error.message || 'Request failed'));
  }
}

export const onRequest = (context) => handleKeywordIntelRequest(context);
