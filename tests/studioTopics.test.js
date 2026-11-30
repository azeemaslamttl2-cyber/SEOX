import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, registerHandler, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import { StudioAiError } from '../functions/_lib/studio-ai.js';
import {
  dedupeKey, jaccard, contentTokens, computePriority, identifyMainTopics, loadTopicRows
} from '../functions/_lib/studio-topics.js';
import { handleStudioTopicsRequest } from '../functions/api/studio/topics.js';
import '../functions/_lib/studio-handlers.js';

const PROFILE = {
  name: 'Acme Shoes', description: 'Online store selling running shoes and trail footwear', industry: 'Footwear retail',
  products_services: ['running shoes', 'trail shoes'], categories: ['footwear'], audience: ['runners'], existing_topics: [], brand_variations: ['acme']
};
const KW = {
  source: 'gsc',
  keywords: [
    { keyword: 'running shoes', clicks: 10, impressions: 5000, position: 12, isBranded: false },
    { keyword: 'trail shoes', clicks: 2, impressions: 300, position: 25, isBranded: false }
  ],
  irrelevant: ['free ringtones'], cannibalization: [], seeds: {}
};

const mainItem = (name, kw, extra = {}) => ({
  name, description: `${name} guide`, primary_keyword: kw, secondary_keywords: ['a'], related_queries: ['q'], intent: 'commercial',
  audience: 'runners', business_relevance: 'core', search_opportunity: 'good', existing_coverage: 'none', competitor_coverage: 'some',
  content_gaps: ['gap'], content_type: 'guide', priority: 'high', recommended_action: 'create', ...extra
});
const supItem = (name, kw, extra = {}) => ({
  name, primary_keyword: kw, related_keywords: ['r'], search_queries: ['q'], intent: 'informational', entities: ['e'],
  competitor_coverage: 'some', existing_coverage: 'none', content_gap: 'gap', article_type: 'how-to', priority: 'medium', ...extra
});

function makeAi({ mains = [], supporting = {}, failFor = [] } = {}) {
  const calls = [];
  const callAi = async ({ data }) => {
    calls.push(data.task === 'main_topics' ? 'main' : data.mainTopic.name);
    if (data.task === 'main_topics') return { json: { topics: mains } };
    if (failFor.includes(data.mainTopic.name)) throw new StudioAiError('upstream', 'boom', { retryable: false });
    return { json: { topics: supporting[data.mainTopic.name] || [] } };
  };
  return { callAi, calls };
}

async function setup({ ai, settings = {}, pages = [], kw = KW, profile = PROFILE } = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs[0].status = 'done';
  const run = db.t.runs[0];
  await enqueueStageJob({ db }, run, { jobType: 'studio.topics', stage: 'topics' });
  const deps = {
    callAi: ai.callAi,
    getProfile: async () => (profile ? { profile } : null),
    getKeywordContext: async () => ({ context: kw }),
    listPages: async () => pages,
    getStudioSettings: async () => ({ maxMainTopics: 8, maxSupportingPerMain: 6, autoApproveTopics: true, stages: {}, ...settings })
  };
  return { db, deps, run };
}
const drain = async (db, deps, max = 30) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) return;
  }
};
const rerun = async (db, run, deps, suffix) => {
  await enqueueStageJob({ db }, run, { jobType: 'studio.topics', stage: 'topics', idempotencyKey: `again:${suffix}`, payload: { gen: suffix } });
  await drain(db, deps);
};
const names = (db, kind) => db.t.topics.filter((t) => t.kind === kind).map((t) => t.name).sort();

test('normalisation: dedupe key is case, punctuation, plural and order insensitive; jaccard works', () => {
  assert.equal(dedupeKey('Running Shoes!'), dedupeKey('shoe, running'));
  assert.notEqual(dedupeKey('running shoes'), dedupeKey('trail shoes'));
  assert.equal(jaccard(contentTokens('best running shoes for men'), contentTokens('best running shoes men')), 1);
  assert.ok(dedupeKey('x'.repeat(500)).length <= 190);
});

