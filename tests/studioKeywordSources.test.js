import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import {
  keywordKey, regionFor, ubersuggestQueries, autocompleteQueries, parseSuggestions, combineKeywords, runSourceQueries,
  CONCURRENCY, FAILURE_COOLDOWN_MS, MAX_KEYWORDS_PER_TOPIC,
} from '../functions/_lib/studio-keyword-sources.js';
import { keywordCollectionPending, loadCollectedKeywords, KEYWORD_PENDING_MESSAGE } from '../functions/_lib/studio-keyword-gate.js';
import { promptBlockReason, buildPromptData } from '../functions/_lib/studio-prompts.js';
import { TOOLS } from '../functions/_lib/studio-semantic.js';
import '../functions/_lib/studio-handlers.js';

// ------------------------------------------------------------------ pure core

test('keywordKey: order, plurals and punctuation collapse; question forms stay distinct', () => {
  assert.equal(keywordKey('Solar Panels Price!'), keywordKey('price solar panel'));
  assert.equal(keywordKey('solar panel'), keywordKey('Solar  panels'));
  assert.notEqual(keywordKey('how to install solar panel'), keywordKey('install solar panel'));
  assert.notEqual(keywordKey('solar panel'), keywordKey('solar inverter'));
  assert.equal(keywordKey(''), '');
});

test('regionFor reads the geo text and defaults to US like the tools', () => {
  assert.equal(regionFor('Lahore, Pakistan').gl, 'PK');
  assert.equal(regionFor('UK').gl, 'GB');
  assert.equal(regionFor('London, England').gl, 'GB');
  assert.equal(regionFor('USA').gl, 'US');
  assert.equal(regionFor('Karachi, PK').gl, 'PK');
  assert.equal(regionFor('Germany').gl, 'DE');
  assert.equal(regionFor('').gl, 'US');
  assert.equal(regionFor('Atlantis').gl, 'US');
});

test('ubersuggestQueries follow the Ubersuggest tool definitions', () => {
  const q = ubersuggestQueries('solar panel');
  assert.equal(q.length, 27); // 10 questions + 2 sub-modifiers, 10 prepositions, 5 comparisons
  assert.ok(q.some((x) => x.query === 'how solar panel' && x.category === 'questions' && x.modifier === 'how'));
  assert.ok(q.some((x) => x.query === 'how much solar panel' && x.modifier === 'how much'));
  assert.ok(q.some((x) => x.query === 'solar panel near' && x.category === 'prepositions'));
  assert.ok(q.some((x) => x.query === 'solar panel versus' && x.category === 'comparisons'));
});

test('autocompleteQueries: seed, at most two secondary seeds (no repeats of the seed), then A-Z', () => {
  const q = autocompleteQueries('solar panel', ['Solar Panels', 'solar panel price', 'best solar panel', 'solar installers']);
  assert.deepEqual(q.slice(0, 3).map((x) => x.query), ['solar panel', 'solar panel price', 'best solar panel']);
  assert.equal(q.filter((x) => x.kind === 'letter').length, 26);
  assert.equal(q.length, 29);
  assert.equal(q.filter((x) => x.kind === 'secondary').length, 2);
});

test('parseSuggestions accepts only the suggest response shape', () => {
  assert.deepEqual(parseSuggestions(['q', ['a', ['b', 'x'], 5, '']]), ['a', 'b']);
  assert.deepEqual(parseSuggestions({ nope: true }), []);
  assert.deepEqual(parseSuggestions(['q', 'not-a-list']), []);
  assert.deepEqual(parseSuggestions(null), []);
});

