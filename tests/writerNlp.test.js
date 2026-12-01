import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateWriterResults, computeCoverage, fetchGoogleSuggestions, getWriterResults, normaliseSources, relevanceScore,
  startWriterExtraction, WRITER_NLP_OPTIONS,
} from '../functions/_lib/writer-nlp.js';
import { runNlpDiagnostics } from '../functions/_lib/nlp-diagnostics.js';
import { onRequest as writerNlpRoute } from '../functions/api/content/writer-nlp.js';

// --------------------------------------------------------------------------- fixtures in the NLP service's own shape

const g = (phrase, n, count, context = `${phrase} appears here.`) => ({ phrase, n, count, percent: 1, position: 0, context });
function page({ entities = [], uni = [], bi = [], tri = [], four = [], skip = [], nouns = [], lemmas = [], questions = [], engine = 'hybrid' } = {}) {
  return {
    stats: { words: 800, sentences: 40 },
    ngrams: { unigrams: uni, bigrams: bi, trigrams: tri, '4grams': four },
    uniqueNgrams: [], skipGrams: skip, nounPhrases: nouns, lemmas, questions, entities, entityEngine: engine,
    config: { ngramSizes: [1, 2, 3, 4], skipDistance: 2 },
    libraries: { spacy: '3.7.5', nltk: '3.8.1', spacy_model: 'en_core_web_sm', transformers_model: 'dslim/bert-base-NER' },
    intent: { label: 'commercial', method: 'heuristic' },
    ms: 900,
  };
}
const ent = (entity, type, mentions, confidence) => ({ entity, type, mentions, salience: 0.5, ...(confidence !== undefined ? { confidence } : {}) });

const PAGE_A = page({
  entities: [ent('Tesla', 'Organization', 6, 0.99), ent('Lahore', 'Location', 2, 0.97), ent('Only Here Ltd', 'Organization', 1, 0.9)],
  uni: [{ ...g('solar', 1, 12) }],
  bi: [g('solar panels', 2, 9), g('panel efficiency', 2, 3), g('one off', 2, 1)],
  tri: [g('solar panel cost', 3, 4)],
  four: [g('solar panel installation cost', 4, 2)],
  skip: [{ phrase: 'solar … cost', n: 2, count: 3, percent: 1, context: 'solar panel cost' }, { phrase: 'rare … pair', n: 2, count: 1, percent: 1, context: '' }],
  nouns: [{ phrase: 'solar panel', count: 8 }, { phrase: 'roof', count: 1 }],
  lemmas: [{ lemma: 'panel', count: 10, percent: 2, pos: 'NOUN' }, { lemma: 'install', count: 4, percent: 1, pos: 'VERB' }, { lemma: '2024', count: 5, percent: 1, pos: 'NOUN' }],
  questions: ['How much do solar panels cost?'],
});
const PAGE_B = page({
  entities: [ent('Tesla', 'Organization', 3, 0.95), ent('Lahore', 'Location', 1), ent('Karachi', 'Location', 2, 0.9)],
  bi: [g('solar panels', 2, 5), g('solar inverter', 2, 1)],
  tri: [g('solar panel cost', 3, 2)],
  skip: [{ phrase: 'solar … cost', n: 2, count: 2, percent: 1, context: 'solar and cost' }],
  nouns: [{ phrase: 'solar panel', count: 4 }, { phrase: 'battery storage', count: 3 }],
  lemmas: [{ lemma: 'panel', count: 6, percent: 2, pos: 'NOUN' }],
  questions: ['How much do solar panels cost?', 'Is solar worth it?'],
  engine: 'spacy',
});
const ANALYSES = [{ ref: 'https://a.example/solar', results: PAGE_A }, { ref: 'https://b.example/solar', results: PAGE_B }];
const TEXTS = { 'https://a.example/solar': 'Tesla sells batteries. Tesla is big in Lahore today. Solar panel cost varies.' };

// ------------------------------------------------------------------------------------------------- aggregation

