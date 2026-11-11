import test from 'node:test';
import assert from 'node:assert/strict';
import {
  safeHttpUrl, listState, deltaView, metricsView, flagChips, syncLabel, gscNotice, performanceView, refreshOutcome, syncOutcome,
  articleLink, versionHistoryLink, isCurrentResponse, formatPosition, formatInt
} from './studioPublishedModel.js';

test('safeHttpUrl only allows http(s) links', () => {
  assert.equal(safeHttpUrl('https://blog.example.com/a'), 'https://blog.example.com/a');
  assert.equal(safeHttpUrl('http://x.test'), 'http://x.test/');
  assert.equal(safeHttpUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpUrl('data:text/html,hi'), null);
  assert.equal(safeHttpUrl(''), null);
  assert.equal(safeHttpUrl(null), null);
});

test('links point to the article detail and its versions tab', () => {
  assert.equal(articleLink('abc-1'), '/studio/articles/abc-1');
  assert.equal(versionHistoryLink('abc-1'), '/studio/articles/abc-1?tab=versions');
});

test('listState: honest empty / error / loading states', () => {
  assert.equal(listState({ projectId: '', loading: false, error: null, data: null }), 'no-project');
  assert.equal(listState({ projectId: 'p', loading: true, error: null, data: null }), 'loading');
  assert.equal(listState({ projectId: 'p', loading: false, error: 'boom', data: null }), 'error');
  assert.equal(listState({ projectId: 'p', loading: false, error: null, data: { rows: [] } }), 'empty');
  assert.equal(listState({ projectId: 'p', loading: false, error: 'late', data: { rows: [{ articleId: 'a' }] } }), 'ready');
});

test('deltaView: position improves when it goes down; null change shows nothing', () => {
  assert.deepEqual(deltaView(12), { text: '+12%', tone: 'success' });
  assert.deepEqual(deltaView(-30), { text: '-30%', tone: 'danger' });
  assert.deepEqual(deltaView(-1.5, { lowerIsBetter: true, unit: '' }), { text: '-1.5', tone: 'success' });
  assert.deepEqual(deltaView(2, { lowerIsBetter: true, unit: '' }), { text: '+2.0', tone: 'danger' });
  assert.deepEqual(deltaView(0), { text: '0%', tone: 'neutral' });
  assert.equal(deltaView(null), null);
});

test('metricsView: null metrics is "No data yet", never zeros; real zeros stay zeros', () => {
  assert.deepEqual(metricsView(null), { available: false, label: 'No data yet', period: null });
  const v = metricsView({ periodStart: '2026-10-12', periodEnd: '2026-11-08', clicks: 1234, impressions: 0, ctr: 0, position: 0, deltas: { clicksPct: -40, impressionsPct: null, ctr: -0.5, position: 1.2 } });
  assert.equal(v.available, true);
  assert.equal(v.clicks.value, '1,234');
  assert.deepEqual(v.clicks.delta, { text: '-40%', tone: 'danger' });
  assert.equal(v.impressions.value, '0');
  assert.equal(v.impressions.delta, null);
  assert.equal(v.ctr.value, '0.00%');
  assert.equal(v.position.value, '—'); // position 0 means "no data", not rank zero
  assert.equal(v.period, '2026-10-12 to 2026-11-08');
});

test('flagChips: not enough data, declining, new queries, refresh; no evaluation yet', () => {
  assert.deepEqual(flagChips(null), [{ label: 'Awaiting first sync', tone: 'neutral' }]);
  assert.deepEqual(flagChips({ insufficientData: true }), [{ label: 'Not enough data yet', tone: 'neutral' }]);
  const chips = flagChips({ insufficientData: false, declining: true, newQueryCount: 3, refreshRecommended: true });
  assert.deepEqual(chips.map((c) => c.label), ['Declining', '3 new queries', 'Refresh recommended']);
  assert.deepEqual(flagChips({ newQueryCount: 1 }).map((c) => c.label), ['1 new query']);
  assert.deepEqual(flagChips({ insufficientData: false }).map((c) => c.label), ['Stable']);
});

