// GET  /api/studio/calendar?projectId=&from=YYYY-MM-DD&to=YYYY-MM-DD   (span <= 366 days)
//      -> { from, to, today, items: [topics planned in range], unscheduled: [approved topics without a date], events: [...] }
// PUT  /api/studio/calendar  { projectId, topicId, plannedDate: 'YYYY-MM-DD'|null, priority?, force? }   reschedule / unschedule
// POST /api/studio/calendar  { action: 'auto-schedule', projectId, startDate, perWeek: 1..14 }
// Session auth; project ownership via user_projects (foreign / unknown project or topic -> 404); invalid input -> 400.
// All data comes from studio_topics / studio_articles / studio_publications rows (no JSON or TEXT sorting, no joins).

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { loadTopicRows as realLoadTopicRows } from '../../_lib/studio-topics.js';
import { defaultDb, toSqlUtc } from '../../_lib/studio-store.js';
import '../../_lib/studio-handlers.js';

export const MAX_SPAN_DAYS = 366;
export const MAX_YEARS = 2;
export const MAX_AUTO_SCHEDULE = 500;
const DAY_MS = 86400000;
const CONSOLIDATION_ACTIONS = ['consolidate', 'review_cannibalization'];
const GENERATED_STATUSES = ['optimizing', 'needs_review', 'draft', 'ready_to_publish', 'publishing', 'published'];

const jsonOf = (v, fallback) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) ?? fallback; } catch { return fallback; } };
const dateOnly = (v) => {
  if (v == null || v === '') return null;
  // mysql2 builds DATE/DATETIME values as local-time Dates, so the local components are the stored wall-clock date.
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};
const inList = (ids) => ids.map(() => '?').join(', ');

export function isValidDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** A planned date must be a real YYYY-MM-DD within +/- 2 years of today. Returns an error string or null. */
export function plannedDateError(value, today) {
  if (!isValidDate(value)) return 'must be a valid YYYY-MM-DD date';
  const shifted = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + n); return d.toISOString().slice(0, 10); };
  if (value < shifted(-MAX_YEARS)) return `must not be more than ${MAX_YEARS} years in the past`;
  if (value > shifted(MAX_YEARS)) return `must not be more than ${MAX_YEARS} years in the future`;
  return null;
}

export function validateRange(from, to) {
  if (!isValidDate(from)) return 'from must be a valid YYYY-MM-DD date';
  if (!isValidDate(to)) return 'to must be a valid YYYY-MM-DD date';
  if (to < from) return 'to must not be before from';
  if (daysBetween(from, to) + 1 > MAX_SPAN_DAYS) return `range must not exceed ${MAX_SPAN_DAYS} days`;
  return null;
}

/** Highest priority first; a parent always precedes its own children when both are in the list. */
export function orderForScheduling(topics) {
  const sorted = [...topics].sort((a, b) => b.priority - a.priority || a.id - b.id);
  const byId = new Map(sorted.map((t) => [t.id, t]));
  const out = [];
  const seen = new Set();
  const emit = (t) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    const parent = t.parentId != null ? byId.get(t.parentId) : null;
    if (parent && !seen.has(parent.id)) emit(parent);
    out.push(t);
  };
  sorted.forEach(emit);
  return out;
}

/** Spreads `count` topics over weeks of `perWeek` slots starting at startDate. */
export function buildSchedule(startDate, perWeek, count) {
  const dates = [];
  for (let i = 0; i < count; i += 1) {
    const week = Math.floor(i / perWeek);
    const slot = i % perWeek;
    dates.push(addDays(startDate, week * 7 + Math.floor((slot * 7) / perWeek)));
  }
  return dates;
}

async function loadArticles(db, userId, projectId) {
  const rows = (await db.query('SELECT id, topic_id, status, score, title, h1, validation, created_at, updated_at FROM studio_articles WHERE user_id = ? AND project_id = ?', [userId, projectId])) || [];
  return rows.map((r) => ({ ...r, topic_id: Number(r.topic_id), validation: jsonOf(r.validation, {}) }));
}

