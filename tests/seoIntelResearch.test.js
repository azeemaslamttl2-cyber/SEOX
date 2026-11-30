import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './helpers/seo-intel-fake-db.js';
import { buildSeoBrief, runTopicSeoIntel, loadTopicSeoIntel } from '../functions/_lib/seo-intel-research.js';

const g = (phrase, count = 2) => ({ n: phrase.split(' ').length, phrase, count, percent: 1 });
const result = ({ bigrams = [], entities = [], questions = [], words = 500, keyword = null } = {}) => ({
  stats: { words, sentences: 20 }, ngrams: { unigrams: [], bigrams: bigrams.map((p) => g(p)), trigrams: [] }, uniqueNgrams: [], skipGrams: [{ phrase: 'a … b', count: 2 }],
  nounPhrases: bigrams.map((p) => ({ phrase: p, count: 1 })), entities, questions, keyword, intent: { label: 'commercial', method: 'heuristic' },
});
const ent = (entity, type = 'Organization') => ({ entity, type, mentions: 2, salience: 0.1 });
const A = (id, type, ref, results) => ({ id, source_type: type, source_ref: ref, results });

test('brief: common competitor phrases/entities, what the own pages lack, questions, real counts only', () => {
  const brief = buildSeoBrief([
    A(1, 'target', 'own-pages', result({ bigrams: ['running shoes'], entities: [ent('Nike')], keyword: { density: 1.2, occurrences: 5 } })),
    A(2, 'competitor', 'https://a.com/x', result({ bigrams: ['running shoes', 'trail grip'], entities: [ent('Nike'), ent('Adidas')], questions: ['How to choose?'] })),
    A(3, 'competitor', 'https://b.com/y', result({ bigrams: ['trail grip', 'shoe cushioning'], entities: [ent('Adidas')], questions: ['How to choose?', 'Are they durable?'] })),
  ], { keyword: 'running shoes' });
  assert.equal(brief.basis.competitorPagesAnalysed, 2);
  assert.deepEqual(brief.commonPhrases.map((p) => p.phrase), ['trail grip']);
  assert.deepEqual(brief.missingFromOwnPages, ['trail grip']);
  assert.deepEqual(brief.missingEntities, ['Adidas']);
  assert.deepEqual(brief.questionsToAnswer, ['How to choose?', 'Are they durable?']);
  assert.equal(brief.ownPage.keywordDensityPercent, 1.2);
  assert.equal(brief.searchIntent.method, 'heuristic');
  assert.equal(brief.basis.competitorAverageWords, 500);
});

test('brief: latest analysis per competitor page wins, stale pages are dropped, nothing usable -> null', () => {
  const rows = [
    A(1, 'competitor', 'https://a.com/x', result({ bigrams: ['old phrase'] })),
    A(2, 'competitor', 'https://a.com/x', result({ bigrams: ['new phrase'] })),
    A(3, 'competitor', 'https://gone.com/z', result({ bigrams: ['stale phrase'] })),
  ];
  const brief = buildSeoBrief(rows, { competitorUrls: ['https://a.com/x'] });
  assert.deepEqual(brief.commonPhrases.map((p) => p.phrase), ['new phrase']);
  assert.equal(brief.missingFromOwnPages.length, 0); // no own page analysed: no "missing" claims
  assert.equal(buildSeoBrief([]), null);
  assert.equal(buildSeoBrief([A(1, 'target', 'x', null)]), null);
});

const topic = { id: 7, name: 'Running shoes', primary_keyword: 'running shoes' };
const pages = [
  { url: 'https://a.com/x', status: 'fetched', content_text: 'Alpha text. '.repeat(30) },
  { url: 'https://b.com/y', status: 'fetched', content_text: 'Beta text. '.repeat(30) },
  { url: 'https://c.com/z', status: 'failed', content_text: '' },
];
const nlpOk = async (text) => result({ bigrams: [text.startsWith('Alpha') ? 'alpha phrase' : 'beta phrase'], entities: [ent('Nike')] });

test('collect: stores one analysis per source, re-run reuses them, results read back as a brief', async () => {
  const db = fakeDb();
  const first = await runTopicSeoIntel({ db, userId: 1, projectId: 'p', topic, ownTexts: ['Own page text. '.repeat(20)], pages, nlp: nlpOk, env: {} });
  assert.deepEqual([first.completed, first.failed, first.reused], [3, 0, 0]);
  assert.equal(db.t.sessions.length, 1); assert.equal(db.t.sessions[0].topic_id, 7);
  const again = await runTopicSeoIntel({ db, userId: 1, projectId: 'p', topic, ownTexts: ['Own page text. '.repeat(20)], pages, nlp: nlpOk, env: {} });
  assert.deepEqual([again.completed, again.reused], [0, 3]);
  assert.equal(db.t.sessions.length, 1); assert.equal(db.t.analyses.length, 3);
  const brief = await loadTopicSeoIntel(db, { userId: 1, projectId: 'p', topicId: 7, keyword: 'running shoes' });
  assert.equal(brief.basis.competitorPagesAnalysed, 2); assert.equal(brief.basis.ownPageAnalysed, true);
  assert.equal(await loadTopicSeoIntel(db, { userId: 2, projectId: 'p', topicId: 7 }), null); // another user sees nothing
});

test('collect: NLP service down -> failed rows, stops after the first, never throws, no brief invented', async () => {
  const db = fakeDb(); let calls = 0;
  const res = await runTopicSeoIntel({ db, userId: 1, projectId: 'p', topic, ownTexts: ['x '.repeat(50)], pages, nlp: async () => { calls += 1; return null; }, env: {} });
  assert.equal(calls, 1); assert.equal(res.failed, 1); assert.equal(res.skipped, 2);
  assert.equal(await loadTopicSeoIntel(db, { userId: 1, projectId: 'p', topicId: 7 }), null);
});

test('collect: switch-off, no text, broken db and slow budget are all harmless', async () => {
  const db = fakeDb();
  assert.equal((await runTopicSeoIntel({ db, userId: 1, projectId: 'p', topic, ownTexts: ['t'], pages, nlp: nlpOk, env: { SEO_INTEL: 'off' } })).disabled, true);
  assert.equal(db.t.sessions.length, 0);
  assert.equal((await runTopicSeoIntel({ db, userId: 1, projectId: 'p', topic, ownTexts: [], pages: [], nlp: nlpOk, env: {} })).ran, false);
  const broken = { queryOne: async () => { throw new Error('db down'); }, query: async () => [], insert: async () => ({}), update: async () => ({}) };
  assert.match((await runTopicSeoIntel({ db: broken, userId: 1, projectId: 'p', topic, ownTexts: ['t'], pages, nlp: nlpOk, env: {} })).error, /db down/);
  let t = 0;
  const slow = await runTopicSeoIntel({ db: fakeDb(), userId: 1, projectId: 'p', topic, ownTexts: ['t '.repeat(30)], pages, nlp: nlpOk, env: {}, budgetMs: 10, clock: () => (t += 20) });
  assert.ok(slow.skipped >= 1);
});
