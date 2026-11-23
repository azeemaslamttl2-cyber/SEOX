import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, registerHandler, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import { TOOLS } from '../functions/_lib/studio-semantic.js';
import {
  validatePromptOutput, missingMandatoryRules, comparePromptTexts, recommendDepth, PROMPT_SCHEMA, MIN_PROMPT_TEXT
} from '../functions/_lib/studio-prompts.js';
import { handleStudioPromptsRequest } from '../functions/api/studio/prompts.js';
import '../functions/_lib/studio-handlers.js';

const RULES = 'Write original content. Keep every fact accurate. Avoid keyword stuffing. Never copy competitor content. Make no unsupported claims.';
const PROMPT_TEXT = `You are writing about running shoes for beginners. ${RULES} `.repeat(1) + 'Cover cushioning, fit, drop and durability in plain language with practical examples. '.repeat(20);

function aiJson(over = {}) {
  return {
    topic_info: { main_topic: 'Running shoes', supporting_topic: '', parent_topic: '', description: 'Guide to running shoes', target_audience: 'Beginner runners', business_relevance: 'Core product line' },
    seo: { primary_keyword: 'running shoes', secondary_keywords: ['best running shoes'], related_queries: ['how to choose running shoes'], search_intent: 'informational', seo_title: 'Running Shoes: How to Choose the Right Pair', meta_description: 'Learn how to choose running shoes for your gait, terrain and budget with clear, practical guidance.', slug: 'Running Shoes Guide' },
    competitor_intelligence: { findings: ['Competitors cover cushioning'], common_subtopics: ['cushioning'], heading_structures: ['H2: Types'], content_gaps: ['injury prevention'], opportunities: ['add fit checklist'] },
    semantic_requirements: { required_entities: ['Nike'], generated_entities: ['cushion'], nlp_terms: ['shoe'], ngrams: ['running shoe'], unique_ngrams: ['x'], skip_gram_relationships: ['w'], contextual_terminology: ['gait'], key_concepts: ['pronation'] },
    article_structure: {
      h1: 'Running Shoes: A Practical Buying Guide',
      outline: [{ h2: 'Types of running shoes', h3s: ['Road', 'Trail'] }, { h2: 'Fit and sizing' }, { h2: 'Cushioning and drop' }],
      introduction: 'Hook the reader with the problem.', main_body_requirements: 'Explain each factor with examples.',
      faqs: [{ question: 'How often replace?' }, { question: 'Do I need stability shoes?' }, { question: 'What drop is best?' }],
      conclusion: 'Summarise.', cta: 'Visit the shop.',
      internal_links: [{ url: 'https://mysite.com/shoes', anchor: 'our shoes', reason: 'related' }, { url: 'https://evil.example/hallucinated', anchor: 'x', reason: 'y' }],
      external_references: [{ description: 'Podiatry association guidance', suggested_source: 'APMA https://apma.example/page' }]
    },
    quality_rules: ['Original content only', 'Accurate information', 'No keyword stuffing', 'Do not copy competitor content', 'No unsupported claims'],
    writing_instructions: { must_cover: ['fit'], questions_to_answer: ['How to choose?'], concepts_to_explain: ['pronation'], information_to_include: ['sizing tips'], gaps_to_address: ['injury prevention'], value_over_competitors: 'Adds a fit checklist.' },
    prompt_text: `${PROMPT_TEXT} See https://mysite.com/shoes and https://evil.example/hallucinated.`,
    ...over
  };
}

function fakeAi(responder = () => aiJson()) {
  const calls = [];
  return { calls, callAi: async (opts) => { calls.push(opts); return { json: JSON.parse(JSON.stringify(responder(calls.length, opts))), usage: { in: 1, out: 1 }, model: 'm' }; } };
}

const listPages = async () => [
  { url: 'https://mysite.com/shoes', title: 'Our running shoes', h1: 'Running shoes', state: 'unchanged', status_code: 200 },
  { url: 'https://mysite.com/contact', title: 'Contact us', h1: 'Contact', state: 'unchanged', status_code: 200 },
  { url: 'https://mysite.com/gone', title: 'Running shoes old', h1: '', state: 'removed', status_code: 404 }
];