test('handler is registered', () => assert.equal(typeof HANDLERS['studio.topics'], 'function'));

test('hierarchy: supporting topics link to their main parent; auto-approved when setting is on', async () => {
  const ai = makeAi({
    mains: [mainItem('Running Shoes', 'running shoes'), mainItem('Trail Shoes', 'trail shoes', { priority: 'medium' })],
    supporting: { 'Running Shoes': [supItem('Best running shoes for flat feet', 'running shoes for flat feet')], 'Trail Shoes': [supItem('How to clean trail shoes', 'clean trail shoes')] }
  });
  const { db, deps } = await setup({ ai });
  await drain(db, deps);
  const mains = db.t.topics.filter((t) => t.kind === 'main');
  const subs = db.t.topics.filter((t) => t.kind === 'supporting');
  assert.equal(mains.length, 2);
  assert.equal(subs.length, 2);
  for (const s of subs) assert.ok(mains.some((m) => m.id === s.parent_id));
  assert.equal(db.t.topics.find((t) => t.name === 'How to clean trail shoes').parent_id, mains.find((m) => m.name === 'Trail Shoes').id);
  assert.ok(db.t.topics.every((t) => t.approval === 'approved'));
  assert.equal(db.t.stages.find((s) => s.stage === 'topics').status, 'done');
  const opp = JSON.parse(db.t.topics.find((t) => t.name === 'Running Shoes').opportunity);
  assert.match(opp.formula, /round\(100/);
  assert.ok(opp.relevance > 0 && opp.gsc.impressions === 5000);
});

test('autoApproveTopics=false leaves topics proposed; competitors enqueued only when handler exists', async () => {
  const realCompetitors = HANDLERS['studio.competitors']; // registered by studio-competitors.js; simulate "not yet registered"
  delete HANDLERS['studio.competitors'];
  const ai = makeAi({ mains: [mainItem('Running Shoes', 'running shoes')] });
  const off = await setup({ ai, settings: { autoApproveTopics: false } });
  await drain(off.db, off.deps);
  assert.equal(off.db.t.topics[0].approval, 'proposed');

  assert.equal(HANDLERS['studio.competitors'], undefined);
  const a = await setup({ ai });
  await drain(a.db, a.deps);
  assert.equal(a.db.t.jobs.filter((j) => j.job_type === 'studio.competitors').length, 0);

  registerHandler('studio.competitors', async () => ({ outcome: 'done' }));
  try {
    const b = await setup({ ai });
    await drain(b.db, b.deps);
    const jobs = b.db.t.jobs.filter((j) => j.job_type === 'studio.competitors');
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].topic_id, b.db.t.topics[0].id);
  } finally {
    if (realCompetitors) HANDLERS['studio.competitors'] = realCompetitors; else delete HANDLERS['studio.competitors'];
  }
});

test('duplicates: exact key, in-batch near-duplicate, near-duplicate of existing topic', async () => {
  const ai = makeAi({
    mains: [mainItem('Running Shoes', 'running shoes'), mainItem('Running Shoes Again', 'Running Shoe!'), mainItem('Trail Shoes', 'trail shoes')],
    supporting: { 'Running Shoes': [supItem('Shoe Running', 'shoes running'), supItem('Running shoes for beginners', 'best running shoes for beginners')] }
  });
  const { db, deps, run } = await setup({ ai });
  await drain(db, deps);
  assert.deepEqual(names(db, 'main'), ['Running Shoes', 'Trail Shoes']);
  assert.deepEqual(names(db, 'supporting'), ['Running shoes for beginners']);

  // a later run proposing a near-duplicate (Jaccard 4/5 = 0.8) of the existing supporting topic is rejected
  const ai2 = makeAi({
    mains: [mainItem('Running Shoes', 'running shoes')],
    supporting: { 'Running Shoes': [supItem('Beginners', 'best running shoes beginners guide'), supItem('Brand new angle', 'running shoes marathon training')] }
  });
  await rerun(db, run, { ...deps, callAi: ai2.callAi }, 'x1');
  assert.deepEqual(names(db, 'supporting'), ['Brand new angle', 'Running shoes for beginners']);
  assert.equal(db.t.topics.length, 4);
});

