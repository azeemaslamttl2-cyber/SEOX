import test from 'node:test';
import assert from 'node:assert/strict';
import {
  statusChip, stageTab, filterTree, sortTree, flattenTree, allMainIds, toggleId, selectionState,
  bulkIds, topicsEmptyState, parentNameOf, scoreLabel, approvalTone, treeCounts, findTopic, applyUpdatedTopic
} from './studioTopicsModel.js';

const st = (o = {}) => ({ research: 'none', semantic: 'none', prompt: 'none', article: 'none', score: null, publishing: 'none', ...o });
const T = (id, o = {}) => ({ id, parentId: null, kind: 'main', name: `Topic ${id}`, primaryKeyword: `kw ${id}`, secondaryKeywords: [], priority: 10, approval: 'proposed', statuses: st(), children: [], ...o });
const tree = () => [
  T(1, { name: 'Email Marketing', priority: 80, children: [
    T(11, { parentId: 1, kind: 'supporting', name: 'Deliverability', primaryKeyword: 'email deliverability', priority: 40, approval: 'approved', statuses: st({ research: 'done', article: 'failed' }) }),
    T(12, { parentId: 1, kind: 'supporting', name: 'Segmentation', priority: 60, statuses: st({ article: 'draft', score: 82 }) })
  ] }),
  T(2, { name: 'SEO', priority: 90, approval: 'rejected' })
];

test('statusChip maps stage values honestly', () => {
  assert.deepEqual(statusChip('research', 'none'), { label: '—', tone: 'neutral' });
  assert.equal(statusChip('research', 'done').tone, 'success');
  assert.equal(statusChip('semantic', 'partial').tone, 'warning');
  assert.equal(statusChip('semantic', 'failed').tone, 'danger');
  assert.equal(statusChip('article', 'error').tone, 'danger');
  assert.equal(statusChip('publishing', 'published').tone, 'success');
  assert.equal(statusChip('prompt', 'approved').label, 'approved');
  assert.deepEqual(statusChip('article', undefined), { label: '—', tone: 'neutral' });
  assert.equal(statusChip('article', 'weird_new').tone, 'info');
});

test('scoreLabel and approvalTone', () => {
  assert.equal(scoreLabel(null), '—');
  assert.equal(scoreLabel(82.4), '82');
  assert.equal(approvalTone('approved'), 'success');
  assert.equal(approvalTone('rejected'), 'danger');
  assert.equal(approvalTone('proposed'), 'warning');
});

test('filterTree by approval, status, search keeps parents of matching children', () => {
  assert.deepEqual(filterTree(tree(), { approval: 'approved' }).map((t) => [t.id, t.children.map((c) => c.id)]), [[1, [11]]]);
  assert.deepEqual(filterTree(tree(), { status: 'failed' }).map((t) => t.id), [1]);
  assert.deepEqual(filterTree(tree(), { status: 'has_article' })[0].children.map((c) => c.id), [11, 12]);
  assert.deepEqual(filterTree(tree(), { search: 'DELIVER' }).map((t) => [t.id, t.children.map((c) => c.id)]), [[1, [11]]]);
  assert.deepEqual(filterTree(tree(), { search: 'email marketing' })[0].children.map((c) => c.id), [11, 12]);
  assert.equal(filterTree(tree(), { search: 'zzz' }).length, 0);
  assert.equal(filterTree(tree(), {}).length, 2);
  assert.equal(filterTree(null, {}).length, 0);
});

test('sortTree sorts mains and children without mutating input', () => {
  const src = tree();
  const byName = sortTree(src, 'name', 'asc');
  assert.deepEqual(byName.map((t) => t.id), [1, 2]);
  assert.deepEqual(byName[0].children.map((c) => c.id), [11, 12]);
  const byPri = sortTree(src, 'priority', 'desc');
  assert.deepEqual(byPri.map((t) => t.id), [2, 1]);
  assert.deepEqual(byPri[1].children.map((c) => c.id), [12, 11]);
  assert.deepEqual(sortTree(src, 'priority', 'asc').map((t) => t.id), [1, 2]);
  assert.deepEqual(sortTree(src, 'score', 'desc')[0].children.map((c) => c.id), [12, 11]);
  assert.deepEqual(sortTree(src, 'score', 'asc')[0].children.map((c) => c.id), [12, 11]); // null scores last
  assert.deepEqual(src.map((t) => t.id), [1, 2]);
});

