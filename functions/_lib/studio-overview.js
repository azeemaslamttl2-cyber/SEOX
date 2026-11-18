// Overview payload for the AI Content Studio dashboard. Every number is a SQL COUNT/GROUP BY scoped by
// user_id + project_id (no sorting of JSON/TEXT columns); missing data is zero/null, never invented.
// Integration statuses report configuration only (never keys/credentials).
import { defaultDb, ready, isoFromSql } from './studio-store.js';
import { assertProjectAccess } from './studio-access.js';
import { getActiveProvider, resolveDeepSeekKeyOnly } from './ai-provider.js';
import { DEFAULT_MODELS } from './ai-client.js';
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
  // Both AI providers are reported on their own (key present or not, model), and the one the workflow actually
  // calls is flagged `active`. Only presence is returned, never a key.
  const getSetting = deps.getAdminSetting || getAdminSetting;
  let activeProvider = 'deepseek';
  try { activeProvider = await getActiveProvider(env, { getSetting }); } catch { /* unreadable setting: DeepSeek is the default */ }
  out.deepseek = await (async () => {
    try {
      const key = await (deps.resolveDeepSeekApiKey || resolveDeepSeekKeyOnly)({ id: userId }, env);
      return { status: key ? 'connected' : 'not_configured', detail: key ? 'API key present' : 'No DeepSeek API key configured', model: DEFAULT_MODELS.deepseek, active: activeProvider === 'deepseek' };
    } catch { return { status: 'error', detail: 'Could not read the DeepSeek status', model: DEFAULT_MODELS.deepseek, active: activeProvider === 'deepseek' }; }
  })();
  out.claude = await (async () => {
    try {
      const [key, model] = await Promise.all([getSetting('claude_api_key', env), getSetting('claude_model', env)]);
      const hasKey = Boolean(String(key || '').trim());
      return { status: hasKey ? 'connected' : 'not_configured', detail: hasKey ? 'API key present' : 'No Claude API key configured', model: String(model || '').trim() || DEFAULT_MODELS.claude, active: activeProvider === 'claude' };
    } catch { return { status: 'error', detail: 'Could not read the Claude status', model: DEFAULT_MODELS.claude, active: activeProvider === 'claude' }; }
  })();
  out.activeAi = { provider: activeProvider, label: activeProvider === 'claude' ? 'Claude' : 'DeepSeek', model: out[activeProvider].model, status: out[activeProvider].status };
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

  return {
    counts, run, stageSummary, recentActivity, lastProcessedAt,
    integrations: await integrations({ db, env, deps }, userId, projectId),
    research: { competitor, semantic: { results: semantic, tools } }
  };
}