async function setup({ research = 'ready', semantic = TOOLS, approval = 'approved' } = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  const base = { user_id: 1, project_id: 'p1', description: 'Guide', secondary_keywords: JSON.stringify(['best running shoes']), related_queries: JSON.stringify(['how to choose running shoes']), intent: 'informational', audience: 'Beginners', business_relevance: 'core', coverage: '{}', recommended_action: 'create' };
  db.t.topics.push({ ...base, id: 1, parent_id: null, kind: 'main', name: 'Footwear', primary_keyword: 'footwear', approval: 'approved', dedupe_key: 'k0' });
  db.t.topics.push({ ...base, id: 2, parent_id: 1, kind: 'supporting', name: 'Running shoes', primary_keyword: 'running shoes', approval, dedupe_key: 'k1' });
  db.t.topics.push({ ...base, id: 3, parent_id: 1, kind: 'supporting', name: 'Trail shoes', primary_keyword: 'trail shoes', approval: 'approved', dedupe_key: 'k2' });
  const summary = { covered_subtopics: ['cushioning'], common_structure: ['intro'], faqs: ['How often?'], depth_benchmark: { level: 'in_depth', notes: 'n', words: { min: 900, median: 1500, max: 2200, pages: 2 } } };
  if (research) db.t.research.push({ topic_id: 2, serp: '{}', summary: JSON.stringify(summary), gaps: JSON.stringify(['injury prevention']), status: research, error: null });
  for (const tool of semantic) db.t.semantic.push({ topic_id: 2, tool, status: 'done', result: JSON.stringify({ source: 'local', data: { marker: tool, items: ['a', 'b'] } }), error: null, tool_version: 'sem-1', analyzed_at: 'x' });
  for (const [i, host] of ['a.com', 'b.com'].entries()) {
    db.t.compPages.push({ id: i + 1, user_id: 1, project_id: 'p1', topic_id: 2, domain: host, url: `https://${host}/x`, url_hash: `h${i}`, title: `T${i}`, headings: JSON.stringify([{ level: 2, text: `Heading ${i}` }]), content_text: 'text', word_count: 1000, faqs: JSON.stringify(['Q?']), serp_rank: i + 1, status: 'fetched' });
  }
  db.t.profiles.push({ user_id: 1, project_id: 'p1', profile: JSON.stringify({ name: 'Shoe Shop', industry: 'retail' }), source_hash: 'h', version: 1, status: 'ready', built_at: 'x' });
  const gsc = { source: 'gsc', range: '90d', keywords: [{ keyword: 'running shoes for men', clicks: 5, impressions: 100, position: 8 }, { keyword: 'pizza near me', clicks: 1, impressions: 9, position: 3 }], new: [], lowHanging: [], lost: [] };
  await enqueueStageJob({ db }, run, { jobType: 'studio.prompt', stage: 'prompt', topicId: 2 });
  return { db, run, gsc };
}
const drain = async (db, deps, max = 20) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) return;
  }
};
const mkDeps = (ai, gsc, over = {}) => ({
  callAi: ai.callAi, listPages, getKeywordContext: async () => ({ context: gsc }), ...over
});
const stage = (db) => db.t.stages.find((s) => s.stage === 'prompt' && Number(s.topic_id) === 2);

test('handler registered; blocked (no AI call) without research, semantic, or approval', async () => {
  assert.equal(typeof HANDLERS['studio.prompt'], 'function');
  for (const opts of [{ research: null }, { research: 'pending' }, { semantic: TOOLS.slice(0, 6) }, { approval: 'proposed' }]) {
    const { db, gsc } = await setup(opts);
    const ai = fakeAi();
    await drain(db, mkDeps(ai, gsc));
    assert.equal(ai.calls.length, 0, JSON.stringify(opts));
    assert.equal(db.t.prompts.length, 0);
    assert.equal(stage(db).status, 'blocked');
    assert.ok(stage(db).error.length > 10);
  }
});

