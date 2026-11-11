import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOP_LIMIT, VIEW_ALL_PAGE_SIZE, pageInfo, buildListParams, sortOptionsFor, normalizeSort, normalizeRelevance,
  relevanceFilterOptions, columnsFor, opportunityLabel, clampQuery, canViewAll, hasActiveFilters, declineNote, normalizeBrand,
  customRangeDefaults, validateCustomRange, resolveRangeChange, badgeProps,
} from './keywordIntelExplorerModel.js';

const base = { kind: 'new', projectId: 7, range: '28d' };

test('default mode is limit 10 offset 0; view-all is 25 with offsets', () => {
  assert.deepEqual(buildListParams(base), { projectId: 7, range: '28d', limit: TOP_LIMIT, offset: 0 });
  const p = buildListParams({ ...base, viewAll: true, page: 3 });
  assert.equal(p.limit, VIEW_ALL_PAGE_SIZE);
  assert.equal(p.offset, 50);
});

test('top-10 mode ignores page', () => {
  assert.equal(buildListParams({ ...base, page: 4 }).offset, 0);
});

test('page math for totals not divisible by 25', () => {
  const p = pageInfo({ total: 60, page: 3, viewAll: true });
  assert.equal(p.totalPages, 3);
  assert.equal(p.offset, 50);
  assert.equal(p.first, 51);
  assert.equal(p.last, 60);
  assert.equal(p.hasNext, false);
  assert.equal(p.hasPrev, true);
  assert.equal(pageInfo({ total: 50, viewAll: true }).totalPages, 2);
  assert.equal(pageInfo({ total: 0, viewAll: true }).totalPages, 1);
  assert.equal(pageInfo({ total: 0, viewAll: true }).first, 0);
  assert.equal(pageInfo({ total: 60, page: 99, viewAll: true }).page, 3);
});

test('fewer than 10 rows are never padded', () => {
  const p = pageInfo({ total: 4, viewAll: false });
  assert.equal(p.last, 4);
  assert.equal(p.totalPages, 1);
  assert.equal(canViewAll(4), false);
  assert.equal(canViewAll(10), false);
  assert.equal(canViewAll(11), true);
});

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

test('view-all pager is capped at offset 10000', () => {
  const p = pageInfo({ total: 50000, page: 999, viewAll: true });
  assert.equal(p.totalPages, 400);
  assert.equal(p.capped, true);
  assert.equal(p.hasNext, false);
  assert.ok(p.offset <= 10000);
  assert.equal(pageInfo({ total: 60, viewAll: true }).capped, false);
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

import { relevanceDetailView, effectiveTopLimit } from './keywordIntelExplorerModel.js';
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

test('effectiveTopLimit clamps the server default to 5..50 with fallback 10', () => {
  assert.equal(effectiveTopLimit(20), 20);
  assert.equal(effectiveTopLimit(3), 5);
  assert.equal(effectiveTopLimit(500), 50);
  assert.equal(effectiveTopLimit(undefined), 10);
  assert.equal(effectiveTopLimit(null), 10);
  assert.equal(effectiveTopLimit('abc'), 10);
  assert.equal(effectiveTopLimit('25'), 25);
});

test('top page size follows the server default; serverTop omits the limit; view all is unchanged', () => {
  assert.equal(pageInfo({ total: 100, viewAll: false, topLimit: 20 }).size, 20);
  assert.equal(pageInfo({ total: 100, viewAll: true, topLimit: 20 }).size, VIEW_ALL_PAGE_SIZE);
  assert.equal(buildListParams({ kind: 'new', projectId: 'p', range: '28d', topLimit: 20 }).limit, 20);
  assert.equal('limit' in buildListParams({ kind: 'new', projectId: 'p', range: '28d', serverTop: true }), false);
  assert.equal(buildListParams({ kind: 'new', projectId: 'p', range: '28d', serverTop: true, viewAll: true }).limit, VIEW_ALL_PAGE_SIZE);
});

test('lost page offers only rank and keyword sorts', () => {
  assert.deepEqual(sortOptionsFor('lost').map((o) => o.value), ['rank', 'keyword']);
  assert.equal(normalizeSort('lost', 'clicks'), 'rank');
  assert.equal(normalizeSort('lost', 'keyword'), 'keyword');
});
