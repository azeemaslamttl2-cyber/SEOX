import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import { keywordHash, TEXT_MODULES } from '../functions/_lib/studio-keyword-analysis.js';
import { COMPETITOR_ANALYSIS_MAX, loadCompetitorAnalysis } from '../functions/_lib/studio-competitor-analysis.js';
import '../functions/_lib/studio-handlers.js';

function fakeServices(over = {}) {
  const calls = [];
  const track = (name, fn) => async (arg) => { calls.push({ name, arg }); return fn(arg); };
  return {
    calls,
    services: {
      extractContentEntities: track('entities_extractor', async () => ({ entities: [{ name: 'Nike', type: 'ORG' }], entityCount: 1 })),
      extractContentNgrams: track('ngrams', async () => ({ ngrams: { unigrams: ['shoe'], bigrams: ['running shoe'], trigrams: [] }, unique: { applied: false } })),
      extractContentNlpKeywords: track('nlp', async () => ({ keywords: [{ keyword: 'shoe', type: 'noun', sentiment: 'neutral' }], keywordCount: 1 })),
      ...over
    }
  };
}

const HOSTS = ['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'f.com'];

async function setup({ pages = HOSTS.map((h, i) => ({ host: h, status: 'fetched', rank: i + 1 })) } = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  db.t.topics.push({
    id: 1, user_id: 1, project_id: 'p1', kind: 'main', name: 'Running shoes', primary_keyword: 'running shoes',
    secondary_keywords: '[]', related_queries: '[]', approval: 'approved', dedupe_key: 'k1'
  });
  pages.forEach((p, i) => db.t.compPages.push({
    id: i + 1, user_id: 1, project_id: 'p1', topic_id: 1, domain: p.host, url: `https://${p.host}/guide`, url_hash: `h${i}`, title: p.host,
    headings: '[]', content_text: `PAGE_${p.host} running shoes guide ${'text '.repeat(20)}`, word_count: 30, faqs: '[]', serp_rank: p.rank ?? null, status: p.status, source: '{}'
  }));
  db.t.snapshots.push({ user_id: 1, project_id: 'p1', url_hash: 's', url: 'https://mysite.com/s', title: 'running shoes', h1: 'running shoes', headings: '[]', text: 'OWN_MARKER running shoes store '.repeat(5), fetched_at: 'x' });
  await enqueueStageJob({ db }, run, { jobType: 'studio.competitor_analysis', stage: 'competitor_analysis', topicId: 1 });
  return { db, run };
}
const drain = async (db, deps, max = 40) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) return;
  }
};
const stage = (db) => db.t.stages.find((s) => s.stage === 'competitor_analysis' && Number(s.topic_id) === 1);
const mk = (services, extra = {}) => ({ semanticServices: services, resolveKey: async () => '', ...extra });

test('handler registered; at most 5 verified pages x 3 text modules, keyed by page+module with url and keyword hash', async () => {
  assert.equal(typeof HANDLERS['studio.competitor_analysis'], 'function');
  assert.equal(COMPETITOR_ANALYSIS_MAX, 5);
  const { db } = await setup({ pages: [...HOSTS.map((h, i) => ({ host: h, status: 'fetched', rank: i + 1 })), { host: 'bad.com', status: 'unverified', rank: 0 }] });
  const { services } = fakeServices();
  await drain(db, mk(services));
  assert.equal(db.t.compAnalysis.length, 5 * 3);
  const analysed = new Set(db.t.compAnalysis.map((r) => r.competitor_page_id));
  assert.equal(analysed.size, 5);
  assert.ok(!analysed.has(6), 'the 6th ranked page is not analysed');
  assert.ok(!analysed.has(7), 'unverified pages are never analysed');
  for (const r of db.t.compAnalysis) {
    assert.ok(TEXT_MODULES.includes(r.module));
    assert.equal(r.status, 'done');
    assert.equal(r.keyword_hash, keywordHash('running shoes'));
    assert.match(r.url, /^https:\/\/[a-e]\.com\/guide$/);
  }
  assert.equal(stage(db).status, 'done');
  assert.equal((await loadCompetitorAnalysis(db, 1, 'p1', 1)).length, 15);
});