test('syncLabel / gscNotice are honest about a missing connection', () => {
  assert.equal(syncLabel(null, { connected: false }), 'Search Console not connected');
  assert.equal(syncLabel(null, { connected: true }), 'Never');
  assert.notEqual(syncLabel('2026-11-10T03:00:00.000Z', { connected: true }), 'Never');
  assert.match(gscNotice({ connected: false }), /not connected/i);
  assert.equal(gscNotice({ connected: true }), null);
});

test('performanceView: not synced shows no metrics; insufficient data is explicit; queries are formatted', () => {
  assert.equal(performanceView(null), null);
  const unsynced = performanceView({ synced: false, gsc: { connected: true }, history: [], latest: null, insufficientData: true });
  assert.equal(unsynced.synced, false);
  assert.equal(unsynced.latest.available, false);
  assert.equal(unsynced.notEnoughData, false); // nothing synced yet is a different state than "not enough data"
  const thin = performanceView({
    synced: true, gsc: { connected: true }, insufficientData: true, flags: { insufficientData: true, insufficientReasons: [{ code: 'recently_published', message: 'Live for 3 days.' }] },
    latest: { clicks: 1, impressions: 4, ctr: 25, position: 9.123, periodStart: '2026-10-12', periodEnd: '2026-11-08', queries: [{ query: 'a b', clicks: 1, impressions: 4, ctr: 25, position: 9.1 }] },
    history: [{ periodStart: '2026-10-12', periodEnd: '2026-11-08', clicks: 1, impressions: 4, ctr: 25, position: 9.1, syncedAt: '2026-11-10T03:00:00.000Z' }],
    newQueries: [], contentGaps: [], refresh: { recommended: false, reasons: [] }
  });
  assert.equal(thin.notEnoughData, true);
  assert.deepEqual(thin.notEnoughReasons, ['Live for 3 days.']);
  assert.equal(thin.topQueries[0].position, '9.1');
  assert.equal(thin.history[0].period, '2026-10-12 to 2026-11-08');
  const full = performanceView({
    synced: true, gsc: { connected: true }, insufficientData: false, flags: { insufficientData: false, declining: true, declines: [{ metric: 'impressions', changePct: -48 }] },
    latest: { clicks: 5, impressions: 100, ctr: 5, position: 4, queries: [] }, history: [], newQueries: [{ query: 'q', clicks: 0, impressions: 9, ctr: 0, position: 12 }],
    contentGaps: [{ query: 'q', impressions: 9, clicks: 0, position: 12 }], refresh: { recommended: true, reasons: [{ code: 'x', message: 'Impressions fell 48%.' }], requested: { at: '2026-11-11T00:00:00Z' } }
  });
  assert.equal(full.notEnoughData, false);
  assert.equal(full.declining, true);
  assert.equal(full.refresh.recommended, true);
  assert.equal(full.refresh.requestedAt, '2026-11-11T00:00:00Z');
  assert.equal(full.contentGaps[0].ctr, '—');
});

test('refreshOutcome / syncOutcome map API results to honest messages', () => {
  assert.equal(refreshOutcome({ queued: true, articleQueued: true }, null).tone, 'info');
  assert.equal(refreshOutcome({ queued: true, articleQueued: false, warning: 'w' }, null).message, 'w');
  const e409 = Object.assign(new Error('Only articles published through a connected CMS can be refreshed.'), { status: 409 });
  assert.deepEqual(refreshOutcome(null, e409), { ok: false, tone: 'warning', message: e409.message });
  assert.equal(refreshOutcome(null, Object.assign(new Error('x'), { status: 500 })).tone, 'danger');
  assert.equal(syncOutcome({ queued: true }, null).ok, true);
  assert.equal(syncOutcome(null, Object.assign(new Error('no gsc'), { status: 409 })).tone, 'warning');
});

test('isCurrentResponse guards against stale responses and formatting helpers handle nulls', () => {
  assert.equal(isCurrentResponse({ seq: 2, current: 2, key: 'p', currentKey: 'p' }), true);
  assert.equal(isCurrentResponse({ seq: 1, current: 2, key: 'p', currentKey: 'p' }), false);
  assert.equal(isCurrentResponse({ seq: 2, current: 2, key: 'p', currentKey: 'q' }), false);
  assert.equal(formatInt(null), '—');
  assert.equal(formatPosition(0), '—');
});