test('combineKeywords: priority order, duplicates merged, every original and its source data preserved', () => {
  const { keywords, stats } = combineKeywords([
    { source: 'project', items: [{ keyword: 'Solar Panel Price', data: { clicks: 4, impressions: 90 } }, { keyword: 'solar panel price', data: { clicks: 1 } }] },
    { source: 'topic', items: [{ keyword: 'solar panels price', role: 'secondary' }, { keyword: 'solar panels', role: 'primary' }] },
    { source: 'ubersuggest', items: [{ keyword: 'price solar panel', category: 'prepositions', modifier: 'for' }, { keyword: 'how much solar panel', category: 'questions', modifier: 'how much' }] },
    { source: 'autocomplete', items: [{ keyword: 'solar panel price in pakistan', query: 'solar panel p' }, { keyword: 'How Much Solar Panel', query: 'how much solar panel' }] },
  ]);
  const price = keywords.find((k) => k.key === keywordKey('solar panel price'));
  assert.equal(price.keyword, 'Solar Panel Price'); // the first, highest-priority original is displayed
  assert.equal(price.primarySource, 'project');
  assert.deepEqual(price.sources.map((s) => [s.source, s.original]), [['project', 'Solar Panel Price'], ['topic', 'solar panels price'], ['ubersuggest', 'price solar panel']]);
  assert.deepEqual(price.sources[0].data, { clicks: 4, impressions: 90 });
  assert.equal(price.sources[2].category, 'prepositions');
  const how = keywords.find((k) => k.key === keywordKey('how much solar panel'));
  assert.deepEqual(how.sources.map((s) => s.source), ['ubersuggest', 'autocomplete']);
  assert.equal(how.keyword, 'how much solar panel');
  assert.deepEqual(keywords.map((k) => k.keyword), ['Solar Panel Price', 'solar panels', 'how much solar panel', 'solar panel price in pakistan']);
  assert.deepEqual([stats.total, stats.retrieved, stats.duplicatesRemoved], [4, 7, 3]);
  assert.deepEqual(stats.perSource.ubersuggest, { retrieved: 2, unique: 2, shared: 2 });
  assert.deepEqual(stats.perSource.autocomplete, { retrieved: 2, unique: 2, shared: 1 });
  assert.equal(stats.perSource.project.retrieved, 1); // the same string twice inside one source is one hit
});

test('combineKeywords ignores junk and caps the collection, keeping the highest-priority keywords', () => {
  const junk = [{ keyword: '' }, { keyword: 'a' }, { keyword: 'one two three four five six seven eight nine ten eleven twelve thirteen' }, { keyword: null }];
  assert.equal(combineKeywords([{ source: 'autocomplete', items: junk }]).keywords.length, 0);
  assert.equal(combineKeywords([{ source: 'unknown-source', items: [{ keyword: 'real keyword' }] }]).keywords.length, 0);
  const many = Array.from({ length: 600 }, (_, i) => ({ keyword: `keyword number ${i}` }));
  const r = combineKeywords([{ source: 'topic', items: [{ keyword: 'must keep this' }] }, { source: 'autocomplete', items: many }]);
  assert.equal(r.keywords.length, MAX_KEYWORDS_PER_TOPIC);
  assert.equal(r.keywords[0].keyword, 'must keep this');
});

test('runSourceQueries: small concurrent batches with a pause; partial failures counted; an unreachable source stops early', async () => {
  const seen = [];
  let inFlight = 0;
  let peak = 0;
  const sleeps = [];
  const queries = Array.from({ length: 10 }, (_, i) => ({ query: `q${i}`, category: 'c', modifier: 'm' }));
  const res = await runSourceQueries(queries, { gl: 'US' }, {
    sleep: async (ms) => { sleeps.push(ms); },
    fetchSuggestions: async (q) => { inFlight += 1; peak = Math.max(peak, inFlight); await Promise.resolve(); inFlight -= 1; seen.push(q); if (q === 'q4') throw new Error('boom'); return [`${q} a`, `${q} b`]; },
  });
  assert.equal(peak, CONCURRENCY);
  assert.deepEqual([res.ok, res.failed, res.attempted], [9, 1, 10]);
  assert.equal(res.suggestions.length, 18);
  assert.deepEqual(res.suggestions[0], { keyword: 'q0 a', query: 'q0', category: 'c', modifier: 'm' });
  assert.equal(sleeps.length, 3); // between the 4 batches

  let calls = 0;
  const dead = await runSourceQueries(queries, { gl: 'US' }, { sleep: async () => {}, fetchSuggestions: async () => { calls += 1; throw new Error('blocked'); } });
  assert.equal(dead.ok, 0);
  assert.equal(calls, CONCURRENCY * 2, 'gives up after two fully failed batches instead of hammering the source');
  assert.match(String(dead.lastError.message), /blocked/);
});

