import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import {
  selectTopicKeywords, keywordHash, TEXT_MODULES, GENERATOR_MODULES, KEYWORDS_PER_TOPIC, AI_KEYWORDS_PER_TOPIC, loadKeywordAnalysis, KEYWORD_UPSERT_SQL
} from '../functions/_lib/studio-keyword-analysis.js';
import '../functions/_lib/studio-handlers.js';

const ai = { applied: true, reason: '' };
function fakeServices(over = {}) {
  const calls = [];
  const track = (name, fn) => async (arg) => { calls.push({ name, arg }); return fn(arg); };
  return {
    calls,
    services: {
      extractContentEntities: track('entities_extractor', async () => ({ entities: [{ name: 'Nike', type: 'ORG' }], entityCount: 1 })),
      generateEntityGroups: track('entities_generator', async () => ({ groups: [{ keyword: 'x', entities: ['cushion'] }], ai })),
      extractContentNgrams: track('ngrams', async () => ({ ngrams: { unigrams: ['shoe'], bigrams: ['running shoe'], trigrams: [] }, unique: { applied: true, ngrams: ['x'] } })),
      extractContentNlpKeywords: track('nlp', async () => ({ keywords: [{ keyword: 'shoe', type: 'noun', sentiment: 'neutral' }], keywordCount: 1 })),
      generateGrammarRelationships: track('grammar', async () => ({ relations: { a: ['b'] }, totalTerms: 1, ai })),
      generateUniqueNgramPhrases: track('unique_ngrams', async () => ({ ngrams: ['p'], ngramCount: 1, ai })),
      generateSkipGramDominantWords: track('skip_gram', async () => ({ words: ['w'], wordCount: 1, ai })),
      ...over
    }
  };
}

const GSC = {
  source: 'gsc',
  keywords: [
    { keyword: 'running shoes for men', impressions: 900, clicks: 5, position: 8 },
    { keyword: 'buy trail running shoes', impressions: 300, clicks: 2, position: 12 },
    { keyword: 'best running shoes', impressions: 50, clicks: 0, position: 20 }
  ],
  new: [], lowHanging: [], lost: []
};

async function setup({ snapshots = true } = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  db.t.topics.push({
    id: 1, user_id: 1, project_id: 'p1', kind: 'main', name: 'Running shoes', primary_keyword: 'running shoes',
    secondary_keywords: JSON.stringify(['best running shoes']), related_queries: '[]', approval: 'approved', dedupe_key: 'k1'
  });
  db.t.compPages.push({ id: 1, user_id: 1, project_id: 'p1', topic_id: 1, domain: 'a.com', url: 'https://a.com/x', url_hash: 'h1', title: 't', headings: '[]', content_text: 'COMPETITOR_MARKER running shoes guide', word_count: 5, faqs: '[]', status: 'fetched', source: '{}' });
  if (snapshots) {
    const text = (kw) => `${kw} are what our store sells. `.repeat(8);
    for (const [i, kw] of ['running shoes', 'running shoes for men', 'best running shoes'].entries()) {
      db.t.snapshots.push({ user_id: 1, project_id: 'p1', url_hash: `s${i}`, url: `https://mysite.com/p${i}`, title: kw, h1: kw, headings: '[]', text: text(kw), fetched_at: 'x' });
    }
  }
  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_analysis', stage: 'keyword_analysis', topicId: 1 });
  return { db, run };
}
const drain = async (db, deps, max = 40) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) return;
  }
};
const stage = (db) => db.t.stages.find((s) => s.stage === 'keyword_analysis' && Number(s.topic_id) === 1);
const mk = (services, extra = {}) => ({ semanticServices: services, resolveKey: async () => 'sk-test-key-123456', getKeywordContext: async () => ({ context: GSC }), ...extra });
const byKw = (db) => {
  const m = {};
  for (const r of db.t.kwAnalysis) (m[r.keyword] ||= []).push(r);
  return m;
};