test('existing site pages: matching page turns create into optimize / refresh / consolidate / cannibalization with reason', async () => {
  const old = new Date(Date.now() - 800 * 86400000).toISOString();
  const pages = [
    { url: 'https://acme.test/running-shoes', title: 'Running Shoes | Acme', state: 'active', last_changed_at: new Date().toISOString() },
    { url: 'https://acme.test/trail-shoes', title: 'Trail Shoes - Acme', state: 'active', last_changed_at: old },
    { url: 'https://acme.test/blog/waterproof-shoes', title: 'Waterproof Shoes', state: 'active' },
    { url: 'https://acme.test/waterproof-shoes-2', title: 'Waterproof shoe', state: 'active' },
    { url: 'https://acme.test/old', title: 'Gone', state: 'removed' }
  ];
  const kw = { ...KW, cannibalization: [{ keyword: 'shoe cleaning', pages: 2 }] };
  const ai = makeAi({
    mains: [mainItem('Running Shoes', 'running shoes', { recommended_action: 'create' }), mainItem('Trail Shoes', 'trail shoes'),
      mainItem('Waterproof Shoes', 'waterproof shoes'), mainItem('Shoe Cleaning', 'shoe cleaning'), mainItem('Insoles', 'running insoles shoes', { recommended_action: 'refresh' })]
  });
  const { db, deps } = await setup({ ai, pages, kw });
  await drain(db, deps);
  const action = (n) => db.t.topics.find((t) => t.name === n).recommended_action;
  assert.equal(action('Running Shoes'), 'optimize');
  assert.equal(action('Trail Shoes'), 'refresh');
  assert.equal(action('Waterproof Shoes'), 'consolidate');
  assert.equal(action('Shoe Cleaning'), 'review_cannibalization');
  assert.equal(action('Insoles'), 'create'); // the AI's claim alone never changes the action
  const cov = JSON.parse(db.t.topics.find((t) => t.name === 'Running Shoes').coverage);
  assert.match(cov.action_reason, /existing page/i);
  assert.equal(cov.existing_pages[0].url, 'https://acme.test/running-shoes');
});

test('irrelevant keywords are dropped (classified irrelevant, or unrelated to the profile) even if the AI claims relevance', async () => {
  const ai = makeAi({
    mains: [
      mainItem('Running Shoes', 'running shoes'),
      mainItem('Ringtones', 'free ringtones', { business_relevance: 'extremely relevant' }),
      mainItem('Cruises', 'cheap caribbean cruises', { business_relevance: 'highly relevant to the business', priority: 'high' })
    ]
  });
  const { db, deps } = await setup({ ai });
  await drain(db, deps);
  assert.deepEqual(names(db, 'main'), ['Running Shoes']);
});

