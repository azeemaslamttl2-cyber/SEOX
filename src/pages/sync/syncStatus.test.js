import test from 'node:test';
import assert from 'node:assert/strict';
import { describeModuleFrequencies,
  statusLabel, statusTone, statusInfo, formatNextRun, describeFrequency, deriveRowState, describeSourceSummary, describeSourceCell
} from './syncStatus.js';

const TONES = ['success', 'warning', 'error', 'muted', 'info'];

test('run statuses map to label and tone, never green for failures', () => {
  assert.deepEqual(statusInfo('completed'), { label: 'Completed', tone: 'success' });
  assert.equal(statusTone('completed_with_errors'), 'warning');
  assert.equal(statusTone('failed'), 'error');
  assert.equal(statusTone('running'), 'info');
  assert.match(statusLabel('completed_with_errors'), /errors/i);
});

test('derived states map', () => {
  assert.equal(statusTone('disabled'), 'muted');
  assert.equal(statusTone('scheduled'), 'info');
  assert.equal(statusTone('paused'), 'warning');
  assert.equal(statusTone('resuming'), 'info');
  assert.equal(statusTone('needs_reauth'), 'error');
  assert.equal(statusTone('warning'), 'warning');
  assert.equal(statusTone('skipped'), 'warning');
  for (const s of ['running', 'completed', 'completed_with_errors', 'failed', 'disabled', 'scheduled', 'paused', 'resuming', 'needs_reauth', 'warning', 'nope', null]) {
    assert.ok(TONES.includes(statusTone(s)));
    assert.ok(statusLabel(s));
  }
  assert.deepEqual(statusInfo('bogus'), { label: 'Unknown', tone: 'muted' });
});

test('formatNextRun uses Asia/Karachi by default and honours timezone', () => {
  assert.equal(formatNextRun('2026-11-10T09:30:00.000Z'), '10 Nov 2026, 14:30');
  assert.equal(formatNextRun('2026-11-10T09:30:00.000Z', 'Asia/Karachi'), '10 Nov 2026, 14:30');
  assert.equal(formatNextRun('2026-11-10T09:30:00.000Z', 'UTC'), '10 Nov 2026, 09:30');
  assert.equal(formatNextRun('2026-11-10T09:30:00.000Z', 'Not/AZone'), '10 Nov 2026, 14:30');
  assert.equal(formatNextRun(null), '—');
  assert.equal(formatNextRun('garbage'), '—');
});

test('describeFrequency', () => {
  assert.equal(describeFrequency({ frequency: '1h' }), 'Every hour');
  assert.equal(describeFrequency({ frequency: '3h' }), 'Every 3 hours');
  assert.equal(describeFrequency({ frequency: '6h' }), 'Every 6 hours');
  assert.equal(describeFrequency({ frequency: '12h' }), 'Every 12 hours');
  assert.equal(describeFrequency({ frequency: 'daily' }), 'Daily');
  assert.equal(describeFrequency({ frequency: '2d' }), 'Every 2 days');
  assert.equal(describeFrequency({ frequency: 'weekly' }), 'Weekly');
  assert.equal(describeFrequency({ frequency: 'monthly' }), 'Monthly');
  assert.equal(describeFrequency({ frequency: 'custom', customIntervalMinutes: 90 }), 'Every 90 min');
  assert.equal(describeFrequency({ frequency: 'custom', custom_interval_minutes: 120 }), 'Every 2 hours');
  assert.equal(describeFrequency({ frequency: 'custom', customIntervalMinutes: 1440 }), 'Every 1 day');
  assert.equal(describeFrequency({ frequency: 'custom' }), 'Custom');
  assert.equal(describeFrequency(null), '—');
});

test('deriveRowState', () => {
  assert.equal(deriveRowState({ enabled: 0 }), 'disabled');
  assert.equal(deriveRowState({ enabled: 0, paused_reason: 'Paused by user' }), 'paused');
  assert.equal(deriveRowState({ enabled: 1, last_run_status: 'running' }), 'running');
  assert.equal(deriveRowState({ enabled: 1, resuming: true, last_run_status: 'completed' }), 'resuming');
  assert.equal(deriveRowState({ enabled: 1, last_run_status: 'failed' }), 'failed');
  assert.equal(deriveRowState({ enabled: 1, last_run_status: 'completed' }), 'completed');
  assert.equal(deriveRowState({ enabled: 1 }), 'scheduled');
  assert.equal(deriveRowState({ enabled: 1, last_run_status: 'needs_reauth' }), 'needs_reauth');
});