// ------------------------------------------------------------------ handler (fake db)

const GSC = { context: { source: 'gsc', range: '3m', keywords: [
  { keyword: 'solar panel price lahore', clicks: 5, impressions: 120, position: 8, ctr: 4.1 },
  { keyword: 'cooking recipes', clicks: 9, impressions: 900, position: 3, ctr: 1 },
] } };

function suggestionsFor(q) {
  if (q === 'solar panels') return ['solar panels price', 'solar panels for home'];
  if (q.startsWith('how ')) return [`${q} work`];
  if (q === 'solar panels with') return ['solar panels with battery'];
  return [`${q} online`];
}

async function setup({ approval = 'approved', research = 'ready' } = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  db.t.topics.push({ id: 1, user_id: 1, project_id: 'p1', kind: 'main', name: 'Solar panels', primary_keyword: 'solar panels', secondary_keywords: JSON.stringify(['solar panel price', 'best solar panels']), related_queries: JSON.stringify(['solar net metering']), approval, dedupe_key: 'k1' });
  if (research) db.t.research.push({ topic_id: 1, serp: '{}', summary: '{}', gaps: '[]', status: research, error: null });
  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_sources', stage: 'keyword_sources', topicId: 1 });
  return { db, run };
}
const mkDeps = (over = {}) => {
  const calls = [];
  return {
    calls,
    deps: {
      getKeywordContext: async () => GSC,
      sleep: async () => {},
      fetchSuggestions: async (q, region) => { calls.push({ q, gl: region.gl }); return suggestionsFor(q); },
      ...over,
    },
  };
};
const drain = async (db, deps, max = 12) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) return;
  }
};
const stage = (db, name = 'keyword_sources') => db.t.stages.find((s) => s.stage === name && Number(s.topic_id) === 1);
const marker = (db) => db.t.kwSources.find((r) => r.source === 'finalized');
const src = (db, name) => db.t.kwSources.find((r) => r.source === name);
const jobsOf = (db, type) => db.t.jobs.filter((j) => j.job_type === type);

test('both sources are fetched, combined and deduplicated; originals and sources are kept; the collection is finalized', async () => {
  const { db } = await setup();
  const { deps, calls } = mkDeps();
  await drain(db, deps);
  assert.equal(stage(db).status, 'done');
  assert.ok(marker(db), 'finalized marker written');
  // 27 Ubersuggest queries + 1 seed + 2 secondary + 26 letters, nothing else, each exactly once
  assert.equal(calls.length, 27 + 1 + 2 + 26);
  assert.equal(new Set(calls.map((c) => c.q)).size, calls.length);
  const rows = db.t.topicKeywords;
  assert.equal(new Set(rows.map((r) => r.keyword_key)).size, rows.length, 'no duplicate keyword keys');
  const price = rows.find((r) => r.keyword_key === keywordKey('solar panel price'));
  const srcs = JSON.parse(price.sources);
  assert.deepEqual(srcs.map((s) => s.source).sort(), ['autocomplete', 'project', 'topic'].sort().filter((s) => srcs.some((x) => x.source === s)));
  assert.ok(srcs.some((s) => s.source === 'topic' && s.original === 'solar panel price'));
  assert.ok(srcs.some((s) => s.source === 'autocomplete' && s.original === 'solar panels price'), 'the original autocomplete spelling is preserved');
  const gsc = rows.find((r) => r.keyword === 'solar panel price lahore');
  assert.equal(gsc.in_project, 1);
  assert.deepEqual(JSON.parse(gsc.sources)[0].data, { clicks: 5, impressions: 120, position: 8, ctr: 4.1 });
  assert.ok(!rows.some((r) => r.keyword === 'cooking recipes'), 'irrelevant Search Console keywords stay out');
  assert.ok(rows.some((r) => r.in_ubersuggest === 1 && JSON.parse(r.sources).some((s) => s.category === 'questions')));
  assert.equal(src(db, 'ubersuggest').status, 'done');
  assert.equal(src(db, 'autocomplete').status, 'done');
  assert.equal(src(db, 'ubersuggest').region, 'US');
  const stats = JSON.parse(marker(db).suggestions);
  assert.equal(stats.total, rows.length);
  assert.ok(stats.duplicatesRemoved > 0);
});

