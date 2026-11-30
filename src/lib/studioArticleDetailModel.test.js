import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tabFromParam, headerInfo, scoreBars, qualityView, scoreHistory, validationView, versionRows, toggleCompare, orderPair, canUseVersion,
  internalLinkRows, publishingView, researchView, promptView, BAR_PARTS, QUALITY_LABEL,
} from './studioArticleDetailModel.js';

test('tabs: unknown falls back to content', () => {
  assert.equal(tabFromParam('versions'), 'versions');
  assert.equal(tabFromParam('x'), 'content');
  assert.equal(tabFromParam(null), 'content');
});

test('header has a single status chip and derived labels', () => {
  const h = headerInfo({
    article: { title: 'T', status: 'failed', lastError: 'AI down', score: null, createdAt: null, secondaryKeywords: ['a', 'b'], optimization: { state: 'not_started', label: 'Not started' }, publishingStatus: 'not_published' },
    mainTopic: { name: 'M' }, supportingTopic: null, content: { version: 2 }, publishing: { status: 'not_published' }
  });
  assert.equal(h.status.label, 'Failed');
  assert.equal(h.error, 'AI down');
  assert.equal(h.publishing.label, 'Not published');
  assert.equal(h.score.text, 'Not scored');
  const f = Object.fromEntries(h.fields);
  assert.equal(f['Main topic'], 'M'); assert.equal(f['Supporting topic'], '—'); assert.equal(f.Version, 'v2'); assert.equal(f.Generated, '—'); assert.equal(f['Secondary keywords'], 'a, b');
  assert.equal(headerInfo(null), null);
  assert.equal(headerInfo({ article: { status: 'draft' } }).error, null);
});

test('13 score bars; null is "Not measured" not zero', () => {
  assert.equal(BAR_PARTS.length, 13);
  const bars = scoreBars({ entityCoverage: 90, grammar: 50, structure: 0, completeness: null });
  assert.equal(bars.length, 13);
  const get = (k) => bars.find((b) => b.key === k);
  assert.equal(get('entityCoverage').tone, 'success');
  assert.equal(get('grammar').tone, 'danger');
  assert.equal(get('structure').measured, true); assert.equal(get('structure').text, '0.0');
  assert.equal(get('completeness').measured, false); assert.equal(get('completeness').text, 'Not measured'); assert.equal(get('completeness').width, 0);
  assert.equal(scoreBars(null).every((b) => !b.measured), true);
  assert.equal(scoreBars({ grammar: 140 }).find((b) => b.key === 'grammar').width, 100);
});

test('quality view normalises lists and label is explicit', () => {
  assert.match(QUALITY_LABEL, /not a Google ranking score/);
  const q = qualityView({ score: 71, partial: true, breakdown: {}, missingEntities: ['a', { entity: 'b' }, null], recommendations: [{ text: 'fix' }], history: [] });
  assert.deepEqual(q.missingEntities, ['a', 'b']); assert.deepEqual(q.recommendations, ['fix']); assert.equal(q.partial, true);
  assert.equal(qualityView(null), null);
});

test('score history sparkline', () => {
  const h = scoreHistory([{ version: 1, score: 50 }, { version: 2, score: null }, { version: 3, score: 75 }]);
  assert.equal(h.rows.length, 2); assert.equal(h.delta, 25);
  assert.equal(h.points, '0.0,14.0 100.0,7.0');
  assert.equal(scoreHistory([{ score: 100 }]).points, '50.0,0.0');
  assert.deepEqual(scoreHistory(null).rows, []);
});

test('validation view sorts failures first and maps warning->warn', () => {
  assert.equal(validationView(null).present, false);
  const v = validationView({ status: 'fail', stale: true, summary: { pass: 1, warn: 1, fail: 1 }, checks: [{ id: 'a', status: 'pass' }, { id: 'b', status: 'warning', messages: ['m'] }, { id: 'c', status: 'fail', label: 'C', blocking: true }] });
  assert.deepEqual(v.checks.map((c) => c.id), ['c', 'b', 'a']);
  assert.equal(v.checks[1].status, 'warn'); assert.equal(v.checks[0].tone, 'danger'); assert.ok(v.message);
});