test('describeSourceSummary never reports skipped/warnings as ok', () => {
  assert.deepEqual(describeSourceSummary({ status: 'completed' }), { label: 'Completed', tone: 'success', note: null });
  const dl = describeSourceSummary({ status: 'completed', summary: { skipped: 'deadline' } });
  assert.equal(dl.tone, 'warning');
  assert.match(dl.note, /time limit/i);
  const rb = describeSourceSummary({ status: 'completed', summary: { warnings: ['robots_unavailable'] } });
  assert.equal(rb.tone, 'warning');
  assert.match(rb.note, /robots\.txt/i);
  const nc = describeSourceSummary({ status: 'skipped', summary: { skipped: 'not_connected' } });
  assert.notEqual(nc.tone, 'success');
  assert.match(nc.note, /not connected/i);
  const ng = describeSourceSummary({ status: 'skipped', summary: { skipped: 'no_gsc_data' } });
  assert.equal(ng.tone, 'warning');
  assert.match(ng.note, /no search console data/i);
  assert.equal(describeSourceCell([{ source: 'keywords', status: 'skipped', summary: { skipped: 'no_gsc_data' } }], ['keywords'], true).label, 'No Search Console data yet');
  assert.equal(describeSourceSummary({ status: 'failed' }).tone, 'error');
  assert.equal(describeSourceSummary({ status: 'needs_reauth' }).tone, 'error');
  assert.equal(describeSourceSummary({ status: 'completed', summary: { hasMore: true } }).tone, 'warning');
});

test('describeSourceCell per-source derivation', () => {
  const cell = (src, enabled = true) => describeSourceCell(src, 'gsc', enabled);
  assert.equal(cell([{ source: 'gsc', status: 'completed' }]).tone, 'success');
  assert.equal(cell([{ source: 'gsc', status: 'failed' }]).tone, 'error');
  assert.equal(cell([{ source: 'gsc', status: 'needs_reauth' }]).tone, 'error');
  const dl = cell([{ source: 'gsc', status: 'skipped', summary: { skipped: 'deadline' } }]);
  assert.equal(dl.tone, 'warning');
  assert.equal(dl.label, 'Skipped: time budget');
  const nc = cell([{ source: 'gsc', status: 'skipped', summary: { skipped: 'not_connected' } }]);
  assert.equal(nc.tone, 'warning');
  assert.equal(nc.label, 'Not connected');
  const rb = cell([{ source: 'gsc', status: 'completed', summary: { warnings: ['robots_unavailable'] } }]);
  assert.equal(rb.tone, 'warning');
  assert.equal(rb.label, 'Robots.txt unavailable');
  const none = cell([]);
  assert.equal(none.label, 'Not run yet');
  assert.equal(none.tone, 'info');
  assert.equal(cell([], false).tone, 'muted');
  assert.equal(describeSourceCell([{ source: 'pagespeed', status: 'completed' }], 'gsc', true).label, 'Not run yet');
  assert.equal(describeSourceCell([{ source: 'pagespeed', status: 'completed' }, { source: 'x', status: 'failed' }], ['pagespeed', 'x'], true).tone, 'error');
});

import { isRunStale, isQueueWatchOver } from './syncStatus.js';
test('isRunStale age rule', () => {
  const now = Date.parse('2026-11-10T12:00:00Z');
  const run = (min, status = 'running') => ({ status, started_at: new Date(now - min * 60000).toISOString() });
  assert.equal(isRunStale(run(19), now), false);
  assert.equal(isRunStale(run(21), now), true);
  assert.equal(isRunStale(run(21, 'completed'), now), false);
  assert.equal(isRunStale({ status: 'running' }, now), false);
  assert.equal(isRunStale({ status: 'running', started_at: 'junk' }, now), false);
  assert.equal(isRunStale(null, now), false);
});
test('isQueueWatchOver uses run ids', () => {
  assert.equal(isQueueWatchOver({ baselineRunId: 5, latest: { id: 6, status: 'completed' }, elapsedMs: 1000 }), true);
  assert.equal(isQueueWatchOver({ baselineRunId: 5, latest: { id: 5, status: 'completed' }, elapsedMs: 1000 }), false);
  assert.equal(isQueueWatchOver({ baselineRunId: 5, latest: { id: 5, status: 'running' }, elapsedMs: 1000 }), true);
  assert.equal(isQueueWatchOver({ baselineRunId: null, latest: null, elapsedMs: 1000 }), false);
  assert.equal(isQueueWatchOver({ baselineRunId: 5, latest: { id: 5, status: 'completed' }, elapsedMs: 60000 }), true);
});

import { isRowResumingNote, pollIntervalMs, pickLatestSource } from './syncStatus.js';