async function loadArticleDates(db, userId, projectId, articleIds) {
  const firstVersion = new Map();
  const published = new Map();
  for (let i = 0; i < articleIds.length; i += 500) {
    const ids = articleIds.slice(i, i + 500);
    const marks = inList(ids);
    for (const r of (await db.query(`SELECT article_id, MIN(created_at) AS first_at FROM studio_article_versions WHERE article_id IN (${marks}) GROUP BY article_id`, ids)) || []) {
      firstVersion.set(String(r.article_id), dateOnly(r.first_at));
    }
    for (const r of (await db.query(`SELECT article_id, status, created_at FROM studio_publications WHERE article_id IN (${marks}) AND user_id = ? AND project_id = ?`, [...ids, userId, projectId])) || []) {
      if (r.status !== 'published') continue;
      const d = dateOnly(r.created_at);
      const key = String(r.article_id);
      if (d && (!published.has(key) || d < published.get(key))) published.set(key, d);
    }
  }
  return { firstVersion, published };
}

export function presentCalendarTopic(row, article, publishedDate = null) {
  const status = article?.status || null;
  const plannedDate = dateOnly(row.planned_date);
  return {
    topicId: Number(row.id),
    parentId: row.parent_id == null ? null : Number(row.parent_id),
    kind: row.kind,
    name: row.name,
    primaryKeyword: row.primary_keyword || '',
    priority: Number(row.priority) || 0,
    approval: row.approval,
    recommendedAction: row.recommended_action,
    plannedDate,
    article: article ? { id: article.id, status, score: article.score == null ? null : Number(article.score) } : null,
    publishPlanned: Boolean(plannedDate) && status !== 'published' && !publishedDate,
    publishedDate
  };
}