test('relevance is a transparent 0-100 formula: coverage first, then strength, then topical overlap', () => {
  assert.equal(relevanceScore({ pages: 2, totalPages: 2, frequency: 10, maxFrequency: 10, topical: true }), 100);
  assert.equal(relevanceScore({ pages: 0, totalPages: 2, frequency: 0, maxFrequency: 10 }), 0);
  // with equal frequency, being on more pages always scores higher
  assert.ok(relevanceScore({ pages: 2, totalPages: 2, frequency: 5, maxFrequency: 10 }) > relevanceScore({ pages: 1, totalPages: 2, frequency: 5, maxFrequency: 10 }));
  // with equal coverage, being more frequent scores higher
  assert.ok(relevanceScore({ pages: 1, totalPages: 2, frequency: 9, maxFrequency: 10 }) > relevanceScore({ pages: 1, totalPages: 2, frequency: 2, maxFrequency: 10 }));
  assert.equal(relevanceScore({ pages: 1, totalPages: 0, frequency: 1, maxFrequency: 1 }), 35, 'no pages: only the frequency share can count');
  assert.equal(relevanceScore({ pages: 5, totalPages: 2, frequency: 99, maxFrequency: 10, topical: true }), 100, 'capped at 100');
});

test('entities: summed across pages with real counts, coverage, sources, engine and confidence', () => {
  const out = aggregateWriterResults(ANALYSES, { keyword: 'solar panels', texts: TEXTS });
  const tesla = out.entities.find((e) => e.entity === 'Tesla');
  assert.equal(tesla.frequency, 9);
  assert.equal(tesla.pages, 2);
  assert.equal(tesla.coverage, 100);
  assert.deepEqual(tesla.sources, ['https://a.example/solar', 'https://b.example/solar']);
  assert.equal(tesla.confidence, 0.99, 'the highest model confidence is kept');
  assert.equal(tesla.method, 'spaCy + Hugging Face BERT + spaCy', 'both engines that saw it are reported');
  assert.equal(tesla.type, 'Organization');
  assert.match(tesla.context, /Tesla/);
  assert.equal(out.entities.find((e) => e.entity === 'Karachi').pages, 1);
  assert.equal(out.entities[0].entity, 'Tesla', 'ranked by relevance');
  assert.ok(out.entities.every((e, i, all) => i === 0 || all[i - 1].relevance >= e.relevance));
});

test('n-grams: real NLTK counts, typed, thresholded; one-off phrases are dropped', () => {
  const out = aggregateWriterResults(ANALYSES, { keyword: 'solar panels' });
  const sp = out.ngrams.find((n) => n.phrase === 'solar panels');
  assert.deepEqual([sp.type, sp.n, sp.frequency, sp.pages, sp.coverage], ['Bigram', 2, 14, 2, 100]);
  assert.ok(out.ngrams.some((n) => n.phrase === 'solar panel cost' && n.type === 'Trigram'));
  assert.ok(out.ngrams.some((n) => n.phrase === 'solar panel installation cost' && n.type === '4-gram'));
  assert.ok(!out.ngrams.some((n) => n.phrase === 'one off'), 'seen once on one page: noise');
  assert.ok(!out.ngrams.some((n) => n.phrase === 'solar inverter'), 'a single mention on one page is not kept');
});

test('NLP keywords: noun phrases and lemmas with their POS, numbers and one-offs removed', () => {
  const out = aggregateWriterResults(ANALYSES, { keyword: 'solar panels' });
  const phrase = out.keywords.find((k) => k.keyword === 'solar panel');
  assert.equal(phrase.pos, 'NOUN PHRASE');
  assert.equal(phrase.source, 'spaCy noun phrase');
  assert.equal(phrase.frequency, 12);
  assert.equal(phrase.pages, 2);
  assert.equal(out.keywords.find((k) => k.keyword === 'panel').pos, 'NOUN');
  assert.equal(out.keywords.find((k) => k.keyword === 'install').pos, 'VERB');
  assert.ok(!out.keywords.some((k) => k.keyword === '2024'), 'bare numbers are not keywords');
  assert.ok(!out.keywords.some((k) => k.keyword === 'roof'), 'a single mention on one page is not kept');
  assert.ok(out.keywords.some((k) => k.keyword === 'battery storage') === true, 'recurring noun phrases are kept');
});

test('skip-grams are thresholded and carry the configured distance', () => {
  const out = aggregateWriterResults(ANALYSES, { keyword: 'solar panels' });
  const sk = out.skipGrams.find((s) => s.phrase === 'solar … cost');
  assert.deepEqual([sk.frequency, sk.pages, sk.skipDistance], [5, 2, 2]);
  assert.ok(!out.skipGrams.some((s) => s.phrase === 'rare … pair'));
});

