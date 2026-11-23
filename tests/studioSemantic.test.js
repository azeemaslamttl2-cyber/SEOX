import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import { TOOLS, buildCorpus, requestSemanticRetry } from '../functions/_lib/studio-semantic.js';
import { handleStudioSemanticRequest } from '../functions/api/studio/semantic.js';
import '../functions/_lib/studio-handlers.js';

const ai = { applied: true, reason: '' };
function fakeServices(over = {}) {
  const calls = [];
  const track = (name, fn) => async (arg) => { calls.push({ name, arg }); return fn(arg); };
  return {
    calls,
    services: {
      extractContentEntities: track('entities_extractor', async () => ({ entities: [{ name: 'Nike', type: 'ORG' }], entityCount: 1 })),
      generateEntityGroups: track('entities_generator', async () => ({ groups: [{ keyword: 'running shoes', entities: ['cushion'] }], ai })),
      extractContentNgrams: track('ngrams', async () => ({ ngrams: { unigrams: ['shoe'], bigrams: ['running shoe'], trigrams: [] }, unique: { applied: true, ngrams: ['x'] } })),
      extractContentNlpKeywords: track('nlp', async () => ({ keywords: [{ keyword: 'shoe', type: 'noun', sentiment: 'neutral' }], keywordCount: 1 })),
      generateGrammarRelationships: track('grammar', async () => ({ relations: { a: ['b'] }, totalTerms: 1, ai })),
      generateUniqueNgramPhrases: track('unique_ngrams', async () => ({ ngrams: ['p'], ngramCount: 1, ai })),
      generateSkipGramDominantWords: track('skip_gram', async () => ({ words: ['w'], wordCount: 1, ai })),
      ...over
    }
  };
}

async function setup({ research = 'ready' } = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  db.t.topics.push({ id: 1, user_id: 1, project_id: 'p1', kind: 'main', name: 'Running shoes', primary_keyword: 'running shoes', secondary_keywords: JSON.stringify(['best running shoes']), approval: 'approved', dedupe_key: 'k1' });
  if (research) db.t.research.push({ topic_id: 1, serp: '{}', summary: '{}', gaps: '[]', status: research, error: null });
  for (const [i, host] of ['a.com', 'b.com'].entries()) {
    db.t.compPages.push({ id: i + 1, user_id: 1, project_id: 'p1', topic_id: 1, domain: host, url: `https://${host}/x`, url_hash: `h${i}`, title: 't', headings: '[]', content_text: `Running shoes text from ${host}. `.repeat(20), word_count: 100, faqs: '[]', serp_rank: i + 1, status: 'fetched' });
  }
  db.t.snapshots.push({ user_id: 1, project_id: 'p1', url_hash: 's', url: 'https://mysite.com/shoes', title: 'Our running shoes', h1: 'Running shoes', headings: '[]', text: 'own page about running shoes '.repeat(10), fetched_at: 'x' });
  db.t.snapshots.push({ user_id: 1, project_id: 'p1', url_hash: 's2', url: 'https://mysite.com/about', title: 'About', h1: 'About', headings: '[]', text: 'company history', fetched_at: 'x' });
  await enqueueStageJob({ db }, run, { jobType: 'studio.semantic', stage: 'semantic', topicId: 1 });
  return { db, run };
}
const drain = async (db, deps, max = 20) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) return;
  }
};
const stage = (db) => db.t.stages.find((s) => s.stage === 'semantic' && Number(s.topic_id) === 1);
const row = (db, tool) => db.t.semantic.find((r) => r.tool === tool);
const mk = (services, extra = {}) => ({ semanticServices: services, resolveKey: async () => 'sk-test-key-123456', ...extra });

