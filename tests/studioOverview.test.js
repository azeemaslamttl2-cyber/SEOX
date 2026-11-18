import test from 'node:test';
import assert from 'node:assert/strict';
import { getOverview } from '../functions/_lib/studio-overview.js';
import { handleStudioOverviewRequest } from '../functions/api/studio/overview.js';

// Tiny fake that evaluates the aggregate queries over seeded rows (scoped by user_id/project_id).
function makeDb(seed = {}) {
  const d = { topics: [], prompts: [], articles: [], runs: [], stages: [], logs: [], pages: [], research: [], semantic: [], cms: [], gsc: [], owned: [[1, 'p1']], ...seed };
  const mine = (rows, [u, p]) => rows.filter((r) => String(r.user_id) === String(u) && r.project_id === p);
  const group = (rows, keys) => {
    const m = new Map();
    rows.forEach((r) => { const k = keys.map((x) => r[x]); const e = m.get(k.join('|')) || { ...Object.fromEntries(keys.map((x, i) => [x, k[i]])), total: 0 }; e.total += 1; m.set(k.join('|'), e); });
    return [...m.values()];
  };
  const run = (sqlRaw, p = []) => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    const has = (re) => re.test(sql);
    if (has(/FROM user_projects/)) return d.owned.some(([u, pr]) => u === p[0] && pr === p[1]) ? [{ project_id: p[1] }] : [];
    if (has(/^SELECT id, name FROM studio_topics/)) return mine(d.topics, p).filter((x) => x.id != null).map((x) => ({ id: x.id, name: x.name }));
    if (has(/FROM studio_topics WHERE/)) return group(mine(d.topics, p), ['kind', 'approval']);
    if (has(/FROM studio_prompts/)) return [{ total: mine(d.prompts, p).filter((x) => x.status !== 'superseded').length }];
    if (has(/FROM studio_articles/)) return group(mine(d.articles, p), ['status']);
    if (has(/^SELECT \* FROM studio_runs/)) return mine(d.runs, p).sort((a, b) => b.id - a.id).slice(0, 1);
    if (has(/FROM studio_run_stages/)) return d.stages.filter((s) => s.run_id === p[0]);
    if (has(/FROM studio_run_logs/)) return d.logs.filter((l) => l.run_id === p[0]).sort((a, b) => b.id - a.id).slice(0, 15);
    if (has(/FROM studio_competitor_pages/)) return group(mine(d.pages, p), ['status']);
    if (has(/FROM studio_topic_research/)) return group(d.research, ['status']);
    if (has(/FROM studio_semantic_results/)) return group(d.semantic, ['status']);
    if (has(/FROM gsc_connections/)) return d.gsc.slice(0, 1);
    if (has(/FROM studio_cms_connections/)) return mine(d.cms, p).slice(0, 1);
    throw new Error(`unhandled: ${sql}`);
  };
  return { d, query: async (s, p) => run(s, p), queryOne: async (s, p) => run(s, p)[0] || null, insert: async () => ({}), update: async () => ({}) };
}

const NONE = { resolveDeepSeekApiKey: async () => '', getAdminSetting: async () => '', readLastSynced: async () => null };
const t = (u, p, kind, approval) => ({ user_id: u, project_id: p, kind, approval });
const a = (u, p, status) => ({ user_id: u, project_id: p, status });

test('counts equal seeded rows and ignore other projects', async () => {
  const db = makeDb({
    topics: [t(1, 'p1', 'main', 'approved'), t(1, 'p1', 'main', 'rejected'), t(1, 'p1', 'supporting', 'proposed'), t(1, 'p1', 'supporting', 'approved'), t(2, 'p1', 'main', 'approved'), t(1, 'p2', 'main', 'approved')],
    prompts: [{ user_id: 1, project_id: 'p1', status: 'generated' }, { user_id: 1, project_id: 'p1', status: 'superseded' }],
    articles: ['pending', 'generating', 'optimizing', 'needs_review', 'needs_review', 'draft', 'ready_to_publish', 'published', 'failed'].map((s) => a(1, 'p1', s)).concat([a(2, 'p1', 'published')]),
    pages: [{ user_id: 1, project_id: 'p1', status: 'done' }, { user_id: 1, project_id: 'p1', status: 'failed' }],
    semantic: [{ status: 'done' }, { status: 'done' }]
  });
  const o = await getOverview(1, 'p1', { db, env: {}, deps: NONE });
  assert.deepEqual(o.counts, { mainTopics: 2, supportingTopics: 2, opportunities: 3, prompts: 1, articles: 9, generating: 2, optimizing: 1, needsReview: 2, readyToPublish: 1, drafts: 1, published: 1, failed: 1 });
  assert.deepEqual(o.research.competitor.pages, { done: 1, failed: 1 });
  assert.deepEqual(o.research.semantic.results, { done: 2 });
});