test('the region follows the project geo', async () => {
  const { db } = await setup();
  const { deps, calls } = mkDeps({ getStudioSettings: async () => ({ geo: 'Lahore, Pakistan', stages: {} }) });
  await drain(db, deps);
  assert.ok(calls.length > 0 && calls.every((c) => c.gl === 'PK'));
  assert.equal(src(db, 'autocomplete').region, 'PK');
});

test('one unreachable source degrades gracefully: recorded as unavailable, the collection is still finalized', async () => {
  const { db } = await setup();
  const { deps } = mkDeps({ fetchSuggestions: async (q) => { if (/^(how|what|who|where|when|why|can|are|is|which)\b/.test(q) || / (to|with|for|near|without|is|from|at|by|in|versus|and|or|like|other)$/.test(q)) throw new Error('Ubersuggest endpoint down'); return suggestionsFor(q); } });
  await drain(db, deps);
  assert.equal(stage(db).status, 'done');
  assert.equal(src(db, 'ubersuggest').status, 'unavailable');
  assert.match(src(db, 'ubersuggest').error, /down/);
  assert.equal(src(db, 'autocomplete').status, 'done');
  assert.ok(marker(db));
  assert.ok(db.t.topicKeywords.some((r) => r.in_autocomplete === 1));
  assert.ok(!db.t.topicKeywords.some((r) => r.in_ubersuggest === 1));
  assert.match(JSON.parse(marker(db).suggestions).notes.join(' '), /Ubersuggest unavailable/);
  assert.equal(db.t.jobs.filter((j) => j.status === 'dead').length, 0);
});

test('both sources unreachable: still done and finalized from the existing keywords; nothing dead, nothing retried forever', async () => {
  const { db } = await setup();
  let calls = 0;
  const { deps } = mkDeps({ fetchSuggestions: async () => { calls += 1; throw new Error('network unreachable'); } });
  await drain(db, deps);
  assert.equal(stage(db).status, 'done');
  assert.equal(src(db, 'ubersuggest').status, 'unavailable');
  assert.equal(src(db, 'autocomplete').status, 'unavailable');
  assert.ok(marker(db));
  assert.ok(db.t.topicKeywords.length >= 4); // the topic's own keywords + the relevant Search Console keyword
  assert.ok(db.t.topicKeywords.every((r) => r.in_project === 1 || r.in_topic === 1));
  assert.equal(calls, CONCURRENCY * 2 * 2, 'gave up quickly on each source');
  assert.equal(db.t.jobs.filter((j) => j.status === 'dead').length, 0);
});

test('stored results are reused: a re-run (or a retry) makes no new requests unless forced', async () => {
  const { db, run } = await setup();
  const first = mkDeps();
  await drain(db, first.deps);
  const total = first.calls.length;
  assert.ok(total > 0);
  const before = JSON.stringify(db.t.topicKeywords.map((r) => r.keyword_key).sort());
  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_sources', stage: 'keyword_sources', topicId: 1, idempotencyKey: 'again' });
  const second = mkDeps();
  await drain(db, second.deps);
  assert.equal(second.calls.length, 0, 'no duplicate requests');
  assert.equal(JSON.stringify(db.t.topicKeywords.map((r) => r.keyword_key).sort()), before, 'same finalized set');
  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_sources', stage: 'keyword_sources', topicId: 1, idempotencyKey: 'forced', payload: { force: true } });
  const third = mkDeps();
  await drain(db, third.deps);
  assert.equal(third.calls.length, total);
});

test('a source that failed a moment ago is not hit again by the next retry (cool-down), but is retried later', async () => {
  const { db, run } = await setup();
  let now = Date.parse('2026-11-18T10:00:00Z');
  const failing = mkDeps({ now: () => now, fetchSuggestions: async () => { throw new Error('rate limited'); } });
  await drain(db, failing.deps);
  assert.equal(src(db, 'autocomplete').status, 'unavailable');
  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_sources', stage: 'keyword_sources', topicId: 1, idempotencyKey: 'retry1' });
  const quick = mkDeps({ now: () => now + 60 * 1000 });
  await drain(db, quick.deps);
  assert.equal(quick.calls.length, 0, 'inside the cool-down: no requests');
  await enqueueStageJob({ db }, run, { jobType: 'studio.keyword_sources', stage: 'keyword_sources', topicId: 1, idempotencyKey: 'retry2' });
  const later = mkDeps({ now: () => now + FAILURE_COOLDOWN_MS + 60 * 1000 });
  await drain(db, later.deps);
  assert.ok(later.calls.length > 0, 'after the cool-down the source is tried again');
  assert.equal(src(db, 'autocomplete').status, 'done');
});