test('auto-suggest: derived from real competitor questions and phrases; volume and difficulty are never invented', () => {
  const out = aggregateWriterResults(ANALYSES, { keyword: 'solar panels' });
  const q = out.suggestions.find((s) => s.keyword === 'how much do solar panels cost');
  assert.equal(q.source, 'competitor question');
  assert.equal(q.pages, 2);
  assert.ok(out.suggestions.some((s) => s.source === 'competitor n-gram'));
  assert.ok(out.suggestions.every((s) => s.searchVolume === null && s.keywordDifficulty === null));
  assert.match(out.meta.metrics, /not produced by NLP/);
  assert.deepEqual(out.meta.libraries, { spacy: '3.7.5', nltk: '3.8.1', spacyModel: 'en_core_web_sm', transformersModel: 'dslim/bert-base-NER' });
});

test('an empty or failed analysis set yields empty lists, not made-up results', () => {
  const out = aggregateWriterResults([{ ref: 'x', results: null }], { keyword: 'k' });
  assert.deepEqual([out.entities, out.ngrams, out.keywords, out.skipGrams, out.suggestions], [[], [], [], [], []]);
  assert.equal(out.meta.pagesAnalysed, 0);
});

test('Google Autocomplete suggestions are real responses, parsed, deduplicated and labelled', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(new URL(url).searchParams.get('q'));
    return { ok: true, text: async () => JSON.stringify(['q', ['solar panels cost', ['solar panels price'], 'solar panels cost']]) };
  };
  const out = await fetchGoogleSuggestions('solar panels', { fetchImpl });
  assert.ok(seen.includes('how solar panels') && seen.includes('solar panels vs') && seen.includes('best solar panels'));
  assert.deepEqual(out.map((s) => s.keyword).sort(), ['solar panels cost', 'solar panels price']);
  assert.ok(out.every((s) => s.source === 'Google Autocomplete'));
  const down = await fetchGoogleSuggestions('x', { fetchImpl: async () => { throw new Error('offline'); } });
  assert.deepEqual(down, [], 'a Google failure yields nothing, never filler');
});

// --------------------------------------------------------------------------------------------------- coverage

test('coverage lists only terms that are genuinely absent from the article', () => {
  const results = aggregateWriterResults(ANALYSES, { keyword: 'solar panels' });
  const cov = computeCoverage(results, 'Tesla explains how a solar panel cost is calculated in Lahore.', { minRelevance: 0 });
  assert.ok(cov.entities.missing.some((m) => m.term === 'Karachi'));
  assert.ok(!cov.entities.missing.some((m) => m.term === 'Tesla' || m.term === 'Lahore'));
  assert.ok(cov.keywords.missing.every((m) => !` ${m.term} `.includes('lahore')));
  assert.ok(cov.entities.percent > 0 && cov.entities.percent < 100);
  assert.equal(computeCoverage(null, 'x'), null);
});

// ------------------------------------------------------------------------------------------------ source input

test('sources are validated, deduplicated and capped', () => {
  const long = 'solar panel installation guide for homeowners in Lahore '.repeat(5);
  assert.deepEqual(normaliseSources([{ url: 'u1', text: long }, { url: 'u2', text: long }, { url: 'u3', text: 'short' }]).map((s) => s.ref), ['u1']);
  assert.throws(() => normaliseSources([]), /non-empty/);
  assert.throws(() => normaliseSources([{ url: 'u', text: 'too short' }]), /80 characters/);
  const many = Array.from({ length: 12 }, (_, i) => ({ url: `u${i}`, text: `${long} variant ${i}` }));
  assert.equal(normaliseSources(many).length, 8);
});

// ----------------------------------------------------------------------------- orchestration with an in-memory DB