test('constants and hash: normalized, case and whitespace insensitive', () => {
  assert.equal(KEYWORDS_PER_TOPIC, 8);
  assert.equal(AI_KEYWORDS_PER_TOPIC, 3);
  assert.deepEqual(TEXT_MODULES, ['entities_extractor', 'ngrams', 'nlp']);
  assert.deepEqual(GENERATOR_MODULES, ['entities_generator', 'grammar', 'unique_ngrams', 'skip_gram']);
  assert.equal(keywordHash('  Best   School '), keywordHash('best school'));
  assert.notEqual(keywordHash('best school'), keywordHash('best schools'));
  assert.match(keywordHash('x'), /^[0-9a-f]{64}$/);
});

test('selectTopicKeywords: primary first, dedupe, cap, sources, generators for primary + top 2 others by impressions', () => {
  const topic = { primary_keyword: 'Running Shoes', name: 'x', secondary_keywords: ['best running shoes', '  Best  Running Shoes ', '', 'trail cushions'] };
  const gscRows = [
    { keyword: 'running shoes for men', impressions: 900, topPage: 'https://mysite.com/men' },
    { keyword: 'buy trail running shoes', impressions: 300 },
    { keyword: 'best running shoes', impressions: 50 },
    ...Array.from({ length: 10 }, (_, i) => ({ keyword: `extra shoe query ${i}`, impressions: i }))
  ];
  const out = selectTopicKeywords({ topic, gscRows });
  assert.equal(out[0].keyword, 'Running Shoes');
  assert.equal(out[0].primary, true);
  assert.equal(out.length, KEYWORDS_PER_TOPIC);
  assert.equal(new Set(out.map((k) => k.keywordHash)).size, out.length);
  const bySrc = Object.fromEntries(out.map((k) => [k.keyword.toLowerCase(), k.source]));
  assert.equal(bySrc['best running shoes'], 'gsc');
  assert.equal(bySrc['running shoes for men'], 'gsc');
  assert.equal(out.find((k) => k.keyword === 'running shoes for men').landingPage, 'https://mysite.com/men');
  assert.deepEqual(out.filter((k) => k.generators).map((k) => k.keyword).sort(), ['Running Shoes', 'buy trail running shoes', 'running shoes for men']);
  assert.ok(out.every((k) => k.keyword.trim() && !/^\s|\s$/.test(k.keyword)));
});

test('selectTopicKeywords: a topic with no GSC rows still yields its own keywords as source topic', () => {
  const out = selectTopicKeywords({ topic: { primary_keyword: 'a b c', name: 'n', secondary_keywords: ['d e f'] }, gscRows: [] });
  assert.deepEqual(out.map((k) => [k.keyword, k.source, k.generators]), [['a b c', 'topic', true], ['d e f', 'topic', true]]);
});

test('tiers: every keyword gets the 3 text modules; primary + top 2 get the 4 generators; one row per keyword+module', async () => {
  assert.equal(typeof HANDLERS['studio.keyword_analysis'], 'function');
  const { db } = await setup();
  const { services } = fakeServices();
  await drain(db, mk(services));
  const kws = byKw(db);
  assert.deepEqual(Object.keys(kws).sort(), ['best running shoes', 'buy trail running shoes', 'running shoes', 'running shoes for men']);
  const mods = (k) => kws[k].map((r) => r.module).sort();
  assert.deepEqual(mods('running shoes'), [...TEXT_MODULES, ...GENERATOR_MODULES].sort());
  assert.deepEqual(mods('running shoes for men'), [...TEXT_MODULES, ...GENERATOR_MODULES].sort());
  assert.deepEqual(mods('buy trail running shoes'), [...TEXT_MODULES, ...GENERATOR_MODULES].sort());
  assert.deepEqual(mods('best running shoes'), [...TEXT_MODULES].sort());
  assert.ok(db.t.kwAnalysis.every((r) => r.status === 'done' || r.status === 'failed'));
  assert.equal(stage(db).status, 'done');
  const rows = await loadKeywordAnalysis(db, 1, 'p1', 1);
  assert.equal(rows.length, db.t.kwAnalysis.length);
});

