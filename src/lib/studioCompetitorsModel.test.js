import test from 'node:test';
import assert from 'node:assert/strict';
import { pageStatusChip, safeHttpUrl, researchState, normalizeSummary, groupPages, isCurrentResponse, SERP_NOT_CONFIGURED } from './studioCompetitorsModel.js';

test('pageStatusChip maps statuses', () => {
  assert.deepEqual(pageStatusChip('fetched'), { label: 'fetched', tone: 'success' });
  assert.deepEqual(pageStatusChip('skipped'), { label: 'skipped (robots.txt)', tone: 'warning' });
  assert.equal(pageStatusChip('failed').tone, 'danger');
  assert.equal(pageStatusChip('weird').tone, 'neutral');
  assert.equal(pageStatusChip(undefined).label, 'unknown');
});

test('safeHttpUrl only allows http(s)', () => {
  assert.equal(safeHttpUrl('https://a.com/x'), 'https://a.com/x');
  assert.equal(safeHttpUrl('http://a.com'), 'http://a.com/');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://a.com', '//a.com', '', null, undefined, 'not a url', 42]) assert.equal(safeHttpUrl(bad), null);
});

test('researchState: awaiting, failed, ready, none', () => {
  assert.equal(researchState({ stageStatus: 'awaiting_config', research: null, pages: [] }).kind, 'awaiting');
  assert.equal(researchState({ stageStatus: 'awaiting', research: null }).message, SERP_NOT_CONFIGURED);
  const f = researchState({ stageStatus: 'failed', research: { status: 'failed', error: 'Only 1 page' }, pages: [] });
  assert.equal(f.kind, 'failed');
  assert.match(f.message, /^failed: Only 1 page/);
  assert.equal(researchState({ stageStatus: 'failed', research: null }).kind, 'failed');
  assert.equal(researchState({ stageStatus: 'done', research: { status: 'ready' } }).kind, 'ready');
  assert.equal(researchState({ stageStatus: 'none', research: null, pages: [] }).kind, 'none');
  assert.equal(researchState({ stageStatus: 'running', research: null }).kind, 'running');
  assert.equal(researchState({ stageStatus: 'done', research: { status: 'ready' }, loadError: 'x' }).kind, 'error');
});

test('normalizeSummary tolerates missing fields', () => {
  const e = normalizeSummary(null);
  assert.deepEqual(e, { isBaseline: false, baselineNote: '', coveredSubtopics: [], commonStructure: [], faqs: [], depth: null, hasAny: false });
  const s = normalizeSummary({ covered_subtopics: ['a', 3, ''], common_structure: 'x', faqs: ['q?'], depth_benchmark: { level: 'deep', notes: 'n', words: { min: 1, median: 5, max: 9, pages: 2 } } });
  assert.deepEqual(s.coveredSubtopics, ['a']);
  assert.deepEqual(s.commonStructure, []);
  assert.equal(s.depth.level, 'deep');
  assert.equal(s.depth.words.median, 5);
  assert.equal(s.hasAny, true);
  assert.equal(normalizeSummary({ depth_benchmark: { level: 'x' } }).depth.words, null);
});

test('groupPages sorts by rank (nulls last) and counts statuses', () => {
  const g = groupPages([{ id: 1, rank: 3, status: 'fetched' }, { id: 2, rank: null, status: 'failed' }, { id: 3, rank: 1, status: 'skipped' }, null]);
  assert.deepEqual(g.pages.map((p) => p.id), [3, 1, 2]);
  assert.deepEqual(g.counts, { fetched: 1, skipped: 1, failed: 1, other: 0, total: 3 });
  assert.deepEqual(groupPages(undefined).pages, []);
});

test('isCurrentResponse guards stale responses', () => {
  assert.equal(isCurrentResponse({ seq: 2, current: 2, key: 'p:1', currentKey: 'p:1' }), true);
  assert.equal(isCurrentResponse({ seq: 1, current: 2, key: 'p:1', currentKey: 'p:1' }), false);
  assert.equal(isCurrentResponse({ seq: 2, current: 2, key: 'p:1', currentKey: 'p:2' }), false);
});

test('normalizeSummary flags an AI baseline (no observed competitor data) and hides fake word counts', () => {
  const baseline = normalizeSummary({
    covered_subtopics: ['a'], depth_benchmark: { level: 'in_depth', notes: 'n', words: { min: 0, median: 0, max: 0, pages: 0 } },
    sources: { basis: 'ai_baseline', note: 'AI baseline from the topic and your own pages.' }
  });
  assert.equal(baseline.isBaseline, true);
  assert.equal(baseline.baselineNote, 'AI baseline from the topic and your own pages.');
  assert.equal(baseline.depth.words, null);
  const observed = normalizeSummary({ covered_subtopics: ['a'], depth_benchmark: { level: 'in_depth', words: { min: 900, median: 1500, max: 2200, pages: 5 } }, sources: { serpKeywords: ['x'] } });
  assert.equal(observed.isBaseline, false);
  assert.equal(observed.depth.words.median, 1500);
  assert.equal(normalizeSummary(null).isBaseline, false);
});
