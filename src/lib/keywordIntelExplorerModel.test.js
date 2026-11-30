import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pageInfo, buildListParams, sortOptionsFor, normalizeSort, normalizeRelevance,
  relevanceFilterOptions, columnsFor, opportunityLabel, clampQuery, hasActiveFilters, declineNote, normalizeBrand,
  customRangeDefaults, validateCustomRange, resolveRangeChange, badgeProps,
  PAGE_SIZE_OPTIONS, DEFAULT_PAGE_SIZE, initialPageSize,
} from './keywordIntelExplorerModel.js';

const base = { kind: 'new', projectId: 7, range: '28d' };

test('filters map to server params', () => {
  const p = buildListParams({ ...base, q: '  seo  ', brand: 'non-branded', sort: 'clicks' });
  assert.equal(p.q, 'seo');
  assert.equal(p.brand, 'non-branded');
  assert.equal(p.sort, 'clicks');
  assert.equal('dir' in p, false);
  assert.equal('brand' in buildListParams({ ...base, brand: 'all' }), false);
  assert.equal(buildListParams({ ...base, brand: 'bogus' }).brand, undefined);
});

test('custom range sends from/to, standard does not', () => {
  const c = buildListParams({ ...base, range: 'custom', from: '2026-01-01', to: '2026-02-01' });
  assert.equal(c.from, '2026-01-01');
  assert.equal(c.to, '2026-02-01');
  assert.equal('from' in buildListParams({ ...base, from: '2026-01-01' }), false);
});

test('sort whitelist per kind; explicit dir is sent', () => {
  assert.ok(sortOptionsFor('new').some((o) => o.value === 'first_observed'));
  assert.ok(!sortOptionsFor('lost').some((o) => o.value === 'first_observed'));
  assert.equal(normalizeSort('low-hanging', 'first_observed'), 'rank');
  assert.equal(normalizeSort('lost', 'DROP TABLE'), 'rank');
  const p = buildListParams({ ...base, sort: 'clicks', dir: 'asc' });
  assert.equal(p.dir, 'asc');
  assert.equal(buildListParams({ ...base, sort: 'nope' }).sort, undefined);
});

test('relevance filter is admin-only', () => {
  assert.equal(buildListParams({ ...base, relevance: 'all', isAdmin: false }).relevance, undefined);
  assert.equal(buildListParams({ ...base, relevance: 'irrelevant', isAdmin: true }).relevance, 'irrelevant');
  assert.equal(buildListParams({ ...base, relevance: 'default', isAdmin: true }).relevance, undefined);
  assert.equal(normalizeRelevance('bogus', true), 'default');
  assert.deepEqual(relevanceFilterOptions(false), []);
  assert.equal(relevanceFilterOptions(true).length, 8);
  assert.equal(hasActiveFilters({ relevance: 'all', isAdmin: false }), false);
  assert.equal(hasActiveFilters({ relevance: 'all', isAdmin: true }), true);
  assert.equal(hasActiveFilters({ q: 'x' }), true);
});

test('columns per kind', () => {
  const labels = (k, a) => columnsFor(k, a).map((c) => c.label);
  assert.deepEqual(labels('new'), ['Keyword', 'First Observed', 'Clicks', 'Impressions', 'CTR', 'Avg position', 'Landing page', 'Relevance']);
  assert.deepEqual(labels('low-hanging'), ['Keyword', 'Clicks', 'Impressions', 'CTR', 'Avg position', 'Landing page', 'Opportunity', 'Relevance']);
  assert.deepEqual(labels('lost'), ['Keyword', 'Previous clicks', 'Previous impressions', 'Previous CTR', 'Previous position', 'Last observed', 'Previous landing page', 'Relevance', 'Status']);
  assert.equal(labels('new', true).at(-1), 'Admin');
  assert.equal(labels('new', false).includes('Admin'), false);
});

test('opportunity label is simple and honest', () => {
  assert.match(opportunityLabel({ position: 8.24, impressions: 1200 }).label, /^Position 8\.2 -> top 3/);
  assert.equal(opportunityLabel({ position: 8.24, impressions: 1200 }).tone, 'high');
  assert.equal(opportunityLabel({ position: 2, impressions: 50 }).label, 'Already in top 3');
  assert.equal(opportunityLabel({ position: 0, impressions: 0 }).label, '-');
  assert.equal(opportunityLabel(null).label, '-');
});

test('query clamp and decline note', () => {
  assert.equal(clampQuery('x'.repeat(200)).length, 80);
  assert.equal(clampQuery(null), '');
  assert.equal(declineNote({ lostStatus: 'lost', impressions: 5 }), '');
  assert.equal(declineNote({ lostStatus: 'declining', impressions: 1500 }), '1,500 impressions now');
  assert.equal(normalizeBrand('branded'), 'branded');
});

test('custom range: choosing Custom keeps inputs visible and seeds defaults', () => {
  assert.deepEqual(customRangeDefaults('2026-11-11'), { from: '2026-10-12', to: '2026-11-08' });
  const r = resolveRangeChange({ selected: 'custom', draft: {}, today: '2026-11-11' });
  assert.equal(r.customMode, true);
  assert.deepEqual(r.write, { range: 'custom', from: '2026-10-12', to: '2026-11-08' });
});