test('dataset separation: competitor page text never reaches a website-side module', async () => {
  const { db } = await setup();
  const { services, calls } = fakeServices();
  await drain(db, mk(services));
  assert.ok(calls.length > 0);
  assert.ok(!JSON.stringify(calls).includes('COMPETITOR_MARKER'));
});

test('keyword without own-page text: text modules failed with a clear reason, generators still run, stage is done (not retried forever)', async () => {
  const { db } = await setup({ snapshots: false });
  const { services } = fakeServices();
  await drain(db, mk(services));
  const rows = db.t.kwAnalysis.filter((r) => r.keyword === 'running shoes');
  const text = rows.filter((r) => TEXT_MODULES.includes(r.module));
  assert.ok(text.length === 3 && text.every((r) => r.status === 'failed' && /No own page text/.test(r.error)));
  assert.ok(rows.filter((r) => GENERATOR_MODULES.includes(r.module)).every((r) => r.status === 'done'));
  assert.equal(stage(db).status, 'done');
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.keyword_analysis').length, 1);
});

test('no DeepSeek key: generators awaiting (nothing faked), text modules done, stage awaiting', async () => {
  const { db } = await setup();
  const { services, calls } = fakeServices();
  await drain(db, mk(services, { resolveKey: async () => '' }));
  assert.ok(db.t.kwAnalysis.filter((r) => GENERATOR_MODULES.includes(r.module)).every((r) => r.status === 'awaiting' && r.result == null));
  assert.ok(db.t.kwAnalysis.filter((r) => TEXT_MODULES.includes(r.module)).every((r) => r.status === 'done'));
  assert.ok(!calls.some((c) => GENERATOR_MODULES.includes(c.name)));
  assert.equal(stage(db).status, 'awaiting');
});

test('idempotent: a second run does no work; a failing forced re-run never erases a done row', async () => {
  const { db, run } = await setup();
  const first = fakeServices();
  await drain(db, mk(first.services));
  const total = db.t.kwAnalysis.length;
  assert.ok(first.calls.length > 0);

  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_analysis', stage: 'keyword_analysis', topicId: 1, idempotencyKey: 'again' });
  const second = fakeServices();
  await drain(db, mk(second.services));
  assert.equal(second.calls.length, 0);
  assert.equal(db.t.kwAnalysis.length, total);

  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_analysis', stage: 'keyword_analysis', topicId: 1, idempotencyKey: 'forced', payload: { force: true } });
  const bad = fakeServices({ extractContentNgrams: async () => { throw new Error('boom'); } });
  await drain(db, mk(bad.services));
  assert.ok(db.t.kwAnalysis.filter((r) => r.module === 'ngrams').every((r) => r.status === 'done'));
  assert.equal(db.t.kwAnalysis.length, total);
});

test('time budget exhausted: continues in a new slice and finishes with every row stored', async () => {
  const { db } = await setup();
  const { services } = fakeServices();
  let t = 0;
  await drain(db, mk(services, { clock: () => { t += 100; return t; }, sliceBudgetMs: 450 }), 80);
  assert.ok(db.t.jobs.some((j) => /:s1$/.test(j.idempotency_key) && j.job_type === 'studio.keyword_analysis'));
  assert.equal(db.t.kwAnalysis.length, 3 * 7 + 3);
  assert.equal(stage(db).status, 'done');
});

