import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { periodTotals } from '../src/lib/gscTotals.js';

test('totals add up days; CTR and position are weighted by impressions', () => {
  const totals = periodTotals([
    { date: '2026-11-01', clicks: 1, impressions: 100, position: 10 },
    { date: '2026-11-02', clicks: 9, impressions: 900, position: 20 },
    { date: '2026-11-03', clicks: 0, impressions: 0, position: 0 },
  ]);
  assert.deepEqual(totals, { clicks: 10, impressions: 1000, ctr: 1, position: 19 });
});

test('no days means zeros, never NaN', () => {
  assert.deepEqual(periodTotals([]), { clicks: 0, impressions: 0, ctr: 0, position: 0 });
  assert.deepEqual(periodTotals(undefined), { clicks: 0, impressions: 0, ctr: 0, position: 0 });
});

test('the list and the detail view share one range, one metric selection and one total', () => {
  const src = fs.readFileSync(new URL('../src/semanticsx/components/BulkAnalysisPage.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /DETAIL_DATE_RANGE|DETAIL_ACTIVE_METRICS|activeDetailMetrics/);
  assert.equal((src.match(/periodTotals\(/g) || []).length, 2);
  assert.match(src, /<SiteDetailView[\s\S]*?dateRange=\{mainDateRange\}[\s\S]*?activeMetrics=\{activeMetrics\}/);
});