test('empty project yields zeros and null run, never fake values', async () => {
  const o = await getOverview(1, 'p1', { db: makeDb(), env: {}, deps: NONE });
  assert.equal(o.counts.articles, 0);
  assert.equal(o.counts.mainTopics, 0);
  assert.equal(o.run, null);
  assert.deepEqual(o.stageSummary, { done: 0, pending: 0, failed: 0, awaiting: 0 });
  assert.deepEqual(o.recentActivity, []);
  assert.equal(o.lastProcessedAt, null);
});

test('foreign project is a 404', async () => {
  await assert.rejects(getOverview(2, 'p1', { db: makeDb(), env: {}, deps: NONE }), (e) => e.status === 404);
});

test('integrations report not_configured honestly', async () => {
  const o = await getOverview(1, 'p1', { db: makeDb(), env: {}, deps: NONE });
  for (const k of ['gsc', 'serp', 'deepseek', 'claude', 'cms']) assert.equal(o.integrations[k].status, 'not_configured', k);
});

test('integrations report connected, without leaking secrets', async () => {
  const db = makeDb({ gsc: [{ id: 1 }], cms: [{ user_id: 1, project_id: 'p1', cms: 'wordpress', status: 'connected', last_error: null }] });
  const deps = { resolveDeepSeekApiKey: async () => 'sk-secret', getAdminSetting: async (k) => (k === 'dataforseo_login' ? 'login' : k === 'dataforseo_password' ? 'pw-secret' : ''), readLastSynced: async () => '2026-11-01T00:00:00.000Z' };
  const o = await getOverview(1, 'p1', { db, env: {}, deps });
  assert.equal(o.integrations.gsc.status, 'connected');
  assert.equal(o.integrations.gsc.lastSyncedAt, '2026-11-01T00:00:00.000Z');
  assert.equal(o.integrations.deepseek.status, 'connected');
  assert.equal(o.integrations.serp.status, 'connected');
  assert.equal(o.integrations.cms.status, 'connected');
  assert.doesNotMatch(JSON.stringify(o), /sk-secret|pw-secret/);
});

test('serp needs both login and password', async () => {
  const deps = { ...NONE, getAdminSetting: async (k) => (k === 'dataforseo_login' ? 'login' : '') };
  const o = await getOverview(1, 'p1', { db: makeDb(), env: {}, deps });
  assert.equal(o.integrations.serp.status, 'not_configured');
});

test('run, stage summary, recent activity capped at 15, last processed', async () => {
  const logs = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, run_id: 5, level: 'info', stage: 'crawl', message: `m${i}`, created_at: new Date(2026, 10, 1, 0, i) }));
  const db = makeDb({
    runs: [{ id: 4, user_id: 1, project_id: 'p1', status: 'completed' }, { id: 5, user_id: 1, project_id: 'p1', status: 'running', started_at: new Date(2026, 10, 1) }],
    stages: [['crawl', 'done'], ['profile', 'done'], ['serp', 'awaiting_serp'], ['x', 'failed'], ['y', 'pending'], ['z', 'running']].map(([stage, status], i) => ({ run_id: 5, stage, topic_id: null, status, attempts: i, error: status === 'failed' ? 'boom' : null })),
    logs
  });
  const o = await getOverview(1, 'p1', { db, env: {}, deps: NONE });
  assert.equal(o.run.id, 5);
  assert.equal(o.run.stages.length, 6);
  assert.deepEqual(o.stageSummary, { done: 2, pending: 2, failed: 1, awaiting: 1 });
  assert.equal(o.recentActivity.length, 15);
  assert.equal(o.recentActivity[0].message, 'm19');
  assert.equal(o.lastProcessedAt, new Date(Date.UTC(2026, 10, 1, 0, 19)).toISOString());
});

