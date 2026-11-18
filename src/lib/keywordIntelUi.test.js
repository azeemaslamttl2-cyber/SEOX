import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RANGE_OPTIONS, rangeToParams, normalizeRange, readRangeFromSearch, writeRangeToSearch, describeSyncState, describeFilterEmpty,
  relevanceTone, relevanceLabel, formatLastSynced, formatMetric, lostStatusLabel, moduleLink, readCustomDatesFromSearch, effectiveCategory
} from './keywordIntelUi.js';

test('RANGE_OPTIONS lists all ranges with labels', () => {
  assert.deepEqual(RANGE_OPTIONS.map((o) => o.value), ['7d', '28d', '3m', '6m', '12m', 'custom']);
  assert.ok(RANGE_OPTIONS.every((o) => o.label));
});

test('normalizeRange defaults and validates', () => {
  assert.equal(normalizeRange(undefined), '28d');
  assert.equal(normalizeRange('bogus'), '28d');
  assert.equal(normalizeRange('12m'), '12m');
  assert.equal(normalizeRange('custom'), 'custom');
  assert.equal(readRangeFromSearch('?range=6m&x=1'), '6m');
  assert.equal(readRangeFromSearch('?range=zzz'), '28d');
  assert.equal(readRangeFromSearch(new URLSearchParams('range=3m')), '3m');
  assert.equal(writeRangeToSearch('?a=1&from=2026-01-01', '7d').toString(), 'a=1&range=7d');
  assert.equal(writeRangeToSearch('', 'custom', '2026-01-01', '2026-02-01').toString(), 'range=custom&from=2026-01-01&to=2026-02-01');
});

