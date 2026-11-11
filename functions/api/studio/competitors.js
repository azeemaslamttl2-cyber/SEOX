// GET /api/studio/competitors?projectId=&topicId=[&full=1]
//   -> { topicId, pages: [{ id, rank, domain, url, title, metaDescription, headings, faqs, wordCount, status, error, researchedAt }],
//        research: { status, error, summary, gaps, serp, researchedAt } | null }
// Page text is research-only and omitted unless full=1. Session auth; ownership via user_projects;
// foreign / unknown project or topic -> 404.

import { corsHeaders, emptyResponse, jsonResponse } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { defaultDb } from '../../_lib/studio-store.js';
import { loadTopic, loadCompetitorPages } from '../../_lib/studio-competitors.js';

const jsonOf = (v, fallback) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) ?? fallback; } catch { return fallback; } };
const iso = (v) => { if (!v) return null; const d = v instanceof Date ? v : new Date(String(v).includes('T') ? v : `${String(v).replace(' ', 'T')}Z`); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

export function presentPage(row, full = false) {
  return {
    id: Number(row.id), rank: row.serp_rank == null ? null : Number(row.serp_rank), domain: row.domain, url: row.url,
    title: row.title || '', metaDescription: row.meta_description || '', headings: row.headings || [], faqs: row.faqs || [],
    wordCount: Number(row.word_count) || 0, status: row.status, error: row.error || null, researchedAt: iso(row.researched_at),
    ...(full ? { text: row.content_text || '' } : {})
  };
}

export async function handleStudioCompetitorsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  const db = deps.db || defaultDb;
  try {
    if (request.method !== 'GET') return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const url = new URL(request.url);
    const projectId = url.searchParams.get('projectId');
    if (!projectId || projectId.length > 255) return fail(400, 'projectId is required');
    const topicId = Number(url.searchParams.get('topicId'));
    if (!Number.isInteger(topicId) || topicId <= 0) return fail(400, 'topicId is required');
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);
    if (!(await loadTopic(db, userId, projectId, topicId))) return fail(404, 'Topic not found');

    const full = url.searchParams.get('full') === '1';
    const pages = (await loadCompetitorPages(db, userId, projectId, topicId)).map((r) => presentPage(r, full));
    const r = await db.queryOne('SELECT * FROM studio_topic_research WHERE topic_id = ? LIMIT 1', [topicId]);
    const research = r ? {
      status: r.status, error: r.error || null, summary: jsonOf(r.summary, null), gaps: jsonOf(r.gaps, []),
      serp: jsonOf(r.serp, null), researchedAt: iso(r.researched_at)
    } : null;
    return jsonResponse({ topicId, pages, research }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-competitors] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioCompetitorsRequest(context);
