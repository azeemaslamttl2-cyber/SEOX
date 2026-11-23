// GET  /api/studio/articles?projectId=[&q&topicId&mainTopicId&type&status&page&pageSize&sort=updated|created|score|title&order=asc|desc]
//        -> { articles: [...], total, page, pageSize, totalPages, counts: { <status>: n } }   (never includes article content)
// GET  /api/studio/articles?projectId=&id=[&compareA=<versionId>&compareB=<versionId>]
//        -> { article, topic, mainTopic, supportingTopic, parentTopic, content, research, keywords, semantic, prompt, quality,
//             versions, compare, internalLinks, validation, publishing }
// POST /api/studio/articles?projectId=  { id, action: improve|regenerate|rescore|revalidate|approve|unapprove|save-draft|select-version|request-refresh, versionId? }
// Session auth; project ownership via user_projects; article must belong to user + project (foreign/unknown -> 404);
// invalid input -> 400; illegal status transition / failing validation -> 409. studio_articles.status is the single stored
// status; optimisation and publishing labels are derived (studio-article-status.js).
// List filtering/sorting/paging is done in JS over project-scoped rows with NO long columns, so nothing ever sorts
// TEXT/JSON in MySQL (256K sort buffer safe, ONLY_FULL_GROUP_BY safe, no joins, no string collation joins).

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { defaultDb, ready, toSqlUtc, isoFromSql } from '../../_lib/studio-store.js';
import { loadTopicRows } from '../../_lib/studio-topics.js';
import { loadCompetitorPages } from '../../_lib/studio-competitors.js';
import { loadSemanticRows, presentTools } from '../../_lib/studio-semantic.js';
import { getKeywordContext } from '../../_lib/studio-keywords.js';
import { loadPrompt, comparePromptTexts, requestPromptRegeneration } from '../../_lib/studio-prompts.js';
import { sanitizeHtml, requestArticleRegeneration } from '../../_lib/studio-articles.js';
import { requestRefresh } from '../../_lib/studio-performance.js';
import { getStudioSettings } from '../../_lib/studio-settings.js';
import { maybeEnqueueAutoPublish } from '../../_lib/studio-publish.js';
import { requestOptimization, requestRescore, requestRevalidate } from '../../_lib/studio-optimize.js';
import {
  ARTICLE_STATUSES, canTransition, resolveStatusFilter, STATUS_FILTER_ALIASES, deriveOptimizationStatus, derivePublishingStatus
} from '../../_lib/studio-article-status.js';
import '../../_lib/studio-handlers.js';

export const SORTS = Object.freeze(['updated', 'created', 'score', 'title']);
const ACTIONS = ['improve', 'regenerate', 'rescore', 'revalidate', 'approve', 'unapprove', 'save-draft', 'select-version', 'request-refresh'];
const MAX_Q = 200;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;

const jsonOf = (v, fallback) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) ?? fallback; } catch { return fallback; } };
const iso = isoFromSql;
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const toId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const articleIdOk = (v) => typeof v === 'string' && v.length > 0 && v.length <= 36 && /^[A-Za-z0-9-]+$/.test(v);
const inList = (ids) => ids.map(() => '?').join(', ');
const lc = (s) => String(s ?? '').toLowerCase();
const topicRef = (t) => (t ? { id: Number(t.id), name: t.name, kind: t.kind } : null);

class BadRequest extends Error { constructor(message) { super(message); this.status = 400; } }

// ---------------------------------------------------------------- shared helpers

const LIST_COLS = 'id, topic_id, prompt_id, status, title, primary_keyword, article_type, score, editor_article_id, created_at, updated_at';

async function loadListRows(db, userId, projectId) {
  return ((await db.query(`SELECT ${LIST_COLS} FROM studio_articles WHERE user_id = ? AND project_id = ?`, [userId, projectId])) || []);
}

function topicContext(topic, byId) {
  if (!topic) return { main: null, supporting: null, parent: null };
  const parent = topic.parent_id != null ? byId.get(Number(topic.parent_id)) || null : null;
  if (topic.kind === 'main') return { main: topic, supporting: null, parent: null };
  return { main: parent, supporting: topic, parent };
}