test('registered handler + all seven tools stored individually, stage done', async () => {
  assert.equal(typeof HANDLERS['studio.semantic'], 'function');
  const { db } = await setup();
  const { services, calls } = fakeServices();
  await drain(db, mk(services));
  assert.deepEqual(calls.map((c) => c.name).sort(), [...TOOLS].sort());
  for (const tool of TOOLS) {
    const r = row(db, tool);
    assert.equal(r.status, 'done', tool);
    assert.equal(r.tool_version, 'sem-1');
    assert.ok(r.analyzed_at);
    assert.ok(['deepseek', 'local'].includes(JSON.parse(r.result).source));
  }
  assert.equal(JSON.parse(row(db, 'entities_extractor').result).source, 'local');
  assert.equal(JSON.parse(row(db, 'grammar').result).source, 'deepseek');
  assert.equal(stage(db).status, 'done');
  assert.deepEqual(JSON.parse(stage(db).result_ref), { done: 7, total: 7 });
  const text = calls.find((c) => c.name === 'entities_extractor').arg.content;
  assert.match(text, /own page about running shoes/);
  assert.match(text, /from a\.com/);
  assert.doesNotMatch(text, /company history/);
});

test('one failing tool leaves siblings intact; retry runs only the failed tool', async () => {
  const { db } = await setup();
  let broken = true;
  const nlpCalls = [];
  const { services, calls } = fakeServices({
    extractContentNlpKeywords: async () => { nlpCalls.push(1); calls.push({ name: 'nlp' }); if (broken) throw new Error('nlp exploded'); return { keywords: [{ keyword: 'a' }] }; }
  });
  const deps = mk(services);
  await drain(db, deps);
  assert.equal(row(db, 'nlp').status, 'failed');
  assert.match(row(db, 'nlp').error, /nlp exploded/);
  assert.equal(TOOLS.filter((t) => row(db, t)?.status === 'done').length, 6);
  assert.equal(stage(db).status, 'failed');
  broken = false;
  const res = await requestSemanticRetry({ db, userId: 1, projectId: 'p1', topicId: 1 });
  assert.equal(res.ok, true);
  const callsBefore = calls.length;
  await drain(db, deps);
  assert.deepEqual(calls.slice(callsBefore).map((c) => c.name), ['nlp']);
  assert.equal(row(db, 'nlp').status, 'done');
  assert.equal(stage(db).status, 'done');
});

test('empty extraction is failed, never done', async () => {
  const { db } = await setup();
  const { services } = fakeServices({ extractContentEntities: async () => ({ entities: [], entityCount: 0 }), generateSkipGramDominantWords: async () => ({ words: [], ai }) });
  await drain(db, mk(services));
  assert.equal(row(db, 'entities_extractor').status, 'failed');
  assert.equal(row(db, 'skip_gram').status, 'failed');
  assert.equal(row(db, 'entities_extractor').result, null);
  assert.notEqual(stage(db).status, 'done');
});

test('missing AI key: AI-required tools are not run and the stage is awaiting; extraction tools still done', async () => {
  const { db } = await setup();
  const { services, calls } = fakeServices();
  await drain(db, { semanticServices: services, resolveKey: async () => '' });
  const names = calls.map((c) => c.name);
  for (const t of ['entities_generator', 'grammar', 'unique_ngrams', 'skip_gram']) {
    assert.ok(!names.includes(t), t);
    assert.equal(row(db, t).status, 'pending');
    assert.match(row(db, t).error, /AI API key/);
  }
  for (const t of ['entities_extractor', 'ngrams', 'nlp']) assert.equal(row(db, t).status, 'done');
  assert.equal(stage(db).status, 'awaiting');
});

test('extraction local results are labelled local; AI-tool local fallback is rejected as failed', async () => {
  const { db } = await setup();
  const { services } = fakeServices({
    generateGrammarRelationships: async () => ({ relations: { a: ['b'] }, totalTerms: 1, ai: { applied: false, reason: 'DeepSeek failed' } }),
    extractContentNgrams: async () => ({ ngrams: { unigrams: ['a'], bigrams: [], trigrams: [] }, unique: { applied: false, ngrams: ['x'] } })
  });
  await drain(db, mk(services));
  assert.equal(row(db, 'grammar').status, 'failed');
  assert.match(row(db, 'grammar').error, /local fallback not accepted/);
  assert.equal(row(db, 'grammar').result, null);
  assert.equal(JSON.parse(row(db, 'ngrams').result).source, 'local');
  assert.equal(row(db, 'ngrams').status, 'done');
  assert.equal(JSON.parse(row(db, 'skip_gram').result).source, 'deepseek');
  assert.notEqual(stage(db).status, 'done');
});