test('all spec 8.1 inputs are in the DATA given to the AI', async () => {
  const { db, gsc } = await setup();
  const ai = fakeAi();
  await drain(db, mkDeps(ai, gsc));
  assert.equal(ai.calls.length, 1);
  const call = ai.calls[0];
  assert.equal(call.feature, 'studio.prompt');
  // validation runs in the handler after repairPromptJson (not inside the AI client, which would reject repairable slips first)
  assert.equal(call.schema, undefined);
  const d = call.data;
  for (const k of ['businessProfile', 'mainTopic', 'supportingTopic', 'parentTopic', 'siblingTopics', 'topicDescription', 'primaryKeyword', 'secondaryKeywords', 'gsc', 'searchIntent', 'targetAudience',
    'competitorResearch', 'competitorStructures', 'contentGaps', 'semantic', 'existingPages', 'internalLinkCandidates', 'existingCoverage', 'recommendedDepth', 'qualityRequirements', 'geo']) {
    assert.ok(k in d, `missing ${k}`);
  }
  assert.equal(d.businessProfile.name, 'Shoe Shop');
  assert.equal(d.mainTopic.name, 'Footwear');
  assert.equal(d.supportingTopic.name, 'Running shoes');
  assert.equal(d.parentTopic.name, 'Footwear');
  assert.deepEqual(d.siblingTopics.map((t) => t.name), ['Trail shoes']);
  assert.deepEqual(d.secondaryKeywords, ['best running shoes']);
  assert.deepEqual(d.gsc.rows.map((r) => r.keyword), ['running shoes for men']); // only relevant GSC rows
  assert.equal(d.competitorStructures.length, 2);
  assert.deepEqual(d.contentGaps, ['injury prevention']);
  assert.deepEqual(Object.keys(d.semantic).sort(), [...TOOLS].sort()); // all seven tool results
  for (const t of TOOLS) assert.equal(d.semantic[t].result.marker, t);
  assert.deepEqual(d.internalLinkCandidates.map((c) => c.url), ['https://mysite.com/shoes']); // removed page and irrelevant page excluded
  assert.ok(d.internalLinkCandidates[0].relevance > 0);
  assert.equal(d.recommendedDepth.targetWords, 1700); // median 1500 +15%
  assert.ok(d.qualityRequirements.includes('No keyword stuffing'));
  assert.ok(d.competitorResearch.competitors.every((c) => /^https:\/\/[ab]\.com/.test(c.url)));
});

test('GSC unavailable is reported honestly; stored prompt is versioned, approved, links filtered, refs unverified', async () => {
  const { db, gsc } = await setup();
  const ai = fakeAi();
  await drain(db, mkDeps(ai, { source: 'profile_only', reason: 'gsc_unavailable' }));
  assert.equal(ai.calls[0].data.gsc.available, false);
  const row = db.t.prompts[0];
  assert.equal(row.version, 1);
  assert.equal(row.status, 'approved'); // requirePromptApproval defaults to false
  assert.match(row.research_hash, /^[0-9a-f]{64}$/);
  const s = JSON.parse(row.structured);
  assert.deepEqual(s.article_structure.internal_links.map((l) => l.url), ['https://mysite.com/shoes']);
  assert.equal(s.meta.droppedLinks.length, 1);
  assert.equal(s.seo.slug, 'running-shoes-guide');
  assert.ok(s.article_structure.external_references.every((r) => r.verified === false));
  assert.doesNotMatch(JSON.stringify(s.article_structure.external_references), /apma\.example/);
  assert.doesNotMatch(row.prompt_text, /evil\.example/);
  assert.match(row.prompt_text, /mysite\.com\/shoes/);
  assert.equal(s.meta.source, 'ai');
  assert.ok(s.competitor_intelligence.competitors.every((c) => /^https:\/\/[ab]\.com/.test(c.url)));
  assert.equal(stage(db).status, 'done');
});

