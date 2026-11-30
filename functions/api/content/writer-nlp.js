// Content Writer NLP research (spaCy + NLTK + Hugging Face), stored per article.
//
// POST /api/content/writer-nlp
//   { action: "extract",  projectId, articleId, keyword, sources: [{ url, text }], force? }  start (or reuse) an extraction
//   { action: "coverage", projectId, articleId, text }                                        what the article is still missing
//   { action: "diagnostics" }                                                                  admin: real sample extraction
// GET  /api/content/writer-nlp?projectId=&articleId=[&history=1]                             latest results + status
//
// "extract" returns at once; the work runs in the background (per-page progress) and the client polls the GET.
// Session auth; project ownership via user_projects (a foreign/unknown project is a 404), like /api/seo/research.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert } from '../../_lib/studio-access.js';
import { defaultDb as studioDb } from '../../_lib/studio-store.js';
import * as store from '../../_lib/seo-intel-store.js';
import { computeCoverage, getWriterResults, startWriterExtraction } from '../../_lib/writer-nlp.js';
import { runNlpDiagnostics } from '../../_lib/nlp-diagnostics.js';

export async function onRequest({ request, env }, deps = {}) {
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

    if (request.method === 'POST' && body.action === 'diagnostics') {
      if (!user.admin) return fail(403, 'You do not have admin access.');
      return jsonResponse(await (deps.runNlpDiagnostics || runNlpDiagnostics)({ env, db }), 200, headers);
    }

    const projectId = url.searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    const articleId = url.searchParams.get('articleId') || body.articleId;
    if (!articleId || typeof articleId !== 'string' || articleId.length > 64) return fail(400, 'articleId is required (max 64 characters)');
    await (deps.assertProjectAccess || realAssert)(deps.studioDb || studioDb, userId, projectId);

    if (request.method === 'GET') {
      return jsonResponse(await getWriterResults(db, { userId, projectId, articleId, history: url.searchParams.get('history') === '1' }), 200, headers);
    }

    if (body.action === 'extract') {
      const run = await startWriterExtraction(db, {
        userId, projectId, articleId, keyword: body.keyword, sources: body.sources, force: body.force === true, env, deps: deps.run || {},
      });
      return jsonResponse(run, 202, headers);
    }

    if (body.action === 'coverage') {
      const text = typeof body.text === 'string' ? body.text.slice(0, 200_000) : '';
      if (!text.trim()) return fail(400, 'text is required');
      const latest = await getWriterResults(db, { userId, projectId, articleId });
      if (!latest.results) return fail(409, 'Run the NLP extraction for this article first.');
      return jsonResponse({ version: latest.version, status: latest.status, coverage: computeCoverage(latest.results, text) }, 200, headers);
    }

    return fail(400, 'Unknown action');
  } catch (error) {
    return fail(error?.status || 500, error?.status && error.status < 500 ? error.message : 'NLP research request failed');
  }
}
