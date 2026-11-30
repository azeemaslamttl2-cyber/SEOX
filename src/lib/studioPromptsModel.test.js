import test from 'node:test';
import assert from 'node:assert/strict';
import {
  promptStatusChip, versionLabel, mainTopicName, supportingTopicName, articleCell, mainTopicOptions, filterPrompts, sortPrompts,
  promptForTopicParam, promptActions, generateArticleOutcome, structuredSections, seoSummary, diffSegments, diffSummary,
  defaultComparePair, canCompareSelection, promptsEmptyState
} from './studioPromptsModel.js';

const P = (id, o = {}) => ({ id, version: 1, source: 'ai', status: 'generated', title: `Title ${id}`, createdAt: `2026-01-0${id}T00:00:00Z`, topic: { id: id * 10, name: `Topic ${id}` }, parent: null, primaryKeyword: `kw ${id}`, article: null, versionCount: 1, ...o });
const list = () => [
  P(1, { parent: { id: 5, name: 'Email' }, topic: { id: 11, name: 'Deliverability' }, status: 'approved', article: { id: 9, status: 'draft' } }),
  P(2, { title: 'Zebra guide', status: 'superseded', version: 3, versionCount: 3 }),
  P(3, { parent: { id: 5, name: 'Email' }, topic: { id: 13, name: 'Segments' }, primaryKeyword: 'list segmentation' })
];

test('status chips and version labels', () => {
  assert.equal(promptStatusChip('approved').tone, 'success');
  assert.equal(promptStatusChip('generated').label, 'awaiting approval');
  assert.equal(promptStatusChip('superseded').tone, 'neutral');
  assert.equal(promptStatusChip('failed').tone, 'danger');
  assert.equal(versionLabel({ version: 3, source: 'user' }), 'v3 (edited by you)');
  assert.equal(versionLabel({ version: 1, source: 'ai' }), 'v1 (AI)');
  assert.equal(versionLabel(null), '—');
});

test('main/supporting topic names and article cell', () => {
  const [a, b] = list();
  assert.equal(mainTopicName(a), 'Email');
  assert.equal(supportingTopicName(a), 'Deliverability');
  assert.equal(mainTopicName(b), 'Topic 2');
  assert.equal(supportingTopicName(b), '');
  assert.deepEqual(articleCell(a), { label: 'draft', link: '/studio/articles/9', status: 'draft' });
  assert.equal(articleCell(b).link, null);
  assert.deepEqual(mainTopicOptions(list()), ['Email', 'Topic 2']);
});

test('filtering by search, status and main topic', () => {
  assert.equal(filterPrompts(list(), { search: 'zebra' }).length, 1);
  assert.equal(filterPrompts(list(), { search: 'SEGMENTATION' })[0].id, 3);
  assert.deepEqual(filterPrompts(list(), { status: 'approved' }).map((p) => p.id), [1]);
  assert.deepEqual(filterPrompts(list(), { mainTopic: 'Email' }).map((p) => p.id), [1, 3]);
  assert.equal(filterPrompts(list(), { mainTopic: 'Email', status: 'generated' }).length, 1);
  assert.equal(filterPrompts(null).length, 0);
});

test('sorting is stable and directional', () => {
  assert.deepEqual(sortPrompts(list(), 'created', 'desc').map((p) => p.id), [3, 2, 1]);
  assert.deepEqual(sortPrompts(list(), 'version', 'desc').map((p) => p.id), [2, 1, 3]);
  assert.deepEqual(sortPrompts(list(), 'title', 'asc').map((p) => p.id), [1, 3, 2]);
  assert.deepEqual(sortPrompts(list(), 'keyword', 'asc').map((p) => p.id), [1, 2, 3]);
});

test('topic query param resolves to a prompt', () => {
  assert.equal(promptForTopicParam(list(), '13').id, 3);
  assert.equal(promptForTopicParam(list(), 'abc'), null);
  assert.equal(promptForTopicParam(list(), '999'), null);
});