function memoryDb() {
  const t = { sessions: [], analyses: [] };
  let id = 0;
  const j = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  return {
    t,
    async insert(sql, p) {
      if (sql.startsWith('INSERT INTO seo_research_sessions')) {
        t.sessions.push({ id: ++id, user_id: p[0], project_id: p[1], topic_id: p[2], article_id: p[3], target_keyword: p[4], status: 'running', config: p[6], summary: null, error: null, started_at: p[7], completed_at: null });
        return { insertId: id };
      }
      if (sql.startsWith('INSERT INTO seo_nlp_analysis')) {
        t.analyses.push({ id: ++id, session_id: p[0], user_id: p[1], project_id: p[2], source_type: p[3], source_ref: p[4], content_hash: p[5], status: 'running', results: null });
        return { insertId: id };
      }
      return { insertId: ++id }; // seo_ngrams / seo_entities batches
    },
    async update(sql, p) {
      if (sql.startsWith('DELETE')) return {};
      if (sql.includes("status = 'completed', results")) { Object.assign(t.analyses.find((a) => a.id === p[p.length - 1]), { status: 'completed', results: p[0] }); return {}; }
      if (sql.includes("UPDATE seo_nlp_analysis SET status = 'failed'")) { Object.assign(t.analyses.find((a) => a.id === p[1]), { status: 'failed', error: p[0] }); return {}; }
      if (sql.includes("status = 'running', error = NULL")) return {};
      if (sql.startsWith('UPDATE seo_research_sessions SET summary = ?')) { t.sessions.find((s) => s.id === p[1]).summary = p[0]; return {}; }
      if (sql.startsWith("UPDATE seo_research_sessions SET status = 'failed', error = ?, summary = ?")) { Object.assign(t.sessions.find((s) => s.id === p[3]), { status: 'failed', error: p[0], summary: p[1], completed_at: p[2] }); return {}; }
      if (sql.startsWith("UPDATE seo_research_sessions SET status = 'failed', error = ?")) { Object.assign(t.sessions.find((s) => s.id === p[2]), { status: 'failed', error: p[0], completed_at: p[1] }); return {}; }
      if (sql.startsWith('UPDATE seo_research_sessions SET status = ?, summary = ?, error = ?')) { Object.assign(t.sessions.find((s) => s.id === p[4]), { status: p[0], summary: p[1], error: p[2], completed_at: p[3] }); return {}; }
      throw new Error(`memoryDb: unhandled ${sql.slice(0, 90)}`);
    },
    async query(sql, p) {
      if (sql.includes('FROM seo_research_sessions') && sql.includes('article_id = ?')) {
        return t.sessions.filter((s) => s.user_id === p[0] && s.project_id === p[1] && s.article_id === p[2] && s.topic_id === null).sort((a, b) => b.id - a.id).slice(0, 20);
      }
      if (sql.includes('SELECT source_ref, results FROM seo_nlp_analysis')) return t.analyses.filter((a) => a.session_id === p[0] && a.user_id === p[1] && a.status === 'completed');
      return [];
    },
    async queryOne(sql, p) {
      if (sql.includes('SELECT results FROM seo_nlp_analysis WHERE user_id')) {
        const hit = t.analyses.filter((a) => a.user_id === p[0] && a.content_hash === p[1] && a.status === 'completed').pop();
        return hit ? { results: hit.results } : null;
      }
      if (sql.includes('FROM seo_nlp_analysis') && sql.includes('session_id = ?')) {
        return t.analyses.find((a) => a.session_id === p[0] && a.source_type === p[1] && a.content_hash === p[2]) || null;
      }
      return null;
    },
  };
}

const SOURCES = [
  { url: 'https://a.example/solar', text: 'Tesla sells solar panels in Lahore and explains solar panel cost for every homeowner who asks about it. '.repeat(3) },
  { url: 'https://b.example/solar', text: 'Karachi installers compare solar panel efficiency, battery storage and solar inverter prices for customers. '.repeat(3) },
];
const nlpFor = (calls) => async (text) => { calls.push(text.slice(0, 20)); return text.startsWith('Tesla') ? PAGE_A : PAGE_B; };
const base = { userId: 7, projectId: 'p1', articleId: 'article_1', keyword: 'solar panels', sources: SOURCES };

test('extract runs the NLP service per page, stores a completed version and returns real aggregates', async () => {
  const db = memoryDb();
  const calls = [];
  const started = await startWriterExtraction(db, { ...base, deps: { awaitJob: true, nlp: nlpFor(calls), autosuggest: async () => [{ keyword: 'solar panels near me', source: 'Google Autocomplete', type: 'autocomplete' }] } });
  assert.equal(started.status, 'processing');
  assert.equal(started.version, 1);
  assert.equal(calls.length, 2, 'one NLP call per competitor page');

  const got = await getWriterResults(db, { userId: 7, projectId: 'p1', articleId: 'article_1' });
  assert.equal(got.status, 'completed');
  assert.equal(got.progress.done, 2);
  assert.equal(got.results.meta.pagesAnalysed, 2);
  assert.ok(got.results.entities.some((e) => e.entity === 'Tesla'));
  assert.ok(got.results.suggestions.some((s) => s.keyword === 'solar panels near me' && s.source === 'Google Autocomplete' && s.searchVolume === null));
  assert.deepEqual(got.sources, ['https://a.example/solar', 'https://b.example/solar']);
});