test('validator rejects missing sections, short prompt_text and missing mandatory quality rules', () => {
  assert.equal(validatePromptOutput(aiJson()).ok, true);
  const noSection = aiJson(); delete noSection.competitor_intelligence;
  assert.equal(validatePromptOutput(noSection).ok, false);
  assert.equal(validatePromptOutput(aiJson({ prompt_text: 'too short' })).ok, false);
  assert.ok(PROMPT_TEXT.length > MIN_PROMPT_TEXT);
  for (const [label, drop] of [['original', /original/gi], ['stuffing', /keyword stuffing/gi], ['copy', /Never copy competitor content\./g], ['claims', /unsupported claims/gi], ['accurate', /accurate/gi]]) {
    const r = validatePromptOutput(aiJson({ prompt_text: PROMPT_TEXT.replace(drop, 'x') }));
    assert.equal(r.ok, false, label);
    assert.match(r.errors.join(' '), /mandatory/);
  }
  assert.equal(validatePromptOutput(aiJson({ seo: { ...aiJson().seo, seo_title: 'x'.repeat(61) } })).ok, false);
  assert.equal(validatePromptOutput(aiJson({ seo: { ...aiJson().seo, meta_description: 'x'.repeat(161) } })).ok, false);
  assert.equal(validatePromptOutput(aiJson({ quality_rules: ['Be good', 'Be nice', 'Be kind', 'Be fast', 'Be short'] })).ok, false);
  assert.deepEqual(missingMandatoryRules(RULES), []);
});

test('invalid output gets a bounded retry with feedback, then the stage fails (nothing stored)', async () => {
  const { db, gsc } = await setup();
  const bad = fakeAi(() => aiJson({ prompt_text: 'short' }));
  await drain(db, mkDeps(bad, gsc));
  assert.equal(bad.calls.length, 2);
  assert.ok(bad.calls[1].data.retryFeedback.length > 0);
  assert.equal(db.t.prompts.length, 0);
  assert.equal(stage(db).status, 'failed');

  const { db: db2, gsc: g2 } = await setup();
  const flaky = fakeAi((n) => (n === 1 ? aiJson({ prompt_text: 'short' }) : aiJson()));
  await drain(db2, mkDeps(flaky, g2));
  assert.equal(flaky.calls.length, 2);
  assert.equal(db2.t.prompts.length, 1);
});

test('regeneration only when inputs changed unless forced; new version supersedes, never deletes', async () => {
  const { db, run, gsc } = await setup();
  const ai = fakeAi();
  const deps = mkDeps(ai, gsc);
  await drain(db, deps);
  assert.equal(db.t.prompts.length, 1);
  // same inputs -> no AI call, no new version
  await enqueueStageJob({ db }, run, { jobType: 'studio.prompt', stage: 'prompt', topicId: 2, idempotencyKey: 'again' });
  await drain(db, deps);
  assert.equal(ai.calls.length, 1);
  assert.equal(db.t.prompts.length, 1);
  // changed inputs -> v2, v1 superseded
  db.t.research[0].gaps = JSON.stringify(['injury prevention', 'new gap']);
  await enqueueStageJob({ db }, run, { jobType: 'studio.prompt', stage: 'prompt', topicId: 2, idempotencyKey: 'changed' });
  await drain(db, deps);
  assert.equal(ai.calls.length, 2);
  assert.deepEqual(db.t.prompts.map((p) => [p.version, p.status]), [[1, 'superseded'], [2, 'approved']]);
  // forced with unchanged inputs -> v3
  await enqueueStageJob({ db }, run, { jobType: 'studio.prompt', stage: 'prompt', topicId: 2, idempotencyKey: 'forced', payload: { force: true } });
  await drain(db, deps);
  assert.deepEqual(db.t.prompts.map((p) => [p.version, p.status]), [[1, 'superseded'], [2, 'superseded'], [3, 'approved']]);
});

test('approval gate: requirePromptApproval keeps the prompt generated and enqueues no article', async () => {
  const { db, gsc } = await setup();
  registerHandler('studio.article', async () => ({ outcome: 'done' }));
  try {
    const ai = fakeAi();
    await drain(db, mkDeps(ai, gsc, { getStudioSettings: async () => ({ requirePromptApproval: true }) }));
    assert.equal(db.t.prompts[0].status, 'generated');
    assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.article').length, 0);
  } finally { delete HANDLERS['studio.article']; }
});

test('auto-approval enqueues studio.article only when a handler exists', async () => {
  const a = await setup();
  await drain(a.db, mkDeps(fakeAi(), a.gsc));
  assert.equal(a.db.t.jobs.filter((j) => j.job_type === 'studio.article').length, 0);
  const b = await setup();
  registerHandler('studio.article', async () => ({ outcome: 'done' }));
  try {
    await drain(b.db, mkDeps(fakeAi(), b.gsc));
    assert.equal(b.db.t.jobs.filter((j) => j.job_type === 'studio.article').length, 1);
  } finally { delete HANDLERS['studio.article']; }
});