test('C1: a keyword shared by two topics is analysed once; the second topic never re-runs, steals or erases the first topic\'s done rows', async () => {
  const { db, run } = await setup();
  await drain(db, mk(fakeServices().services));
  const shared = keywordHash('running shoes');
  const snapshot = () => db.t.kwAnalysis.filter((r) => r.keyword_hash === shared).map((r) => ({ module: r.module, status: r.status, topic: r.topic_id, result: r.result })).sort((a, b) => a.module.localeCompare(b.module));
  const before = snapshot();
  assert.equal(before.length, 7);
  assert.ok(before.every((r) => r.status === 'done' && r.topic === 1 && r.result));

  db.t.topics.push({ id: 2, user_id: 1, project_id: 'p1', kind: 'main', name: 'Trail cushions', primary_keyword: 'trail cushions', secondary_keywords: JSON.stringify(['Running  Shoes']), related_queries: '[]', approval: 'approved', dedupe_key: 'k2' });
  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_analysis', stage: 'keyword_analysis', topicId: 2 });
  const second = fakeServices({ extractContentNlpKeywords: async () => { throw new Error('boom'); } });
  await drain(db, mk(second.services, { resolveKey: async () => '' }));
  assert.deepEqual(snapshot(), before, 'shared keyword rows untouched by the second topic');
});

test('C1: the upsert never reassigns topic_id and cannot downgrade a done row (status is assigned LAST because MySQL assigns left to right)', () => {
  assert.doesNotMatch(KEYWORD_UPSERT_SQL, /topic_id = VALUES/);
  const guard = /IF\(status = 'done' AND VALUES\(status\) <> 'done'/;
  assert.match(KEYWORD_UPSERT_SQL, guard);
  const iResult = KEYWORD_UPSERT_SQL.indexOf('result = IF(');
  const iError = KEYWORD_UPSERT_SQL.indexOf('error = IF(');
  const iAt = KEYWORD_UPSERT_SQL.indexOf('analyzed_at = IF(');
  const iStatus = KEYWORD_UPSERT_SQL.indexOf('status = IF(');
  assert.ok(iResult > -1 && iError > -1 && iAt > -1 && iStatus > iResult && iStatus > iError && iStatus > iAt);
});

test('I3: an empty-output module result is stored as a failed row but is NOT retried; an upstream error still retries', async () => {
  const { db } = await setup();
  const noData = fakeServices({ extractContentEntities: async () => { throw new Error('Entity extraction returned no entities.'); } });
  await drain(db, mk(noData.services));
  const failed = db.t.kwAnalysis.filter((r) => r.module === 'entities_extractor');
  assert.ok(failed.length > 0 && failed.every((r) => r.status === 'failed' && /returned no entities/.test(r.error)));
  assert.equal(stage(db).status, 'done');
  assert.equal(db.t.jobs.filter((j) => j.job_type === 'studio.keyword_analysis').length, 1, 'no retry job');

  const { db: db2 } = await setup();
  const upstream = fakeServices({ extractContentNlpKeywords: async () => { throw new Error('upstream 503'); } });
  await runDueJobs({ db: db2, deps: mk(upstream.services), limit: 1 });
  assert.equal(db2.t.jobs.find((j) => j.job_type === 'studio.keyword_analysis').status, 'pending', 'retry scheduled');
  assert.ok(db2.t.jobs.find((j) => j.job_type === 'studio.keyword_analysis').attempts >= 1);
});

test('I4: the ngrams module never sends raw page text for unique-phrase generation (includeUnique false)', async () => {
  const { db } = await setup();
  const seen = [];
  const { services } = fakeServices({ extractContentNgrams: async (arg) => { seen.push(arg); return { ngrams: { unigrams: ['shoe'], bigrams: [], trigrams: [] }, unique: { applied: false } }; } });
  await drain(db, mk(services));
  assert.ok(seen.length > 0);
  assert.ok(seen.every((a) => a.includeUnique === false));
});

test('I6: our own page snapshots are loaded once per job, not once per keyword', async () => {
  const { db } = await setup();
  let loads = 0;
  const query = db.query.bind(db);
  db.query = async (sql, params) => { if (/FROM studio_page_snapshots/.test(sql)) loads += 1; return query(sql, params); };
  await drain(db, mk(fakeServices().services));
  assert.equal(db.t.kwAnalysis.length > 0, true);
  assert.ok(loads <= 1, 'snapshot loads: ' + loads);
});
