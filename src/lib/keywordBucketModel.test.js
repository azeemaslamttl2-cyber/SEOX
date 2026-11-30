import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GSC_TAB_KINDS, isGscTab, cardsFromCounts, bucketSummary, shouldShowModuleLinks, customRangeStatus, rangeSelection,
  columnsForTab, rowDisplay, emptyTabTitle, rangeFromSearch, searchWithRange, cacheKey, bucketPaging, bucketListKey
} from './keywordBucketModel.js';

const counts = { new: 41, lowHanging: 1, lost: 2, declining: 3, lostTotal: 5, totalRelevant: 120, highlyRelevant: 30, branded: 10, nonBranded: 110 };

test('cardsFromCounts uses counts (lostTotal for lost), not list lengths, and hides nothing', () => {
  const cards = cardsFromCounts(counts, { range: '3m' });
  assert.deepEqual(cards.map((c) => [c.kind, c.count]), [['new', 41], ['low-hanging', 1], ['lost', 5]]);
  assert.equal(cards[0].title, 'New Keywords (41)');
  assert.equal(cards[1].title, 'Low Hanging Keywords (1)');
  assert.equal(cards[2].title, 'Lost Keywords (5)');
  assert.equal(cards[0].href, '/keywords/new?range=3m');
  assert.equal(cards[2].href, '/keywords/lost?range=3m');
  assert.match(cards[0].ariaLabel, /41/);
});

test('cardsFromCounts shows a dash when counts are absent, numbers (incl. 0) when present', () => {
  const cards = cardsFromCounts(null, {});
  assert.equal(cards.length, 3);
  assert.deepEqual(cards.map((c) => c.count), ['—', '—', '—']);
  assert.equal(cards[0].title, 'New Keywords (—)');
  assert.deepEqual(cardsFromCounts({ new: 0, lowHanging: 0, lostTotal: 0 }, {}).map((c) => c.count), [0, 0, 0]);
  assert.equal(cardsFromCounts({ new: 4 }, {})[1].count, '—');
  assert.equal(cards[0].href, '/keywords/new?range=28d');
});