export async function handleStudioCalendarRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, PUT, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
  const loadTopicRows = deps.loadTopicRows || realLoadTopicRows;
  const assertAccess = deps.assertProjectAccess || realAssert;
  const today = (deps.now ? deps.now() : new Date()).toISOString().slice(0, 10);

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

    let from; let to;
    if (request.method === 'GET') {
      from = url.searchParams.get('from');
      to = url.searchParams.get('to');
      const rangeError = validateRange(from, to);
      if (rangeError) return fail(400, rangeError);
    }
    await assertAccess(db, userId, projectId);

    const topicRows = await loadTopicRows(db, userId, projectId);
    const articles = await loadArticles(db, userId, projectId);
    const articleByTopic = new Map(articles.map((a) => [a.topic_id, a]));

    if (request.method === 'GET') {
      const dates = await loadArticleDates(db, userId, projectId, articles.map((a) => a.id));
      const publishedOf = (a) => (a ? dates.published.get(String(a.id)) || null : null);
      const all = topicRows.map((r) => {
        const a = articleByTopic.get(Number(r.id));
        return presentCalendarTopic(r, a, publishedOf(a));
      });
      const inRange = (d) => Boolean(d) && d >= from && d <= to;
      const items = all.filter((t) => inRange(t.plannedDate))
        .sort((a, b) => (a.plannedDate < b.plannedDate ? -1 : a.plannedDate > b.plannedDate ? 1 : b.priority - a.priority || a.topicId - b.topicId));
      const unscheduled = orderForScheduling(
        all.filter((t) => t.approval === 'approved' && !t.plannedDate && t.article?.status !== 'published').map((t) => ({ ...t, id: t.topicId }))
      ).map(({ id, ...rest }) => rest);

      const events = [];
      const topicNameById = new Map(all.map((t) => [t.topicId, t.name]));
      for (const t of all) if (inRange(t.plannedDate)) events.push({ date: t.plannedDate, type: 'planned', topicId: t.topicId, articleId: t.article?.id ?? null, title: t.name || '' });
      for (const a of articles) {
        const title = String(a.title || a.h1 || topicNameById.get(a.topic_id) || '').trim();
        const base = { topicId: a.topic_id, articleId: a.id, title };
        const generated = GENERATED_STATUSES.includes(a.status) ? dates.firstVersion.get(String(a.id)) : null;
        if (inRange(generated)) events.push({ date: generated, type: 'generated', ...base });
        const approval = a.validation?.approval;
        const reviewed = approval?.approved && a.status === 'ready_to_publish' ? dateOnly(approval.approvedAt) : null;
        if (inRange(reviewed)) events.push({ date: reviewed, type: 'reviewed', ...base });
        const published = dates.published.get(String(a.id));
        if (inRange(published)) events.push({ date: published, type: 'published', ...base });
      }
      events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.topicId - b.topicId));
      return jsonResponse({ from, to, today, items, unscheduled, events }, 200, headers);
    }

    if (request.method === 'PUT') {
      const topicId = body.topicId;
      if (!Number.isInteger(topicId) || topicId <= 0) return fail(400, 'topicId must be a positive integer');
      const errors = [];
      if (!('plannedDate' in body) && !('priority' in body)) errors.push('plannedDate or priority is required');
      if ('plannedDate' in body && body.plannedDate !== null) {
        const e = plannedDateError(body.plannedDate, today);
        if (e) errors.push(`plannedDate ${e}`);
      }
      if ('priority' in body && (!Number.isInteger(body.priority) || body.priority < 0 || body.priority > 100)) errors.push('priority must be an integer between 0 and 100');
      if ('force' in body && typeof body.force !== 'boolean') errors.push('force must be a boolean');
      if (errors.length) return fail(400, 'Invalid calendar update', { errors });
      const row = topicRows.find((r) => Number(r.id) === topicId);
      if (!row) return fail(404, 'Topic not found');
      const article = articleByTopic.get(topicId);
      if (body.plannedDate) {
        if (row.approval === 'rejected') return fail(409, 'A rejected topic cannot be scheduled', { code: 'topic_rejected' });
        if (article?.status === 'published') return fail(409, 'This topic is already published', { code: 'already_published' });
        if (CONSOLIDATION_ACTIONS.includes(row.recommended_action) && body.force !== true) {
          return fail(409, `This topic is marked "${row.recommended_action}" (it may duplicate existing content). Re-send with force to schedule it anyway.`, { code: 'duplicate_guard', recommendedAction: row.recommended_action });
        }
      }
      const sets = [];
      const vals = [];
      if ('plannedDate' in body) { sets.push('planned_date = ?'); vals.push(body.plannedDate); }
      if ('priority' in body) { sets.push('priority = ?'); vals.push(body.priority); }
      sets.push('updated_at = ?'); vals.push(toSqlUtc(new Date()));
      await db.update(`UPDATE studio_topics SET ${sets.join(', ')} WHERE id = ? AND user_id = ? AND project_id = ?`, [...vals, topicId, userId, projectId]);
      const fresh = { ...row, ...('plannedDate' in body ? { planned_date: body.plannedDate } : {}), ...('priority' in body ? { priority: body.priority } : {}) };
      return jsonResponse({ item: presentCalendarTopic(fresh, article) }, 200, headers);
    }

    // POST
    if (body.action !== 'auto-schedule') return fail(400, 'Unknown action');
    const errors = [];
    const startError = plannedDateError(body.startDate, today);
    if (startError) errors.push(`startDate ${startError}`);
    if (!Number.isInteger(body.perWeek) || body.perWeek < 1 || body.perWeek > 14) errors.push('perWeek must be an integer between 1 and 14');
    if (errors.length) return fail(400, 'Invalid auto-schedule request', { errors });

    const skipped = [];
    const candidates = [];
    for (const r of topicRows) {
      if (r.approval !== 'approved' || dateOnly(r.planned_date)) continue;
      const article = articleByTopic.get(Number(r.id));
      if (article?.status === 'published') { skipped.push({ topicId: Number(r.id), name: r.name, reason: 'already_published' }); continue; }
      if (CONSOLIDATION_ACTIONS.includes(r.recommended_action)) { skipped.push({ topicId: Number(r.id), name: r.name, reason: 'duplicate_guard' }); continue; }
      candidates.push({ id: Number(r.id), parentId: r.parent_id == null ? null : Number(r.parent_id), priority: Number(r.priority) || 0, name: r.name });
    }
    const ordered = orderForScheduling(candidates).slice(0, MAX_AUTO_SCHEDULE);
    const dates = buildSchedule(body.startDate, body.perWeek, ordered.length);
    const assigned = [];
    let remaining = candidates.length - ordered.length;
    const stamp = toSqlUtc(new Date());
    for (let i = 0; i < ordered.length; i += 1) {
      if (plannedDateError(dates[i], today)) { remaining += ordered.length - i; break; }
      await db.update('UPDATE studio_topics SET planned_date = ?, updated_at = ? WHERE id = ? AND user_id = ? AND project_id = ?', [dates[i], stamp, ordered[i].id, userId, projectId]);
      assigned.push({ topicId: ordered[i].id, name: ordered[i].name, plannedDate: dates[i] });
    }
    return jsonResponse({ assigned, skipped, remaining }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-calendar] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioCalendarRequest(context);