test('a hanging tool times out and is a failed (retryable) tool', async () => {
  const { db } = await setup();
  const { services } = fakeServices({ extractContentNlpKeywords: () => new Promise(() => {}) });
  await drain(db, mk(services, { toolTimeoutMs: 20 }));
  assert.equal(row(db, 'nlp').status, 'failed');
  assert.match(row(db, 'nlp').error, /timed out/);
  assert.equal(row(db, 'skip_gram').status, 'done');
});

test('blocked without finished research; nothing is written', async () => {
  const { db } = await setup({ research: null });
  const { services, calls } = fakeServices();
  await drain(db, mk(services));
  assert.equal(calls.length, 0);
  assert.equal(db.t.semantic.length, 0);
  assert.equal(stage(db).status, 'blocked');
});

test('time budget: continues in a new slice, each tool runs once', async () => {
  const { db } = await setup();
  const { services, calls } = fakeServices();
  let t = 0;
  await drain(db, mk(services, { clock: () => (t += 30000), sliceBudgetMs: 60000 }), 30);
  assert.deepEqual(calls.map((c) => c.name).sort(), [...TOOLS].sort());
  assert.equal(stage(db).status, 'done');
  assert.ok(db.t.jobs.filter((j) => j.job_type === 'studio.semantic').length > 1);
});

test('payload.tools forces a re-run; a failing forced run keeps the old good result', async () => {
  const { db } = await setup();
  const { services } = fakeServices();
  await drain(db, mk(services));
  const failing = fakeServices({ generateSkipGramDominantWords: async () => { throw new Error('boom'); } });
  await enqueueStageJob({ db }, db.t.runs[0], { jobType: 'studio.semantic', stage: 'semantic', topicId: 1, idempotencyKey: 'force1', payload: { tools: ['skip_gram'] } });
  await drain(db, mk(failing.services), 3);
  assert.deepEqual(failing.calls.length, 0);
  assert.equal(row(db, 'skip_gram').status, 'done');
});

test('corpus is capped near 80k chars', async () => {
  const db = createFakeStudioDb();
  const pages = Array.from({ length: 5 }, () => ({ status: 'fetched', content_text: 'x'.repeat(60000) }));
  const corpus = await buildCorpus(db, 1, 'p1', { name: 'n', primary_keyword: 'k', secondary_keywords: [] }, pages);
  assert.ok(corpus.length <= 80000 && corpus.length > 70000);
});

