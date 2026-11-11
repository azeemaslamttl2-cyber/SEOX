import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCannibalizationParams, pageInfo, canViewAll, normalizeStatus, normalizeSort, normalizeRelevance, hasActiveFilters,
  statusLabel, statusTone, shareWidth, displayUrl, pctChange, formatPct, positionChangeInfo, previousSummary, csvRows,
  resolveRangeChange, validateCustomRange, customRangeDefaults, relevanceFilterOptions, clampQuery, STATUS_OPTIONS,
} from './keywordCannibalizationModel.js';

test('buildCannibalizationParams: defaults top 10, omits default filters', () => {
  assert.deepEqual(buildCannibalizationParams({ projectId: 'p1', range: '28d' }), { projectId: 'p1', range: '28d', limit: 10, offset: 0 });
});

test('buildCannibalizationParams: view all pages by 25, custom dates, filters', () => {
  const p = buildCannibalizationParams({ projectId: 'p1', range: 'custom', from: '2026-10-01', to: '2026-10-10', q: '  shoes ', status: 'likely', sort: 'impressions', viewAll: true, page: 3 });
  assert.deepEqual(p, { projectId: 'p1', range: 'custom', from: '2026-10-01', to: '2026-10-10', limit: 25, offset: 50, q: 'shoes', status: 'likely', sort: 'impressions' });
  const std = buildCannibalizationParams({ projectId: 'p1', range: '7d', from: '2026-10-01', to: '2026-10-10' });
  assert.ok(!('from' in std));
});

test('buildCannibalizationParams: junk values and non-admin relevance are dropped', () => {
  const p = buildCannibalizationParams({ projectId: 'p', range: '28d', status: 'bad', sort: 'rank', relevance: 'all', isAdmin: false });
  assert.deepEqual(p, { projectId: 'p', range: '28d', limit: 10, offset: 0 });
  assert.equal(buildCannibalizationParams({ projectId: 'p', range: '28d', relevance: 'all', isAdmin: true }).relevance, 'all');
  assert.equal(buildCannibalizationParams({ projectId: 'p', range: '28d', relevance: 'zzz', isAdmin: true }).relevance, undefined);
  assert.equal(buildCannibalizationParams({ projectId: 'p', range: '28d', page: 5 }).offset, 0); // top-10 mode ignores page
});

test('normalizers and option lists', () => {
  assert.equal(normalizeStatus('possible'), 'possible');
  assert.equal(normalizeStatus('x'), 'all');
  assert.equal(normalizeSort('clicks'), 'clicks');
  assert.equal(normalizeSort('rank'), 'severity');
  assert.equal(normalizeRelevance('all', false), 'default');
  assert.deepEqual(relevanceFilterOptions(false), []);
  assert.ok(relevanceFilterOptions(true).length > 1);
  assert.deepEqual(STATUS_OPTIONS.map((o) => o.value), ['all', 'likely', 'possible', 'normal']);
  assert.equal(clampQuery('x'.repeat(200)).length, 80);
});

test('pageInfo: top mode is one page, view all pages by 25 and stops at the offset cap', () => {
  assert.deepEqual(pageInfo({ total: 8, viewAll: false }), { size: 10, totalPages: 1, page: 1, offset: 0, first: 1, last: 8, hasPrev: false, hasNext: false });
  const p = pageInfo({ total: 60, page: 2, viewAll: true });
  assert.deepEqual([p.offset, p.first, p.last, p.totalPages, p.hasPrev, p.hasNext], [25, 26, 50, 3, true, true]);
  assert.equal(pageInfo({ total: 60, page: 99, viewAll: true }).page, 3);
  assert.equal(pageInfo({ total: 0, viewAll: true }).first, 0);
  assert.equal(pageInfo({ total: 1e6, viewAll: true }).totalPages, 400);
  assert.equal(canViewAll(10), false);
  assert.equal(canViewAll(11), true);
});

test('hasActiveFilters', () => {
  assert.equal(hasActiveFilters({ q: '', status: 'all', relevance: 'default', isAdmin: false }), false);
  assert.equal(hasActiveFilters({ q: 'a', status: 'all' }), true);
  assert.equal(hasActiveFilters({ q: '', status: 'likely' }), true);
  assert.equal(hasActiveFilters({ q: '', status: 'all', relevance: 'all', isAdmin: true }), true);
  assert.equal(hasActiveFilters({ q: '', status: 'all', relevance: 'all', isAdmin: false }), false);
});

test('status meta and display helpers', () => {
  assert.equal(statusLabel('likely'), 'Likely');
  assert.equal(statusLabel('unknown'), 'Normal');
  assert.equal(statusTone('likely'), 'error');
  assert.equal(statusTone('possible'), 'warning');
  assert.equal(shareWidth(42.5), '42.5%');
  assert.equal(shareWidth(140), '100%');
  assert.equal(shareWidth(-3), '0%');
  assert.equal(shareWidth(undefined), '0%');
  assert.equal(displayUrl('https://x.com/a/b?c=1'), '/a/b?c=1');
  assert.equal(displayUrl('https://x.com'), '/');
  assert.equal(displayUrl('not a url'), 'not a url');
});

