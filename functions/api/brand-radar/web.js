// GET /api/brand-radar/web?projectId=&brand=&domain=&competitors=a,b[&refresh=1]
//     -> non-AI web visibility from the project's saved crawl: rule-based brand and competitor mentions, topics, entities.
// GET /api/brand-radar/web?projectId=&view=status
//     -> which non-AI sources are connected and when each last collected (the "Non-AI Collection" list).
// Session auth; only the caller's own projects. Reads saved data; it never calls DataForSEO or any AI provider.

import { corsHeaders, emptyResponse, jsonResponse } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert } from '../../_lib/studio-access.js';
import { defaultDb as studioDb } from '../../_lib/studio-store.js';
import { toSqlUtc, fromSqlUtc } from '../../_lib/sync-store.js';
import { readLastSynced } from '../../_lib/keyword-intelligence.js';
import { extractEntitiesViaNlp } from '../../_lib/nlp-client.js';
import * as web from '../../_lib/brand-radar-web.js';

const FRESH_MS = 24 * 60 * 60 * 1000;
const iso = (value) => (value ? new Date(fromSqlUtc(value) ?? value).toISOString() : null);
const clean = (text, max = 120) => String(text || '').trim().slice(0, max);

export async function crawlStatus(db, userId, projectId) {
  const pages = await db.queryOne(
    "SELECT COUNT(*) AS n, MAX(last_crawled_at) AS last FROM project_crawl_pages WHERE user_id = ? AND project_id = ? AND state <> 'removed'",
    [userId, projectId],
  );
  const state = await db.queryOne('SELECT status, updated_at FROM project_crawl_state WHERE user_id = ? AND project_id = ?', [userId, projectId]);
  return { pages: Number(pages?.n || 0), lastCrawledAt: iso(pages?.last), cycleStatus: state?.status || null };
}

export async function buildStatus({ db, userId, projectId, env, nlp = extractEntitiesViaNlp }) {
  const [crawl, gscAt, nlpProbe] = await Promise.all([
    crawlStatus(db, userId, projectId).catch(() => null),
    readLastSynced(db, userId, projectId).catch(() => null),
    nlp('Brand Radar check. Zero Carbon installs solar panels in Pakistan.', { limit: 3, timeoutMs: 8000 }).catch(() => null),
  ]);
  const row = (id, label, status, detail, lastAt = null) => ({ id, label, status, detail, lastAt });
  return {
    sources: [
      crawl?.pages
        ? row('crawler', 'Website crawler', 'completed', `${crawl.pages.toLocaleString('en-US')} pages saved${crawl.cycleStatus && crawl.cycleStatus !== 'idle' ? `, crawl ${crawl.cycleStatus}` : ''}.`, crawl.lastCrawledAt)
        : row('crawler', 'Website crawler', 'no_data', 'No crawled pages are saved for this project yet. Run a crawl or a project sync.'),
      gscAt
        ? row('gsc', 'Google Search Console', 'completed', 'Search data is saved for this project.', iso(gscAt))
        : row('gsc', 'Google Search Console', 'not_connected', 'No Search Console data saved for this project. Connect Search Console for the project and run a sync.'),
      nlpProbe?.length
        ? row('nlp', 'NLP processing (spaCy / NLTK)', 'completed', `Service answered (${nlpProbe.engine || 'nlp'}).`)
        : row('nlp', 'NLP processing (spaCy / NLTK)', 'unavailable', 'The NLP service did not answer. Topics and mentions still work; named entities are unavailable.'),
    ],
  };
}

export async function handleBrandRadarWebRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  const db = deps.db || studioDb;
  try {
    if (request.method !== 'GET') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const q = new URL(request.url).searchParams;
    const projectId = q.get('projectId');
    if (!projectId || projectId.length > 255) return fail(400, 'projectId is required');
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);

    if (q.get('view') === 'status') return jsonResponse(await buildStatus({ db, userId, projectId, env, ...(deps.status || {}) }), 200, headers);

    const brand = clean(q.get('brand'));
    const domain = clean(q.get('domain'), 253);
    if (!brand && !domain) return fail(400, 'brand or domain is required');
    const competitors = clean(q.get('competitors'), 600).split(',').map((c) => c.trim()).filter(Boolean).slice(0, 9);
    const key = web.requestKey({ brand, domain, competitors });

    const stored = await web.getStoredResult(db, userId, projectId, key);
    const crawl = await crawlStatus(db, userId, projectId);
    const storedAt = stored ? new Date(fromSqlUtc(stored.computedAt) ?? stored.computedAt).getTime() : 0;
    const crawlAt = crawl.lastCrawledAt ? new Date(crawl.lastCrawledAt).getTime() : 0;
    const usable = stored && q.get('refresh') !== '1' && Date.now() - storedAt < FRESH_MS && storedAt >= crawlAt;
    if (usable) return jsonResponse({ ...stored.result, source: 'saved' }, 200, headers);

    const pages = await web.loadPages(db, userId, projectId);
    if (!pages.length) {
      // Nothing to analyse. Keep whatever was saved before rather than replacing it with an empty result.
      if (stored) return jsonResponse({ ...stored.result, source: 'saved', stale: true }, 200, headers);
      return jsonResponse({ empty: true, reason: 'no_crawl_data', message: 'No crawled pages are saved for this project yet, so there is nothing to analyse. Run a crawl or a project sync.' }, 200, headers);
    }
    const now = new Date();
    const result = await web.buildWebVisibility({ pages, brand: brand || domain, domain, competitors, now });
    await web.storeResult(db, userId, projectId, key, result, pages.length, now, toSqlUtc);
    return jsonResponse({ ...result, source: 'live' }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[brand-radar-web] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, 'Internal server error');
    }
    return fail(status, String(error.message || 'Request failed'));
  }
}

export const onRequest = (context) => handleBrandRadarWebRequest(context);