test('the same pages and keyword reuse the stored run; force or new content makes a new version', async () => {
  const db = memoryDb();
  const calls = [];
  const deps = { awaitJob: true, nlp: nlpFor(calls), autosuggest: async () => [] };
  await startWriterExtraction(db, { ...base, deps });
  const again = await startWriterExtraction(db, { ...base, deps });
  assert.equal(again.reused, true);
  assert.equal(db.t.sessions.length, 1, 'no duplicate session');
  assert.equal(calls.length, 2, 'no repeated NLP work');

  const forced = await startWriterExtraction(db, { ...base, force: true, deps });
  assert.equal(forced.version, 2);
  assert.equal(calls.length, 2, 'unchanged page text is served from the analysis cache, not re-analysed');
  const changed = await startWriterExtraction(db, { ...base, sources: [{ ...SOURCES[0], text: `${SOURCES[0].text} More competitor text appended here.` }, SOURCES[1]], deps });
  assert.equal(changed.version, 3);
  const history = await getWriterResults(db, { userId: 7, projectId: 'p1', articleId: 'article_1', history: true });
  assert.deepEqual(history.history.map((h) => h.version), [3, 2, 1]);
});

test('when the NLP service is unavailable the run fails honestly and nothing is invented', async () => {
  const db = memoryDb();
  await startWriterExtraction(db, { ...base, deps: { awaitJob: true, nlp: async () => null, autosuggest: async () => [{ keyword: 'x', source: 'Google Autocomplete', type: 'autocomplete' }] } });
  const got = await getWriterResults(db, { userId: 7, projectId: 'p1', articleId: 'article_1' });
  assert.equal(got.status, 'failed');
  assert.match(got.error, /NLP service unavailable/i);
  assert.equal(got.results, null);
});

test('results are private to the user and project; a stuck run is reported as needing a refresh', async () => {
  const db = memoryDb();
  await startWriterExtraction(db, { ...base, deps: { awaitJob: true, nlp: nlpFor([]), autosuggest: async () => [] } });
  assert.equal((await getWriterResults(db, { userId: 8, projectId: 'p1', articleId: 'article_1' })).status, 'not_started');
  assert.equal((await getWriterResults(db, { userId: 7, projectId: 'other', articleId: 'article_1' })).status, 'not_started');
  const session = db.t.sessions[0];
  Object.assign(session, { status: 'running', started_at: new Date(Date.now() - 3600_000).toISOString().slice(0, 19).replace('T', ' ') });
  assert.equal((await getWriterResults(db, { userId: 7, projectId: 'p1', articleId: 'article_1' })).status, 'needs_refresh');
});

test('input is validated before any work starts', async () => {
  const db = memoryDb();
  await assert.rejects(() => startWriterExtraction(db, { ...base, keyword: '' }), /keyword is required/);
  await assert.rejects(() => startWriterExtraction(db, { ...base, articleId: '' }), /articleId is required/);
  await assert.rejects(() => startWriterExtraction(db, { ...base, sources: [] }), /non-empty/);
  assert.equal(db.t.sessions.length, 0);
  assert.deepEqual(WRITER_NLP_OPTIONS.ngram_sizes, [1, 2, 3, 4]);
});

// -------------------------------------------------------------------------------------------------------- route

