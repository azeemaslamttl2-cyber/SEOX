// GTmetrix integration API (one route, many actions, so the host app registers a single path).
// Session auth. The GTmetrix API key is stored encrypted, used only server-side and NEVER returned.
//
//  GET    ?view=settings                         connection status (no key)
//  GET    ?view=options                          GTmetrix locations and browsers available to the account
//  GET    ?view=dashboard&projectId=             latest report, history, tests, recommendations, insights
//  GET    ?view=report&id=[&severity&category&q&type&sort&page]   one saved report with recommendations + waterfall
//  GET    ?view=compare&before=&after=           metric-by-metric comparison of two saved reports
//  GET    ?view=export&id=                       full saved report bundle (the client builds CSV / Excel / PDF)
//  GET    ?view=raw&id=&kind=report|lighthouse|har|resource_summary   the stored raw GTmetrix response
//  POST   { action: 'save-key', apiKey }         verifies against GTmetrix, then stores encrypted
//  POST   { action: 'test-key' }                 re-verifies the saved key
//  POST   { action: 'start', projectId, url?, location?, browser? }   submits a test (reuses one already running)
//  POST   { action: 'poll', testId }             advances one test; stores the report when it has finished
//  POST   { action: 'reconcile', projectId }     advances every unfinished test of the project
//  POST   { action: 'ai-summary', reportId }     AI explanation grounded in the stored findings
//  DELETE                                        disconnects (saved reports are kept)

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import { StudioError } from '../_lib/studio-access.js';
import { defaultDb } from '../_lib/studio-store.js';
import * as service from '../_lib/gtmetrix-service.js';
import { generateAiSummary } from '../_lib/gtmetrix-ai.js';

const intParam = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export async function handleGtmetrixRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, DELETE, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
  const svc = deps.service || service;
  const common = { db, env, fetchImpl: deps.fetchImpl };

  try {
    if (!['GET', 'POST', 'DELETE'].includes(request.method)) return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const q = new URL(request.url).searchParams;

    if (request.method === 'DELETE') return jsonResponse({ settings: await svc.disconnect({ ...common, userId }) }, 200, headers);

    if (request.method === 'GET') {
      const view = q.get('view') || 'settings';
      if (view === 'settings') return jsonResponse({ settings: await svc.getSettings({ ...common, userId }) }, 200, headers);
      if (view === 'options') return jsonResponse(await svc.getOptions({ ...common, userId }), 200, headers);
      if (view === 'dashboard') {
        const projectId = q.get('projectId');
        if (!projectId || projectId.length > 255) return fail(400, 'projectId is required');
        return jsonResponse(await svc.getDashboard({ ...common, userId, projectId }), 200, headers);
      }
      if (view === 'report' || view === 'export') {
        const id = intParam(q.get('id'));
        if (!id) return fail(400, 'id is required');
        const exporting = view === 'export';
        const detail = await svc.getReportDetail({
          ...common, userId, reportId: id,
          recFilters: { severity: q.get('severity') || undefined, category: q.get('category') || undefined, q: q.get('q') || undefined },
          waterfallOpts: exporting
            ? { pageSize: 200, page: Number(q.get('page')) || 1 }
            : { type: q.get('type') || undefined, sort: q.get('sort') || 'seq', page: Number(q.get('page')) || 1, pageSize: Number(q.get('pageSize')) || 100 },
        });
        return jsonResponse(detail, 200, headers);
      }
      if (view === 'compare') {
        const before = intParam(q.get('before'));
        const after = intParam(q.get('after'));
        if (!before || !after) return fail(400, 'before and after are required');
        return jsonResponse(await svc.compare({ ...common, userId, beforeId: before, afterId: after }), 200, headers);
      }
      if (view === 'raw') {
        const id = intParam(q.get('id'));
        if (!id) return fail(400, 'id is required');
        return jsonResponse(await svc.getRawReport({ ...common, userId, reportId: id, kind: q.get('kind') || 'report' }), 200, headers);
      }
      return fail(400, 'Unknown view');
    }

    const body = (await readJson(request)) || {};
    switch (body.action) {
      case 'save-key': return jsonResponse({ settings: await svc.saveApiKey({ ...common, userId, apiKey: body.apiKey }) }, 200, headers);
      case 'test-key': return jsonResponse({ settings: await svc.testConnection({ ...common, userId }) }, 200, headers);
      case 'start': {
        if (!body.projectId || typeof body.projectId !== 'string') return fail(400, 'projectId is required');
        const result = await svc.startAnalysis({
          ...common, userId, projectId: body.projectId, url: typeof body.url === 'string' ? body.url : undefined,
          location: typeof body.location === 'string' ? body.location : undefined, browser: typeof body.browser === 'string' ? body.browser : undefined,
        });
        return jsonResponse(result, result.reused ? 200 : 202, headers);
      }
      case 'poll': {
        const testId = intParam(body.testId);
        if (!testId) return fail(400, 'testId is required');
        return jsonResponse({ test: await svc.advanceTest({ ...common, userId, testRowId: testId }) }, 200, headers);
      }
      case 'reconcile': {
        if (!body.projectId || typeof body.projectId !== 'string') return fail(400, 'projectId is required');
        return jsonResponse({ tests: await svc.reconcile({ ...common, userId, projectId: body.projectId }) }, 200, headers);
      }
      case 'ai-summary': {
        const reportId = intParam(body.reportId);
        if (!reportId) return fail(400, 'reportId is required');
        return jsonResponse({ summary: await (deps.generateAiSummary || generateAiSummary)({ db, env, userId, reportId }) }, 200, headers);
      }
      default: return fail(400, 'Unknown action');
    }
  } catch (error) {
    const e = service.friendly(error);
    const status = Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 500;
    const known = e instanceof service.GtmetrixServiceError || e instanceof StudioError;
    if (status >= 500 && !known) {
      console.error('[gtmetrix] request failed:', String(error?.message || '').replace(/Basic\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(500, 'Internal server error');
    }
    return fail(status, String(e.message || 'Request failed'), e.code ? { code: e.code } : {});
  }
}

export const onRequest = (context) => handleGtmetrixRequest(context);
