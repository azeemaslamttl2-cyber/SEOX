import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gscEndDate, localIsoDate } from '../src/lib/gscDateRange.js';

const range = (days, now) => {
  const end = gscEndDate(now);
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  return [localIsoDate(start), localIsoDate(end)];
};

test('the range ends two days ago, whatever the time of day', () => {
  for (const hour of [0, 3, 12, 23]) {
    const now = new Date(2026, 10, 30, hour, 30);
    assert.deepEqual(range(90, now), ['2026-08-31', '2026-11-28'], `hour ${hour}`);
  }
});

test('both date formats in use give the same calendar day', () => {
  // GSC Insights formats with toISOString, Bulk Analysis with localIsoDate
  const end = gscEndDate(new Date(2026, 10, 30, 1, 0));
  assert.equal(end.toISOString().slice(0, 10), localIsoDate(end));
});

test('GSC Insights and Bulk Analysis share the rule', () => {
  const insights = fs.readFileSync(new URL('../src/context/GscInsightsContext.jsx', import.meta.url), 'utf8');
  const bulk = fs.readFileSync(new URL('../src/semanticsx/components/BulkAnalysisPage.jsx', import.meta.url), 'utf8');
  assert.match(insights, /const currentEnd = useMemo\(\(\) => gscEndDate\(\)/);
  assert.equal((bulk.match(/const end = gscEndDate\(\);/g) || []).length, 2);
  assert.equal((bulk.match(/const formatDate = localIsoDate;/g) || []).length, 2);
  assert.doesNotMatch(bulk, /toISOString\(\)\.split\('T'\)\[0\]/);
});