test('recommendDepth and compare diff', () => {
  assert.equal(recommendDepth({ depth_benchmark: { level: 'shallow' } }).targetWords, 900);
  assert.equal(recommendDepth({}).targetWords, 1500);
  const d = comparePromptTexts('line one\nline two\nline three', 'line one\nline 2\nline three\nline four');
  assert.deepEqual(d.lines.map((o) => o.type), ['equal', 'remove', 'add', 'equal', 'add']);
  assert.equal(d.stats.linesAdded, 2);
  assert.equal(d.stats.linesRemoved, 1);
  assert.ok(d.words.some((o) => o.type === 'add' && o.text.includes('four')));
  assert.ok(d.stats.wordsRemoved >= 1);
});

// ------------------------------------------------------------------ API

async function apiSetup() {
  const ctx = await setup();
  const ai = fakeAi();
  await drain(ctx.db, mkDeps(ai, ctx.gsc));
  const call = (uid, method, qs, body) => handleStudioPromptsRequest(
    { request: new Request(`http://x/api/studio/prompts?${qs}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env: {} },
    { db: ctx.db, requireUser: async () => ({ uid }), getStudioSettings: async () => ({ requirePromptApproval: false }) }
  );
  return { ...ctx, ai, call };
}

test('API list hides prompt_text, detail shows it with all versions', async () => {
  const { db, call } = await apiSetup();
  db.t.articles.push({ id: 'a1', user_id: 1, project_id: 'p1', topic_id: 2, prompt_id: 1, status: 'draft' });
  const list = await (await call(1, 'GET', 'projectId=p1')).json();
  assert.equal(list.prompts.length, 1);
  const p = list.prompts[0];
  assert.equal(p.topic.name, 'Running shoes');
  assert.equal(p.parent.name, 'Footwear');
  assert.equal(p.primaryKeyword, 'running shoes');
  assert.equal(p.version, 1);
  assert.equal(p.status, 'approved');
  assert.equal(p.title, 'Running Shoes: How to Choose the Right Pair');
  assert.deepEqual(p.article, { id: 'a1', status: 'draft', promptId: 1 });
  assert.ok(!('promptText' in p) && !('prompt_text' in p) && !JSON.stringify(list).includes('You are writing'));
  const detail = await (await call(1, 'GET', 'projectId=p1&id=1')).json();
  assert.match(detail.prompt.promptText, /You are writing/);
  assert.equal(detail.versions.length, 1);
  assert.ok(detail.prompt.structured.seo);
});

test('API PUT creates a new user version (never mutates), validates, compare works', async () => {
  const { db, call } = await apiSetup();
  const original = db.t.prompts[0].prompt_text;
  const edited = `${original}\nExtra instruction: mention warranty.`;
  const res = await call(1, 'PUT', 'projectId=p1', { id: 1, promptText: edited });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).version, 2);
  assert.equal(db.t.prompts[0].prompt_text, original);
  assert.equal(db.t.prompts[0].status, 'superseded');
  assert.equal(db.t.prompts[1].status, 'approved');
  const s = JSON.parse(db.t.prompts[1].structured);
  assert.equal(s.meta.source, 'user');
  assert.equal(s.meta.editedBy, 1);
  assert.equal(s.meta.basedOnVersion, 1);
  // editing may not drop mandatory quality rules / be too short
  assert.equal((await call(1, 'PUT', 'projectId=p1', { id: 2, promptText: 'short' })).status, 400);
  assert.equal((await call(1, 'PUT', 'projectId=p1', { id: 2, promptText: 'Write about shoes. '.repeat(100) })).status, 400);
  assert.equal((await call(1, 'PUT', 'projectId=p1', { id: 2 })).status, 400);
  assert.equal(db.t.prompts.length, 2);

  const diff = await (await call(1, 'POST', 'projectId=p1', { action: 'compare', a: 1, b: 2 })).json();
  assert.ok(diff.stats.linesAdded >= 1);
  assert.ok(diff.lines.some((o) => o.type === 'add' && /warranty/.test(o.text)));
  assert.equal((await call(1, 'POST', 'projectId=p1', { action: 'compare', a: 1 })).status, 400);
  assert.equal((await call(1, 'POST', 'projectId=p1', { action: 'compare', a: 1, b: 99 })).status, 404);
});

test('API approve gate (requirePromptApproval), regenerate, generate-article', async () => {
  const { db, run, gsc } = await setup();
  const ai = fakeAi();
  await drain(db, mkDeps(ai, gsc, { getStudioSettings: async () => ({ requirePromptApproval: true }) }));
  assert.equal(db.t.prompts[0].status, 'generated');
  const call = (method, body) => handleStudioPromptsRequest(
    { request: new Request('http://x/api/studio/prompts?projectId=p1', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env: {} },
    { db, requireUser: async () => ({ uid: 1 }), getStudioSettings: async () => ({ requirePromptApproval: true }) }
  );
  // generate-article without a Phase 6 handler: approves, then 409
  assert.equal(HANDLERS['studio.article'], undefined);
  const g = await call('POST', { action: 'generate-article', id: 1 });
  assert.equal(g.status, 409);
  assert.equal(db.t.prompts[0].status, 'approved');
  // with a handler: queued
  registerHandler('studio.article', async () => ({ outcome: 'done' }));
  try {
    const g2 = await call('POST', { action: 'generate-article', id: 1 });
    assert.equal(g2.status, 202);
    assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.article').length, 1);
    await call('POST', { action: 'generate-article', id: 1 });
    assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.article').length, 1); // idempotent
  } finally { delete HANDLERS['studio.article']; }
  // approve
  assert.equal((await call('POST', { action: 'approve', id: 1 })).status, 200);
  // regenerate -> new forced job
  const before = db.t.jobs.length;
  const r = await call('POST', { action: 'regenerate', topicId: 2 });
  assert.equal(r.status, 202);
  assert.equal(db.t.jobs.length, before + 1);
  assert.equal(JSON.parse(db.t.jobs.at(-1).payload).force, true);
  assert.equal(JSON.parse(db.t.jobs.at(-1).payload).stage, 'prompt');
  assert.equal((await call('POST', { action: 'regenerate', topicId: 3 })).status, 409); // no research for topic 3
  assert.equal((await call('POST', { action: 'regenerate', topicId: 99 })).status, 404);
  assert.equal((await call('POST', { action: 'nope' })).status, 400);
  assert.ok(run);
});

test('API: superseded versions cannot be approved; ownership 404; validation 400', async () => {
  const { db, call } = await apiSetup();
  await call(1, 'PUT', 'projectId=p1', { id: 1, promptText: `${db.t.prompts[0].prompt_text}\nMore.` });
  assert.equal((await call(1, 'POST', 'projectId=p1', { action: 'approve', id: 1 })).status, 409);
  assert.equal((await call(2, 'GET', 'projectId=p1')).status, 404);
  assert.equal((await call(2, 'GET', 'projectId=p1&id=1')).status, 404);
  assert.equal((await call(2, 'POST', 'projectId=p1', { action: 'approve', id: 2 })).status, 404);
  assert.equal((await call(1, 'GET', 'projectId=other')).status, 404);
  assert.equal((await call(1, 'GET', 'projectId=p1&id=99')).status, 404);
  assert.equal((await call(1, 'GET', 'projectId=p1&id=abc')).status, 400);
  assert.equal((await call(1, 'GET', '')).status, 400);
  assert.equal((await call(1, 'POST', 'projectId=p1', { action: 'approve' })).status, 400);
  assert.equal((await call(1, 'POST', 'projectId=p1', { action: 'regenerate' })).status, 400);
  assert.equal((await call(1, 'PUT', 'projectId=p1', { id: 'x', promptText: 'y' })).status, 400);
  // a foreign user cannot compare either
  assert.equal((await call(2, 'POST', 'projectId=p1', { action: 'compare', a: 1, b: 2 })).status, 404);
});

test('performance context (Task 8.3) is added to the DATA only when the topic has one, so ordinary prompts are unchanged', async () => {
  const a = await setup();
  const ai1 = fakeAi();
  await drain(a.db, mkDeps(ai1, a.gsc));
  assert.equal('performance' in ai1.calls[0].data, false);
  const b = await setup();
  const ai2 = fakeAi();
  const perf = { source: 'google_search_console', declining: true, contentGaps: [{ query: 'plantar fasciitis insoles', impressions: 40 }] };
  let asked = null;
  await drain(b.db, mkDeps(ai2, b.gsc, { performanceContext: async (o) => { asked = o; return perf; } }));
  assert.deepEqual(ai2.calls[0].data.performance, perf);
  assert.equal(asked.topicId, 2);
  const c = await setup();
  const ai3 = fakeAi();
  await drain(c.db, mkDeps(ai3, c.gsc, { performanceContext: async () => { throw new Error('boom'); } })); // optional input never breaks prompt generation
  assert.equal('performance' in ai3.calls[0].data, false);
  assert.equal(ai3.calls.length, 1);
});

test('AI baseline research: the prompt AI is told no competitor data was observed and receives no competitors', async () => {
  const { db, gsc } = await setup();
  db.t.compPages.length = 0;
  const summary = JSON.parse(db.t.research[0].summary);
  db.t.research[0].summary = JSON.stringify({ ...summary, competitors: [], depth_benchmark: { ...summary.depth_benchmark, words: { min: 0, median: 0, max: 0, pages: 0 } }, sources: { basis: 'ai_baseline', serpKeywords: [] } });
  const ai = fakeAi();
  await drain(db, mkDeps(ai, gsc));
  assert.equal(ai.calls.length, 1);
  assert.equal(ai.calls[0].data.competitorResearch.basis, 'ai_baseline');
  assert.deepEqual(ai.calls[0].data.competitorResearch.competitors, []);
  assert.deepEqual(ai.calls[0].data.competitorStructures, []);
  assert.match(ai.calls[0].system, /ai_baseline/);
  assert.match(ai.calls[0].system, /NO competitor pages were observed/);
});

test('observed competitor research is labelled as such', async () => {
  const { db, gsc } = await setup();
  const ai = fakeAi();
  await drain(db, mkDeps(ai, gsc));
  assert.equal(ai.calls[0].data.competitorResearch.basis, 'observed_competitors');
});

// ---- prompt_text is assembled by the server (the model used to write every section twice and was cut off at the token limit)
function noPromptText(over = {}) { const j = aiJson(over); delete j.prompt_text; return j; }

test('a reply without prompt_text is valid: the sections alone are what the model must write', () => {
  assert.equal(validatePromptOutput(noPromptText()).ok, true);
  assert.equal(PROMPT_SCHEMA.required.includes('prompt_text'), false);
  assert.equal(validatePromptOutput(aiJson({ prompt_text: 'too short' })).ok, false, 'a prompt_text that IS supplied is still checked');
});

test('the server assembles prompt_text from the structured sections, with the mandatory rules and only allowed links', async () => {
  const { db } = await setup();
  const ai = fakeAi(() => noPromptText());
  await drain(db, mkDeps(ai, { source: 'profile_only', reason: 'gsc_unavailable' }));
  assert.equal(ai.calls.length, 1, 'one AI call is enough now');
  const row = db.t.prompts[0];
  assert.ok(row, 'a prompt version was saved');
  assert.ok(row.prompt_text.length >= MIN_PROMPT_TEXT);
  assert.deepEqual(missingMandatoryRules(row.prompt_text), []);
  for (const needle of ['Running shoes: A Practical Buying Guide'.slice(0, 13), 'Types of running shoes', 'Cushioning and drop', 'How often replace?', 'injury prevention', 'running shoes']) {
    assert.ok(row.prompt_text.includes(needle), `prompt_text should include: ${needle}`);
  }
  assert.match(row.prompt_text, /mysite\.com\/shoes/);
  assert.doesNotMatch(row.prompt_text, /evil\.example/);
  assert.equal(stage(db).status, 'done');
});

test('the system prompt tells the model not to write prompt_text and to keep lists short', async () => {
  const { PROMPT_SYSTEM } = await import('../functions/_lib/studio-prompts.js');
  assert.match(PROMPT_SYSTEM, /do not (?:write|include) prompt_text/i);
  assert.match(PROMPT_SYSTEM, /at most \d+ (?:items|entries)/i);
});

test('the system prompt shows the full JSON shape: every key the schema requires appears in it, and omitting keys is forbidden', async () => {
  const { PROMPT_SYSTEM } = await import('../functions/_lib/studio-prompts.js');
  const keys = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    for (const k of node.required || []) keys.add(k);
    for (const v of Object.values(node.properties || {})) walk(v);
    if (node.items) walk(node.items);
  };
  walk(PROMPT_SCHEMA);
  assert.ok(keys.size > 30);
  const missing = [...keys].filter((k) => !PROMPT_SYSTEM.includes(`"${k}"`));
  assert.deepEqual(missing, []);
  assert.match(PROMPT_SYSTEM, /never omit a key/i);
});

test('missing mandatory quality rules in the AI reply are added by the server instead of failing the prompt', async () => {
  const { db } = await setup();
  const ai = fakeAi(() => noPromptText({ quality_rules: ['Original content only', 'Accurate information', 'Write clearly', 'Use short paragraphs', 'Cover the topic fully'] }));
  await drain(db, mkDeps(ai, { source: 'profile_only', reason: 'gsc_unavailable' }));
  assert.equal(ai.calls.length, 1, 'no retry needed');
  const row = db.t.prompts[0];
  assert.ok(row, 'prompt saved');
  const s = JSON.parse(row.structured);
  assert.deepEqual(missingMandatoryRules(s.quality_rules.join(' \n ')), []);
  assert.ok(s.quality_rules.includes('Write clearly'), 'the model rules are kept');
  assert.equal(stage(db).status, 'done');
});

test('small formatting slips in the AI reply are repaired by the server (long title/meta, list instead of text)', async () => {
  const { repairPromptJson } = await import('../functions/_lib/studio-prompts.js');
  const j = noPromptText();
  j.seo.seo_title = 'Running Shoes: The Complete Beginner Guide To Choosing Cushioned Road Shoes Fast';
  j.seo.meta_description = 'word '.repeat(60);
  j.topic_info.target_audience = ['Beginner runners', 'Weekend joggers'];
  const out = repairPromptJson(j);
  assert.ok(out.seo.seo_title.length <= 60 && out.seo.seo_title.length > 30, out.seo.seo_title);
  assert.ok(!/\s$/.test(out.seo.seo_title));
  assert.ok(out.seo.meta_description.length <= 160);
  assert.equal(out.topic_info.target_audience, 'Beginner runners, Weekend joggers');
  assert.equal(validatePromptOutput(out).ok, true);
  assert.equal(repairPromptJson(null), null);
});

test('the prompt job repairs and saves a reply with a long title and list-valued audience on the first call', async () => {
  const { db } = await setup();
  const ai = fakeAi(() => { const j = noPromptText(); j.seo.seo_title = 'x'.repeat(40) + ' ' + 'y'.repeat(40); j.topic_info.target_audience = ['a', 'b']; return j; });
  await drain(db, mkDeps(ai, { source: 'profile_only', reason: 'gsc_unavailable' }));
  assert.equal(ai.calls.length, 1);
  assert.equal(stage(db).status, 'done');
});

test('DATA gains seoIntelligence only when stored NLP research exists (otherwise data and hash are unchanged)', async () => {
  const run = async (loadSeoIntel) => {
    const { db, gsc } = await setup();
    const ai = fakeAi();
    await drain(db, mkDeps(ai, gsc, loadSeoIntel ? { loadSeoIntel } : {}));
    return ai.calls[0].data;
  };
  const baseline = await run(null);
  const none = await run(async () => null);
  const withIntel = await run(async (_db, arg) => ({ note: 'n', commonPhrases: [{ phrase: 'trail grip', competitorPages: 2 }], seen: arg.topicId }));
  assert.equal('seoIntelligence' in baseline, false);
  assert.deepEqual(none, baseline);
  assert.equal(withIntel.seoIntelligence.commonPhrases[0].phrase, 'trail grip');
  assert.equal(withIntel.seoIntelligence.seen, 2);
  const broken = await run(async () => { throw new Error('boom'); });
  assert.deepEqual(broken, baseline);
});