test('user approval, priority and name edits survive a re-run; planned date kept', async () => {
  const ai = makeAi({ mains: [mainItem('Running Shoes', 'running shoes')], supporting: { 'Running Shoes': [supItem('Fit guide', 'running shoe fit')] } });
  const { db, deps, run } = await setup({ ai, settings: { autoApproveTopics: false } });
  await drain(db, deps);
  const call = (method, body) => handleStudioTopicsRequest({ request: new Request('http://x/api/studio/topics?projectId=p1', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env: {} }, { db, requireUser: async () => ({ uid: 1 }) });
  const main = db.t.topics.find((t) => t.kind === 'main');
  const sub = db.t.topics.find((t) => t.kind === 'supporting');
  assert.equal((await call('PUT', { id: main.id, approval: 'approved', priority: 91, plannedDate: '2027-01-15', name: 'My Name' })).status, 200);
  assert.equal((await call('PUT', { id: sub.id, approval: 'rejected' })).status, 200);

  const ai2 = makeAi({ mains: [mainItem('Renamed By AI', 'running shoes', { description: 'new text' })], supporting: { 'My Name': [supItem('Fit guide', 'running shoe fit'), supItem('Sizing', 'running shoe sizing')] } });
  await rerun(db, run, { ...deps, callAi: ai2.callAi, getStudioSettings: async () => ({ maxMainTopics: 8, maxSupportingPerMain: 6, autoApproveTopics: true, stages: {} }) }, 'x2');
  const m = db.t.topics.find((t) => t.id === main.id);
  assert.equal(m.approval, 'approved');
  assert.equal(m.priority, 91);
  assert.equal(m.name, 'My Name');
  assert.equal(m.planned_date, '2027-01-15');
  assert.equal(m.description, 'new text'); // untouched field is refreshed
  assert.equal(db.t.topics.filter((t) => t.kind === 'main').length, 1);
  // rejected topic is not resurrected, even with auto-approve on
  assert.equal(db.t.topics.find((t) => t.id === sub.id).approval, 'rejected');
  assert.equal(db.t.topics.filter((t) => t.primary_keyword === 'running shoe fit').length, 1);
  assert.equal(db.t.topics.find((t) => t.name === 'Sizing').approval, 'approved');
});

test('limits: maxMainTopics and maxSupportingPerMain are enforced, and existing topics count toward them', async () => {
  const many = ['running shoes', 'trail shoes', 'road shoes', 'kids shoes', 'racing shoes'].map((k, i) => mainItem(`M${i}`, k));
  const subs = ['shoe laces', 'shoe insoles', 'shoe socks', 'shoe care'].map((k, i) => supItem(`S${i}`, k));
  const ai = makeAi({ mains: many, supporting: { M0: subs, M1: subs.map((s, i) => ({ ...s, name: `T${i}`, primary_keyword: `${s.primary_keyword} trail` })) } });
  const { db, deps, run } = await setup({ ai, settings: { maxMainTopics: 2, maxSupportingPerMain: 2 }, kw: { ...KW, keywords: [] } });
  await drain(db, deps);
  assert.equal(db.t.topics.filter((t) => t.kind === 'main').length, 2);
  for (const m of db.t.topics.filter((t) => t.kind === 'main')) assert.ok(db.t.topics.filter((t) => t.parent_id === m.id).length <= 2);
  await rerun(db, run, deps, 'x3'); // re-running must not exceed the limits either
  assert.equal(db.t.topics.filter((t) => t.kind === 'main').length, 2);
  for (const m of db.t.topics.filter((t) => t.kind === 'main')) assert.ok(db.t.topics.filter((t) => t.parent_id === m.id).length <= 2);
  // never padded to the limit: fewer proposals -> fewer topics
  const few = await setup({ ai: makeAi({ mains: [mainItem('Only', 'running shoes')] }), settings: { maxMainTopics: 8 } });
  await drain(few.db, few.deps);
  assert.equal(few.db.t.topics.length, 1);
});

test('one main topic failing its supporting call does not fail the others', async () => {
  const ai = makeAi({
    mains: [mainItem('Running Shoes', 'running shoes'), mainItem('Trail Shoes', 'trail shoes', { priority: 'medium' })],
    supporting: { 'Trail Shoes': [supItem('Trail grip', 'trail shoe grip')] }, failFor: ['Running Shoes']
  });
  const { db, deps } = await setup({ ai });
  await drain(db, deps);
  assert.deepEqual(names(db, 'main'), ['Running Shoes', 'Trail Shoes']);
  assert.deepEqual(names(db, 'supporting'), ['Trail grip']);
  const stage = db.t.stages.find((s) => s.stage === 'topics');
  assert.equal(stage.status, 'done');
  assert.ok(db.t.topics.every((t) => t.approval === 'approved'));
  assert.ok(db.t.logs.some((l) => /Supporting topics failed for "Running Shoes"/.test(l.message)));
});

test('invalid AI JSON is rejected: nothing stored, job retried', async () => {
  const callAi = async () => ({ json: { topics: [{ name: 'No keyword' }] } });
  const { db, deps } = await setup({ ai: { callAi } });
  await drain(db, deps, 1);
  assert.equal(db.t.topics.length, 0);
  const job = db.t.jobs.find((j) => j.job_type === 'studio.topics');
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 1);
  await assert.rejects(() => identifyMainTopics({ db, userId: 1, projectId: 'p1', deps }), /schema/);
  assert.equal((await loadTopicRows(db, 1, 'p1')).length, 0);
});