const call = (method, { query = '', body } = {}, deps = {}) => writerNlpRoute(
  { request: new Request(`http://x/api/content/writer-nlp${query}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env: {} },
  { requireUser: async () => ({ uid: 7, admin: false }), assertProjectAccess: async () => {}, ...deps }
);

test('route: extract answers 202 and GET returns the stored results; coverage needs a finished extraction', async () => {
  const db = memoryDb();
  const deps = { db, run: { awaitJob: true, nlp: nlpFor([]), autosuggest: async () => [] } };
  const started = await call('POST', { body: { action: 'extract', projectId: 'p1', articleId: 'article_1', keyword: 'solar panels', sources: SOURCES } }, deps);
  assert.equal(started.status, 202);
  const got = await (await call('GET', { query: '?projectId=p1&articleId=article_1' }, deps)).json();
  assert.equal(got.status, 'completed');
  const cov = await call('POST', { body: { action: 'coverage', projectId: 'p1', articleId: 'article_1', text: 'Tesla and solar panel cost in Lahore.' } }, deps);
  assert.equal(cov.status, 200);
  assert.ok((await cov.json()).coverage.entities.missing.some((m) => m.term === 'Karachi'));
  const none = await call('POST', { body: { action: 'coverage', projectId: 'p1', articleId: 'article_NONE', text: 'text' } }, deps);
  assert.equal(none.status, 409);
});

test('route: authentication, ownership and validation', async () => {
  const db = memoryDb();
  assert.equal((await call('GET', { query: '?projectId=p1&articleId=a' }, { db, requireUser: async () => ({}) })).status, 401);
  assert.equal((await call('GET', { query: '?articleId=a' }, { db })).status, 400);
  assert.equal((await call('GET', { query: '?projectId=p1' }, { db })).status, 400);
  const foreign = Object.assign(new Error('Project not found.'), { status: 404 });
  assert.equal((await call('GET', { query: '?projectId=p1&articleId=a' }, { db, assertProjectAccess: async () => { throw foreign; } })).status, 404);
  assert.equal((await call('POST', { body: { action: 'nope', projectId: 'p1', articleId: 'a' } }, { db })).status, 400);
  assert.equal((await call('PUT', {}, { db })).status, 405);
  assert.equal((await call('POST', { body: { action: 'diagnostics' } }, { db })).status, 403, 'diagnostics is admin-only');
  const diag = await call('POST', { body: { action: 'diagnostics' } }, { db, requireUser: async () => ({ uid: 1, admin: true }), runNlpDiagnostics: async () => ({ status: 'ok' }) });
  assert.deepEqual(await diag.json(), { status: 'ok' });
});

// ------------------------------------------------------------------------------------------------- diagnostics

const healthy = { ok: true, json: async () => ({ ok: true, spacy: true, bert: true, model: 'dslim/bert-base-NER' }) };
const sample = { ...PAGE_A, entities: [ent('Google', 'Organization', 2, 0.99)], nounPhrases: [{ phrase: 'solar panel', count: 3 }], ngrams: { unigrams: [g('solar', 1, 3)], bigrams: [g('solar panel', 2, 3)] } };

test('diagnostics: ok only when a real sample extraction returns entities, n-grams and noun phrases from loaded models', async () => {
  const env = { NLP_SERVICE_URL: 'http://nlp.test' };
  const ok = await runNlpDiagnostics({ env, fetchImpl: async () => healthy, analyze: async () => sample });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.spacy.version, '3.7.5');
  assert.equal(ok.nltk.version, '3.8.1');
  assert.equal(ok.transformers.model, 'dslim/bert-base-NER');
  assert.ok(ok.sample.entities > 0 && ok.sample.ngrams > 0);

  const noBert = await runNlpDiagnostics({ env, fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, spacy: true, bert: false, bert_error: 'no weights', model: 'm' }) }), analyze: async () => sample });
  assert.equal(noBert.status, 'degraded');
  assert.match(noBert.problems.join(' '), /Hugging Face model is not loaded: no weights/);

  const empty = await runNlpDiagnostics({ env, fetchImpl: async () => healthy, analyze: async () => null });
  assert.equal(empty.status, 'down');

  const unreachable = await runNlpDiagnostics({ env, fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, analyze: async () => sample });
  assert.equal(unreachable.status, 'down');
  assert.equal(unreachable.service.reachable, false);

  const off = await runNlpDiagnostics({ env: { NLP_SERVICE_URL: 'off' }, fetchImpl: async () => healthy, analyze: async () => sample });
  assert.equal(off.status, 'down');
  assert.match(off.problems[0], /switched off/);
});

test('two requests arriving together start one job', async () => {
  const db = memoryDb();
  const calls = [];
  const deps = { awaitJob: true, nlp: nlpFor(calls), autosuggest: async () => [] };
  const [a, b] = await Promise.all([startWriterExtraction(db, { ...base, deps }), startWriterExtraction(db, { ...base, deps })]);
  assert.equal(db.t.sessions.length, 1);
  assert.equal(calls.length, 2);
  assert.equal([a, b].filter((r) => r.reused).length, 1);
});