test('dataset separation: each module call sees exactly one competitor page and never our own text', async () => {
  const { db } = await setup();
  const { services, calls } = fakeServices();
  await drain(db, mk(services));
  assert.equal(calls.length, 15);
  for (const c of calls) {
    const text = JSON.stringify(c.arg);
    const markers = new Set(text.match(/PAGE_[a-z]\.com/g));
    assert.equal(markers.size, 1, `one page per call (${[...markers]})`);
    assert.ok(!text.includes('OWN_MARKER'));
  }
});

test('no verified pages (AI-baseline topic): stage done, zero rows, honest message, nothing analysed', async () => {
  const { db } = await setup({ pages: [{ host: 'x.com', status: 'unverified', rank: null }, { host: 'y.com', status: 'unreachable', rank: null }] });
  const { services, calls } = fakeServices();
  await drain(db, mk(services));
  assert.equal(db.t.compAnalysis.length, 0);
  assert.equal(calls.length, 0);
  assert.equal(stage(db).status, 'done');
  assert.match(db.t.logs.map((l) => l.message).join('\n') + (stage(db).error || ''), /No verified competitor pages|nothing to analyse/i);
});

test('one failing module on one page does not block other pages; rows stay idempotent on re-run', async () => {
  const { db, run } = await setup();
  const bad = fakeServices({ extractContentNlpKeywords: async (arg) => { if (JSON.stringify(arg).includes('PAGE_b.com')) throw new Error('boom'); return { keywords: [{ keyword: 'k' }], keywordCount: 1 }; } });
  await drain(db, mk(bad.services));
  const failed = db.t.compAnalysis.filter((r) => r.status === 'failed');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].module, 'nlp');
  assert.match(failed[0].url, /b\.com/);
  assert.equal(db.t.compAnalysis.filter((r) => r.status === 'done').length, 14);

  // re-run with a healthy service: only the failed row is redone, nothing duplicates
  await enqueueStageJob({ db }, run, { jobType: 'studio.competitor_analysis', stage: 'competitor_analysis', topicId: 1, idempotencyKey: 'again' });
  const good = fakeServices();
  await drain(db, mk(good.services));
  assert.equal(good.calls.length, 1);
  assert.equal(db.t.compAnalysis.length, 15);
  assert.ok(db.t.compAnalysis.every((r) => r.status === 'done'));
});

test('time budget exhausted: continues in a new slice and finishes', async () => {
  const { db } = await setup();
  const { services } = fakeServices();
  let t = 0;
  await drain(db, mk(services, { clock: () => { t += 100; return t; }, sliceBudgetMs: 450 }), 80);
  assert.ok(db.t.jobs.some((j) => /:s1$/.test(j.idempotency_key) && j.job_type === 'studio.competitor_analysis'));
  assert.equal(db.t.compAnalysis.length, 15);
  assert.equal(stage(db).status, 'done');
});

test('I3: an empty-output module result is stored failed without a retry job', async () => {
  const { db } = await setup();
  const { services } = fakeServices({ extractContentEntities: async () => { throw new Error('Entity extraction returned no entities.'); } });
  await drain(db, mk(services));
  const failed = db.t.compAnalysis.filter((r) => r.module === 'entities_extractor');
  assert.equal(failed.length, 5);
  assert.ok(failed.every((r) => r.status === 'failed'));
  assert.equal(stage(db).status, 'done');
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.competitor_analysis').length, 1);
});

test('I4: competitor page text is never sent for unique-phrase generation (includeUnique false)', async () => {
  const { db } = await setup();
  const seen = [];
  const { services } = fakeServices({ extractContentNgrams: async (arg) => { seen.push(arg); return { ngrams: { unigrams: ['shoe'], bigrams: [], trigrams: [] }, unique: { applied: false } }; } });
  await drain(db, mk(services));
  assert.equal(seen.length, 5);
  assert.ok(seen.every((a) => a.includeUnique === false));
});