test('resuming never hides a failed or errored last run; plain resuming stays resuming', () => {
  assert.equal(deriveRowState({ enabled: true, resuming: true, last_run_status: 'completed' }), 'resuming');
  assert.equal(deriveRowState({ enabled: true, resuming: true, last_run_status: 'failed' }), 'failed');
  assert.equal(deriveRowState({ enabled: true, resuming: true, last_run_status: 'completed_with_errors' }), 'completed_with_errors');
  assert.equal(deriveRowState({ enabled: true, resuming: true, last_run_status: 'running' }), 'running');
  assert.equal(isRowResumingNote({ enabled: true, resuming: true, last_run_status: 'failed' }), true);
  assert.equal(isRowResumingNote({ enabled: true, resuming: true, last_run_status: 'completed' }), false);
  assert.equal(isRowResumingNote({ enabled: true, resuming: false, last_run_status: 'failed' }), false);
});

test('polling: fast only while running, slow while merely resuming, none otherwise', () => {
  assert.equal(pollIntervalMs({ running: true, resuming: true }, { runningMs: 5000 }), 5000);
  assert.equal(pollIntervalMs({ running: false, resuming: true }, { runningMs: 5000, resumingMs: 60000 }), 60000);
  assert.ok(pollIntervalMs({ running: false, resuming: true }, { runningMs: 5000 }) >= 30000);
  assert.equal(pollIntervalMs({ running: false, resuming: false }, { runningMs: 5000 }), null);
});

test('latest-per-source: cell picks each key independently and carries its own timestamp', () => {
  const latest = [
    { source: 'gsc', status: 'completed', summary: {}, started_at: '2026-11-10T01:00:00.000Z' },
    { source: 'crawl', status: 'completed', summary: { hasMore: true }, started_at: '2026-11-10T09:00:00.000Z' }
  ];
  assert.equal(pickLatestSource(latest, 'gsc').started_at, '2026-11-10T01:00:00.000Z');
  assert.equal(pickLatestSource(latest, 'pagespeed'), null);
  const gsc = describeSourceCell(latest, ['gsc'], true);
  assert.equal(gsc.tone, 'success');
  assert.equal(gsc.at, '2026-11-10T01:00:00.000Z');
  assert.equal(describeSourceCell(latest, ['crawl'], true).tone, 'warning');
});

test('unconfigured PageSpeed gets a plain-language label', () => {
  const src = { status: 'skipped', summary: { skipped: 'not_configured' } };
  assert.equal(describeSourceSummary(src).label, 'PageSpeed API key not configured');
  assert.equal(describeSourceSummary(src).tone, 'warning');
  assert.equal(describeSourceCell([{ source: 'pagespeed', ...src }], ['pagespeed'], true).label, 'Not configured');
});

test('describeSourceSummary explains keyword aiStopped / contextThin / needsReview in plain language', () => {
  const d = describeSourceSummary({ status: 'completed', summary: { aiStopped: 'error', contextThin: true, needsReview: 12 } });
  assert.equal(d.tone, 'warning');
  assert.match(d.note, /AI scoring stopped/);
  assert.match(d.note, /thin/);
  assert.match(d.note, /12 keywords are waiting for review/);
  assert.equal(describeSourceSummary({ status: 'completed', summary: { needsReview: 0, contextThin: false } }).tone, 'success');
  assert.equal(describeSourceCell([{ source: 'keywords', status: 'failed' }], ['keywords'], true).tone, 'error');
});

test('needsReview and contextThin alone are info-tone; aiStopped, hasMore, skips and save failures stay warnings', () => {
  const info = describeSourceSummary({ status: 'completed', summary: { needsReview: 12, contextThin: true } });
  assert.equal(info.tone, 'info');
  assert.match(info.note, /12 keywords are waiting for review/);
  assert.equal(describeSourceSummary({ status: 'completed', summary: { contextThin: true } }).tone, 'info');
  for (const summary of [{ aiStopped: 'error' }, { progressSaveFailed: true }, { hasMore: true }, { skipped: 'no_gsc_data' }, { needsReview: 3, hasMore: true }]) {
    assert.equal(describeSourceSummary({ status: 'completed', summary }).tone, 'warning', JSON.stringify(summary));
  }
});

test('dashboard frequency reads "Set per module" only when switched-on modules differ', () => {
  const m = (frequency, enabled = true) => ({ enabled, frequency });
  assert.equal(describeModuleFrequencies({ frequency: 'daily', modules: [m('weekly'), m('weekly')] }), 'Weekly');
  assert.equal(describeModuleFrequencies({ frequency: 'daily', modules: [m('weekly'), m('monthly')] }), 'Set per module');
  assert.equal(describeModuleFrequencies({ frequency: 'daily', modules: { a: m('weekly'), b: m('1h', false) } }), 'Weekly');
  assert.equal(describeModuleFrequencies({ frequency: 'daily', modules: [] }), 'Daily');
});
