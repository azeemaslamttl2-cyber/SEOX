import test from 'node:test';
import assert from 'node:assert/strict';
import { SEO_INTEL_STATEMENTS, SEO_INTEL_TABLES } from '../functions/_lib/seo-intel-schema.js';
import { analyzeViaNlp } from '../functions/_lib/nlp-client.js';
import { analyzeAndStore, createSession, finishSession, ngramRows, entityRows } from '../functions/_lib/seo-intel-store.js';
import { handleSeoResearchRequest, htmlToText } from '../functions/api/seo/research.js';
import { fakeDb } from './helpers/seo-intel-fake-db.js';

const RESULT = {
  stats: { words: 20, sentences: 2 },
  ngrams: { unigrams: [{ n: 1, phrase: 'shoes', count: 3, percent: 5 }], bigrams: [{ n: 2, phrase: 'running shoes', count: 3, percent: 9 }], trigrams: [] },
  uniqueNgrams: [{ n: 2, phrase: 'long distance', count: 1, percent: 1 }],
  skipGrams: [{ n: 2, phrase: 'choose … shoes', count: 1, percent: 1 }],
  entities: [{ entity: 'Nike', type: 'ORG', mentions: 2, salience: 0.5 }, { entity: 'nike', type: 'ORG', mentions: 1, salience: 0.1 }],
  config: {}, libraries: { spacy: '3.7', nltk: '3.8', spacy_model: 'en_core_web_sm', transformers_model: 'dslim/bert-base-NER' }, ms: 5,
};
const good = async () => RESULT;

test('schema: four additive tables, IF NOT EXISTS, no foreign keys or drops', () => {
  assert.equal(SEO_INTEL_STATEMENTS.length, SEO_INTEL_TABLES.length);
  for (const sql of SEO_INTEL_STATEMENTS) {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS seo_/);
    assert.doesNotMatch(sql, /FOREIGN KEY|DROP|ALTER/i);
  }
});

test('row builders flatten every ngram type and dedupe entities', () => {
  const rows = ngramRows(RESULT);
  assert.deepEqual(rows.map((r) => r[0]), ['unigram', 'bigram', 'unique', 'skipgram']);
  assert.equal(entityRows(RESULT).length, 1);
});

test('analyzeAndStore persists once; the same text is reused, not duplicated', async () => {
  const db = fakeDb();
  const sessionId = await createSession(db, { userId: 1, projectId: 'p', keyword: 'running shoes' });
  const a = await analyzeAndStore(db, { userId: 1, projectId: 'p', sessionId, text: 'Some text.', keyword: 'k', nlp: good });
  const b = await analyzeAndStore(db, { userId: 1, projectId: 'p', sessionId, text: 'Some text.', keyword: 'k', nlp: good });
  assert.equal(a.status, 'completed'); assert.equal(a.reused, false);
  assert.equal(b.reused, true); assert.equal(b.analysisId, a.analysisId);
  assert.equal(db.t.analyses.length, 1);
  assert.equal(db.t.ngrams.length, 4); assert.equal(db.t.entities.length, 1);
});

test('NLP outage stores a failed row (no invented data); retry fills it in place without duplicates', async () => {
  const db = fakeDb();
  const sessionId = await createSession(db, { userId: 1, projectId: 'p', keyword: 'k' });
  const down = await analyzeAndStore(db, { userId: 1, projectId: 'p', sessionId, text: 'Same text.', nlp: async () => null });
  assert.equal(down.status, 'failed'); assert.equal(db.t.ngrams.length, 0);
  assert.equal(await finishSession(db, sessionId), 'failed');
  const retry = await analyzeAndStore(db, { userId: 1, projectId: 'p', sessionId, text: 'Same text.', nlp: good });
  assert.equal(retry.status, 'completed'); assert.equal(retry.analysisId, down.analysisId);
  assert.equal(db.t.analyses.length, 1); assert.equal(db.t.ngrams.length, 4);
  assert.equal(await finishSession(db, sessionId), 'completed');
});

test('analyzeViaNlp sends the token, rejects malformed answers, and honours "off"', async () => {
  let seen;
  const ok = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => RESULT }; };
  assert.equal((await analyzeViaNlp('hi there', { env: { NLP_SERVICE_TOKEN: 's3' }, fetchImpl: ok })).stats.words, 20);
  assert.equal(seen.init.headers['X-NLP-Token'], 's3'); assert.match(seen.url, /\/analyze$/);
  assert.equal(await analyzeViaNlp('x', { env: {}, fetchImpl: async () => ({ ok: true, json: async () => ({ nope: 1 }) }) }), null);
  assert.equal(await analyzeViaNlp('x', { env: {}, fetchImpl: async () => { throw new Error('down'); } }), null);
  assert.equal(await analyzeViaNlp('x', { env: { NLP_SERVICE_URL: 'off' }, fetchImpl: ok }), null);
});

test('htmlToText strips scripts/tags and keeps sentence breaks', () => {
  const t = htmlToText('<html><script>evil()</script><h1>Title</h1><p>One &amp; two.</p></html>');
  assert.equal(t.includes('evil'), false); assert.match(t, /Title\. One & two/);
});

function req(method, query, body) {
  return new Request(`http://x/api/seo/research?${query}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
}
const deps = (db, over = {}) => ({ db, requireUser: async () => ({ uid: 1 }), assertProjectAccess: async (_d, u, p) => { if (p !== 'p') throw Object.assign(new Error('Project not found.'), { status: 404 }); }, nlp: good, ...over });

test('route: validates input, creates session, then isolates other users and projects', async () => {
  const db = fakeDb();
  assert.equal((await handleSeoResearchRequest({ request: req('POST', 'projectId=p', { keyword: 'k' }), env: {} }, deps(db))).status, 400);
  assert.equal((await handleSeoResearchRequest({ request: req('POST', 'projectId=nope', { keyword: 'k', text: 'abc' }), env: {} }, deps(db))).status, 404);
  const res = await handleSeoResearchRequest({ request: req('POST', 'projectId=p', { keyword: 'k', text: 'Hello world text.' }), env: {} }, deps(db));
  const data = await res.json();
  assert.equal(res.status, 200); assert.equal(data.sessionStatus, 'completed'); assert.equal(data.created, true);

  const own = await handleSeoResearchRequest({ request: req('GET', `projectId=p&sessionId=${data.sessionId}`), env: {} }, deps(db));
  assert.equal(own.status, 200);
  const other = await handleSeoResearchRequest({ request: req('GET', `projectId=p&sessionId=${data.sessionId}`), env: {} }, deps(db, { requireUser: async () => ({ uid: 2 }) }));
  assert.equal(other.status, 404);
});

test('route: NLP outage answers 502 with the failed analysis recorded', async () => {
  const db = fakeDb();
  const res = await handleSeoResearchRequest({ request: req('POST', 'projectId=p', { keyword: 'k', text: 'Hello.' }), env: {} }, deps(db, { nlp: async () => null }));
  assert.equal(res.status, 502);
  assert.equal((await res.json()).analysis.status, 'failed');
});
