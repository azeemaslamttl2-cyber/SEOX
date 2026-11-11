import test from 'node:test';
import assert from 'node:assert/strict';
import {
  statusChip, publishingChip, optimizationChip, scoreView, buildListQuery, chipCounts, paginationModel, listState, hasActiveFilters,
  articleActions, actionOutcome, publishOutcome, editorOutcome, shouldPoll, mainTopicOptions, promptLink, detailLink, STATUS_CHIPS,
} from './studioArticlesModel.js';

test('status chips: one label per status, unknown falls back', () => {
  assert.deepEqual(statusChip('needs_review'), { label: 'Needs Review', tone: 'warning' });
  assert.equal(statusChip('ready_to_publish').label, 'Ready to Publish');
  assert.equal(statusChip('weird_one').label, 'Weird one');
  assert.equal(statusChip(null).label, '—');
  assert.equal(publishingChip('draft_saved').label, 'Draft saved to CMS');
  assert.equal(publishingChip(undefined).label, 'Not published');
  assert.equal(optimizationChip({ state: 'completed', label: 'Target reached' }).tone, 'success');
  assert.equal(optimizationChip({ state: 'stopped', flagged: true }).tone, 'warning');
});

test('score view never turns null into zero', () => {
  assert.equal(scoreView(null).text, 'Not scored');
  assert.equal(scoreView(0).text, '0.0');
  assert.equal(scoreView(85.25).tone, 'success');
  assert.equal(scoreView(40).tone, 'danger');
});

test('list query omits defaults and trims search', () => {
  assert.deepEqual(buildListQuery('p1', {}), { projectId: 'p1' });
  assert.deepEqual(buildListQuery('p1', { search: ' seo ', status: 'draft', mainTopicId: '4', type: 'guide', page: 3, sort: 'score', order: 'desc' }),
    { projectId: 'p1', q: 'seo', status: 'draft', mainTopicId: '4', type: 'guide', page: 3, sort: 'score', order: 'desc' });
  assert.deepEqual(buildListQuery('p1', { status: 'all', mainTopicId: 'all', type: 'all', page: 1 }), { projectId: 'p1' });
});

test('chip counts and filters', () => {
  const chips = chipCounts({ draft: 2, published: 3, needs_review: 1 });
  assert.equal(chips.length, STATUS_CHIPS.length);
  assert.equal(chips[0].count, 6);
  assert.equal(chips.find((c) => c.value === 'failed').count, 0);
  assert.equal(hasActiveFilters({ status: 'all' }), false);
  assert.equal(hasActiveFilters({ search: 'x' }), true);
});

test('pagination model', () => {
  assert.deepEqual(paginationModel({ page: 2, totalPages: 3, total: 60, pageSize: 25 }), { page: 2, totalPages: 3, from: 26, to: 50, hasPrev: true, hasNext: true });
  assert.equal(paginationModel({ total: 0 }).from, 0);
  assert.equal(paginationModel({ page: 3, totalPages: 3, total: 60 }).to, 60);
});

test('list state', () => {
  assert.equal(listState({ projectId: '' }), 'no-project');
  assert.equal(listState({ projectId: 'p', loading: true, data: null }), 'loading');
  assert.equal(listState({ projectId: 'p', error: 'x', data: null }), 'error');
  assert.equal(listState({ projectId: 'p', data: { total: 0 }, filtered: true }), 'no-match');
  assert.equal(listState({ projectId: 'p', data: { total: 0 } }), 'empty');
  assert.equal(listState({ projectId: 'p', data: { total: 2 } }), 'ready');
});

test('actions follow the status table', () => {
  const act = (status, o) => articleActions({ status, topicId: 1 }, o).enabled;
  assert.equal(act('needs_review').approve, true);
  assert.equal(act('needs_review').publish, false);
  assert.equal(act('ready_to_publish').publish, true);
  assert.equal(act('ready_to_publish').approve, false);
  assert.equal(act('ready_to_publish').saveDraft, true);
  assert.equal(act('published').improve, false);
  assert.equal(act('published').rescore, true);
  assert.equal(act('failed').regenerate, true);
  assert.equal(act('failed').approve, false);
  const gen = articleActions({ status: 'generating', topicId: 1 });
  assert.ok(!gen.enabled.improve && !gen.enabled.regenerate && !gen.enabled.approve && !gen.enabled.rescore && !gen.enabled.edit);
  assert.ok(gen.reasons.all);
  assert.equal(gen.enabled.view, true);
  assert.equal(act('draft', { busy: true }).approve, false);
});

test('server availableActions override the local table', () => {
  const r = articleActions({ status: 'needs_review' }, { available: ['rescore'] });
  assert.equal(r.enabled.approve, false);
  assert.equal(r.enabled.rescore, true);
});

test('view prompt needs a topic', () => {
  assert.equal(articleActions({ status: 'draft' }).enabled.viewPrompt, false);
  assert.equal(promptLink({ topicId: 7 }), '/studio/prompts?topic=7');
  assert.equal(promptLink({}), null);
  assert.equal(detailLink('abc', 'versions'), '/studio/articles/abc?tab=versions');
});

test('action outcomes are honest', () => {
  assert.equal(actionOutcome('improve', { queued: true }).tone, 'info');
  assert.match(actionOutcome('save-draft', { ok: true }).message, /not published/);
  const c = actionOutcome('approve', null, Object.assign(new Error('Validation failing'), { status: 409 }));
  assert.equal(c.ok, false); assert.equal(c.tone, 'warning'); assert.equal(c.refresh, true);
  assert.equal(actionOutcome('approve', null, new Error('boom')).tone, 'danger');
});

test('publish: success only when confirmed', () => {
  assert.equal(publishOutcome({ ok: true }, null).ok, false);
  assert.equal(publishOutcome({ ok: true, status: 'published' }, null).tone, 'info');
  assert.equal(publishOutcome({ confirmed: true, publishedUrl: 'https://x.com/a' }, null).ok, true);
  for (const status of [404, 501, 405]) {
    const o = publishOutcome(null, Object.assign(new Error('x'), { status }));
    assert.equal(o.ok, false); assert.match(o.message, /not available yet/); assert.match(o.message, /Nothing was published/);
  }
  assert.equal(publishOutcome(null, Object.assign(new Error('Needs approval'), { status: 409 })).message.includes('Needs approval'), true);
});

test('editor outcome: 404/501 honest, success carries url', () => {
  assert.match(editorOutcome(null, Object.assign(new Error('x'), { status: 501 })).message, /not available yet/);
  assert.equal(editorOutcome({ editorUrl: 'https://e/x' }, null).url, 'https://e/x');
  assert.equal(editorOutcome(null, Object.assign(new Error('Busy'), { status: 409 })).tone, 'warning');
});

test('polling only while work is in flight', () => {
  for (const s of ['generating', 'optimizing', 'researching']) assert.equal(shouldPoll({ status: s }), true);
  for (const s of ['needs_review', 'published', 'failed', 'draft']) assert.equal(shouldPoll({ status: s }), false);
  assert.equal(shouldPoll(null), false);
});

test('main topic options', () => {
  assert.deepEqual(mainTopicOptions([{ id: 2, name: 'b' }, { id: 1, name: 'a' }, { id: 3 }]), [{ id: '1', name: 'a' }, { id: '2', name: 'b' }]);
});
