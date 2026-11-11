import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DISPLAY_LIMIT, GSC_TAB_KINDS, isGscTab, tabFromKinds, cardsFromCounts, bucketSummary,
  rangeFromSearch, searchWithRange, cacheKey, tabRowsFromDashboard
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

test('cardsFromCounts shows zeros when counts missing and keeps all three cards', () => {
  const cards = cardsFromCounts(null, {});
  assert.equal(cards.length, 3);
  assert.deepEqual(cards.map((c) => c.count), [0, 0, 0]);
  assert.equal(cards[0].href, '/keywords/new?range=28d');
});

test('cardsFromCounts custom range carries from/to', () => {
  const cards = cardsFromCounts(counts, { range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  assert.equal(cards[1].href, '/keywords/low-hanging?range=custom&from=2026-01-01&to=2026-01-31');
});

test('tabFromKinds filters by kind and caps at 10', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ keyword: `k${i}`, kinds: i % 2 ? ['new'] : ['lost'] }));
  assert.equal(tabFromKinds(rows, 'new').length, 7);
  assert.ok(tabFromKinds(rows, 'new').every((r) => r.kinds.includes('new')));
  const many = Array.from({ length: 30 }, (_, i) => ({ keyword: `n${i}`, kinds: ['new'] }));
  assert.equal(tabFromKinds(many, 'new').length, DISPLAY_LIMIT);
  assert.deepEqual(tabFromKinds(undefined, 'new'), []);
  assert.deepEqual(tabFromKinds([{ keyword: 'x' }], 'new'), []);
});

test('tabRowsFromDashboard is the same filter on dashboard.top', () => {
  assert.equal(tabRowsFromDashboard({ top: [{ kinds: ['lost'] }, { kinds: ['new', 'lost'] }] }, 'lost').length, 2);
  assert.deepEqual(tabRowsFromDashboard(null, 'lost'), []);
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
