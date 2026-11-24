// Overview payload for the AI Content Studio dashboard. Every number is a SQL COUNT/GROUP BY scoped by
// user_id + project_id (no sorting of JSON/TEXT columns); missing data is zero/null, never invented.
// Integration statuses report configuration only (never keys/credentials).
import { defaultDb, ready, isoFromSql } from './studio-store.js';
import { assertProjectAccess } from './studio-access.js';
import { PROVIDER_SETTING_KEYS, getActiveProvider, resolveDeepSeekKeyOnly } from './ai-provider.js';
import { DEFAULT_MODELS, PROVIDERS, PROVIDER_LABELS } from './ai-client.js';
import { getAdminSetting } from './app-settings.js';
import { readLastSynced } from './keyword-intelligence.js';

const GENERATING = ['pending', 'researching', 'analyzing', 'prompt_generated', 'generating'];
const iso = (v) => (v ? isoFromSql(v) : null);
const missingTable = (e) => e?.code === 'ER_NO_SUCH_TABLE';
const tally = (rows, key = 'status') => {
  const out = {};
  for (const r of rows || []) out[r[key]] = (out[r[key]] || 0) + Number(r.total || 0);
  return out;
};

async function safe(fn, fallback) {
  try { return await fn(); } catch (e) { if (missingTable(e)) return fallback; throw e; }
}