test('button availability', () => {
  const [approved, superseded, fresh] = list();
  assert.equal(promptActions(fresh).canApprove, true);
  assert.equal(promptActions(fresh).canGenerate, true);
  assert.equal(promptActions(approved).canApprove, false);
  assert.equal(promptActions(approved).canGenerate, false);
  assert.equal(promptActions(approved).canOpenArticle, true);
  assert.equal(promptActions(superseded).canGenerate, false);
  assert.equal(promptActions(superseded).canCompare, true);
  assert.equal(promptActions(fresh).canCompare, false);
  assert.equal(promptActions(fresh, { latestId: 99 }).canApprove, false);
  assert.ok(promptActions(fresh, { latestId: 99 }).reason);
  assert.equal(promptActions(fresh, { busy: true }).canEdit, false);
  assert.equal(promptActions(fresh, { editing: true }).canRegenerate, false);
  assert.equal(promptActions(null).canEdit, false);
});

test('generate-article outcome treats 409 honestly', () => {
  assert.equal(generateArticleOutcome(null).ok, true);
  const r = generateArticleOutcome(Object.assign(new Error('Prompt approved, but the article job was not started: article generation not available yet'), { status: 409 }));
  assert.equal(r.ok, false);
  assert.equal(r.tone, 'warning');
  assert.match(r.message, /not available yet/);
  assert.equal(generateArticleOutcome(Object.assign(new Error('boom'), { status: 500 })).tone, 'danger');
});

test('structured sections A-G', () => {
  const s = structuredSections({ seo: { seo_title: 'T', slug: 's', meta_description: 'M' }, quality_rules: ['original', 'accurate'], article_structure: { h1: 'H', internal_links: [{ url: 'https://x/y', anchor: 'a' }], faqs: [] } });
  assert.deepEqual(s.map((x) => x.letter), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  assert.equal(s[0].rows.length, 0);
  assert.equal(s[1].rows.find((r) => r.label === 'Seo title').text, 'T');
  assert.match(s[5].rows[0].text, /• original\n• accurate/);
  const e = s[4].rows;
  assert.ok(e.some((r) => r.label === 'Internal links' && r.text.includes('url: https://x/y')));
  assert.ok(!e.some((r) => r.label === 'Faqs'));
  assert.deepEqual(seoSummary({ seo: { seo_title: 'T', slug: 's' } }), { title: 'T', meta: '', slug: 's' });
  assert.equal(structuredSections(null).length, 7);
});

test('diff rendering model', () => {
  const cmp = { words: [{ type: 'equal', text: 'a b' }, { type: 'remove', text: 'c' }, { type: 'add', text: 'd' }], lines: [{ type: 'add', text: 'x' }], stats: { wordsAdded: 1, wordsRemoved: 1, linesAdded: 1, linesRemoved: 0 }, truncated: false };
  const w = diffSegments(cmp, 'words');
  assert.equal(w.length, 3);
  assert.match(w[1].className, /line-through/);
  assert.match(w[2].className, /emerald/);
  assert.equal(w[2].marker, '+');
  assert.equal(diffSegments(cmp, 'lines')[0].text, 'x');
  assert.deepEqual(diffSegments(null), []);
  assert.match(diffSummary(cmp), /1 words added, 1 removed; 1 lines added, 0 removed/);
  assert.match(diffSummary({ ...cmp, truncated: true }), /only the first part/);
  assert.equal(diffSummary(null), '');
});

test('compare selection helpers', () => {
  assert.deepEqual(defaultComparePair([{ id: 5, version: 1 }, { id: 9, version: 3 }, { id: 7, version: 2 }]), { a: 7, b: 9 });
  assert.equal(defaultComparePair([{ id: 5, version: 1 }]), null);
  assert.equal(canCompareSelection(1, 1), false);
  assert.equal(canCompareSelection(1, ''), false);
  assert.equal(canCompareSelection('1', 2), true);
});

test('empty states', () => {
  assert.equal(promptsEmptyState({ projectId: '' }), 'no-project');
  assert.equal(promptsEmptyState({ projectId: 'p', loading: true, prompts: null }), 'loading');
  assert.equal(promptsEmptyState({ projectId: 'p', error: 'x', prompts: null }), 'error');
  assert.equal(promptsEmptyState({ projectId: 'p', prompts: [] }), 'no-prompts');
  assert.equal(promptsEmptyState({ projectId: 'p', prompts: [1], visibleCount: 0 }), 'no-match');
  assert.equal(promptsEmptyState({ projectId: 'p', prompts: [1], visibleCount: 1 }), 'ready');
});