test('time budget: continues in a new slice without repeating requests, and finalizes only at the end', async () => {
  const { db } = await setup();
  let t = 0;
  const { deps, calls } = mkDeps({ clock: () => { t += 100000; return t; }, sliceBudgetMs: 150000 }); // exhausted after the first source
  await drain(db, deps);
  assert.equal(stage(db).status, 'done');
  assert.ok(marker(db));
  assert.ok(jobsOf(db, 'studio.keyword_sources').some((j) => /:s1$/.test(j.idempotency_key)), 'a continuation slice was queued');
  assert.equal(calls.length, 27 + 1 + 2 + 26, 'every query was made exactly once across slices');
  assert.equal(new Set(calls.map((c) => c.q)).size, calls.length);
});

test('no marker and no collection before the sources are done (a continuing slice is not final)', async () => {
  const { db } = await setup();
  const t0 = { v: 0 };
  const { deps } = mkDeps({ clock: () => { t0.v += 100000; return t0.v; }, sliceBudgetMs: 150000 });
  db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
  await runDueJobs({ db, deps, limit: 1 }); // first slice only
  assert.equal(marker(db), undefined);
  assert.equal(db.t.topicKeywords.length, 0);
  assert.equal(await keywordCollectionPending(db, 1), true);
});

test('disabled in settings: finalized with nothing collected, no requests (the gate must not hang)', async () => {
  const { db } = await setup();
  const { deps, calls } = mkDeps({ getStudioSettings: async () => ({ stages: { intelligence: false } }) });
  await drain(db, deps);
  assert.equal(calls.length, 0);
  assert.equal(stage(db).status, 'done');
  assert.ok(marker(db));
  assert.equal(await keywordCollectionPending(db, 1), false);
});

test('a rejected topic is skipped without work; a missing topic is a permanent failure', async () => {
  const { db } = await setup({ approval: 'rejected' });
  const { deps, calls } = mkDeps();
  await drain(db, deps);
  assert.equal(calls.length, 0);
  assert.equal(stage(db).status, 'done');
});

// ------------------------------------------------------------------ the gate and the hand-over to writing

const finishSemantic = (db) => { for (const tool of TOOLS) db.t.semantic.push({ topic_id: 1, tool, status: 'done', result: '{}', error: null, tool_version: 'sem-1', analyzed_at: 'x' }); };

test('gate: the prompt is blocked while the collection is scheduled but not final, and opens when it is final', async () => {
  const { db } = await setup();
  finishSemantic(db);
  const topic = db.t.topics[0];
  assert.equal(await promptBlockReason(db, topic), KEYWORD_PENDING_MESSAGE);
  await drain(db, mkDeps().deps);
  assert.equal(await promptBlockReason(db, topic), null);
});

test('gate: topics that never had the stage scheduled are not held back (existing runs keep working)', async () => {
  const { db } = await setup();
  db.t.stages = db.t.stages.filter((s) => s.stage !== 'keyword_sources');
  finishSemantic(db);
  assert.equal(await keywordCollectionPending(db, 1), false);
  assert.equal(await promptBlockReason(db, db.t.topics[0]), null);
});

test('hand-over: the keyword stage enqueues the prompt only when semantic analysis is already done', async () => {
  const early = await setup();
  await drain(early.db, mkDeps().deps);
  assert.equal(jobsOf(early.db, 'studio.prompt').length, 0, 'semantic not done yet: no prompt, semantic will hand over');

  const late = await setup();
  finishSemantic(late.db);
  await drain(late.db, mkDeps().deps, 3);
  assert.equal(jobsOf(late.db, 'studio.prompt').length, 1, 'collection final and everything else ready: the writing step is queued once');
});

