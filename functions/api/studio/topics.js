// GET  /api/studio/topics?projectId=[&tree=1]  -> { topics: [...] } (flat) or { tree: [main + children], counts } with per-topic stage statuses
// PUT  /api/studio/topics?projectId=  { id, approval?, priority?, plannedDate?, name?, description?, intent?, audience?, contentType?, recommendedAction?, secondaryKeywords? }
// POST /api/studio/topics?projectId=  { action: 'bulk', ids: [...], approval } | { action: 'rediscover' }
// Session auth; project ownership via user_projects (foreign / unknown project or topic -> 404); invalid input -> 400.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import * as realTopics from '../../_lib/studio-topics.js';
import { defaultDb, toSqlUtc } from '../../_lib/studio-store.js';
import '../../_lib/studio-handlers.js';

const APPROVALS = ['proposed', 'approved', 'rejected'];
const INTENTS = ['informational', 'commercial', 'transactional', 'navigational', 'mixed'];
const ACTIONS = ['create', 'optimize', 'refresh', 'consolidate', 'review_cannibalization'];
const MAX_BULK = 200;
const SEMANTIC_TOOLS = 7;

const jsonOf = (v, fallback) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) ?? fallback; } catch { return fallback; } };
const dateOnly = (v) => {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const inList = (ids) => ids.map(() => '?').join(', ');

export function presentTopic(row, statuses = {}) {
  const coverage = jsonOf(row.coverage, {});
  return {
    id: Number(row.id), parentId: row.parent_id == null ? null : Number(row.parent_id), kind: row.kind, name: row.name, slug: row.slug || null,
    description: row.description || '', primaryKeyword: row.primary_keyword || '',
    secondaryKeywords: jsonOf(row.secondary_keywords, []), relatedQueries: jsonOf(row.related_queries, []),
    intent: row.intent || null, audience: row.audience || null, businessRelevance: row.business_relevance || null,
    opportunity: jsonOf(row.opportunity, {}), coverage, contentType: row.content_type || null,
    priority: Number(row.priority) || 0, recommendedAction: row.recommended_action, approval: row.approval,
    plannedDate: dateOnly(row.planned_date), userEdited: Array.isArray(coverage.user_edited) ? coverage.user_edited : [],
    updatedAt: row.updated_at ?? null, statuses
  };
}

/** Per-topic derived stage statuses from the real tables (simple IN-list queries, no joins, no JSON ordering). */
export async function loadStatuses(db, userId, projectId, topicIds) {
  const out = new Map(topicIds.map((id) => [id, { research: 'none', semantic: 'none', prompt: 'none', article: 'none', articleId: null, articleStatus: null, score: null, publishing: 'none' }]));
  if (!topicIds.length) return out;
  const marks = inList(topicIds);
  const scoped = [userId, projectId];

  for (const r of (await db.query(`SELECT topic_id, status FROM studio_topic_research WHERE topic_id IN (${marks})`, topicIds)) || []) {
    out.get(Number(r.topic_id)).research = r.status || 'pending';
  }

  const tools = new Map();
  for (const r of (await db.query(`SELECT topic_id, tool, status FROM studio_semantic_results WHERE topic_id IN (${marks})`, topicIds)) || []) {
    const list = tools.get(Number(r.topic_id)) || [];
    list.push(r.status);
    tools.set(Number(r.topic_id), list);
  }
  for (const [id, list] of tools) {
    out.get(id).semantic = list.some((s) => s === 'failed') ? 'failed'
      : list.length >= SEMANTIC_TOOLS && list.every((s) => s === 'done') ? 'done' : list.every((s) => s === 'done') ? 'partial' : 'running';
  }

  const promptRank = { approved: 3, generated: 2 };
  for (const r of (await db.query(`SELECT topic_id, status FROM studio_prompts WHERE topic_id IN (${marks}) AND user_id = ? AND project_id = ?`, [...topicIds, ...scoped])) || []) {
    const cur = out.get(Number(r.topic_id));
    if ((promptRank[r.status] || 0) > (promptRank[cur.prompt] || 0)) cur.prompt = r.status;
  }

  const articleOf = new Map();
  const articles = (await db.query(`SELECT id, topic_id, status, score FROM studio_articles WHERE topic_id IN (${marks}) AND user_id = ? AND project_id = ?`, [...topicIds, ...scoped])) || [];
  for (const a of articles) {
    const cur = out.get(Number(a.topic_id));
    cur.article = a.status;
    cur.articleStatus = a.status;
    cur.articleId = a.id;
    cur.score = a.score == null ? null : Number(a.score);
    articleOf.set(String(a.id), Number(a.topic_id));
  }
  if (articleOf.size) {
    const ids = [...articleOf.keys()];
    const rank = { published: 4, draft_saved: 3, error: 2, pending: 1 };
    for (const p of (await db.query(`SELECT article_id, status FROM studio_publications WHERE article_id IN (${inList(ids)}) AND user_id = ? AND project_id = ?`, [...ids, ...scoped])) || []) {
      const cur = out.get(articleOf.get(String(p.article_id)));
      if (cur && (rank[p.status] || 0) > (rank[cur.publishing] || 0)) cur.publishing = p.status;
    }
  }
  return out;
}

const byPriority = (a, b) => b.priority - a.priority || a.id - b.id;

export function buildTree(topics) {
  const ids = new Set(topics.map((t) => t.id));
  const children = new Map();
  for (const t of topics) {
    if (t.kind === 'supporting' && t.parentId != null && ids.has(t.parentId)) {
      children.set(t.parentId, [...(children.get(t.parentId) || []), t]);
    }
  }
  return topics
    .filter((t) => !(t.kind === 'supporting' && t.parentId != null && ids.has(t.parentId)))
    .sort(byPriority)
    .map((t) => ({ ...t, children: (children.get(t.id) || []).sort(byPriority) }));
}

/** Validates a PUT body; returns { ok, patch (column-ready by API field), errors }. */
export function validateTopicPatch(body) {
  const errors = [];
  const patch = {};
  const text = (key, max, { nullable = false, allowEmpty = false } = {}) => {
    if (!(key in body)) return;
    const v = body[key];
    if (v == null && nullable) { patch[key] = null; return; }
    if (typeof v !== 'string') { errors.push(`${key} must be a string`); return; }
    const t = v.replace(/\s+/g, ' ').trim();
    if (!t && !allowEmpty) { errors.push(`${key} must not be empty`); return; }
    if (t.length > max) { errors.push(`${key} must be at most ${max} characters`); return; }
    patch[key] = t;
  };
  if ('approval' in body) {
    if (!APPROVALS.includes(body.approval)) errors.push(`approval must be one of ${APPROVALS.join(', ')}`);
    else patch.approval = body.approval;
  }
  if ('priority' in body) {
    if (!Number.isInteger(body.priority) || body.priority < 0 || body.priority > 100) errors.push('priority must be an integer between 0 and 100');
    else patch.priority = body.priority;
  }
  if ('plannedDate' in body) {
    const v = body.plannedDate;
    if (v === null) patch.plannedDate = null;
    else if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
      errors.push('plannedDate must be a YYYY-MM-DD date or null');
    } else patch.plannedDate = v;
  }
  text('name', 255);
  text('description', 4000, { allowEmpty: true });
  text('audience', 255, { nullable: true, allowEmpty: true });
  text('contentType', 48, { nullable: true, allowEmpty: true });
  if ('intent' in body) {
    if (body.intent !== null && !INTENTS.includes(body.intent)) errors.push(`intent must be one of ${INTENTS.join(', ')}`);
    else patch.intent = body.intent;
  }
  if ('recommendedAction' in body) {
    if (!ACTIONS.includes(body.recommendedAction)) errors.push(`recommendedAction must be one of ${ACTIONS.join(', ')}`);
    else patch.recommendedAction = body.recommendedAction;
  }
  if ('secondaryKeywords' in body) {
    const v = body.secondaryKeywords;
    if (!Array.isArray(v) || v.length > 20 || v.some((s) => typeof s !== 'string' || !s.trim() || s.length > 200)) errors.push('secondaryKeywords must be an array of up to 20 non-empty strings');
    else patch.secondaryKeywords = v.map((s) => s.trim());
  }
  const known = new Set(['id', 'projectId', 'approval', 'priority', 'plannedDate', 'name', 'description', 'audience', 'contentType', 'intent', 'recommendedAction', 'secondaryKeywords']);
  for (const k of Object.keys(body)) if (!known.has(k)) errors.push(`${k} is not an editable field`);
  if (!Object.keys(patch).length && !errors.length) errors.push('Nothing to update');
  return errors.length ? { ok: false, errors } : { ok: true, patch };
}