async function loadArticleRow(db, userId, projectId, id) {
  return (await db.queryOne('SELECT * FROM studio_articles WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [String(id), userId, projectId])) || null;
}

async function loadPublications(db, userId, projectId, articleIds) {
  if (!articleIds.length) return [];
  return ((await db.query(
    `SELECT id, article_id, cms, action, status, cms_post_id, remote_url, error_json, attempt, created_at FROM studio_publications WHERE article_id IN (${inList(articleIds)}) AND user_id = ? AND project_id = ?`,
    [...articleIds, userId, projectId]
  )) || []).sort((a, b) => Number(b.id) - Number(a.id));
}

/** approval is only effective while the article is ready_to_publish and the approval was given to the current version. */
function presentApproval(article, validation) {
  const a = (validation && typeof validation === 'object' && validation.approval) || {};
  const approved = article.status === 'ready_to_publish' && a.approved === true && Number(a.versionId) === Number(article.current_version_id);
  return { approved, approvedAt: approved ? a.approvedAt || null : null, approvedBy: approved ? a.approvedBy ?? null : null, versionId: approved ? Number(a.versionId) : null };
}

// ---------------------------------------------------------------- list

function parseListQuery(url) {
  const sp = url.searchParams;
  const q = (sp.get('q') || '').trim();
  if (q.length > MAX_Q) throw new BadRequest(`q must be at most ${MAX_Q} characters`);
  const intParam = (name, def, { max } = {}) => {
    const raw = sp.get(name);
    if (raw === null || raw === '') return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || (max && n > max)) throw new BadRequest(`${name} must be an integer between 1 and ${max || 'a large number'}`);
    return n;
  };
  const idParam = (name) => {
    const raw = sp.get(name);
    if (raw === null || raw === '') return null;
    const n = toId(raw);
    if (!n) throw new BadRequest(`${name} must be a positive integer`);
    return n;
  };
  const statuses = resolveStatusFilter(sp.get('status'));
  if (statuses === null) throw new BadRequest(`status must be one of: ${[...ARTICLE_STATUSES, ...Object.keys(STATUS_FILTER_ALIASES)].join(', ')}`);
  const sort = sp.get('sort') || 'updated';
  if (!SORTS.includes(sort)) throw new BadRequest(`sort must be one of: ${SORTS.join(', ')}`);
  const order = (sp.get('order') || (sort === 'title' ? 'asc' : 'desc')).toLowerCase();
  if (!['asc', 'desc'].includes(order)) throw new BadRequest('order must be asc or desc');
  const type = (sp.get('type') || '').trim();
  if (type.length > 48) throw new BadRequest('type is too long');
  return {
    q: lc(q), statuses, sort, order, type: lc(type), topicId: idParam('topicId'), mainTopicId: idParam('mainTopicId'),
    page: intParam('page', 1), pageSize: intParam('pageSize', DEFAULT_PAGE_SIZE, { max: MAX_PAGE_SIZE })
  };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sortRows(rows, { sort, order }) {
  const dir = order === 'asc' ? 1 : -1;
  const key = {
    updated: (r) => iso(r.updated_at) || '',
    created: (r) => iso(r.created_at) || '',
    title: (r) => lc(r.title)
  };
  return rows.sort((a, b) => {
    if (sort === 'score') {
      const sa = num(a.score); const sb = num(b.score);
      if (sa === null && sb !== null) return 1; // unscored always last
      if (sb === null && sa !== null) return -1;
      const d = cmp(sa ?? 0, sb ?? 0) * dir;
      if (d) return d;
    } else {
      const d = cmp(key[sort](a), key[sort](b)) * dir;
      if (d) return d;
    }
    return cmp(String(a.id), String(b.id));
  });
}

function presentListRow(row, { byId, validationById, pubsById }) {
  const topic = byId.get(Number(row.topic_id)) || null;
  const { main, supporting } = topicContext(topic, byId);
  const validation = validationById.get(String(row.id)) ?? null;
  const pubs = pubsById.get(String(row.id)) || [];
  return {
    id: row.id,
    title: row.title || topic?.name || '',
    topicId: Number(row.topic_id),
    mainTopic: topicRef(main),
    supportingTopic: topicRef(supporting),
    primaryKeyword: row.primary_keyword || topic?.primary_keyword || '',
    articleType: row.article_type || null,
    status: row.status,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    score: num(row.score),
    optimization: deriveOptimizationStatus({ status: row.status, validation }),
    publishingStatus: derivePublishingStatus({ status: row.status, publications: pubs }),
    promptId: row.prompt_id == null ? null : Number(row.prompt_id),
    editorArticleId: row.editor_article_id || null
  };
}

async function listArticles(db, userId, projectId, query) {
  const [rows, topics] = await Promise.all([loadListRows(db, userId, projectId), loadTopicRows(db, userId, projectId)]);
  const byId = new Map(topics.map((t) => [Number(t.id), t]));
  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;

  let filtered = rows.filter((r) => {
    const topic = byId.get(Number(r.topic_id));
    if (query.statuses && !query.statuses.includes(r.status)) return false;
    if (query.topicId && Number(r.topic_id) !== query.topicId) return false;
    if (query.mainTopicId && !(Number(r.topic_id) === query.mainTopicId || (topic && Number(topic.parent_id) === query.mainTopicId))) return false;
    if (query.type && lc(r.article_type) !== query.type) return false;
    if (query.q) {
      const { main, supporting } = topicContext(topic, byId);
      const hay = [r.title, r.primary_keyword, topic?.primary_keyword, main?.name, supporting?.name];
      if (!hay.some((h) => lc(h).includes(query.q))) return false; // literal substring: % and _ have no wildcard meaning
    }
    return true;
  });
  filtered = sortRows(filtered, query);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const pageRows = filtered.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);

  const ids = pageRows.map((r) => String(r.id));
  const validationById = new Map();
  if (ids.length) {
    const vrows = (await db.query(`SELECT id, validation FROM studio_articles WHERE id IN (${inList(ids)}) AND user_id = ? AND project_id = ?`, [...ids, userId, projectId])) || [];
    for (const v of vrows) validationById.set(String(v.id), jsonOf(v.validation, null));
  }
  const pubsById = new Map();
  for (const p of await loadPublications(db, userId, projectId, ids)) {
    const list = pubsById.get(String(p.article_id)) || [];
    list.push(p);
    pubsById.set(String(p.article_id), list);
  }
  return {
    articles: pageRows.map((r) => presentListRow(r, { byId, validationById, pubsById })),
    total, page: query.page, pageSize: query.pageSize, totalPages, counts
  };
}

// ---------------------------------------------------------------- detail

const VERSION_COLS = 'id, version, source, score, change_summary, tokens_in, tokens_out, created_at, meta';

async function loadVersionList(db, articleId) {
  const rows = (await db.query(`SELECT ${VERSION_COLS} FROM studio_article_versions WHERE article_id = ?`, [articleId])) || [];
  return rows
    .map((r) => ({ ...r, id: Number(r.id), version: Number(r.version), meta: jsonOf(r.meta, {}) }))
    .filter((r) => r.meta?.generation?.state !== 'partial')
    .sort((a, b) => b.version - a.version);
}

async function loadVersionHtml(db, articleId, versionId) {
  const row = await db.queryOne('SELECT id, version, content_html FROM studio_article_versions WHERE id = ? AND article_id = ? LIMIT 1', [Number(versionId), articleId]);
  return row ? { id: Number(row.id), version: Number(row.version), html: sanitizeHtml(row.content_html || '') } : null;
}

const htmlToLines = (html) => String(html || '')
  .replace(/<\/(p|h[1-6]|li|tr|blockquote|div|ul|ol|table)>/gi, '\n')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');

function presentVersion(v, currentId) {
  const opt = v.meta?.optimization || null;
  return {
    id: v.id, version: v.version, source: v.source, score: num(v.score), createdAt: iso(v.created_at),
    changeSummary: v.change_summary || null, tokens: { in: v.tokens_in == null ? null : Number(v.tokens_in), out: v.tokens_out == null ? null : Number(v.tokens_out) },
    isCurrent: Number(v.id) === Number(currentId),
    optimization: opt ? { iteration: opt.iteration ?? null, delta: opt.delta ?? null, promoted: opt.promoted ?? null } : null
  };
}

const uniq = (list) => [...new Set((list || []).map((s) => String(s)).filter(Boolean))];

function gscInfo(ctx, topic) {
  if (!ctx) return { available: false, source: null, reason: 'No keyword context has been built for this project yet.', builtAt: null, keywords: [] };
  const c = ctx.context || {};
  const targets = uniq([topic?.primary_keyword, ...(topic?.secondary_keywords || []), ...(topic?.related_queries || [])]).map(lc);
  const primary = lc(topic?.primary_keyword);
  const hits = (c.keywords || []).filter((k) => {
    const kw = lc(k.keyword);
    return targets.includes(kw) || (primary && kw.includes(primary));
  }).sort((a, b) => (b.impressions || 0) - (a.impressions || 0) || cmp(lc(a.keyword), lc(b.keyword))).slice(0, 20);
  return {
    available: c.source === 'gsc' && (c.keywords || []).length > 0, source: c.source || ctx.source || null, reason: c.reason || null,
    builtAt: iso(ctx.builtAt), keywords: hits.map((k) => ({ keyword: k.keyword, clicks: k.clicks ?? 0, impressions: k.impressions ?? 0, position: k.position ?? null, ctr: k.ctr ?? null }))
  };
}

async function cmsConnection(db, userId, projectId) {
  try {
    const c = await db.queryOne('SELECT id, cms, site_url, status, last_error FROM studio_cms_connections WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);
    return c ? { platform: c.cms || 'wordpress', siteUrl: c.site_url || null, status: c.status || 'pending', error: c.last_error || null } : null;
  } catch { return null; }
}

function presentPublication(p) {
  const err = jsonOf(p.error_json, null);
  return {
    id: Number(p.id), cms: p.cms, action: p.action, status: p.status, cmsPostId: p.cms_post_id || null, publishedUrl: p.remote_url || null,
    attempt: Number(p.attempt) || 1, createdAt: iso(p.created_at), error: err ? String(err.message || err.error || JSON.stringify(err)).slice(0, 500) : null
  };
}

async function articleDetail(db, userId, projectId, row, url) {
  const topicId = Number(row.topic_id);
  const topics = await loadTopicRows(db, userId, projectId);
  const byId = new Map(topics.map((t) => [Number(t.id), t]));
  const topic = byId.get(topicId) || null;
  const { main, supporting, parent } = topicContext(topic, byId);

  const versions = await loadVersionList(db, row.id);
  const currentMeta = versions.find((v) => Number(v.id) === Number(row.current_version_id)) || null;
  const currentHtml = row.current_version_id ? await loadVersionHtml(db, row.id, row.current_version_id) : null;

  const validation = jsonOf(row.validation, null);
  const score = jsonOf(row.score_json, null);
  const links = jsonOf(row.internal_links, []);

  const [research, pages, semRows, kw, pubs, connection] = await Promise.all([
    db.queryOne('SELECT * FROM studio_topic_research WHERE topic_id = ? LIMIT 1', [topicId]),
    loadCompetitorPages(db, userId, projectId, topicId),
    loadSemanticRows(db, topicId),
    getKeywordContext(userId, projectId, { db }).catch(() => null),
    loadPublications(db, userId, projectId, [String(row.id)]),
    cmsConnection(db, userId, projectId)
  ]);

  // prompt used: the one recorded on the current version, else the article's prompt
  const promptId = currentMeta?.meta?.generation?.promptId ?? row.prompt_id ?? null;
  const promptRow = promptId ? await loadPrompt(db, userId, projectId, promptId) : null;

  const summary = jsonOf(research?.summary, {});
  const serp = jsonOf(research?.serp, {});
  const gaps = jsonOf(research?.gaps, []);

  let compare = null;
  const ca = url.searchParams.get('compareA');
  const cb = url.searchParams.get('compareB');
  if (ca !== null || cb !== null) {
    const ia = toId(ca); const ib = toId(cb);
    if (!ia || !ib) throw new BadRequest('compareA and compareB (version ids) are both required');
    const va = versions.find((v) => v.id === ia); const vb = versions.find((v) => v.id === ib);
    if (!va || !vb) throw Object.assign(new Error('Version not found.'), { status: 404 });
    const [ha, hb] = await Promise.all([loadVersionHtml(db, row.id, ia), loadVersionHtml(db, row.id, ib)]);
    const diff = comparePromptTexts(htmlToLines(ha?.html), htmlToLines(hb?.html));
    compare = {
      a: presentVersion(va, row.current_version_id), b: presentVersion(vb, row.current_version_id),
      scoreDelta: va.score != null && vb.score != null ? Math.round((Number(vb.score) - Number(va.score)) * 100) / 100 : null,
      lines: diff.lines, words: diff.words, stats: diff.stats, truncated: diff.truncated
    };
  }

  const history = [...versions].reverse().map((v) => ({ versionId: v.id, version: v.version, score: num(v.score), source: v.source, createdAt: iso(v.created_at) }));
  const aiAssessment = score?.aiAssessment || null;
  const failing = (validation?.checks || []).filter((c) => c.status === 'fail');

  return {
    article: {
      id: row.id, topicId, title: row.title || topic?.name || '', seoTitle: row.seo_title || '', metaDescription: row.meta_description || '', slug: row.slug || '', h1: row.h1 || '',
      primaryKeyword: row.primary_keyword || topic?.primary_keyword || '', secondaryKeywords: topic?.secondary_keywords || [], articleType: row.article_type || null,
      status: row.status, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), score: num(row.score), promptId: row.prompt_id == null ? null : Number(row.prompt_id),
      editorArticleId: row.editor_article_id || null, lastError: row.last_error || null,
      currentVersionId: row.current_version_id == null ? null : Number(row.current_version_id), currentVersion: currentMeta ? currentMeta.version : null,
      approval: presentApproval(row, validation),
      optimization: deriveOptimizationStatus({ status: row.status, validation }),
      publishingStatus: derivePublishingStatus({ status: row.status, publications: pubs }),
      availableActions: ACTIONS.filter((a) => canTransition(a, row.status).ok)
    },
    topic: topic ? { id: Number(topic.id), kind: topic.kind, name: topic.name, description: topic.description || '', intent: topic.intent || null, audience: topic.audience || null, contentType: topic.content_type || null, approval: topic.approval } : null,
    mainTopic: topicRef(main), supportingTopic: topicRef(supporting), parentTopic: topicRef(parent),
    content: { versionId: currentHtml?.id ?? null, version: currentHtml?.version ?? null, html: currentHtml?.html || '' },
    research: {
      status: research?.status || 'none', error: research?.error || null, researchedAt: iso(research?.researched_at),
      summary: {
        coveredSubtopics: summary.covered_subtopics || [], commonStructure: summary.common_structure || [], faqs: summary.faqs || [],
        depth: summary.depth_benchmark || null
      },
      contentGaps: Array.isArray(gaps) ? gaps : [],
      searchIntent: { intent: topic?.intent || null, serpKeywords: serp.keywords || summary.sources?.serpKeywords || [] },
      competitors: pages.map((p) => ({
        rank: p.serp_rank == null ? null : Number(p.serp_rank), domain: p.domain, url: p.url, title: p.title || '', metaDescription: p.meta_description || '',
        wordCount: Number(p.word_count) || 0, headings: (p.headings || []).slice(0, 40), faqs: (p.faqs || []).slice(0, 10), status: p.status, error: p.error || null
      }))
    },
    keywords: {
      primary: row.primary_keyword || topic?.primary_keyword || '', secondary: topic?.secondary_keywords || [], related: topic?.related_queries || [],
      intent: topic?.intent || null, gsc: gscInfo(kw, topic)
    },
    semantic: presentTools(semRows),
    prompt: promptRow ? {
      id: Number(promptRow.id), version: Number(promptRow.version), createdAt: iso(promptRow.created_at), status: promptRow.status, approvedAt: iso(promptRow.approved_at),
      topicId: Number(promptRow.topic_id), topicName: topic?.name || '', text: promptRow.prompt_text
    } : null,
    quality: {
      score: num(row.score), partial: !!score?.partial, breakdown: score?.breakdown || {}, dimensions: score?.dimensions || {},
      missingEntities: score?.missingEntities || [], missingConcepts: score?.missingConcepts || [], missingNgrams: score?.missingNgrams || [],
      recommendations: uniq([...(score?.recommendations || []), ...(aiAssessment?.recommendations || [])]),
      aiAssessment, methodology: score?.methodology || null, label: 'Internal score - not a Google ranking score', history,
      calculatedAt: typeof score?.calculatedAt === 'string' ? score.calculatedAt : null, details: score?.details || null, capApplied: typeof score?.details?.capApplied === 'boolean' ? score.details.capApplied : null,
      scoredVersionId: row.current_version_id != null ? Number(row.current_version_id) : null, scoredAt: iso(currentMeta?.created_at)
    },
    versions: versions.map((v) => presentVersion(v, row.current_version_id)),
    compare,
    internalLinks: Array.isArray(links) ? links : [],
    validation: validation && validation.checks ? {
      status: validation.status || null, checkedAt: validation.checkedAt || null, versionId: validation.versionId ?? null,
      stale: Number(validation.versionId) !== Number(row.current_version_id), summary: validation.summary || null, checks: validation.checks,
      failingChecks: failing.map((c) => ({ id: c.id, label: c.label, messages: c.messages || [] })), originality: validation.originality || null,
      factualFlags: validation.factualFlags || [], optimization: validation.optimization || null
    } : null,
    publishing: { status: derivePublishingStatus({ status: row.status, publications: pubs }), cms: { platform: 'wordpress', connection }, records: pubs.map(presentPublication) }
  };
}

// ---------------------------------------------------------------- actions

/** Status-guarded write: only applies while the article is still in `from`, so two clicks / a job cannot both win. */
async function guardedUpdate(db, article, fields, from, now = new Date()) {
  const cols = Object.keys(fields);
  const res = await db.update(
    `UPDATE studio_articles SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND user_id = ? AND project_id = ? AND status = ?`,
    [...cols.map((c) => fields[c]), toSqlUtc(now), article.id, article.user_id, article.project_id, from]
  );
  return Number(res?.affectedRows ?? 1) > 0;
}

async function insertManualCopy(db, article, source, now) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const top = await db.queryOne('SELECT MAX(version) AS v FROM studio_article_versions WHERE article_id = ?', [article.id]);
    const version = Number(top?.v || 0) + 1;
    try {
      const meta = { ...(source.meta || {}) };
      delete meta.optimization; delete meta.generation;
      meta.restoredFrom = { versionId: source.id, version: source.version };
      const res = await db.insert(
        `INSERT INTO studio_article_versions (article_id, version, source, content_html, meta, score, score_json, change_summary, prompt_id, tokens_in, tokens_out, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
        [article.id, version, 'manual', source.content_html, JSON.stringify(meta), source.score ?? null, source.score_json == null ? null : (typeof source.score_json === 'string' ? source.score_json : JSON.stringify(source.score_json)),
          `Restored version ${source.version}`, source.prompt_id ?? null, toSqlUtc(now)]
      );
      return { id: Number(res?.insertId), version };
    } catch (error) {
      if ((error?.code === 'ER_DUP_ENTRY' || error?.errno === 1062) && attempt < 3) continue;
      throw error;
    }
  }
  throw new Error('Could not allocate an article version.');
}

async function runAction({ db, userId, projectId, article, action, body, deps, now }) {
  if (action === 'request-refresh') { // published article -> regenerate with Search Console performance context (Task 8.3)
    return requestRefresh({ db, userId, projectId, article, now, deps: { requestPromptRegeneration: deps.requestPromptRegeneration || requestPromptRegeneration, requestArticleRegeneration: deps.requestArticleRegeneration || requestArticleRegeneration } });
  }
  const verdict = canTransition(action, article.status);
  if (!verdict.ok) return { status: 409, body: { error: verdict.reason, articleStatus: article.status, code: 'illegal_transition' } };
  const validation = jsonOf(article.validation, {}) || {};
  const reqOpts = { deps: { db, ...(deps.requestDeps || {}) } };

  if (action === 'approve') {
    if (!article.current_version_id) return { status: 409, body: { error: 'The article has no generated version to approve.', code: 'no_version' } };
    if (!validation.checks || Number(validation.versionId) !== Number(article.current_version_id)) {
      return { status: 409, body: { error: 'The current version has not been validated. Run "revalidate" first.', code: 'validation_required' } };
    }
    const failing = validation.checks.filter((c) => c.status === 'fail').map((c) => ({ id: c.id, label: c.label, messages: c.messages || [] }));
    if (failing.length || validation.status === 'fail') {
      return { status: 409, body: { error: 'Validation has failing checks; fix them before approving.', code: 'validation_failed', failingChecks: failing } };
    }
    const approval = { approved: true, approvedAt: now.toISOString(), approvedBy: userId, versionId: Number(article.current_version_id) };
    const ok = await guardedUpdate(db, article, { status: verdict.to, validation: JSON.stringify({ ...validation, approval }), last_error: null }, article.status, now);
    if (ok) {
      // Auto-publish is gated by approval: once the owner approves, enqueue the publish job (only when autoPublish AND authorizedAt are set).
      let autoPublish = { enqueued: false, reason: 'auto_publish_off' };
      try {
        const settings = (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};
        autoPublish = await (deps.maybeEnqueueAutoPublish || maybeEnqueueAutoPublish)({
          db, userId, projectId, article: { ...article, validation: JSON.stringify({ ...validation, approval }) }, settings, failing: 0, nextStatus: verdict.to, deps: deps.publishDeps || {}
        });
      } catch { autoPublish = { enqueued: false, reason: 'error' }; }
      return { status: 200, body: { ok: true, action, status: verdict.to, approval, autoPublishQueued: !!autoPublish.enqueued } };
    }
    return { status: 409, body: { error: 'The article changed while approving. Reload and retry.', code: 'conflict' } };
  }
  if (action === 'unapprove') {
    const approval = { approved: false, revokedAt: now.toISOString(), revokedBy: userId };
    const ok = await guardedUpdate(db, article, { status: verdict.to, validation: JSON.stringify({ ...validation, approval }) }, article.status, now);
    return ok ? { status: 200, body: { ok: true, action, status: verdict.to } } : { status: 409, body: { error: 'The article changed. Reload and retry.', code: 'conflict' } };
  }
  if (action === 'save-draft') {
    if (!article.current_version_id) return { status: 409, body: { error: 'The article has no generated version to save.', code: 'no_version' } };
    const approval = validation.approval ? { ...validation.approval, approved: false } : undefined;
    const fields = { status: 'draft', ...(approval ? { validation: JSON.stringify({ ...validation, approval }) } : {}) };
    const ok = await guardedUpdate(db, article, fields, article.status, now);
    return ok ? { status: 200, body: { ok: true, action, status: 'draft', published: false } } : { status: 409, body: { error: 'The article changed. Reload and retry.', code: 'conflict' } };
  }

  if (action === 'select-version') {
    const versionId = toId(body.versionId);
    if (!versionId) return { status: 400, body: { error: 'versionId is required' } };
    const src = await db.queryOne('SELECT * FROM studio_article_versions WHERE id = ? AND article_id = ? LIMIT 1', [versionId, article.id]);
    const srcMeta = jsonOf(src?.meta, {});
    if (!src || srcMeta?.generation?.state === 'partial' || !src.content_html) return { status: 404, body: { error: 'Version not found.' } };
    if (Number(src.id) === Number(article.current_version_id)) return { status: 409, body: { error: 'That version is already the current version.', code: 'already_current' } };
    const copy = await insertManualCopy(db, article, { ...src, meta: srcMeta }, now);
    const nextStatus = ['ready_to_publish', 'failed'].includes(article.status) ? 'needs_review' : article.status;
    const approval = validation.approval ? { ...validation.approval, approved: false } : undefined;
    const ok = await guardedUpdate(db, article, {
      current_version_id: copy.id, score: src.score ?? null, score_json: src.score_json == null ? null : (typeof src.score_json === 'string' ? src.score_json : JSON.stringify(src.score_json)),
      status: nextStatus, last_error: null, ...(approval ? { validation: JSON.stringify({ ...validation, approval }) } : {})
    }, article.status, now);
    if (!ok) return { status: 409, body: { error: 'The article changed while switching versions. Reload and retry.', code: 'conflict' } };
    const rescore = await requestRescore(userId, projectId, article.id, reqOpts);
    const revalidate = rescore.ok ? await requestRevalidate(userId, projectId, article.id, reqOpts) : { ok: false };
    return {
      status: 200,
      body: { ok: true, action, status: nextStatus, versionId: copy.id, version: copy.version, restoredFrom: { versionId: Number(src.id), version: Number(src.version) }, rescoreQueued: !!rescore.ok, revalidateQueued: !!revalidate.ok, ...(rescore.ok ? {} : { queueReason: rescore.reason }) }
    };
  }

  // queued actions
  let res;
  if (action === 'improve') res = await requestOptimization(userId, projectId, article.id, reqOpts);
  else if (action === 'regenerate') res = await (deps.requestArticleRegeneration || requestArticleRegeneration)({ db, userId, projectId, topicId: article.topic_id });
  else if (action === 'rescore') res = await requestRescore(userId, projectId, article.id, reqOpts);
  else res = await requestRevalidate(userId, projectId, article.id, reqOpts);
  if (!res.ok) return { status: res.status || 409, body: { error: res.reason || 'Could not queue the job.', code: 'not_queued' } };
  let status = article.status;
  if (verdict.to) {
    const fresh = (await loadArticleRow(db, userId, projectId, article.id)) || article;
    status = fresh.status;
    if (fresh.status !== verdict.to && await guardedUpdate(db, fresh, { status: verdict.to, last_error: null }, fresh.status, now)) status = verdict.to;
  }
  return { status: 202, body: { ok: true, action, queued: true, runId: res.runId ?? null, status } };
}

// ---------------------------------------------------------------- handler

export async function handleStudioArticlesRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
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
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);
    await ready(db);

    if (request.method === 'GET') {
      const rawId = url.searchParams.get('id');
      if (rawId === null) return jsonResponse(await listArticles(db, userId, projectId, parseListQuery(url)), 200, headers);
      if (!articleIdOk(rawId)) return fail(400, 'id is invalid');
      const row = await loadArticleRow(db, userId, projectId, rawId);
      if (!row) return fail(404, 'Article not found');
      return jsonResponse(await articleDetail(db, userId, projectId, row, url), 200, headers);
    }

    const action = body.action;
    if (!ACTIONS.includes(action)) return fail(400, `action must be one of: ${ACTIONS.join(', ')}`);
    if (!articleIdOk(body.id)) return fail(400, 'id is required');
    if (action === 'select-version' && !toId(body.versionId)) return fail(400, 'versionId is required');
    const article = await loadArticleRow(db, userId, projectId, body.id);
    if (!article) return fail(404, 'Article not found');
    const result = await runAction({ db, userId, projectId, article, action, body, deps, now: deps.now ? new Date(deps.now()) : new Date() });
    return jsonResponse(result.body, result.status, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
      console.error('[studio-articles] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
      return fail(status, status === 503 ? 'Service temporarily unavailable' : 'Internal server error');
    }
    return fail(status, error instanceof StudioError || error instanceof BadRequest || status < 500 ? String(error.message || 'Request failed') : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioArticlesRequest(context);