test('cardsFromCounts custom range carries from/to', () => {
  const cards = cardsFromCounts(counts, { range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  assert.equal(cards[1].href, '/keywords/low-hanging?range=custom&from=2026-01-01&to=2026-01-31');
});

test('isGscTab and GSC_TAB_KINDS', () => {
  assert.deepEqual(GSC_TAB_KINDS, ['new', 'low-hanging', 'lost']);
  assert.ok(isGscTab('lost'));
  assert.ok(!isGscTab('ai'));
  assert.ok(!isGscTab('saved'));
});

test('bucketSummary derives stats and prefers relevantTotals with a label', () => {
  const s = bucketSummary({
    counts, totals: { clicks: 900, impressions: 9000, scope: 'all' }, relevantTotals: { clicks: 500, impressions: 5000 },
    lastSyncedAt: '2026-11-10T10:00:00Z'
  });
  assert.equal(s.totalRelevant, 120);
  assert.equal(s.highlyRelevant, 30);
  assert.equal(s.new, 41);
  assert.equal(s.lowHanging, 1);
  assert.equal(s.lost, 5);
  assert.equal(s.branded, 10);
  assert.equal(s.nonBranded, 110);
  assert.equal(s.clicks, 500);
  assert.equal(s.impressions, 5000);
  assert.equal(s.totalsLabel, 'Relevant keywords');
  assert.equal(s.lastSyncedAt, '2026-11-10T10:00:00Z');
});

test('bucketSummary falls back to totals, then to zeros', () => {
  const s = bucketSummary({ counts, totals: { clicks: 9, impressions: 90 } });
  assert.equal(s.clicks, 9);
  assert.equal(s.totalsLabel, 'All keywords');
  const z = bucketSummary(null);
  assert.equal(z.totalRelevant, 0);
  assert.equal(z.clicks, 0);
  assert.equal(z.lastSyncedAt, null);
});

test('rangeFromSearch defaults to 28d and reads custom from/to', () => {
  assert.deepEqual(rangeFromSearch(''), { range: '28d', from: '', to: '' });
  assert.deepEqual(rangeFromSearch('?range=bogus'), { range: '28d', from: '', to: '' });
  assert.deepEqual(rangeFromSearch('?range=custom&from=2026-01-01&to=2026-01-31'), { range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(rangeFromSearch('?range=7d&from=2026-01-01'), { range: '7d', from: '', to: '' });
});

test('searchWithRange preserves other params and drops from/to for presets', () => {
  assert.equal(searchWithRange('?tab=x&range=custom&from=2026-01-01&to=2026-01-02', { range: '3m' }), '?tab=x&range=3m');
  assert.equal(searchWithRange('', { range: 'custom', from: '2026-01-01', to: '2026-01-31' }), '?range=custom&from=2026-01-01&to=2026-01-31');
});

test('cacheKey separates project, range and kind', () => {
  const a = cacheKey('1', { range: '28d' }, 'new');
  assert.notEqual(a, cacheKey('2', { range: '28d' }, 'new'));
  assert.notEqual(a, cacheKey('1', { range: '3m' }, 'new'));
  assert.notEqual(a, cacheKey('1', { range: '28d' }, 'lost'));
  assert.equal(cacheKey('1', { range: '7d', from: 'x', to: 'y' }, 'new'), cacheKey('1', { range: '7d' }, 'new'));
});

test('shouldShowModuleLinks', () => {
  assert.equal(shouldShowModuleLinks('ready', true), true);
  for (const st of ['syncing', 'pending_classification', 'no_relevant', undefined, null]) assert.equal(shouldShowModuleLinks(st, true), true);
  assert.equal(shouldShowModuleLinks('no_gsc', true), false);
  assert.equal(shouldShowModuleLinks('no_data', true), false);
  assert.equal(shouldShowModuleLinks('ready', false), false);
});

test('customRangeStatus validates order, ISO days and the 3 day lag', () => {
  const today = '2026-11-11';
  assert.equal(customRangeStatus({ from: '', to: '' }, today).valid, false);
  assert.equal(customRangeStatus({ from: '2026-01-01', to: '' }, today).valid, false);
  assert.equal(customRangeStatus({ from: '2026-02-01', to: '2026-01-01' }, today).valid, false);
  assert.equal(customRangeStatus({ from: '2026-01-01', to: '2026-11-09' }, today).valid, false);
  assert.equal(customRangeStatus({ from: '2026-01-01', to: '2026-11-08' }, today).valid, true);
});

test('rangeSelection: custom with empty dates keeps inputs visible and writes nothing', () => {
  const r = rangeSelection('custom', { from: '', to: '' }, '2026-11-11');
  assert.equal(r.customMode, true);
  assert.equal(r.write, null);
  assert.ok(r.hint);
  assert.deepEqual(rangeSelection('custom', { from: '2026-01-01', to: '2026-01-31' }, '2026-11-11').write, { range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(rangeSelection('3m', { from: 'x', to: 'y' }, '2026-11-11'), { customMode: false, write: { range: '3m' } });
});

test('columnsForTab and rowDisplay per tab', () => {
  assert.ok(columnsForTab('new').includes('firstObserved'));
  assert.ok(!columnsForTab('low-hanging').includes('firstObserved'));
  assert.ok(columnsForTab('lost').includes('status'));
  const lost = rowDisplay('lost', { clicks: 0, impressions: 5, prevClicks: 9, prevImpressions: 90, prevCtr: 10, prevPosition: 3, lostStatus: 'declining', prevTopPage: '/a', topPage: '/b', lastSeenDate: '2026-10-01' });
  assert.deepEqual([lost.clicks, lost.impressions, lost.ctr, lost.position, lost.currentImpressions, lost.landingPage, lost.lastObserved], [9, 90, 10, 3, 5, '/a', '2026-10-01']);
  assert.equal(rowDisplay('lost', { lostStatus: 'lost', impressions: 0, topPage: '/b' }).landingPage, '/b');
  assert.equal(rowDisplay('lost', { lostStatus: 'lost', impressions: 0 }).currentImpressions, null);
  const n = rowDisplay('new', { clicks: 3, impressions: 4, topPage: '/n', firstObserved: '2026-10-20', prevClicks: 99 });
  assert.deepEqual([n.clicks, n.impressions, n.landingPage, n.firstObserved], [3, 4, '/n', '2026-10-20']);
});

test('emptyTabTitle is tab specific', () => {
  assert.equal(emptyTabTitle('new'), 'No new keywords in this period');
  assert.equal(emptyTabTitle('low-hanging'), 'No low hanging keywords in this period');
  assert.equal(emptyTabTitle('lost'), 'No lost keywords in this period');
});

test('module links still render with dashes when the dashboard request errored (no data)', () => {
  assert.equal(shouldShowModuleLinks(undefined, true), true);
  const cards = cardsFromCounts(undefined, { range: '28d' });
  assert.equal(cards.length, 3);
  assert.ok(cards.every((c) => c.title.endsWith('(—)') && c.href.startsWith('/keywords/')));
});

test('shouldPollDashboard: poll only while the server is still building the dataset', async () => {
  const { shouldPollDashboard, POLL_MS } = await import('./keywordBucketModel.js');
  assert.equal(shouldPollDashboard({ syncState: 'syncing' }), true);
  assert.equal(shouldPollDashboard({ syncState: 'pending_classification' }), true);
  assert.equal(shouldPollDashboard({ syncState: 'ready', syncing: true }), true);
  assert.equal(shouldPollDashboard({ syncState: 'ready', syncing: false }), false);
  for (const s of ['no_gsc', 'no_data', 'no_relevant']) assert.equal(shouldPollDashboard({ syncState: s }), false);
  assert.equal(shouldPollDashboard(null), false);
  assert.ok(POLL_MS >= 3000 && POLL_MS <= 15000, "poll fast while the first sync runs");
});

test('tabCountText: never shows a misleading 0 while the first sync is still running', async () => {
  const { tabCountText } = await import('./keywordBucketModel.js');
  const counts = { new: 4, lowHanging: 0, lostTotal: 2 };
  assert.equal(tabCountText({ syncState: 'ready', counts }, 'new'), 4);
  assert.equal(tabCountText({ syncState: 'ready', counts }, 'low-hanging'), 0);
  assert.equal(tabCountText({ syncState: 'ready', counts }, 'lost'), 2);
  assert.equal(tabCountText({ syncState: 'syncing', counts: { new: 0, lowHanging: 0, lostTotal: 0 } }, 'new'), '--');
  assert.equal(tabCountText({ syncState: 'no_gsc', counts }, 'new'), '--');
  assert.equal(tabCountText(null, 'new'), '--');
});

test('each bucket tab keeps its own page and page size; a new project or range starts at page 1', () => {
  const state = { pages: { 'p1|28d||': { new: 3, lost: 2 } }, sizes: { new: 50 } };
  const at = (scope, tab, defaultLimit) => bucketPaging(state, scope, tab, defaultLimit);
  assert.deepEqual(at('p1|28d||', 'new'), { page: 3, pageSize: 50 });
  assert.deepEqual(at('p1|28d||', 'lost'), { page: 2, pageSize: 10 });
  assert.deepEqual(at('p1|28d||', 'low-hanging', 25), { page: 1, pageSize: 25 });
  assert.deepEqual(at('p1|7d||', 'new'), { page: 1, pageSize: 50 });
});

test('bucket list cache key changes with page, page size, count and sync time', () => {
  const base = { scope: 'p1|28d||', tab: 'new', page: 1, pageSize: 10, count: 41, lastSyncedAt: 't1' };
  const key = bucketListKey(base);
  for (const over of [{ page: 2 }, { pageSize: 25 }, { count: 42 }, { lastSyncedAt: 't2' }, { tab: 'lost' }]) {
    assert.notEqual(bucketListKey({ ...base, ...over }), key);
  }
  assert.equal(bucketListKey({ ...base }), key);
});

