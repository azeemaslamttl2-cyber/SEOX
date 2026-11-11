// GET  /api/studio/prompts?projectId=            -> { prompts: [latest version per topic: title, topic, parent, primaryKeyword, version, status, createdAt, article] } (no prompt_text)
// GET  /api/studio/prompts?projectId=&id=        -> { prompt (with promptText + structured), versions: [...], article }
// PUT  /api/studio/prompts?projectId=            { id, promptText?, structured? } -> NEW version (source=user); existing versions are never mutated
// POST /api/studio/prompts?projectId=            { action: 'approve', id } | { action: 'regenerate', topicId } | { action: 'compare', a, b } | { action: 'generate-article', id }
// Session auth; project ownership via user_projects (foreign / unknown project, prompt or topic -> 404); invalid input -> 400.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { defaultDb } from '../../_lib/studio-store.js';
import { getStudioSettings } from '../../_lib/studio-settings.js';
import { loadTopicRows } from '../../_lib/studio-topics.js';
import {
  loadPrompt, loadPromptVersions, createUserVersion, approveAndQueueArticle, requestPromptRegeneration, comparePromptTexts
} from '../../_lib/studio-prompts.js';
import '../../_lib/studio-handlers.js';

const MAX_PROMPT_BODY = 60000;
const jsonOf = (v, fallback) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) ?? fallback; } catch { return fallback; } };
const iso = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v).includes('T') ? v : `${String(v).replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const toId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

function presentVersion(row) {
  const meta = jsonOf(row.structured, {}).meta || {};
  return {
    id: Number(row.id), topicId: Number(row.topic_id), version: Number(row.version), status: row.status, source: meta.source || 'ai',
    title: meta.title || '', createdAt: iso(row.created_at), approvedAt: iso(row.approved_at), editedBy: meta.editedBy ?? null, researchHash: row.research_hash || null
  };
}

function presentArticle(article) {
  return article ? { id: article.id, status: article.status, promptId: article.prompt_id == null ? null : Number(article.prompt_id) } : null;
}

async function articlesByTopic(db, userId, projectId) {
  let rows = [];
  try { rows = (await db.query('SELECT id, topic_id, prompt_id, status FROM studio_articles WHERE user_id = ? AND project_id = ?', [userId, projectId])) || []; } catch { rows = []; }
  return new Map(rows.map((r) => [Number(r.topic_id), r]));
}

export async function handleStudioPromptsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, PUT, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
  try {
    if (!['GET', 'PUT', 'POST'].includes(request.method)) return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const url = new URL(request.url);
    let body = {};
    if (request.method !== 'GET') {
      body = (await readJson(request)) || {};
      if (typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Body must be a JSON object');
    }
    const projectId = url.searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);

    const settingsOf = () => (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db });
    const mustLoad = async (rawId, label = 'id') => {
      const id = toId(rawId);
      if (!id) return { error: fail(400, `${label} is required`) };
      const row = await loadPrompt(db, userId, projectId, id);
      return row ? { row } : { error: fail(404, 'Prompt not found') };
    };

    if (request.method === 'GET') {
      const rawId = url.searchParams.get('id');
      const articles = await articlesByTopic(db, userId, projectId);
      if (rawId !== null) {
        const { row, error } = await mustLoad(rawId);
        if (error) return error;
        const versions = await loadPromptVersions(db, userId, projectId, row.topic_id);
        return jsonResponse({
          prompt: { ...presentVersion(row), promptText: row.prompt_text, structured: jsonOf(row.structured, {}) },
          versions: versions.map(presentVersion),
          article: presentArticle(articles.get(Number(row.topic_id)))
        }, 200, headers);
      }
      const topics = await loadTopicRows(db, userId, projectId);
      const byId = new Map(topics.map((t) => [Number(t.id), t]));
      const rows = (await db.query('SELECT * FROM studio_prompts WHERE user_id = ? AND project_id = ?', [userId, projectId])) || [];
      const latest = new Map();
      const counts = new Map();
      for (const r of rows) {
        const tid = Number(r.topic_id);
        counts.set(tid, (counts.get(tid) || 0) + 1);
        const cur = latest.get(tid);
        if (!cur || Number(r.version) > Number(cur.version)) latest.set(tid, r);
      }
      const prompts = [...latest.values()].map((r) => {
        const t = byId.get(Number(r.topic_id));
        const parent = t?.parent_id != null ? byId.get(Number(t.parent_id)) : null;
        return {
          ...presentVersion(r), versionCount: counts.get(Number(r.topic_id)) || 1,
          topic: t ? { id: Number(t.id), name: t.name, kind: t.kind } : null,
          parent: parent ? { id: Number(parent.id), name: parent.name } : null,
          primaryKeyword: t?.primary_keyword || '',
          article: presentArticle(articles.get(Number(r.topic_id)))
        };
      }).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      return jsonResponse({ prompts }, 200, headers);
    }

    if (request.method === 'PUT') {
      const { row, error } = await mustLoad(body.id);
      if (error) return error;
      if (body.promptText === undefined && body.structured === undefined) return fail(400, 'promptText or structured is required');
      if (body.promptText !== undefined && (typeof body.promptText !== 'string' || !body.promptText.trim() || body.promptText.length > MAX_PROMPT_BODY)) return fail(400, 'promptText must be a non-empty string');
      if (body.structured !== undefined && (body.structured === null || typeof body.structured !== 'object' || Array.isArray(body.structured))) return fail(400, 'structured must be an object');
      const res = await createUserVersion({ db, userId, projectId, base: row, promptText: body.promptText, structured: body.structured, settings: await settingsOf() });
      if (!res.ok) return fail(res.status, 'Prompt did not pass validation', { errors: res.errors });
      return jsonResponse({ id: res.id, version: res.version, status: res.status, source: 'user' }, 201, headers);
    }

    // POST
    const action = body.action;
    if (action === 'approve' || action === 'generate-article') {
      const { row, error } = await mustLoad(body.id);
      if (error) return error;
      const res = await approveAndQueueArticle({ db, userId, projectId, row, queue: action === 'generate-article' });
      if (!res.ok) return fail(res.status || 409, res.reason);
      if (action === 'approve') return jsonResponse({ id: Number(row.id), status: 'approved', already: res.already }, 200, headers);
      if (!res.articleQueued) return fail(409, `Prompt approved, but the article job was not started: ${res.articleReason}`, { approved: true });
      return jsonResponse({ id: Number(row.id), status: 'approved', articleQueued: true }, 202, headers);
    }
    if (action === 'regenerate') {
      const topicId = toId(body.topicId);
      if (!topicId) return fail(400, 'topicId is required');
      const res = await requestPromptRegeneration({ db, userId, projectId, topicId });
      if (!res.ok) return fail(res.status, res.reason);
      return jsonResponse({ queued: true, runId: res.runId }, 202, headers);
    }
    if (action === 'compare') {
      const ia = toId(body.a);
      const ib = toId(body.b);
      if (!ia || !ib) return fail(400, 'a and b (prompt ids) are required');
      const [ra, rb] = [await loadPrompt(db, userId, projectId, ia), await loadPrompt(db, userId, projectId, ib)];
      if (!ra || !rb) return fail(404, 'Prompt not found');
      if (Number(ra.topic_id) !== Number(rb.topic_id)) return fail(400, 'Only versions of the same topic can be compared');
      return jsonResponse({ a: presentVersion(ra), b: presentVersion(rb), ...comparePromptTexts(ra.prompt_text, rb.prompt_text) }, 200, headers);
    }
    return fail(400, 'Unknown action');
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-prompts] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioPromptsRequest(context);