test('rangeToParams', () => {
  assert.deepEqual(rangeToParams('7d', '2026-01-01', '2026-01-02'), { range: '7d' });
  assert.deepEqual(rangeToParams('nope'), { range: '28d' });
  assert.deepEqual(rangeToParams('custom', '2026-01-01', '2026-01-31'), { range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(rangeToParams('custom', 'garbage', '2026-01-31'), { range: '28d' });
  assert.deepEqual(rangeToParams('custom'), { range: '28d' });
  assert.deepEqual(rangeToParams('custom', '2026-02-31', '2026-03-01'), { range: '28d' });
});

test('moduleLink uses the real routes and custom ranges', () => {
  assert.equal(moduleLink('new', { range: '7d' }), '/keywords/new?range=7d');
  assert.equal(moduleLink('low-hanging', {}), '/keywords/low-hanging?range=28d');
  assert.equal(moduleLink('lost', { range: 'custom', from: '2026-01-01', to: '2026-01-31' }), '/keywords/lost?range=custom&from=2026-01-01&to=2026-01-31');
  assert.equal(moduleLink('new', { range: '3m', from: '2026-01-01', to: '2026-01-31' }), '/keywords/new?range=3m');
});

test('describeSyncState branches are distinct', () => {
  const states = ['no_gsc', 'syncing', 'no_data', 'pending_classification', 'no_relevant', 'ready'];
  const out = states.map((s) => describeSyncState(s));
  assert.equal(new Set(out.map((o) => o.title)).size, 6);
  assert.deepEqual(out.map((o) => o.kind), states);
  assert.ok(out.every((o) => o.title && o.tone && 'body' in o));
  assert.equal(out[0].title, 'Search Console is not connected for this project');
  assert.equal(out[3].title, 'Classifying keywords…');
  assert.equal(out[4].title, 'No relevant keywords found for this period');
  const filter = describeFilterEmpty();
  assert.equal(filter.title, 'No keywords match your filters');
  assert.ok(!out.some((o) => o.title === filter.title));
});

test('never says no relevant keywords while syncing or pending', () => {
  for (const [state, opts] of [['syncing', {}], ['pending_classification', {}], ['no_data', { syncing: true }], ['no_relevant', { syncing: true }]]) {
    const d = describeSyncState(state, opts);
    assert.doesNotMatch(`${d.title} ${d.body}`, /no relevant keywords/i, state);
  }
  assert.equal(describeSyncState('no_relevant', { syncing: true }).kind, 'syncing');
  assert.match(describeSyncState('syncing', { lastSyncedAt: '2026-05-01T10:00:00Z' }).body, /Last synced/);
  assert.equal(describeSyncState('ready', { syncing: true }).kind, 'ready');
  for (const bad of [undefined, null, 'weird']) {
    assert.deepEqual(describeSyncState(bad), { kind: 'unknown', tone: 'muted', title: 'Loading status…', body: '' });
  }
});

test('relevanceTone and label mapping', () => {
  assert.equal(relevanceTone('highly_relevant'), 'success');
  assert.equal(relevanceTone('relevant'), 'info');
  assert.equal(relevanceTone('partially_relevant'), 'warning');
  assert.equal(relevanceTone('irrelevant'), 'error');
  assert.equal(relevanceTone('needs_review'), 'muted');
  assert.equal(relevanceTone(null), 'muted');
  assert.equal(relevanceLabel('highly_relevant'), 'Highly relevant');
  assert.equal(relevanceLabel('relevant'), 'Relevant');
  assert.equal(relevanceLabel('partially_relevant'), 'Partially relevant');
  assert.equal(relevanceLabel('irrelevant'), 'Irrelevant');
  assert.equal(relevanceLabel('needs_review'), 'Needs review');
  assert.equal(relevanceLabel(undefined), 'Needs review');
});

test('formatLastSynced uses Asia/Karachi by default', () => {
  assert.equal(formatLastSynced('2026-05-01T10:00:00Z'), '01 May 2026, 15:00');
  assert.equal(formatLastSynced('2026-05-01T10:00:00Z', 'UTC'), '01 May 2026, 10:00');
  assert.equal(formatLastSynced('2026-05-01T10:00:00Z', 'Not/AZone'), '01 May 2026, 15:00');
  assert.equal(formatLastSynced(null), 'Never synced');
  assert.equal(formatLastSynced('garbage'), 'Never synced');
});

test('formatMetric', () => {
  assert.equal(formatMetric('ctr', 3.456), '3.46%');
  assert.equal(formatMetric('ctr', 2.5), '2.5%');
  assert.equal(formatMetric('ctr', 0), '0.0%');
  assert.equal(formatMetric('position', 12.34), '12.3');
  assert.equal(formatMetric('position', 0), '—');
  assert.equal(formatMetric('clicks', 12345), '12,345');
  assert.equal(formatMetric('impressions', 1234567), '1,234,567');
  assert.equal(formatMetric('clicks', null), '—');
  assert.equal(formatMetric('clicks', 'abc'), '—');
});

test('lostStatusLabel', () => {
  assert.equal(lostStatusLabel('lost'), 'Lost');
  assert.equal(lostStatusLabel('declining'), 'Declining');
  assert.equal(lostStatusLabel(null), '—');
});

test('normalizeRange with arrays and garbage', () => {
  assert.equal(normalizeRange(['6m', '7d']), '6m');
  assert.equal(normalizeRange([]), '28d');
  assert.equal(normalizeRange(null), '28d');
  assert.equal(normalizeRange({}), '28d');
  assert.equal(normalizeRange(42), '28d');
});

test('custom dates read/write and stale params', () => {
  assert.deepEqual(readCustomDatesFromSearch('?from=2026-01-01&to=bad'), { from: '2026-01-01', to: null });
  assert.deepEqual(readCustomDatesFromSearch(''), { from: null, to: null });
  assert.equal(readRangeFromSearch('?range=custom'), '28d');
  assert.equal(readRangeFromSearch('?range=custom&from=2026-01-01&to=nope'), '28d');
  assert.equal(readRangeFromSearch('?range=custom&from=2026-01-01&to=2026-01-31'), 'custom');
  assert.equal(writeRangeToSearch('?from=2026-01-01&to=2026-01-31&a=1', '7d').toString(), 'a=1&range=7d');
  assert.equal(writeRangeToSearch('?from=2026-01-01&to=2026-01-31', 'custom', 'bad', '2026-01-31').toString(), 'range=28d');
});

test('moduleLink with invalid custom dates falls back to the default range', () => {
  assert.equal(moduleLink('lost', { range: 'custom', from: 'x', to: '2026-01-31' }), '/keywords/lost?range=28d');
  assert.equal(moduleLink('lost', { range: 'custom' }), '/keywords/lost?range=28d');
});

test('DEFAULT_TIMEZONE is shared with syncStatus', async () => {
  const { DEFAULT_TIMEZONE } = await import('./appTimezone.js');
  const sync = await import('../pages/sync/syncStatus.js');
  assert.equal(sync.DEFAULT_TIMEZONE, DEFAULT_TIMEZONE);
});

test('effectiveCategory: override wins over category', () => {
  assert.equal(effectiveCategory('irrelevant', 'relevant'), 'relevant');
  assert.equal(effectiveCategory('highly_relevant', 'irrelevant'), 'irrelevant');
  assert.equal(effectiveCategory('needs_review', null), 'needs_review');
  assert.equal(effectiveCategory('relevant', undefined), 'relevant');
  assert.equal(relevanceTone(effectiveCategory('irrelevant', 'relevant')), 'info');
});

import { safeHttpUrl } from './keywordIntelUi.js';

test('safeHttpUrl allows only http(s) URLs', () => {
  assert.equal(safeHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeHttpUrl(' http://example.com '), 'http://example.com');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'JaVaScRiPt:alert(1)', 'ftp://x.com', '/relative', 'example.com', '', null, undefined, 5]) {
    assert.equal(safeHttpUrl(bad), null, String(bad));
  }
});

test('describeSyncState: no_property explains what to do', async () => {
  const { describeSyncState } = await import('./keywordIntelUi.js');
  const s = describeSyncState('no_property');
  assert.equal(s.kind, 'no_property');
  assert.match(s.title, /not found in your Search Console/i);
  assert.match(s.body, /Add and verify/i);
});