test('missing DeepSeek key -> awaiting; missing profile -> failed permanently, no topics', async () => {
  const noKey = async () => { throw new StudioAiError('no_key', 'DeepSeek API key is not configured.'); };
  const a = await setup({ ai: { callAi: noKey } });
  await drain(a.db, a.deps, 1);
  assert.equal(a.db.t.stages.find((s) => s.stage === 'topics').status, 'awaiting');
  const b = await setup({ ai: makeAi({ mains: [] }), profile: null });
  await drain(b.db, b.deps, 1);
  assert.equal(b.db.t.stages.find((s) => s.stage === 'topics').status, 'failed');
});

test('priority formula is deterministic and bounded', () => {
  const hi = computePriority({ assessment: { inContext: true, overlap: 1, metrics: { impressions: 10000, position: 15 } }, action: 'create', aiPriority: 'high' });
  const dup = computePriority({ assessment: { inContext: true, overlap: 1, metrics: { impressions: 10000, position: 15 } }, action: 'optimize', aiPriority: 'high' });
  assert.ok(hi.priority > dup.priority && hi.priority <= 100);
  assert.deepEqual(hi, computePriority({ assessment: { inContext: true, overlap: 1, metrics: { impressions: 10000, position: 15 } }, action: 'create', aiPriority: 'high' }));
  assert.equal(hi.inputs.gap, 1);
});

// ---------------------------------------------------------------- API

