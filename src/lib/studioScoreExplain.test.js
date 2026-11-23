import test from 'node:test';
import assert from 'node:assert/strict';
import { explainScore, bandFor, SCORE_BANDS, DIMENSIONS, competitorBenchmarks, studioArticleIdFromParam, scoreFreshness, scoreDelta, categoryChanges, comparableText } from './studioScoreExplain.js';

// Partial score (AI dimensions unmeasured). Effective weights sum to 100 over measured dimensions.
// earned: entities 50*25/100=12.5, structure 80*25/100=20, grammar 90*20/100=18, keywords 70*15/100=10.5, onpage 60*15/100=9 => 70
const quality = (over = {}) => ({
  score: 70, partial: true,
  dimensions: { intent: null, entities: 50, semantic: null, supporting: null, completeness: null, structure: 80, grammar: 90, keywords: 70, onpage: 60 },
  breakdown: {},
  methodology: { weights: { intent: 0, entities: 25, semantic: 0, supporting: 0, completeness: 0, structure: 25, grammar: 20, keywords: 15, onpage: 15 }, wordCount: 650 },
  missingEntities: ['inverter', 'kilowatt', 'yield', 'string', 'panel', 'array', 'grid', 'meter', 'battery'],
  missingConcepts: [], missingNgrams: [], recommendations: ['Work these entities into natural sentences: inverter, kilowatt'],
  aiAssessment: null,
  details: {
    entities: { total: 12, covered: ['a', 'b', 'c'], missing: ['inverter', 'kilowatt'] },
    nlp: { total: 0, covered: [], missing: [] }, ngrams: { total: 0, covered: [], missing: [] }, uniqueNgrams: { total: 0, covered: [], missing: [] },
    skipGrams: { total: 0, covered: [], missing: [] }, supporting: { total: 0, covered: [], missing: [] },
    structure: { issues: ['No conclusion section'] }, onPage: { issues: ['Meta description is 90 characters; aim for 120-160'] },
    keywords: { issues: ['Primary keyword missing from the introduction'], density: 0.3 },
    grammar: { issues: [], flesch: 55, avgSentenceWords: 17 },
    wordCount: 650, capApplied: false
  },
  ...over
});

const sumEarned = (x) => x.categories.reduce((a, c) => a + (c.earned ?? 0), 0);

test('categories cover the nine dimensions with earned = pct x weight and max = weight', () => {
  const x = explainScore(quality());
  assert.deepEqual(x.categories.map((c) => c.key), DIMENSIONS.map((d) => d.key));
  assert.equal(x.categories.length, 9);
  const ent = x.categories.find((c) => c.key === 'entities');
  assert.equal(ent.earned, 12.5);
  assert.equal(ent.max, 25);
  assert.equal(ent.scorePct, 50);
  assert.equal(ent.pointsLost, 12.5);
});

test('earned points reconcile to the score: normal, capped and partial fixtures', () => {
  const normal = explainScore(quality());
  assert.ok(Math.abs(sumEarned(normal) - normal.capPoints - normal.score) < 0.1);
  assert.equal(normal.capPoints, 0);
  const capped = explainScore(quality({ score: 40, details: { ...quality().details, capApplied: true } }));
  assert.equal(capped.capApplied, true);
  assert.ok(Math.abs(capped.capPoints - 30) < 0.1);
  assert.ok(Math.abs(sumEarned(capped) - capped.capPoints - capped.score) < 0.1);
  assert.equal(normal.partial, true);
});

test('unmeasured dimensions are "not_measured", never zero', () => {
  const x = explainScore(quality());
  const intent = x.categories.find((c) => c.key === 'intent');
  assert.equal(intent.status, 'not_measured');
  assert.equal(intent.measured, false);
  assert.equal(intent.earned, null);
  assert.equal(intent.scorePct, null);
  assert.equal(intent.priority, null);
});

