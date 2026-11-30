import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/pages/auditor/reports/LocalizationReport.jsx', import.meta.url), 'utf8');

test('a crawl without language data shows a dash and says why, never a count of zero', () => {
  for (const label of ['Pages with hreflang', 'Pages missing hreflang', 'Unique hreflangs', 'Hreflang clusters']) {
    assert.match(src, new RegExp(`label="${label}" value=\\{hreflangValue\\(`), label);
  }
  assert.match(src, /const hreflangValue = \(count\) => \(hasHreflangSignal \? count : "–"\);/);
  assert.match(src, /Run a new crawl to collect language data/);
});

test('the two boxes that could never hold data are gone', () => {
  assert.doesNotMatch(src, /Non-indexable pages declared as hreflang|Hreflang issues distribution/);
  assert.match(src, /title="Hreflang tags"/);
  assert.match(src, /title="HTML lang tags status"/);
});