test('API: GET shape, ownership 404, topic must belong to project, retry enqueues', async () => {
  const { db } = await setup();
  const { services } = fakeServices();
  await drain(db, mk(services));
  db.t.topics.push({ id: 99, user_id: 2, project_id: 'p2', kind: 'main', name: 'other', approval: 'approved', dedupe_key: 'z' });
  const asUser = (uid) => ({ db, requireUser: async () => ({ uid }) });
  const req = (qs, init) => new Request(`http://x/api/studio/semantic?${qs}`, init);

  const ok = await handleStudioSemanticRequest({ request: req('projectId=p1&topicId=1'), env: {} }, asUser(1));
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.overall, 'done');
  assert.equal(body.tools.length, 7);
  assert.deepEqual(Object.keys(body.tools[0]).sort(), ['analyzedAt', 'error', 'result', 'source', 'status', 'tool', 'toolVersion']);
  assert.equal(body.tools[0].source, 'local');

  assert.equal((await handleStudioSemanticRequest({ request: req('projectId=p1&topicId=1'), env: {} }, asUser(2))).status, 404);
  assert.equal((await handleStudioSemanticRequest({ request: req('projectId=p1&topicId=99'), env: {} }, asUser(1))).status, 404);
  assert.equal((await handleStudioSemanticRequest({ request: req('projectId=p1'), env: {} }, asUser(1))).status, 400);

  const post = (b, uid = 1) => handleStudioSemanticRequest({ request: req('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), env: {} }, asUser(uid));
  assert.equal((await post({ projectId: 'p1', topicId: 1, action: 'retry', tools: ['nope'] })).status, 400);
  assert.equal((await post({ projectId: 'p1', topicId: 1, action: 'retry' }, 2)).status, 404);
  const before = db.t.jobs.length;
  const r = await post({ projectId: 'p1', topicId: 1, action: 'retry', tools: ['nlp'] });
  assert.equal(r.status, 202);
  assert.equal(db.t.jobs.length, before + 1);
  assert.deepEqual(JSON.parse(db.t.jobs.at(-1).payload).tools, ['nlp']);
});

test('claude active: AI tools receive the provider with the key, never a bare string that would go to DeepSeek', async () => {
  const { db } = await setup();
  const { services, calls } = fakeServices();
  const creds = { provider: 'claude', apiKey: 'sk-ant-test', model: 'claude-sonnet-5-5' };
  await drain(db, { semanticServices: services, resolveAiCredentials: async () => creds });
  const grammar = calls.find((c) => c.name === 'grammar');
  assert.deepEqual(grammar.arg.apiKey, creds);
  assert.equal(row(db, 'grammar').status, 'done');
});

test('no competitor pages and no topic-relevant own page: falls back to own page text', async () => {
  const { db } = await setup();
  db.t.compPages.length = 0;
  db.t.snapshots.length = 0;
  db.t.snapshots.push({ user_id: 1, project_id: 'p1', url_hash: 'h', url: 'https://mysite.com/', title: 'Home', h1: 'Welcome', headings: '[]', text: 'we build software for clients all over the world. '.repeat(10), fetched_at: 'x' });
  const { services, calls } = fakeServices();
  await drain(db, mk(services));
  const text = calls.find((c) => c.name === 'entities_extractor').arg.content;
  assert.match(text, /we build software/);
  assert.equal(stage(db).status, 'done');
  for (const tool of TOOLS) assert.equal(row(db, tool).status, 'done', tool);
});

test('no text anywhere: text tools are recorded failed (no retry loop) and the stage still completes', async () => {
  const { db } = await setup();
  db.t.compPages.length = 0;
  db.t.snapshots.length = 0;
  const { services, calls } = fakeServices();
  await drain(db, mk(services));
  for (const t of ['entities_extractor', 'ngrams', 'nlp']) {
    assert.equal(row(db, t).status, 'failed', t);
    assert.match(row(db, t).error, /No competitor or own page text/);
  }
  assert.ok(!calls.some((c) => ['entities_extractor', 'ngrams', 'nlp'].includes(c.name)));
  assert.equal(stage(db).status, 'done');
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.semantic').length, 1);
});

test('SEO intelligence runs after the tools with own + competitor text; a failing or throwing enrichment never changes the stage', async () => {
  for (const mode of ['ok', 'throws']) {
    const { db } = await setup();
    const { services } = fakeServices();
    const seen = [];
    await drain(db, mk(services, { runSeoIntel: async (arg) => { seen.push(arg); if (mode === 'throws') throw new Error('nlp down'); return { ran: true }; } }));
    assert.equal(seen.length, 1, mode);
    assert.equal(seen[0].topic.id, 1);
    assert.ok(seen[0].ownTexts.some((t) => /own page about running shoes/.test(t)), mode);
    assert.equal(seen[0].pages.filter((p) => p.status === 'fetched').length, 2);
    assert.equal(stage(db).status, 'done', mode);
    assert.deepEqual(JSON.parse(stage(db).result_ref), { done: 7, total: 7 });
  }
});
