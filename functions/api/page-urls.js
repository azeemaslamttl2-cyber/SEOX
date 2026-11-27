// Discovered-page registry API (Site Audit -> On-Page Analyzer). One route, action based:
//   GET  ?projectId=&view=list&page&pageSize&q&type&analysis&indexability&status&sort&dir -> { items,total,page,pageSize,summary }
//   GET  ?projectId=&view=summary|progress                      -> { summary }
//   GET  ?projectId=&view=page&pageUrlId=                       -> { page, latestReport }
//   GET  ?projectId=&view=reports&pageUrlId=                    -> { reports }   (history, newest first)
//   GET  ?projectId=&view=report&reportId=                      -> { report }
//   POST { projectId, action:'sync', auditId, siteUrl, rows, finalize }   -> upsert discovered pages (never deletes)
//   POST { projectId, action:'claim', pageUrlIds }              -> { claimed }  (duplicate-job guard)
//   POST { projectId, action:'report', pageUrlId | url, result, keyword, auditId } -> new history row
//   POST { projectId, action:'fail', pageUrlIds }               -> mark analysis failed
// Every call requires a session and only touches projects owned by the caller.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { verifyAccessToken as realVerify } from '../_lib/mysql-storage.js';
import * as realStore from '../_lib/page-urls-store.js';

const MAX_ROWS_PER_REQUEST = 1000;

export async function handlePageUrlsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const store = { ...realStore, ...(deps.store || {}) };
  const verify = deps.verifyAccessToken || realVerify;
  const fail = (status, error) => jsonResponse({ error }, status, headers);

  try {
    const decoded = await verify(request, env);
    const userId = decoded.uid;
    const q = new URL(request.url).searchParams;

    let body = null;
    if (request.method === 'POST') body = (await readJson(request)) || {};
    else if (request.method !== 'GET') return fail(405, 'Method not allowed');

    const projectId = String((body ? body.projectId : q.get('projectId')) || '');
    if (!projectId || projectId.length > 255) return fail(400, 'projectId is required');
    const project = await store.getOwnedProject(userId, projectId);
    if (!project) return fail(404, 'Project not found');

    if (request.method === 'GET') {
      const view = q.get('view') || 'list';
      if (view === 'list') {
        const [listing, summary] = await Promise.all([
          store.listPages(userId, projectId, {
            page: q.get('page'), pageSize: q.get('pageSize'), q: q.get('q'), type: q.get('type'),
            analysis: q.get('analysis'), indexability: q.get('indexability'), status: q.get('status'),
            sort: q.get('sort'), dir: q.get('dir')
          }),
          store.pageSummary(userId, projectId)
        ]);
        return jsonResponse({ ...listing, summary }, 200, headers);
      }
      if (view === 'summary' || view === 'progress') {
        return jsonResponse({ summary: await store.pageSummary(userId, projectId) }, 200, headers);
      }
      if (view === 'page') {
        const page = await store.getPage(userId, projectId, q.get('pageUrlId'));
        if (!page) return fail(404, 'Page not found');
        const latestReport = page.latestReportId ? await store.getReport(userId, projectId, page.latestReportId) : null;
        return jsonResponse({ page, latestReport }, 200, headers);
      }
      if (view === 'reports') {
        const page = await store.getPage(userId, projectId, q.get('pageUrlId'));
        if (!page) return fail(404, 'Page not found');
        return jsonResponse({ page, reports: await store.listReports(userId, projectId, page.id) }, 200, headers);
      }
      if (view === 'report') {
        const report = await store.getReport(userId, projectId, q.get('reportId'));
        if (!report) return fail(404, 'Report not found');
        return jsonResponse({ report }, 200, headers);
      }
      return fail(400, 'Unknown view');
    }

    const action = body.action;
    if (action === 'sync') {
      const rows = Array.isArray(body.rows) ? body.rows : null;
      if (!rows) return fail(400, 'rows must be an array');
      if (rows.length > MAX_ROWS_PER_REQUEST) return fail(413, `At most ${MAX_ROWS_PER_REQUEST} rows per request`);
      const auditId = String(body.auditId || '').slice(0, 64);
      if (!auditId) return fail(400, 'auditId is required');
      const siteUrl = project.full_url || project.domain || '';
      const sitemapKeys = new Set();
      for (const r of rows) {
        if (/xml/i.test(String(r?.contentType || '')) && Array.isArray(r.links)) {
          for (const l of r.links) {
            const k = store.pageKey(typeof l === 'string' ? l : l?.url);
            if (k) sitemapKeys.add(k);
          }
        }
      }
      const records = [];
      const aliases = [];
      let skipped = 0;
      for (const r of rows) {
        const rec = store.toPageRecord(r, { sitemapKeys });
        if (!rec || !store.hostAllowed(rec.url, siteUrl, project.scope)) { skipped += 1; continue; }
        // Redirects and shortlinks are not pages: the page they lead to has its own crawl row.
        const target = store.aliasTarget(r);
        if (target) aliases.push([rec.url, target]);
        else if (rec.status >= 300 && rec.status < 400) skipped += 1;
        else records.push(rec);
      }
      for (const [from, to] of aliases) await store.applyRedirect(userId, projectId, from, to, siteUrl);
      const result = await store.upsertDiscoveredPages(userId, projectId, siteUrl, auditId, records);
      const unseen = body.finalize === true ? await store.markUnseenPages(userId, projectId, auditId) : 0;
      return jsonResponse({ ok: true, ...result, skipped, unseen, summary: await store.pageSummary(userId, projectId) }, 200, headers);
    }
    if (action === 'claim') {
      const claimed = await store.claimPages(userId, projectId, body.pageUrlIds);
      return jsonResponse({ claimed }, 200, headers);
    }
    if (action === 'fail') {
      const updated = await store.setAnalysisFailed(userId, projectId, body.pageUrlIds);
      return jsonResponse({ ok: true, updated }, 200, headers);
    }
    if (action === 'report') {
      let page = body.pageUrlId ? await store.getPage(userId, projectId, body.pageUrlId) : null;
      if (!page && body.url) {
        // A URL typed by hand: register it (same host rules as the audit) so it gets history too.
        const siteUrl = project.full_url || project.domain || '';
        const rec = store.toPageRecord({ url: body.url, status: body.result?.status || 200, contentType: 'text/html' });
        if (!rec || !store.hostAllowed(rec.url, siteUrl, project.scope)) return fail(400, 'URL does not belong to this project');
        rec.source = 'manual';
        const existing = await store.findPageByUrl(userId, projectId, rec.url);
        if (!existing) await store.upsertDiscoveredPages(userId, projectId, siteUrl, '', [rec]);
        page = existing || (await store.findPageByUrl(userId, projectId, rec.url));
      }
      if (!page) return fail(404, 'Page not found');
      if (body.pageUrlId && body.url && store.pageHash(body.url) !== store.pageHash(page.url)) {
        return fail(400, 'url does not match the selected page');
      }
      const saved = await store.saveReport(userId, projectId, page.id, body);
      return jsonResponse({ ok: true, pageUrlId: page.id, ...saved }, 200, headers);
    }
    return fail(400, 'Unknown action');
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('[page-urls] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
    return jsonResponse({ error: status >= 500 ? 'Page URL request failed' : error.message }, status, headers);
  }
}

export const onRequest = (ctx, deps) => handlePageUrlsRequest(ctx, deps);