async function integrations({ db, env, deps }, userId, projectId) {
  const out = {};
  out.gsc = await (async () => {
    try {
      const conn = await db.queryOne(
        'SELECT id FROM gsc_connections WHERE user_id = ? AND (project_id = ? OR project_id IS NULL) LIMIT 1', [userId, projectId]);
      if (!conn) return { status: 'not_configured', detail: 'Google Search Console is not connected', lastSyncedAt: null };
      const last = await (deps.readLastSynced || readLastSynced)(db, userId, projectId);
      return { status: 'connected', detail: last ? 'Last synced' : 'Connected, no completed sync yet', lastSyncedAt: last || null };
    } catch (e) {
      if (missingTable(e)) return { status: 'not_configured', detail: 'Google Search Console is not connected', lastSyncedAt: null };
      return { status: 'error', detail: 'Could not read Search Console status', lastSyncedAt: null };
    }
  })();
  // Every AI provider is reported on its own (key present or not, model), and the one the workflow actually
  // calls is flagged `active`. Only presence is returned, never a key.
  const getSetting = deps.getAdminSetting || getAdminSetting;
  let activeProvider = 'deepseek';
  try { activeProvider = await getActiveProvider(env, { getSetting }); } catch { /* unreadable setting: DeepSeek is the default */ }
  const providerStatus = async (provider) => {
    const label = PROVIDER_LABELS[provider];
    const active = activeProvider === provider;
    try {
      if (provider === 'deepseek') {
        const key = await (deps.resolveDeepSeekApiKey || resolveDeepSeekKeyOnly)({ id: userId }, env);
        return { status: key ? 'connected' : 'not_configured', detail: key ? 'API key present' : 'No DeepSeek API key configured', model: DEFAULT_MODELS.deepseek, active };
      }
      const keys = PROVIDER_SETTING_KEYS[provider];
      const [key, model] = await Promise.all([getSetting(keys.apiKey, env), getSetting(keys.model, env)]);
      const hasKey = Boolean(String(key || '').trim());
      return { status: hasKey ? 'connected' : 'not_configured', detail: hasKey ? 'API key present' : `No ${label} API key configured`, model: String(model || '').trim() || DEFAULT_MODELS[provider], active };
    } catch {
      return { status: 'error', detail: `Could not read the ${label} status`, model: DEFAULT_MODELS[provider], active };
    }
  };
  for (const provider of PROVIDERS) out[provider] = await providerStatus(provider);
  out.activeAi = { provider: activeProvider, label: PROVIDER_LABELS[activeProvider], model: out[activeProvider].model, status: out[activeProvider].status };
  out.serp = await (async () => {
    try {
      const get = deps.getAdminSetting || getAdminSetting;
      const [login, password] = await Promise.all([get('dataforseo_login', env), get('dataforseo_password', env)]);
      return login && password
        ? { status: 'connected', detail: 'DataForSEO credentials present' }
        : { status: 'not_configured', detail: 'DataForSEO credentials are not configured' };
    } catch { return { status: 'error', detail: 'Could not read SERP provider status' }; }
  })();
  out.cms = await (async () => {
    try {
      const row = await db.queryOne('SELECT cms, status, last_error FROM studio_cms_connections WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);
      if (!row) return { status: 'not_configured', detail: 'No CMS connection' };
      return { status: ['connected', 'active'].includes(row.status) ? 'connected' : String(row.status || 'pending'), detail: row.last_error ? 'Last connection check failed' : `${row.cms || 'wordpress'} connection` };
    } catch (e) {
      if (missingTable(e)) return { status: 'not_configured', detail: 'No CMS connection' };
      return { status: 'error', detail: 'Could not read CMS status' };
    }
  })();
  return out;
}

const SOURCE_KEYS = ['project', 'topic', 'ubersuggest', 'autocomplete'];
const FETCHED = ['ubersuggest', 'autocomplete'];
const EMPTY_KEYWORD_SOURCES = Object.freeze({
  topics: 0, total: 0, bySource: { project: 0, topic: 0, ubersuggest: 0, autocomplete: 0 },
  sourceStatus: { ubersuggest: { done: 0, unavailable: 0 }, autocomplete: { done: 0, unavailable: 0 } }, recent: []
});
const parseJson = (v, fallback) => {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};

/** Counts per source, per-source availability, and the latest topics' collection summaries (no keyword lists here). */
async function keywordSourcesSummary(db, S) {
  const totals = await db.queryOne(
    'SELECT COUNT(*) AS total, COUNT(DISTINCT topic_id) AS topics, SUM(in_project) AS project, SUM(in_topic) AS topic, SUM(in_ubersuggest) AS ubersuggest, SUM(in_autocomplete) AS autocomplete FROM studio_topic_keywords WHERE user_id = ? AND project_id = ?', S);
  const statuses = (await db.query("SELECT topic_id, source, status, found, error FROM studio_keyword_sources WHERE user_id = ? AND project_id = ? AND source IN ('ubersuggest', 'autocomplete')", S)) || [];
  const sourceStatus = { ubersuggest: { done: 0, unavailable: 0 }, autocomplete: { done: 0, unavailable: 0 } };
  for (const r of statuses) if (sourceStatus[r.source] && (r.status === 'done' || r.status === 'unavailable')) sourceStatus[r.source][r.status] += 1;
  const total = Number(totals?.total || 0);
  if (!total && !statuses.length) return { ...EMPTY_KEYWORD_SOURCES };

  const recentRows = (await db.query('SELECT topic_id, COUNT(*) AS total FROM studio_topic_keywords WHERE user_id = ? AND project_id = ? GROUP BY topic_id ORDER BY MAX(id) DESC LIMIT 6', S)) || [];
  const markers = new Map(((await db.query("SELECT topic_id, suggestions FROM studio_keyword_sources WHERE user_id = ? AND project_id = ? AND source = 'finalized'", S)) || [])
    .map((m) => [Number(m.topic_id), parseJson(m.suggestions, {})]));
  const names = new Map(((await safe(() => db.query('SELECT id, name FROM studio_topics WHERE user_id = ? AND project_id = ?', S), [])) || []).map((t) => [Number(t.id), String(t.name || '').slice(0, 120)]));
  const recent = recentRows.map((r) => {
    const id = Number(r.topic_id);
    const stats = markers.get(id) || {};
    const status = Object.fromEntries(FETCHED.map((s) => {
      const row = statuses.find((x) => Number(x.topic_id) === id && x.source === s);
      return [s, row ? { status: row.status, found: Number(row.found || 0), error: row.error || null } : null];
    }));
    return {
      topicId: id, topicName: names.get(id) || null, total: Number(r.total || 0), duplicatesRemoved: Number(stats.duplicatesRemoved || 0),
      perSource: Object.fromEntries(SOURCE_KEYS.map((s) => [s, Number(stats.perSource?.[s]?.retrieved || 0)])), status,
      notes: Array.isArray(stats.notes) ? stats.notes.slice(0, 4).map((n) => String(n).slice(0, 240)) : []
    };
  });
  return {
    topics: Number(totals?.topics || 0), total,
    bySource: Object.fromEntries(SOURCE_KEYS.map((s) => [s, Number(totals?.[s] || 0)])),
    sourceStatus, recent
  };
}

/**
 * The finalized keywords of one topic with every original string and source data (for the Studio overview's expandable
 * list). Ids are sorted first and the JSON rows are fetched without ORDER BY: the production sort buffer is small.
 */
export async function getKeywordSourcesDetail(userId, projectId, topicId, { db = defaultDb, deps = {} } = {}) {
  await ready(db);
  await (deps.assertProjectAccess || assertProjectAccess)(db, userId, projectId);
  const id = Number(topicId);
  if (!Number.isInteger(id) || id <= 0) { const e = new Error('keywordTopic must be a topic id'); e.status = 400; throw e; }
  const topic = await db.queryOne('SELECT id, name FROM studio_topics WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [id, userId, projectId]);
  if (!topic) { const e = new Error('Topic not found'); e.status = 404; throw e; }
  const ids = ((await db.query('SELECT id FROM studio_topic_keywords WHERE topic_id = ? AND user_id = ? AND project_id = ? ORDER BY id ASC LIMIT 200', [id, userId, projectId])) || []).map((r) => Number(r.id));
  const rows = ids.length ? (await db.query(`SELECT id, keyword, primary_source, sources FROM studio_topic_keywords WHERE id IN (${ids.map(() => '?').join(', ')})`, ids)) || [] : [];
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const keywords = ids.map((i) => byId.get(i)).filter(Boolean).map((r) => ({
    keyword: r.keyword, primarySource: r.primary_source,
    sources: (Array.isArray(parseJson(r.sources, [])) ? parseJson(r.sources, []) : []).slice(0, 8).map((s) => ({
      source: s.source, original: String(s.original || '').slice(0, 300),
      ...(s.category ? { category: s.category, modifier: s.modifier } : {}), ...(s.data ? { data: s.data } : {}), ...(s.role ? { role: s.role } : {})
    }))
  }));
  const statuses = (await db.query("SELECT source, status, found, error FROM studio_keyword_sources WHERE topic_id = ? AND source IN ('ubersuggest', 'autocomplete')", [id])) || [];
  return { topicId: id, topicName: String(topic.name || '').slice(0, 120), total: keywords.length, keywords,
    status: Object.fromEntries(FETCHED.map((s) => { const r = statuses.find((x) => x.source === s); return [s, r ? { status: r.status, found: Number(r.found || 0), error: r.error || null } : null]; })) };
}

export async function getOverview(userId, projectId, { db = defaultDb, env = process.env, deps = {} } = {}) {
  await ready(db);
  await (deps.assertProjectAccess || assertProjectAccess)(db, userId, projectId);
  const S = [userId, projectId];

  const topicRows = await db.query('SELECT kind, approval, COUNT(*) AS total FROM studio_topics WHERE user_id = ? AND project_id = ? GROUP BY kind, approval', S);
  let mainTopics = 0; let supportingTopics = 0; let opportunities = 0;
  for (const r of topicRows || []) {
    const n = Number(r.total || 0);
    if (r.kind === 'main') mainTopics += n; else supportingTopics += n;
    if (r.approval === 'proposed' || r.approval === 'approved') opportunities += n;
  }
  const promptRow = await db.queryOne("SELECT COUNT(*) AS total FROM studio_prompts WHERE user_id = ? AND project_id = ? AND status <> 'superseded'", S);
  const art = tally(await db.query('SELECT status, COUNT(*) AS total FROM studio_articles WHERE user_id = ? AND project_id = ? GROUP BY status', S));
  const sum = (keys) => keys.reduce((a, k) => a + (art[k] || 0), 0);
  const counts = {
    mainTopics, supportingTopics, opportunities,
    prompts: Number(promptRow?.total || 0),
    articles: sum(Object.keys(art)),
    generating: sum(GENERATING),
    optimizing: sum(['optimizing']),
    needsReview: sum(['needs_review']),
    readyToPublish: sum(['ready_to_publish']),
    drafts: sum(['draft']),
    published: sum(['published']),
    failed: sum(['failed'])
  };

  const runRow = await db.queryOne('SELECT * FROM studio_runs WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1', S);
  let run = null;
  let recentActivity = [];
  const stageSummary = { done: 0, pending: 0, failed: 0, awaiting: 0 };
  let lastProcessedAt = null;
  if (runRow) {
    const stages = await db.query(
      'SELECT stage, topic_id, status, attempts, error FROM studio_run_stages WHERE run_id = ? ORDER BY id ASC', [runRow.id]);
    const names = new Map((await safe(() => db.query('SELECT id, name FROM studio_topics WHERE user_id = ? AND project_id = ?', S), [])).map((t) => [Number(t.id), String(t.name || '').slice(0, 120)]));
    run = {
      id: runRow.id, status: runRow.status, startedAt: iso(runRow.started_at), lastError: runRow.status === 'paused' ? (runRow.last_error || null) : null,
      stages: (stages || []).map((s) => ({ stage: s.stage, topicId: s.topic_id ?? null, topicName: s.topic_id == null ? null : (names.get(Number(s.topic_id)) || null), status: s.status, error: s.error || null, attempts: Number(s.attempts || 0) }))
    };
    for (const s of run.stages) {
      if (s.status === 'done' || s.status === 'completed') stageSummary.done += 1;
      else if (s.status === 'failed') stageSummary.failed += 1;
      else if (String(s.status).startsWith('awaiting')) stageSummary.awaiting += 1;
      else if (['pending', 'running', 'queued'].includes(s.status)) stageSummary.pending += 1;
    }
    const logs = await db.query(
      'SELECT level, stage, message, created_at FROM studio_run_logs WHERE run_id = ? ORDER BY id DESC LIMIT 15', [runRow.id]);
    recentActivity = (logs || []).map((l) => ({ level: l.level, stage: l.stage || null, message: l.message, at: iso(l.created_at) }));
    lastProcessedAt = recentActivity[0]?.at || iso(runRow.finished_at) || iso(runRow.started_at);
  }

  const competitor = await safe(async () => {
    const pages = tally(await db.query('SELECT status, COUNT(*) AS total FROM studio_competitor_pages WHERE user_id = ? AND project_id = ? GROUP BY status', S));
    const topics = tally(await db.query(
      'SELECT r.status AS status, COUNT(*) AS total FROM studio_topic_research r JOIN studio_topics t ON t.id = r.topic_id WHERE t.user_id = ? AND t.project_id = ? GROUP BY r.status', S));
    return { pages, topics };
  }, { pages: {}, topics: {} });
  const semantic = await safe(async () => tally(await db.query(
    'SELECT r.status AS status, COUNT(*) AS total FROM studio_semantic_results r JOIN studio_topics t ON t.id = r.topic_id WHERE t.user_id = ? AND t.project_id = ? GROUP BY r.status', S)), {});

  // Per semantic tool (Entities Extractor, N-Grams, NLP, ...): how many topics are done / failed / waiting on the user.
  const tools = await safe(async () => {
    const rows = await db.query(
      `SELECT r.tool AS tool, r.status AS status, (r.status = 'pending' AND r.error IS NOT NULL) AS awaiting, MAX(r.error) AS error, COUNT(*) AS total
         FROM studio_semantic_results r JOIN studio_topics t ON t.id = r.topic_id
        WHERE t.user_id = ? AND t.project_id = ? GROUP BY r.tool, r.status, awaiting`, S);
    const byTool = new Map();
    for (const r of rows || []) {
      const t = byTool.get(r.tool) || { tool: r.tool, done: 0, failed: 0, awaiting: 0, error: null };
      const n = Number(r.total || 0);
      if (r.status === 'done') t.done += n;
      else if (r.status === 'failed') { t.failed += n; t.error = t.error || r.error || null; }
      else if (Number(r.awaiting)) { t.awaiting += n; t.error = t.error || r.error || null; }
      byTool.set(r.tool, t);
    }
    return [...byTool.values()];
  }, []);

  const keywordSources = await safe(() => keywordSourcesSummary(db, S), EMPTY_KEYWORD_SOURCES);

  return {
    counts, run, stageSummary, recentActivity, lastProcessedAt, keywordSources,
    integrations: await integrations({ db, env, deps }, userId, projectId),
    research: { competitor, semantic: { results: semantic, tools } }
  };
}