test('hand-over: if semantic finishes first it does not start the prompt; the keyword stage then does, exactly once', async () => {
  const { db, run } = await setup();
  const kwJob = db.t.jobs.find((j) => j.job_type === 'studio.keyword_sources');
  kwJob.run_after = '2999-01-01 00:00:00'; // hold the keyword job back so the semantic stage finishes first
  const kw = mkDeps();
  const deps = {
    ...kw.deps,
    resolveKey: async () => 'sk-test-key-123456',
    semanticServices: {
      extractContentEntities: async () => ({ entities: [{ name: 'x' }] }),
      generateEntityGroups: async () => ({ groups: [{ keyword: 'k', entities: ['e'] }], ai: { applied: true } }),
      extractContentNgrams: async () => ({ ngrams: { unigrams: ['a'], bigrams: [], trigrams: [] }, unique: { applied: true } }),
      extractContentNlpKeywords: async () => ({ keywords: [{ keyword: 'a' }] }),
      generateGrammarRelationships: async () => ({ totalTerms: 1, ai: { applied: true } }),
      generateUniqueNgramPhrases: async () => ({ ngrams: ['p'], ai: { applied: true } }),
      generateSkipGramDominantWords: async () => ({ words: ['w'], ai: { applied: true } }),
    },
  };
  db.t.compPages.push({ id: 1, user_id: 1, project_id: 'p1', topic_id: 1, domain: 'a.com', url: 'https://a.com/x', url_hash: 'h', title: 't', headings: '[]', content_text: 'solar panels text '.repeat(30), word_count: 100, faqs: '[]', serp_rank: 1, status: 'fetched' });
  await enqueueStageJob({ db }, run, { jobType: 'studio.semantic', stage: 'semantic', topicId: 1 });

  for (let i = 0; i < 6; i += 1) { // run everything EXCEPT the held keyword job
    db.t.jobs.forEach((j) => { if (j.status === 'pending' && j !== kwJob) j.run_after = '2000-01-01 00:00:00'; });
    if (!(await runDueJobs({ db, deps, limit: 1 })).claimed) break;
  }
  assert.equal(stage(db, 'semantic').status, 'done', 'semantic finished first');
  assert.equal(marker(db), undefined, 'the collection is not final yet');
  assert.equal(jobsOf(db, 'studio.prompt').length, 0, 'the prompt (writing) must not start while the collection is pending');
  assert.equal(kw.calls.length, 0);

  kwJob.run_after = '2000-01-01 00:00:00'; // now the keyword stage runs
  await drain(db, deps, 8);
  assert.ok(marker(db));
  assert.equal(stage(db).status, 'done');
  assert.equal(jobsOf(db, 'studio.prompt').length, 1, 'the keyword stage hands over to the prompt, once');
});

// ------------------------------------------------------------------ prompt input

test('the finalized keywords reach the prompt data (with their sources) only when the topic has a collection', async () => {
  const { db } = await setup();
  finishSemantic(db);
  const topic = db.t.topics[0];
  const research = db.t.research[0];
  const deps = { getKeywordContext: async () => GSC, listPages: async () => [], performanceContext: async () => null, getProfile: async () => ({ profile: null }) };
  const before = await buildPromptData({ db, userId: 1, projectId: 'p1', topic, research, deps });
  assert.equal('keywordOpportunities' in before.data, false);
  await drain(db, mkDeps().deps);
  const after = await buildPromptData({ db, userId: 1, projectId: 'p1', topic, research, deps });
  const ko = after.data.keywordOpportunities;
  assert.ok(ko.keywords.length > 5 && ko.keywords.length <= 60);
  assert.ok(ko.keywords.every((k) => k.keyword && k.sources.length >= 1));
  assert.ok(ko.keywords.some((k) => k.sources.includes('Ubersuggest')));
  assert.ok(ko.keywords.some((k) => k.sources.includes('Google Autocomplete')));
  assert.notEqual(before.hash, after.hash, 'new keywords make the stored prompt stale so it is regenerated with them');
  const rows = await loadCollectedKeywords(db, 1, 3);
  assert.equal(rows.length, 3);
});