const api = (db, extra = {}) => (method, path, body) => handleStudioTopicsRequest({
  request: new Request(`http://x/api/studio/topics${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env: {}
}, { db, requireUser: async () => ({ uid: 1 }), ...extra });

test('API: 401 without session, foreign project and foreign topic are 404, bad input is 400', async () => {
  const db = createFakeStudioDb();
  const unauth = await handleStudioTopicsRequest({ request: new Request('http://x/api/studio/topics?projectId=p1'), env: {} }, { db, requireUser: async () => { const e = new Error('no'); e.status = 401; throw e; } });
  assert.equal(unauth.status, 401);
  const call = api(db);
  for (const [m, body] of [['GET'], ['PUT', { id: 1, name: 'x' }], ['POST', { action: 'bulk', ids: [1], approval: 'approved' }], ['POST', { action: 'rediscover' }]]) {
    assert.equal((await call(m, '?projectId=other', body)).status, 404, m);
  }
  assert.equal((await call('GET', '')).status, 400);
  assert.equal((await call('PUT', '?projectId=p1', { id: 'x', name: 'n' })).status, 400);
  assert.equal((await call('PUT', '?projectId=p1', { id: 5, approval: 'maybe' })).status, 400);
  assert.equal((await call('PUT', '?projectId=p1', { id: 5, plannedDate: '2027-02-30' })).status, 400);
  assert.equal((await call('PUT', '?projectId=p1', { id: 5, priority: 400 })).status, 400);
  assert.equal((await call('PUT', '?projectId=p1', { id: 5, dedupe_key: 'x' })).status, 400);
  assert.equal((await call('PUT', '?projectId=p1', { id: 5, name: 'ok' })).status, 404);
  assert.equal((await call('POST', '?projectId=p1', { action: 'bulk', ids: [], approval: 'approved' })).status, 400);
  assert.equal((await call('POST', '?projectId=p1', { action: 'bulk', ids: [999], approval: 'approved' })).status, 404);
  assert.equal((await call('POST', '?projectId=p1', { action: 'nope' })).status, 400);
  assert.equal((await call('DELETE', '?projectId=p1')).status, 405);
});

test('API: a topic of another project/user is invisible (404) and untouched', async () => {
  const db = createFakeStudioDb({ projects: [[1, 'p1'], [2, 'p2']] });
  db.t.topics.push({ id: 50, user_id: 2, project_id: 'p2', kind: 'main', name: 'Theirs', approval: 'proposed', priority: 1, dedupe_key: 'theirs', coverage: '{}' });
  const call = api(db);
  assert.equal((await call('PUT', '?projectId=p1', { id: 50, approval: 'approved' })).status, 404);
  assert.equal((await call('POST', '?projectId=p1', { action: 'bulk', ids: [50], approval: 'approved' })).status, 404);
  assert.equal(db.t.topics[0].approval, 'proposed');
  assert.deepEqual((await (await call('GET', '?projectId=p1&tree=1')).json()).tree, []);
});

test('API: tree with derived statuses, PUT flags edits, bulk approve enqueues competitors once, rediscover queues a fresh job', async () => {
  const ai = makeAi({ mains: [mainItem('Running Shoes', 'running shoes'), mainItem('Trail Shoes', 'trail shoes')], supporting: { 'Running Shoes': [supItem('Fit', 'running shoe fit')] } });
  const { db, deps } = await setup({ ai, settings: { autoApproveTopics: false } });
  await drain(db, deps);
  const call = api(db);
  const main = db.t.topics.find((t) => t.name === 'Running Shoes');
  db.t.research.push({ topic_id: main.id, status: 'done' });
  db.t.semantic.push(...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((tool) => ({ topic_id: main.id, tool, status: 'done' })));
  db.t.prompts.push({ topic_id: main.id, status: 'approved' }, { topic_id: main.id, status: 'superseded' });
  db.t.articles.push({ id: 'art-1', topic_id: main.id, user_id: 1, project_id: 'p1', status: 'draft', score: '88.50' });
  db.t.publications.push({ article_id: 'art-1', status: 'draft_saved' });

  const tree = (await (await call('GET', '?projectId=p1&tree=1')).json()).tree;
  assert.equal(tree.length, 2);
  const rs = tree.find((t) => t.name === 'Running Shoes');
  assert.equal(rs.children.length, 1);
  assert.equal(rs.children[0].parentId, rs.id);
  assert.deepEqual(rs.statuses, { research: 'done', semantic: 'done', prompt: 'approved', article: 'draft', articleId: 'art-1', articleStatus: 'draft', score: 88.5, publishing: 'draft_saved' });
  assert.equal(tree.find((t) => t.name === 'Trail Shoes').statuses.article, 'none');

  const put = await (await call('PUT', '?projectId=p1', { id: rs.id, priority: 77, name: 'Edited', plannedDate: '2027-03-01' })).json();
  assert.deepEqual(put.topic.userEdited.sort(), ['name', 'priority']);
  assert.equal(put.topic.plannedDate, '2027-03-01');

  registerHandler('studio.competitors', async () => ({ outcome: 'done' }));
  try {
    const ids = db.t.topics.map((t) => t.id);
    const bulk = await (await call('POST', '?projectId=p1', { action: 'bulk', ids, approval: 'approved' })).json();
    assert.equal(bulk.updated, 3);
    assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.competitors').length, 3);
    await call('POST', '?projectId=p1', { action: 'bulk', ids, approval: 'approved' });
    assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.competitors').length, 3); // idempotent
  } finally {
    delete HANDLERS['studio.competitors'];
  }
  assert.ok(db.t.topics.every((t) => t.approval === 'approved'));

  const before = db.t.jobs.filter((j) => j.job_type === 'studio.topics').length;
  assert.equal((await call('POST', '?projectId=p1', { action: 'rediscover' })).status, 202);
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.topics').length, before + 1);
});