test('endpoint: 401 without user, 400 without projectId, 404 foreign, 200 own', async () => {
  const env = {};
  const req = (qs, method = 'GET') => ({ request: new Request(`http://x/api/studio/overview${qs}`, { method }), env });
  const db = makeDb();
  const base = { db, overviewDeps: NONE };
  assert.equal((await handleStudioOverviewRequest(req('?projectId=p1'), { ...base, requireUser: async () => null })).status, 401);
  assert.equal((await handleStudioOverviewRequest(req(''), { ...base, requireUser: async () => ({ uid: 1 }) })).status, 400);
  assert.equal((await handleStudioOverviewRequest(req('?projectId=p1'), { ...base, requireUser: async () => ({ uid: 9 }) })).status, 404);
  assert.equal((await handleStudioOverviewRequest(req('?projectId=p1', 'POST'), { ...base, requireUser: async () => ({ uid: 1 }) })).status, 405);
  const ok = await handleStudioOverviewRequest(req('?projectId=p1'), { ...base, requireUser: async () => ({ uid: 1 }) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).counts.articles, 0);
});

test('a run paused by a provider failure exposes the provider message; other statuses do not', async () => {
  const msg = 'DeepSeek: Insufficient Balance. Studio is paused. Add credit to the DeepSeek account, then press Resume.';
  const db = makeDb({ runs: [{ id: 5, user_id: 1, project_id: 'p1', status: 'paused', last_error: msg }] });
  const paused = await getOverview(1, 'p1', { db, deps: NONE });
  assert.equal(paused.run.lastError, msg);
  db.d.runs[0].status = 'failed';
  const failed = await getOverview(1, 'p1', { db, deps: NONE });
  assert.equal(failed.run.lastError, null);
});

test("run exposes startedAt and each stage carries its topic name for the live \"working on\" line", async () => {
  const db = makeDb({
    topics: [{ id: 7, user_id: 1, project_id: "p1", kind: "main", approval: "approved", name: "seo company lahore" }],
    runs: [{ id: 5, user_id: 1, project_id: "p1", status: "running", started_at: "2026-11-12 10:00:00" }],
    stages: [{ run_id: 5, stage: "competitors", topic_id: 7, status: "running", attempts: 1, error: null }, { run_id: 5, stage: "crawl", topic_id: null, status: "done", attempts: 1, error: null }]
  });
  const o = await getOverview(1, "p1", { db, deps: NONE });
  assert.equal(o.run.startedAt, "2026-11-12T10:00:00.000Z");
  assert.equal(o.run.stages.find((x) => x.stage === "competitors").topicName, "seo company lahore");
  assert.equal(o.run.stages.find((x) => x.stage === "crawl").topicName, null);
});

test('both AI providers are reported separately; the active one is flagged; only presence is returned', async () => {
  const settings = (over) => async (k) => ({ dataforseo_login: '', ...over })[k] || '';
  // Claude active with its own key and a chosen model; DeepSeek has no key
  let o = await getOverview(1, 'p1', { db: makeDb(), env: {}, deps: { ...NONE, getAdminSetting: settings({ ai_provider: 'claude', claude_api_key: 'sk-ant-secret', claude_model: 'claude-opus-5-5' }) } });
  assert.deepEqual(o.integrations.claude, { status: 'connected', detail: 'API key present', model: 'claude-opus-5-5', active: true });
  assert.equal(o.integrations.deepseek.status, 'not_configured');
  assert.equal(o.integrations.deepseek.active, false);
  assert.deepEqual(o.integrations.activeAi, { provider: 'claude', label: 'Claude', model: 'claude-opus-5-5', status: 'connected' });
  assert.doesNotMatch(JSON.stringify(o), /sk-ant-secret/);
  // nothing set: DeepSeek is the default provider, Claude is not configured and uses its default model
  o = await getOverview(1, 'p1', { db: makeDb(), env: {}, deps: NONE });
  assert.equal(o.integrations.activeAi.provider, 'deepseek');
  assert.equal(o.integrations.deepseek.active, true);
  assert.deepEqual([o.integrations.claude.status, o.integrations.claude.active, o.integrations.claude.model], ['not_configured', false, 'claude-sonnet-5-5']);
  // Claude active but its key missing: reported honestly (no silent fallback)
  o = await getOverview(1, 'p1', { db: makeDb(), env: {}, deps: { ...NONE, resolveDeepSeekApiKey: async () => 'sk-ds', getAdminSetting: settings({ ai_provider: 'claude' }) } });
  assert.deepEqual([o.integrations.activeAi.provider, o.integrations.activeAi.status, o.integrations.deepseek.status], ['claude', 'not_configured', 'connected']);
});