test('pctChange / formatPct / positionChangeInfo', () => {
  assert.equal(pctChange(150, 100), 50);
  assert.equal(pctChange(50, 100), -50);
  assert.equal(pctChange(10, 0), null);
  assert.equal(formatPct(50), '+50.0%');
  assert.equal(formatPct(-12.34), '-12.3%');
  assert.equal(formatPct(null), '-');
  assert.deepEqual(positionChangeInfo(1.234), { text: '+1.2', direction: 'worse' });
  assert.deepEqual(positionChangeInfo(-2), { text: '-2.0', direction: 'better' });
  assert.deepEqual(positionChangeInfo(0.01), { text: '0.0', direction: 'none' });
  assert.deepEqual(positionChangeInfo(null), { text: '-', direction: 'none' });
});

test('previousSummary derives deltas from the server row', () => {
  const s = previousSummary({ totalImpressions: 200, totalClicks: 10, previous: { totalImpressions: 100, totalClicks: 20, positionChange: -0.5, leaderChanged: true, leaderUrl: '/b' } });
  assert.equal(s.impressionsPct, 100);
  assert.equal(s.clicksPct, -50);
  assert.equal(s.position.direction, 'better');
  assert.equal(s.leaderChanged, true);
  assert.equal(previousSummary({ totalImpressions: 5, previous: { totalImpressions: 0 } }).impressionsPct, null);
  assert.equal(previousSummary({}).leaderUrl, null);
});

test('csvRows', () => {
  const rows = csvRows([{ keyword: 'k', status: 'likely', pageCount: 2, pages: [{ url: '/a' }, { url: '/b' }], totalImpressions: 10, totalClicks: 1, position: 4.2, reason: 'r' }]);
  assert.equal(rows[0][0], 'Keyword');
  assert.deepEqual(rows[1], ['k', 'Likely', 2, '/a | /b', 10, 1, 4.2, 'r']);
});

test('custom range: invalid input never writes the URL; valid writes both dates', () => {
  const today = '2026-11-11';
  const first = resolveRangeChange({ selected: 'custom', draft: {}, today });
  assert.equal(first.customMode, true);
  assert.deepEqual(first.draft, customRangeDefaults(today));
  assert.equal(first.draft.to, '2026-11-08');
  assert.equal(first.write.range, 'custom');
  const bad = resolveRangeChange({ selected: 'custom', draft: { from: '2026-10-01', to: '' }, today });
  assert.equal(bad.write, null);
  assert.ok(bad.hint);
  assert.equal(resolveRangeChange({ selected: '3m', today }).write.range, '3m');
  assert.equal(validateCustomRange('2026-10-10', '2026-10-01', today).ok, false);
  assert.equal(validateCustomRange('2026-10-01', '2026-11-10', today).ok, false);
  assert.equal(validateCustomRange('2024-01-01', '2026-10-01', today).ok, false);
  assert.equal(validateCustomRange('2026-10-01', '2026-10-10', today).ok, true);
});

test('fetchCannibalization builds the view URL with bearer auth and normalised range', async () => {
  const { fetchCannibalization } = await import('./keywordCannibalizationApi.js');
  const { __setDeps } = await import('./keywordIntelApi.js');
  const calls = [];
  __setDeps({
    fetch: async (url, init) => { calls.push({ url, init }); return { status: 200, ok: true, json: async () => ({ rows: [] }) }; },
    getSessionToken: () => 'tok', clearSession: () => {}, origin: 'https://app.test',
  });
  await fetchCannibalization('p1', { range: 'custom', from: 'bad', to: '2026-10-01', limit: 25, offset: 25, status: 'likely', q: 'shoes' });
  assert.equal(calls[0].url, '/api/keywords/intel?view=cannibalization&projectId=p1&range=28d&limit=25&offset=25&q=shoes&status=likely');
  assert.equal(calls[0].init.headers.get('Authorization'), 'Bearer tok');
});

test('csvSafe neutralises formula injection in text cells only', async () => {
  const { csvSafe } = await import('./keywordCannibalizationModel.js');
  for (const bad of ['=SUM(A1)', '+1', '-1+2', '@cmd', '\tx', '\rx']) assert.equal(csvSafe(bad), `'${bad}`);
  assert.equal(csvSafe('normal'), 'normal');
  assert.equal(csvSafe(-5), -5); // numbers untouched
  assert.equal(csvSafe(''), '');
  const rows = csvRows([{ keyword: '=HYPERLINK("x")', status: 'likely', pageCount: 2, pages: [{ url: '+evil' }], totalImpressions: 10, totalClicks: 1, position: 4.2, reason: '-r' }]);
  assert.equal(rows[1][0], `'=HYPERLINK("x")`);
  assert.equal(rows[1][3], "'+evil");
  assert.equal(rows[1][7], "'-r");
  assert.equal(rows[1][4], 10);
});

test('statusChips and clampPage', async () => {
  const { statusChips, clampPage } = await import('./keywordCannibalizationModel.js');
  assert.deepEqual(statusChips({ all: 6, likely: 1, possible: 2, normal: 3 }).map((c) => [c.value, c.label, c.count]),
    [['all', 'All', 6], ['likely', 'Likely', 1], ['possible', 'Possible', 2], ['normal', 'Normal', 3]]);
  assert.equal(statusChips(undefined)[0].count, 0);
  assert.equal(clampPage(9, 60, true), 3);
  assert.equal(clampPage(2, 0, true), 1);
  assert.equal(clampPage(5, 60, false), 1);
});
