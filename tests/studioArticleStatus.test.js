import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTICLE_STATUSES, ACTION_RULES, canTransition, resolveStatusFilter, deriveOptimizationStatus, derivePublishingStatus, STOP_REASON_LABELS
} from '../functions/_lib/studio-article-status.js';

test('status list matches the schema enum', () => {
  assert.deepEqual(ARTICLE_STATUSES, ['pending', 'researching', 'analyzing', 'prompt_generated', 'generating', 'optimizing', 'needs_review', 'draft', 'ready_to_publish', 'publishing', 'published', 'failed']);
});

test('legal and illegal transitions', () => {
  assert.deepEqual(canTransition('approve', 'needs_review'), { ok: true, to: 'ready_to_publish' });
  assert.equal(canTransition('approve', 'draft').ok, true);
  for (const s of ['pending', 'generating', 'optimizing', 'ready_to_publish', 'published', 'publishing', 'failed']) assert.equal(canTransition('approve', s).ok, false, `approve from ${s}`);
  assert.deepEqual(canTransition('unapprove', 'ready_to_publish'), { ok: true, to: 'needs_review' });
  assert.equal(canTransition('unapprove', 'needs_review').ok, false);
  assert.equal(canTransition('save-draft', 'needs_review').to, 'draft');
  assert.equal(canTransition('save-draft', 'published').ok, false);
  assert.equal(canTransition('improve', 'optimizing').ok, false);
  assert.equal(canTransition('regenerate', 'generating').ok, false);
  assert.equal(canTransition('regenerate', 'published').ok, false);
  assert.equal(canTransition('rescore', 'published').ok, true);
  assert.equal(canTransition('rescore', 'optimizing').ok, false);
  assert.equal(canTransition('select-version', 'ready_to_publish').ok, true);
  assert.equal(canTransition('select-version', 'published').ok, false);
  assert.equal(canTransition('bogus', 'draft').ok, false);
  assert.equal(canTransition('approve', 'nope').ok, false);
});

test('every rule only references real statuses', () => {
  for (const [action, rule] of Object.entries(ACTION_RULES)) {
    for (const s of rule.from) assert.ok(ARTICLE_STATUSES.includes(s), `${action}: ${s}`);
    if (rule.to) assert.ok(ARTICLE_STATUSES.includes(rule.to));
  }
});

test('status filters: real statuses, virtual aliases, invalid', () => {
  assert.deepEqual(resolveStatusFilter('draft'), ['draft']);
  assert.deepEqual(resolveStatusFilter('needs_attention').sort(), ['failed', 'needs_review']);
  assert.ok(resolveStatusFilter('in_progress').includes('generating'));
  assert.ok(!resolveStatusFilter('in_progress').includes('published'));
  assert.ok(!resolveStatusFilter('not_published').includes('published'));
  assert.equal(resolveStatusFilter('bogus'), null);
  assert.equal(resolveStatusFilter(''), undefined);
});

test('optimization status derives from article status + validation.optimization', () => {
  assert.equal(deriveOptimizationStatus({ status: 'needs_review', validation: null }).state, 'not_started');
  const run = deriveOptimizationStatus({ status: 'optimizing', validation: { optimization: { cycle: 'c', iterations: 2, startScore: 60, reason: 'max_iterations' } } });
  assert.equal(run.state, 'running');
  assert.equal(run.stopReason, null);
  assert.equal(run.iteration, 2);
  const done = deriveOptimizationStatus({ status: 'needs_review', validation: { optimization: { iterations: 3, reason: 'target_reached', startScore: 60, finalScore: 96 } } });
  assert.equal(done.state, 'completed');
  assert.equal(done.stopReason, 'target_reached');
  assert.match(done.label, /Target score reached/);
  const stop = deriveOptimizationStatus({ status: 'needs_review', validation: { optimization: { iterations: 1, reason: 'no_improvement', flagged: false, note: 'n' } } });
  assert.equal(stop.state, 'stopped');
  assert.ok(STOP_REASON_LABELS.no_improvement);
  assert.equal(deriveOptimizationStatus({ status: 'generating', validation: null }).state, 'not_started');
});

test('publishing status never contradicts the article status', () => {
  assert.equal(derivePublishingStatus({ status: 'needs_review', publications: [] }), 'not_published');
  assert.equal(derivePublishingStatus({ status: 'published', publications: [] }), 'published');
  assert.equal(derivePublishingStatus({ status: 'publishing', publications: [] }), 'publishing');
  // refresh of a live article: status is generating / needs_review but the CMS-confirmed post is still live
  const live = [{ id: 1, status: 'draft_saved' }, { id: 2, status: 'published' }, { id: 3, status: 'error' }];
  assert.equal(derivePublishingStatus({ status: 'generating', publications: live }), 'published');
  assert.equal(derivePublishingStatus({ status: 'needs_review', publications: live }), 'published');
  // a newer draft_saved (post downgraded to draft) means it is no longer live
  assert.equal(derivePublishingStatus({ status: 'draft', publications: [...live, { id: 4, status: 'draft_saved' }] }), 'draft_saved');
  assert.equal(derivePublishingStatus({ status: 'draft', publications: [{ id: 2, status: 'draft_saved' }, { id: 1, status: 'error' }] }), 'draft_saved');
  assert.equal(derivePublishingStatus({ status: 'needs_review', publications: [{ id: 3, status: 'published' }] }), 'published');
  assert.equal(derivePublishingStatus({ status: 'failed', publications: [{ id: 1, status: 'error' }] }), 'error');
});