test('priority and status thresholds', () => {
  const x = explainScore(quality());
  const by = (k) => x.categories.find((c) => c.key === k);
  assert.equal(by('entities').priority, 'high');   // lost 12.5
  assert.equal(by('structure').priority, 'medium'); // lost 5
  assert.equal(by('grammar').priority, 'low');      // lost 2
  assert.equal(by('structure').status, 'strong');   // 80
  assert.equal(by('keywords').status, 'ok');        // 70
  assert.equal(by('entities').status, 'weak');      // 50
});

test('without details: renders bars without evidence and says details were not recorded', () => {
  const x = explainScore(quality({ details: null }));
  assert.equal(x.hasDetails, false);
  assert.equal(x.categories.find((c) => c.key === 'structure').evidence.length, 0);
  assert.equal(x.categories.length, 9);
});

test('null or unscored input returns null', () => {
  assert.equal(explainScore(null), null);
  assert.equal(explainScore({ score: null }), null);
  assert.equal(explainScore(undefined), null);
});

test('a high score still lists remaining opportunities and keeps weaknesses visible', () => {
  const dims = { intent: 95, entities: 90, semantic: 95, supporting: 100, completeness: 90, structure: 100, grammar: 95, keywords: 85, onpage: 100 };
  const w = Object.fromEntries(Object.keys(dims).map((k) => [k, 100 / 9]));
  const score = Math.round(Object.keys(dims).reduce((a, k) => a + dims[k] * w[k] / 100, 0) * 10) / 10;
  const x = explainScore(quality({ score, partial: false, dimensions: dims, methodology: { weights: w, wordCount: 1200 } }));
  assert.ok(x.score >= 90);
  assert.equal(x.band, 'Excellent');
  assert.ok(x.opportunities.length > 0);
  assert.ok(x.strengths.length > 0);
});

test('entity evidence lists at most 8 missing entities and the covered count', () => {
  const x = explainScore(quality());
  const ev = x.categories.find((c) => c.key === 'entities').evidence;
  assert.ok(ev.some((e) => /3 of 12/.test(e)), 'covered count');
  const listed = ev.find((e) => /inverter/.test(e));
  assert.ok(listed);
  assert.ok(!/battery/.test(listed), 'ninth entity is not listed');
});

test('issues are ordered by points lost and carry evidence + recommendation', () => {
  const x = explainScore(quality());
  assert.equal(x.issues[0].key, 'entities');
  assert.ok(x.issues[0].evidence.length > 0);
  assert.ok(x.issues[0].recommendation.length > 0);
  const lost = x.issues.map((i) => i.pointsLost);
  assert.deepEqual(lost, [...lost].sort((a, b) => b - a));
});

test('bandFor boundaries', () => {
  assert.equal(bandFor(90), 'Excellent');
  assert.equal(bandFor(89.9), 'Very good');
  assert.equal(bandFor(80), 'Very good');
  assert.equal(bandFor(70), 'Good');
  assert.equal(bandFor(50), 'Needs improvement');
  assert.equal(bandFor(49.9), 'Poor');
  assert.equal(SCORE_BANDS.length, 5);
});

test('weights missing from methodology: no invented points', () => {
  const x = explainScore(quality({ methodology: { wordCount: 400 } }));
  const ent = x.categories.find((c) => c.key === 'entities');
  assert.equal(ent.earned, null);
  assert.equal(ent.max, null);
  assert.equal(ent.scorePct, 50);
});

test('competitorBenchmarks: averages from analysed competitor pages, never a competitor score', () => {
  const b = competitorBenchmarks({ research: { summary: { depth: { level: 'in_depth' } }, competitors: [
    { status: 'ok', wordCount: 1000, headings: ['a', 'b', 'c', 'd'] }, { status: 'fetched', wordCount: 2000, headings: ['a', 'b'] },
    { status: 'failed', wordCount: 0, headings: [] }
  ] } });
  assert.equal(b.available, true);
  assert.equal(b.competitorsAnalyzed, 2);
  assert.equal(b.avgWords, 1500);
  assert.equal(b.avgHeadings, 3);
  assert.equal(b.targets.words, null);
  assert.equal('score' in b, false);
});

