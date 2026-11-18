import test from 'node:test';
import assert from 'node:assert/strict';
import { getOverview } from '../functions/_lib/studio-overview.js';
import { handleStudioOverviewRequest } from '../functions/api/studio/overview.js';

// Tiny fake that evaluates the aggregate queries over seeded rows (scoped by user_id/project_id).
function makeDb(seed = {}) {
  const d = { topics: [], prompts: [], articles: [], runs: [], stages: [], logs: [], pages: [], research: [], semantic: [], cms: [], gsc: [], topicKeywords: [], kwSources: [], owned: [[1, 'p1']], ...seed };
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
    // keyword collection (summary + lazily loaded detail)
    if (has(/^SELECT COUNT\(\*\) AS total, COUNT\(DISTINCT topic_id\) AS topics/)) {
      const rows = mine(d.topicKeywords, p);
      const sum = (k) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
      return [{ total: rows.length, topics: new Set(rows.map((r) => r.topic_id)).size, project: sum('in_project'), topic: sum('in_topic'), ubersuggest: sum('in_ubersuggest'), autocomplete: sum('in_autocomplete') }];
    }
    if (has(/FROM studio_topic_keywords WHERE user_id = \? AND project_id = \? GROUP BY topic_id/)) {
      const rows = mine(d.topicKeywords, p);
      const byTopic = new Map();
      rows.forEach((r) => { const e = byTopic.get(r.topic_id) || { topic_id: r.topic_id, total: 0, maxId: 0 }; e.total += 1; e.maxId = Math.max(e.maxId, r.id); byTopic.set(r.topic_id, e); });
      return [...byTopic.values()].sort((a, b) => b.maxId - a.maxId).slice(0, 6).map(({ topic_id, total }) => ({ topic_id, total }));
    }
    if (has(/FROM studio_keyword_sources WHERE user_id = \? AND project_id = \? AND source IN/)) return mine(d.kwSources, p).filter((r) => ['ubersuggest', 'autocomplete'].includes(r.source));
    if (has(/FROM studio_keyword_sources WHERE user_id = \? AND project_id = \? AND source = 'finalized'/)) return mine(d.kwSources, p).filter((r) => r.source === 'finalized');
    if (has(/^SELECT id, name FROM studio_topics WHERE id = \?/)) return d.topics.filter((x) => String(x.id) === String(p[0]) && String(x.user_id) === String(p[1]) && x.project_id === p[2]).map((x) => ({ id: x.id, name: x.name }));
    if (has(/^SELECT id FROM studio_topic_keywords WHERE topic_id = \?/)) return d.topicKeywords.filter((r) => String(r.topic_id) === String(p[0]) && String(r.user_id) === String(p[1]) && r.project_id === p[2]).sort((a, b) => a.id - b.id).slice(0, 200).map((r) => ({ id: r.id }));
    if (has(/^SELECT id, keyword, primary_source, sources FROM studio_topic_keywords WHERE id IN/)) return d.topicKeywords.filter((r) => p.map(String).includes(String(r.id))).sort((a, b) => b.id - a.id); // deliberately unordered: the code must re-order by id
    if (has(/^SELECT source, status, found, error FROM studio_keyword_sources WHERE topic_id = \?/)) return d.kwSources.filter((r) => String(r.topic_id) === String(p[0]) && ['ubersuggest', 'autocomplete'].includes(r.source));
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

// ------------------------------------------------------------------ keyword sources in the overview

const kwSeed = () => {
  const row = (id, topic_id, keyword, flags, sources, over = {}) => ({ id, user_id: 1, project_id: 'p1', topic_id, keyword, primary_source: Object.keys(flags)[0].replace('in_', ''), in_project: 0, in_topic: 0, in_ubersuggest: 0, in_autocomplete: 0, ...flags, sources: JSON.stringify(sources), ...over });
  return {
    topics: [{ id: 5, user_id: 1, project_id: 'p1', kind: 'main', approval: 'approved', name: 'Solar panels' }, { id: 6, user_id: 1, project_id: 'p1', kind: 'main', approval: 'approved', name: 'Inverters' }],
    topicKeywords: [
      row(1, 5, 'solar panel price', { in_topic: 1, in_ubersuggest: 1 }, [{ source: 'topic', original: 'solar panel price', role: 'secondary' }, { source: 'ubersuggest', original: 'price solar panel', category: 'prepositions', modifier: 'for' }]),
      row(2, 5, 'how solar works', { in_autocomplete: 1 }, [{ source: 'autocomplete', original: 'how solar works', query: 'how solar' }]),
      row(3, 5, 'solar panel lahore', { in_project: 1 }, [{ source: 'project', original: 'solar panel lahore', data: { clicks: 4, impressions: 80 } }]),
      row(4, 6, 'best inverter', { in_topic: 1 }, [{ source: 'topic', original: 'best inverter', role: 'primary' }]),
    ],
    kwSources: [
      { id: 1, user_id: 1, project_id: 'p1', topic_id: 5, source: 'ubersuggest', status: 'done', found: 20, error: null },
      { id: 2, user_id: 1, project_id: 'p1', topic_id: 5, source: 'autocomplete', status: 'done', found: 14, error: '2 of 29 requests failed' },
      { id: 3, user_id: 1, project_id: 'p1', topic_id: 5, source: 'finalized', status: 'done', found: 3, suggestions: JSON.stringify({ total: 3, duplicatesRemoved: 4, perSource: { project: { retrieved: 1 }, topic: { retrieved: 2 }, ubersuggest: { retrieved: 3 }, autocomplete: { retrieved: 2 } }, notes: [] }) },
      { id: 4, user_id: 1, project_id: 'p1', topic_id: 6, source: 'ubersuggest', status: 'unavailable', found: 0, error: 'Ubersuggest endpoint down' },
      { id: 5, user_id: 1, project_id: 'p1', topic_id: 6, source: 'autocomplete', status: 'done', found: 9, error: null },
      { id: 6, user_id: 1, project_id: 'p1', topic_id: 6, source: 'finalized', status: 'done', found: 1, suggestions: JSON.stringify({ total: 1, duplicatesRemoved: 0, perSource: { topic: { retrieved: 1 } }, notes: ['Ubersuggest unavailable: Ubersuggest endpoint down'] }) },
    ],
  };
};

test('overview: keyword sources are summarised per source and per topic (no keyword lists in the polled payload)', async () => {
  const o = await getOverview(1, 'p1', { db: makeDb(kwSeed()), env: {}, deps: NONE });
  const ks = o.keywordSources;
  assert.deepEqual([ks.topics, ks.total], [2, 4]);
  assert.deepEqual(ks.bySource, { project: 1, topic: 2, ubersuggest: 1, autocomplete: 1 });
  assert.deepEqual(ks.sourceStatus, { ubersuggest: { done: 1, unavailable: 1 }, autocomplete: { done: 2, unavailable: 0 } });
  assert.deepEqual(ks.recent.map((r) => r.topicId), [6, 5], 'latest collection first');
  const solar = ks.recent.find((r) => r.topicId === 5);
  assert.equal(solar.topicName, 'Solar panels');
  assert.equal(solar.total, 3);
  assert.equal(solar.duplicatesRemoved, 4);
  assert.deepEqual(solar.perSource, { project: 1, topic: 2, ubersuggest: 3, autocomplete: 2 });
  assert.deepEqual(solar.status.autocomplete, { status: 'done', found: 14, error: '2 of 29 requests failed' });
  const inv = ks.recent.find((r) => r.topicId === 6);
  assert.equal(inv.status.ubersuggest.status, 'unavailable');
  assert.match(inv.notes[0], /Ubersuggest unavailable/);
  assert.ok(!JSON.stringify(ks).includes('sources":'), 'raw per-keyword source JSON stays out of the summary');
  assert.ok(!('keywords' in solar));
});

test('overview: no keyword collection yet gives an honest empty summary', async () => {
  const o = await getOverview(1, 'p1', { db: makeDb(), env: {}, deps: NONE });
  assert.deepEqual(o.keywordSources.total, 0);
  assert.deepEqual(o.keywordSources.recent, []);
  assert.deepEqual(o.keywordSources.bySource, { project: 0, topic: 0, ubersuggest: 0, autocomplete: 0 });
});

test('keyword detail: finalized list in collection order with every original and its source data; ownership enforced', async () => {
  const { getKeywordSourcesDetail } = await import('../functions/_lib/studio-overview.js');
  const db = makeDb(kwSeed());
  const d = await getKeywordSourcesDetail(1, 'p1', '5', { db, deps: {} });
  assert.equal(d.topicName, 'Solar panels');
  assert.deepEqual(d.keywords.map((k) => k.keyword), ['solar panel price', 'how solar works', 'solar panel lahore'], 'ordered by collection order even if rows come back unordered');
  assert.deepEqual(d.keywords[0].sources.map((s) => s.source), ['topic', 'ubersuggest']);
  assert.equal(d.keywords[0].sources[1].original, 'price solar panel');
  assert.equal(d.keywords[0].sources[1].category, 'prepositions');
  assert.deepEqual(d.keywords[2].sources[0].data, { clicks: 4, impressions: 80 });
  assert.equal(d.status.ubersuggest.found, 20);
  await assert.rejects(getKeywordSourcesDetail(2, 'p1', '5', { db, deps: {} }), (e) => e.status === 404); // not the owner of the project
  await assert.rejects(getKeywordSourcesDetail(1, 'p1', '999', { db, deps: {} }), (e) => e.status === 404);
  await assert.rejects(getKeywordSourcesDetail(1, 'p1', 'abc', { db, deps: {} }), (e) => e.status === 400);
});

test('overview endpoint: ?keywordTopic= returns the topic detail, otherwise the normal overview', async () => {
  const calls = [];
  const deps = {
    db: {}, requireUser: async () => ({ uid: 1 }),
    getOverview: async () => { calls.push('overview'); return { ok: 'overview' }; },
    getKeywordSourcesDetail: async (u, p, topic) => { calls.push(['detail', u, p, topic]); return { topicId: Number(topic), keywords: [] }; },
  };
  const get = (qs) => handleStudioOverviewRequest({ request: new Request(`http://x/api/studio/overview?projectId=p1${qs}`), env: {} }, deps);
  assert.deepEqual(await (await get('')).json(), { ok: 'overview' });
  assert.deepEqual(await (await get('&keywordTopic=7')).json(), { topicId: 7, keywords: [] });
  assert.deepEqual(calls, ['overview', ['detail', 1, 'p1', '7']]);
});