export async function handleStudioTopicsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, PUT, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
  const lib = { ...realTopics, ...(deps.topics || {}) };
  const assertAccess = deps.assertProjectAccess || realAssert;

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
    await assertAccess(db, userId, projectId);

    if (request.method === 'GET') {
      const rows = await lib.loadTopicRows(db, userId, projectId);
      const statuses = await loadStatuses(db, userId, projectId, rows.map((r) => Number(r.id)));
      const topics = rows.map((r) => presentTopic(r, statuses.get(Number(r.id))));
      const counts = {
        main: topics.filter((t) => t.kind === 'main').length, supporting: topics.filter((t) => t.kind === 'supporting').length,
        proposed: topics.filter((t) => t.approval === 'proposed').length, approved: topics.filter((t) => t.approval === 'approved').length,
        rejected: topics.filter((t) => t.approval === 'rejected').length
      };
      if (url.searchParams.get('tree') === '1') return jsonResponse({ tree: buildTree(topics), counts }, 200, headers);
      return jsonResponse({ topics: topics.sort(byPriority), counts }, 200, headers);
    }

    if (request.method === 'PUT') {
      const id = body.id;
      if (!Number.isInteger(id) || id <= 0) return fail(400, 'id must be a positive integer');
      const check = validateTopicPatch(body);
      if (!check.ok) return fail(400, 'Invalid topic update', { errors: check.errors });
      const rows = await lib.loadTopicRows(db, userId, projectId);
      const row = rows.find((r) => Number(r.id) === id);
      if (!row) return fail(404, 'Topic not found');
      const { patch } = check;

      const sets = [];
      const vals = [];
      const edited = new Set(Array.isArray(row.coverage?.user_edited) ? row.coverage.user_edited : []);
      for (const [field, column] of Object.entries(lib.EDITABLE_TOPIC_FIELDS)) {
        if (!(field in patch)) continue;
        sets.push(`${column} = ?`);
        vals.push(field === 'secondaryKeywords' ? JSON.stringify(patch[field]) : patch[field]);
        edited.add(field);
      }
      if ('plannedDate' in patch) { sets.push('planned_date = ?'); vals.push(patch.plannedDate); }
      if (edited.size && sets.some((s) => !s.startsWith('planned_date'))) {
        sets.push('coverage = ?');
        vals.push(JSON.stringify({ ...(row.coverage || {}), user_edited: [...edited] }));
      }
      if (sets.length) {
        sets.push('updated_at = ?'); vals.push(toSqlUtc(new Date()));
        await db.update(`UPDATE studio_topics SET ${sets.join(', ')} WHERE id = ? AND user_id = ? AND project_id = ?`, [...vals, id, userId, projectId]);
      }
      let enqueued = 0;
      if (patch.approval) {
        const res = await lib.setTopicsApproval({ db, userId, projectId, ids: [id], approval: patch.approval });
        enqueued = res.enqueued;
      }
      const fresh = (await lib.loadTopicRows(db, userId, projectId)).find((r) => Number(r.id) === id);
      const statuses = await loadStatuses(db, userId, projectId, [id]);
      return jsonResponse({ topic: presentTopic(fresh, statuses.get(id)), enqueued }, 200, headers);
    }

    // POST
    if (body.action === 'bulk') {
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > MAX_BULK || body.ids.some((i) => !Number.isInteger(i) || i <= 0)) {
        return fail(400, `ids must be an array of 1-${MAX_BULK} positive integers`);
      }
      if (!APPROVALS.includes(body.approval)) return fail(400, `approval must be one of ${APPROVALS.join(', ')}`);
      const res = await lib.setTopicsApproval({ db, userId, projectId, ids: body.ids, approval: body.approval });
      if (!res.ids.length) return fail(404, 'Topics not found');
      return jsonResponse({ updated: res.updated, matched: res.ids.length, enqueued: res.enqueued }, 200, headers);
    }
    if (body.action === 'rediscover') {
      const res = await lib.enqueueRediscovery({ db, userId, projectId });
      if (!res.ok) return fail(409, res.reason);
      return jsonResponse({ queued: true, runId: res.runId }, 202, headers);
    }
    return fail(400, 'Unknown action');
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-topics] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioTopicsRequest(context);