test('custom range: valid pair writes, cleared date does not revert', () => {
  const ok = resolveRangeChange({ selected: 'custom', draft: { from: '2026-01-01', to: '2026-02-01' }, today: '2026-11-11' });
  assert.deepEqual(ok.write, { range: 'custom', from: '2026-01-01', to: '2026-02-01' });
  const cleared = resolveRangeChange({ selected: 'custom', draft: { from: '2026-01-01', to: '' }, today: '2026-11-11' });
  assert.equal(cleared.customMode, true);
  assert.equal(cleared.write, null);
  assert.ok(cleared.hint);
  assert.equal(validateCustomRange('2026-02-01', '2026-01-01', '2026-11-11').ok, false);
  assert.equal(validateCustomRange('2026-01-01', '2026-11-10', '2026-11-11').ok, false);
  assert.equal(validateCustomRange('2026-01-01', '2026-11-08', '2026-11-11').ok, true);
  assert.equal(validateCustomRange('2025-01-01', '2026-11-08', '2026-11-11').ok, false);
});

test('custom range: switching to a standard range writes it and leaves custom mode', () => {
  const r = resolveRangeChange({ selected: '7d', draft: { from: 'x', to: 'y' }, today: '2026-11-11' });
  assert.equal(r.customMode, false);
  assert.deepEqual(r.write, { range: '7d' });
});

test('badgeProps passes override only for admins', () => {
  const row = { relevanceCategory: 'irrelevant', relevanceScore: 12, overrideState: 'relevant' };
  assert.equal(badgeProps(row, true).overrideState, 'relevant');
  assert.equal(badgeProps(row, false).overrideState, null);
  assert.equal(badgeProps(row, true).category, 'irrelevant');
});

test('brandMode: branded default is not an active filter; "all" selection omits the param', () => {
  assert.equal(buildListParams({ ...base, kind: 'all', brand: 'branded' }).brand, 'branded');
  assert.equal(buildListParams({ ...base, kind: 'all', brand: 'non-branded' }).brand, 'non-branded');
  assert.equal('brand' in buildListParams({ ...base, kind: 'all', brand: 'all' }), false);
  assert.equal(hasActiveFilters({ q: '', brand: 'branded', relevance: 'default', isAdmin: false, defaultBrand: 'branded' }), false);
  assert.equal(hasActiveFilters({ q: '', brand: 'all', relevance: 'default', isAdmin: false, defaultBrand: 'branded' }), true);
  assert.equal(hasActiveFilters({ q: '', brand: 'branded', relevance: 'default', isAdmin: false }), true);
});

test('kind "all" has its own columns incl. Type and server-matching sorts; other kinds unchanged', () => {
  const keys = columnsFor('all').map((c) => c.key);
  assert.deepEqual(keys, ['keyword', 'branded', 'clicks', 'impressions', 'ctr', 'position', 'topPage', 'relevance']);
  assert.ok(sortOptionsFor('all').some((o) => o.value === 'first_observed'));
  assert.equal(normalizeSort('all', 'bogus'), 'rank');
  assert.equal(columnsFor('new').some((c) => c.key === 'branded'), false);
  assert.equal(columnsFor('lost').some((c) => c.key === 'branded'), false);
});

import { relevanceDetailView } from './keywordIntelExplorerModel.js';
import { unwrapRelevanceDetail } from './keywordIntelApi.js';

test('relevanceDetailView renders category/score/override from the unwrapped payload', () => {
  const detail = unwrapRelevanceDetail({ detail: { category: 'partially_relevant', score: 54.4, override: { state: 'relevant', at: 'x' } } });
  const v = relevanceDetailView(detail);
  assert.equal(v.badge.category, 'partially_relevant');
  assert.equal(v.badge.score, 54.4);
  assert.equal(v.badge.overrideState, 'relevant');
  assert.equal(v.scoreText, '54/100');
  assert.equal(v.canReset, true);
});

test('relevanceDetailView: no override disables Reset; empty detail is safe', () => {
  assert.equal(relevanceDetailView({ category: 'relevant', score: 80, override: null }).canReset, false);
  const v = relevanceDetailView(null);
  assert.equal(v.scoreText, '-');
  assert.equal(v.canReset, false);
});

test('lost page offers only rank and keyword sorts', () => {
  assert.deepEqual(sortOptionsFor('lost').map((o) => o.value), ['rank', 'keyword']);
  assert.equal(normalizeSort('lost', 'clicks'), 'rank');
  assert.equal(normalizeSort('lost', 'keyword'), 'keyword');
});

test('list params always carry the page size and offset', () => {
  const p = buildListParams({ kind: 'new', projectId: 7, range: '28d' });
  assert.deepEqual(p, { projectId: 7, range: '28d', limit: 10, offset: 0 });
  const q = buildListParams({ kind: 'new', projectId: 7, range: '28d', page: 3, pageSize: 50 });
  assert.deepEqual([q.limit, q.offset], [50, 100]);
});

test('page size options are 10/25/50/100, default 10', () => {
  assert.deepEqual(PAGE_SIZE_OPTIONS, [10, 25, 50, 100]);
  assert.equal(DEFAULT_PAGE_SIZE, 10);
  assert.equal(initialPageSize(undefined), 10);
  assert.equal(initialPageSize(25), 25);
  assert.equal(initialPageSize('50'), 50);
  assert.equal(initialPageSize(20), 10);
});

test('page math covers every record at each page size', () => {
  const p = pageInfo({ total: 60, page: 3, pageSize: 25 });
  assert.deepEqual([p.totalPages, p.offset, p.first, p.last, p.hasPrev, p.hasNext], [3, 50, 51, 60, true, false]);
  assert.equal(pageInfo({ total: 60, page: 99, pageSize: 25 }).page, 3);
  const none = pageInfo({ total: 0 });
  assert.deepEqual([none.totalPages, none.first, none.last], [1, 0, 0]);
  const big = pageInfo({ total: 50001, page: 9999, pageSize: 10 });
  assert.deepEqual([big.totalPages, big.page, big.first, big.last], [5001, 5001, 50001, 50001]);
});