test('version rows and compare selection', () => {
  const rows = versionRows([{ id: 'v2', version: 2, source: 'optimized', score: 80, createdAt: '2026-01-01T00:00:00Z', changeSummary: 'tighter', isCurrent: true, optimization: { iteration: 1, delta: 5, promoted: true } }, { id: 'v1', version: 1, source: 'generated', score: null }]);
  assert.equal(rows[0].source, 'AI optimized'); assert.match(rows[0].optimization, /\+5 \(promoted\)/); assert.equal(rows[1].score.text, 'Not scored'); assert.equal(rows[1].summary, '—');
  assert.deepEqual(toggleCompare([], 'a'), ['a']);
  assert.deepEqual(toggleCompare(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggleCompare(['a', 'b'], 'c'), ['b', 'c']);
  assert.deepEqual(toggleCompare(['a', 'b'], 'a'), ['b']);
  const vs = [{ id: 'x', version: 3 }, { id: 'y', version: 1 }];
  assert.deepEqual(orderPair(['x', 'y'], vs), { a: 'y', b: 'x' });
  assert.equal(orderPair(['x'], vs), null);
  assert.equal(canUseVersion({ isCurrent: false }, ['select-version']), true);
  assert.equal(canUseVersion({ isCurrent: true }, ['select-version']), false);
  assert.equal(canUseVersion({ isCurrent: false }, ['rescore']), false);
});

test('internal links flag broken', () => {
  const r = internalLinkRows([{ url: '/a', anchor: 'A', status: 'broken' }, { url: '/b', planned: true }]);
  assert.equal(r[0].broken, true); assert.equal(r[0].tone, 'danger'); assert.equal(r[1].status, 'planned'); assert.equal(r[1].broken, false);
});

test('publishing view: honest empty states', () => {
  const empty = publishingView({ status: 'not_published', cms: { platform: 'wordpress', connection: null }, records: [] });
  assert.match(empty.empty, /No publishing attempts/); assert.match(empty.connection, /No CMS connection/); assert.equal(empty.url, null); assert.equal(empty.status.label, 'Not published');
  const full = publishingView({ status: 'published', cms: { platform: 'wordpress', connection: { platform: 'wordpress', siteUrl: 'https://x.com', status: 'connected' } }, records: [{ id: 1, status: 'published', cmsPostId: 9, publishedUrl: 'https://x.com/p', createdAt: '2026-01-01T00:00:00Z' }] });
  assert.equal(full.url, 'https://x.com/p'); assert.equal(full.cmsPostId, 9); assert.equal(full.empty, null);
  assert.equal(publishingView(null).records.length, 0);
});

test('research view: GSC absent has a reason', () => {
  const r = researchView({ status: 'ready', summary: { coveredSubtopics: ['a'] }, contentGaps: ['g'], searchIntent: { intent: 'info', serpKeywords: ['k'] }, competitors: [{ rank: 1 }] }, { primary: 'p', secondary: ['s'], gsc: { available: false, reason: 'not linked' } });
  assert.equal(r.gsc.available, false); assert.equal(r.gsc.reason, 'not linked'); assert.deepEqual(r.gaps, ['g']); assert.equal(r.intent, 'info');
  assert.equal(researchView(null, null).status, 'none');
  assert.equal(researchView(null, { gsc: { available: true, keywords: [{ keyword: 'x' }] } }).gsc.rows.length, 1);
});

test('prompt view', () => {
  assert.equal(promptView(null), null);
  const p = promptView({ version: 2, status: 'approved', approvedAt: '2026-01-01T00:00:00Z', topicId: 5, topicName: 'T', text: 'hello' });
  assert.equal(p.version, 'v2'); assert.equal(p.tone, 'success'); assert.equal(p.link, '/studio/prompts?topic=5');
  assert.equal(promptView({ version: 1, status: 'generated' }).approved, 'Not approved');
});
