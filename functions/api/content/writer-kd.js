// Keyword difficulty for Content Writer articles. No AI.
//
// GET  /api/content/writer-kd?projectId=&articleId=             latest analysis
//      ...&history=1                                            earlier analyses (summaries)
//      ...&id=<n>                                               one earlier analysis
// POST /api/content/writer-kd { action: "analyze", projectId, articleId, keyword, country,
//                               competitorUrls, external?: { value, tool }, backlinks?: { urlOrDomain: n } }
//
// "analyze" returns at once; the work runs in the background and the client polls the GET. This is the only call that
// uses paid APIs. Session auth; project ownership as in writer-nlp.
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert } from '../../_lib/studio-access.js';
import { defaultDb as studioDb } from '../../_lib/studio-store.js';
import * as realStore from '../../_lib/kd-store.js';
import { runKdAnalysis as realRun } from '../../_lib/kd-analyze.js';
import { KD_COUNTRIES } from '../../../src/lib/writerKd.js';

const ARTICLE_ID = /^[A-Za-z0-9_.:-]{1,80}$/;

function cleanInput(body) {
  const urls = Array.isArray(body.competitorUrls) ? body.competitorUrls.filter((u) => typeof u === 'string' && u.length <= 1900).slice(0, 20) : [];
  const backlinks = {};
  for (const [key, value] of Object.entries(body.backlinks && typeof body.backlinks === 'object' ? body.backlinks : {}).slice(0, 500)) {
    if (key.length <= 1900 && Number.isFinite(value) && value >= 0) backlinks[key] = value;
  }
  const external = body.external && typeof body.external === 'object'
    ? { value: body.external.value, tool: String(body.external.tool || '').slice(0, 60) } : null;
  return { competitorUrls: urls, backlinks, external, updateDifficulty: body.updateDifficulty === true };
}

export async function onRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  const store = deps.store || realStore;
  const db = deps.db || realStore.defaultDb;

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
    const articleId = url.searchParams.get('articleId') || body.articleId;
    if (!articleId || typeof articleId !== 'string' || !ARTICLE_ID.test(articleId)) return fail(400, 'A valid articleId is required');
    await (deps.assertProjectAccess || realAssert)(deps.db || studioDb, userId, projectId);
    const key = { userId, projectId, articleId };

    if (request.method === 'GET') {
      if (url.searchParams.get('history') === '1') {
        const runs = await store.listRuns(db, key);
        return jsonResponse({ runs: runs.map(({ result, ...summary }) => summary) }, 200, headers);
      }
      const id = url.searchParams.get('id');
      return jsonResponse({ run: id ? await store.getRun(db, key, id) : await store.latestRun(db, key) }, 200, headers);
    }

    if (body.action !== 'analyze') return fail(400, 'Unknown action');
    const keyword = String(body.keyword || '').replace(/\s+/g, ' ').trim().slice(0, 255);
    if (!keyword) return fail(400, 'Enter the main keyword first.');
    const country = String(body.country || '');
    if (!KD_COUNTRIES.includes(country)) return fail(400, 'Choose a country from the list.');

    const project = await db.queryOne('SELECT full_url, domain FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]).catch(() => null);
    const started = await store.startRun(db, key, { keyword, country });
    if (!started.alreadyRunning) {
      const input = { ...cleanInput(body), userId, projectId, keyword, country, ownDomain: project?.domain || project?.full_url || '' };
      // Not awaited: fetching ten pages and the NLP step take longer than a request should.
      Promise.resolve()
        .then(() => (deps.runKdAnalysis || realRun)(input, { env, db }))
        .then((result) => store.finishRun(db, started.id, result))
        .catch((error) => {
          console.error('writer-kd analysis failed:', error?.message || error);
          return store.failRun(db, started.id, error?.message || 'The analysis failed.');
        })
        .catch((error) => console.error('writer-kd could not record a result:', error?.message || error));
    }
    return jsonResponse({ id: started.id, status: 'running' }, 202, headers);
  } catch (error) {
    return fail(error?.status || 500, error?.status && error.status < 500 ? error.message : 'Keyword difficulty request failed');
  }
}

export default onRequest;