test('competitorBenchmarks: numeric depth targets are used when present', () => {
  const b = competitorBenchmarks({ research: { summary: { depth: { avgWords: 1800, avgH2: 9 } }, competitors: [{ status: 'ok', wordCount: 1000, headings: ['a'] }] } });
  assert.equal(b.targets.words, 1800);
  assert.equal(b.targets.headings, 9);
});

test('competitorBenchmarks: unavailable when no competitor was analysed', () => {
  for (const d of [null, {}, { research: { competitors: [] } }, { research: { competitors: [{ status: 'failed', wordCount: 0, headings: [] }] } }]) {
    const b = competitorBenchmarks(d);
    assert.equal(b.available, false);
    assert.equal(b.avgWords, null);
    assert.equal(b.avgHeadings, null);
    assert.equal(b.competitorsAnalyzed, 0);
    assert.match(b.note, /unavailable/i);
  }
});

test('studioArticleIdFromParam strips the studio_ prefix and rejects everything else', () => {
  assert.equal(studioArticleIdFromParam('studio_3d5ac4d2-1d16-4dd9-81b1-8bed7b7890d3'), '3d5ac4d2-1d16-4dd9-81b1-8bed7b7890d3');
  for (const v of ['3d5ac4d2', 'article_17', 'studio_', '', null, undefined, 'studio_bad id!', 'studio_' + 'a'.repeat(40)]) assert.equal(studioArticleIdFromParam(v), null);
});

test('comparableText ignores the H1, tags, entities, case and whitespace', () => {
  assert.equal(comparableText('<h1>Title</h1><p>Hello&nbsp;<b>World</b></p>\n<p>again</p>'), 'hello world again');
  assert.equal(comparableText(null), '');
});

test('scoreFreshness: current / stale / unknown', () => {
  const scored = '<h1>T</h1><p>One two three.</p>';
  assert.equal(scoreFreshness({ scoredHtml: scored, currentHtml: '<p>One  two <i>three</i>.</p>' }), 'current');
  assert.equal(scoreFreshness({ scoredHtml: scored, currentHtml: '<p>One two three four.</p>' }), 'stale');
  assert.equal(scoreFreshness({ scoredHtml: '', currentHtml: '<p>x</p>' }), 'unknown');
  assert.equal(scoreFreshness({ scoredHtml: scored }), 'unknown');
});

test('scoreDelta: last two scored versions, nulls ignored, rounded to 1 decimal', () => {
  const rows = [{ version: 1, score: 40 }, { version: 2, score: null }, { version: 3, score: 44.26 }, { version: 4, score: 51.04 }];
  assert.deepEqual(scoreDelta(rows), { previous: 44.26, current: 51.04, delta: 6.8 });
  assert.deepEqual(scoreDelta([{ version: 1, score: 40 }]), { previous: null, current: 40, delta: null });
  assert.deepEqual(scoreDelta([]), { previous: null, current: null, delta: null });
  assert.deepEqual(scoreDelta(undefined), { previous: null, current: null, delta: null });
});

test('categoryChanges: improved and declined categories between two qualities, ignoring unmeasured and tiny moves', () => {
  const before = { dimensions: { entities: 20, structure: 80, grammar: 70, keywords: null, onpage: 60 } };
  const after = { dimensions: { entities: 55, structure: 60, grammar: 70.2, keywords: 40, onpage: 60 } };
  const c = categoryChanges(before, after);
  assert.deepEqual(c.improved.map((x) => [x.key, x.delta]), [['entities', 35]]);
  assert.deepEqual(c.declined.map((x) => [x.key, x.delta]), [['structure', -20]]);
  assert.deepEqual(categoryChanges(null, after), { improved: [], declined: [] });
});
