// POST /api/seo/research { projectId, keyword, text | url, sourceType?, sourceRef?, sessionId?, options? }
//      -> analyses the text with the NLP service (spaCy + NLTK + Hugging Face) and stores everything. Idempotent: the same
//         text in the same session returns the stored analysis (reused: true). Without sessionId a new session is created.
// GET  /api/seo/research?projectId=&sessionId=[&view=overview|ngrams|entities|result][&analysisId=&type=&limit=&offset=]
// Session auth; ownership via user_projects; a foreign or unknown project/session is a 404.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert } from '../../_lib/studio-access.js';
import { defaultDb as studioDb } from '../../_lib/studio-store.js';
import { fetchPageHtml } from '../../_lib/content-fetch.js';
import { analyzeViaNlp } from '../../_lib/nlp-client.js';
import * as store from '../../_lib/seo-intel-store.js';

const MAX_TEXT = 200_000;

export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>|<br\s*\/?>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/(\.\s*){2,}/g, '. ')
    .replace(/\s+/g, ' ').trim();
}

export async function handleSeoResearchRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  const db = deps.db || store.defaultDb;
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
    await (deps.assertProjectAccess || realAssert)(deps.studioDb || studioDb, userId, projectId);

    if (request.method === 'GET') {
      const sessionId = Number(url.searchParams.get('sessionId'));
      if (!Number.isInteger(sessionId) || sessionId <= 0) return fail(400, 'sessionId is required');
      const session = await store.getSession(db, { userId, projectId, sessionId });
      if (!session) return fail(404, 'Research session not found');
      const view = url.searchParams.get('view') || 'overview';
      const analysisId = Number(url.searchParams.get('analysisId')) || null;
      const page = { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') };
      if (view === 'overview') return jsonResponse({ session, analyses: await store.listAnalyses(db, { userId, projectId, sessionId }) }, 200, headers);
      if (view === 'ngrams') return jsonResponse({ ngrams: await store.listNgrams(db, { sessionId, analysisId, type: url.searchParams.get('type'), ...page }) }, 200, headers);
      if (view === 'entities') return jsonResponse({ entities: await store.listEntities(db, { sessionId, analysisId, ...page }) }, 200, headers);
      if (view === 'result') {
        if (!analysisId) return fail(400, 'analysisId is required');
        const row = await store.getAnalysisResults(db, { userId, projectId, analysisId });
        if (!row || Number(row.session_id) !== sessionId) return fail(404, 'Analysis not found');
        return jsonResponse({ analysis: row }, 200, headers);
      }
      return fail(400, 'Unknown view');
    }

    const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
    if (!keyword || keyword.length > 255) return fail(400, 'keyword is required (max 255 characters)');
    let text = typeof body.text === 'string' ? body.text : '';
    let sourceRef = typeof body.sourceRef === 'string' ? body.sourceRef : null;
    if (!text.trim() && typeof body.url === 'string' && body.url.trim()) {
      text = htmlToText(await (deps.fetchHtml || fetchPageHtml)(body.url.trim()));
      sourceRef = sourceRef || body.url.trim();
    }
    if (!text.trim()) return fail(400, 'Provide text or a url with readable content');
    if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
    const options = body.options && typeof body.options === 'object' && !Array.isArray(body.options) ? body.options : {};

    let sessionId = Number(body.sessionId) || null;
    const created = !sessionId;
    if (sessionId) {
      if (!(await store.getSession(db, { userId, projectId, sessionId }))) return fail(404, 'Research session not found');
    } else {
      sessionId = await store.createSession(db, { userId, projectId, keyword, url: typeof body.url === 'string' ? body.url : null, config: options });
    }
    const nlp = deps.nlp || ((t, o) => analyzeViaNlp(t, { ...o, env }));
    const analysis = await store.analyzeAndStore(db, { userId, projectId, sessionId, sourceType: body.sourceType || 'text', sourceRef, text, keyword, options, nlp });
    const status = await store.finishSession(db, sessionId);
    return jsonResponse({ sessionId, sessionStatus: status, created, analysis }, analysis.status === 'completed' ? 200 : 502, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[seo-research] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, 'Internal server error');
    }
    return fail(status, String(error.message || 'Request failed'));
  }
}

export const onRequest = (context) => handleSeoResearchRequest(context);