test('flattenTree honours expanded set and forceExpand', () => {
  const rows = flattenTree(tree(), new Set([1]));
  assert.deepEqual(rows.map((r) => [r.topic.id, r.depth]), [[1, 0], [11, 1], [12, 1], [2, 0]]);
  assert.deepEqual(flattenTree(tree(), new Set()).map((r) => r.topic.id), [1, 2]);
  assert.equal(flattenTree(tree(), new Set(), { forceExpand: true }).length, 4);
  assert.equal(flattenTree(tree(), new Set())[0].hasChildren, true);
  assert.equal(flattenTree(tree(), new Set())[1].hasChildren, false);
  assert.deepEqual(allMainIds(tree()), [1]);
});

test('selection and bulk logic', () => {
  let sel = new Set();
  sel = toggleId(sel, 11); sel = toggleId(sel, 12);
  assert.deepEqual([...sel], [11, 12]);
  assert.deepEqual([...toggleId(sel, 11)], [12]);
  assert.equal(sel.size, 2);
  assert.equal(selectionState(new Set(), [1, 2]), 'none');
  assert.equal(selectionState(new Set([1]), [1, 2]), 'some');
  assert.equal(selectionState(new Set([1, 2, 9]), [1, 2]), 'all');
  assert.equal(selectionState(new Set(), []), 'none');
  assert.deepEqual(bulkIds(tree(), new Set([1, 11, 2, 99]), 'approved'), [1, 2]);
  assert.deepEqual(bulkIds(tree(), new Set([1, 11, 2]), 'rejected'), [1, 11]);
  const big = Array.from({ length: 250 }, (_, i) => T(i + 1));
  assert.equal(bulkIds(big, new Set(big.map((t) => t.id)), 'approved').length, 200);
});

test('stageTab gives real state or honest not-started message with links', () => {
  const t = T(5, { statuses: st({ research: 'done', prompt: 'approved', article: 'draft', articleId: 77 }) });
  assert.equal(stageTab('research', t).available, true);
  assert.equal(stageTab('prompt', t).link, '/studio/prompts?topic=5');
  assert.equal(stageTab('article', t).link, '/studio/articles/77');
  const none = T(6);
  const s = stageTab('semantic', none);
  assert.equal(s.available, false);
  assert.match(s.message, /not started/i);
  assert.match(stageTab('research', none).message, /Phase 3/);
  assert.match(stageTab('article', none).message, /Phase 6/);
  assert.equal(stageTab('article', T(7, { statuses: st({ article: 'draft' }) })).link, '/studio/articles?topic=7');
});

test('empty states, counts, lookups, updates', () => {
  assert.equal(topicsEmptyState({ projectId: '' }), 'no-project');
  assert.equal(topicsEmptyState({ projectId: 'p', loading: true, tree: null }), 'loading');
  assert.equal(topicsEmptyState({ projectId: 'p', error: 'x', tree: null }), 'error');
  assert.equal(topicsEmptyState({ projectId: 'p', tree: [] }), 'no-topics');
  assert.equal(topicsEmptyState({ projectId: 'p', tree: tree(), visibleCount: 0 }), 'no-match');
  assert.equal(topicsEmptyState({ projectId: 'p', tree: tree(), visibleCount: 2 }), 'ready');
  assert.deepEqual(treeCounts(tree()), { main: 2, supporting: 2, proposed: 2, approved: 1, rejected: 1 });
  assert.equal(parentNameOf(tree(), tree()[0].children[0]), 'Email Marketing');
  assert.equal(parentNameOf(tree(), tree()[1]), '—');
  assert.equal(findTopic(tree(), 12).id, 12);
  assert.equal(findTopic(tree(), 999), null);
  const upd = applyUpdatedTopic(tree(), { ...T(11), parentId: 1, kind: 'supporting', priority: 99 });
  assert.equal(upd[0].children[0].priority, 99);
  assert.equal(upd[1].id, 2);
});
