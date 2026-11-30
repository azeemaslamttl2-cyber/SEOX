import test from 'node:test';
import assert from 'node:assert/strict';
import { speedMetricStatus, speedMetricDisplay, scoreBand, parseMetricValue } from '../src/lib/speedMetrics.js';
import { buildSpeedResult } from '../src/lib/speedTestResult.js';
import { extractToolFindings } from '../functions/_lib/jira-eligible-sources.js';

const status = (metric, value) => speedMetricStatus({ metric, value });

test('stored reports (display strings only) get the right status for each metric', () => {
  assert.equal(status('LCP', '2.6 s'), 'needs-improvement');
  assert.equal(status('FCP', '1.5 s'), 'good');
  assert.equal(status('CLS', '0.007'), 'good');
  assert.equal(status('TBT', '1,150 ms'), 'poor');
  assert.equal(status('SI', '6.8 s'), 'poor');
  assert.equal(status('TTFB', 'Root document took 190 ms'), 'good');
});

test('band boundaries follow the Lighthouse / Core Web Vitals thresholds', () => {
  const cases = [
    ['LCP', '2.5 s', 'good'], ['LCP', '4.0 s', 'needs-improvement'], ['LCP', '4.1 s', 'poor'],
    ['FCP', '1.8 s', 'good'], ['FCP', '3.0 s', 'needs-improvement'], ['FCP', '3.1 s', 'poor'],
    ['CLS', '0.1', 'good'], ['CLS', '0.25', 'needs-improvement'], ['CLS', '0.26', 'poor'],
    ['TBT', '200 ms', 'good'], ['TBT', '600 ms', 'needs-improvement'], ['TBT', '610 ms', 'poor'],
    ['SI', '3.4 s', 'good'], ['SI', '5.8 s', 'needs-improvement'], ['SI', '5.9 s', 'poor'],
    ['TTFB', '800 ms', 'good'], ['TTFB', '1,800 ms', 'needs-improvement'], ['TTFB', '1,810 ms', 'poor'],
  ];
  for (const [metric, value, expected] of cases) assert.equal(status(metric, value), expected, `${metric} ${value}`);
});

test('a missing or unmeasured value is never shown as good', () => {
  assert.equal(status('LCP', '--'), null);
  assert.equal(status('LCP', undefined), null);
  assert.equal(status('NOPE', '1 s'), null);
  // TTFB filled from our own crawl timing (no PageSpeed audit) is not a measured TTFB
  assert.equal(speedMetricStatus({ metric: 'TTFB', value: '300 ms', source: 'crawl' }), null);
  assert.equal(speedMetricStatus({ metric: 'TTFB', value: '300 ms' }, { estimated: true }), null);
});

test('the measured number wins over the rounded display string', () => {
  assert.equal(speedMetricStatus({ metric: 'LCP', value: '2.5 s', numericValue: 2540 }), 'needs-improvement');
  assert.equal(parseMetricValue('1,150 ms'), 1150);
  assert.equal(parseMetricValue('6.8 s'), 6800);
});

test('TTFB is displayed as the time alone', () => {
  assert.equal(speedMetricDisplay({ metric: 'TTFB', value: 'Root document took 190 ms' }), '190 ms');
  assert.equal(speedMetricDisplay({ metric: 'LCP', value: '2.6 s' }), '2.6 s');
  assert.equal(speedMetricDisplay({ metric: 'TTFB', value: '--' }), '--');
});

test('overall score bands are unchanged: 90+ good, 50-89 needs improvement, below 50 poor', () => {
  assert.deepEqual([100, 90, 89, 67, 50, 49, 0].map(scoreBand),
    ['good', 'good', 'needs-improvement', 'needs-improvement', 'needs-improvement', 'poor', 'poor']);
});

const lhr = (score, audits) => ({ lighthouseResult: { categories: { performance: { score } }, audits } });
const audit = (displayValue, numericValue, score = 0.5) => ({ displayValue, numericValue, score });

test('a new speed result carries status and measured value, and keeps the same scores', () => {
  const mobile = lhr(0.67, {
    'largest-contentful-paint': audit('2.6 s', 2600, 0.88),
    'first-contentful-paint': audit('1.5 s', 1500, 0.96),
    'cumulative-layout-shift': audit('0.007', 0.007, 1),
    'total-blocking-time': audit('1,150 ms', 1150, 0.2),
    'speed-index': audit('6.8 s', 6800, 0.3),
    'server-response-time': audit('Root document took 190 ms', 190, 1),
  });
  const result = buildSpeedResult('https://example.com/', mobile, lhr(0.67, {}), { loadTime: 2500 });
  assert.equal(result.mobile.score, 67);
  assert.equal(result.desktop.score, 67);
  assert.deepEqual(result.cwv.map((m) => [m.metric, m.status, m.good]), [
    ['LCP', 'needs-improvement', false], ['FCP', 'good', true], ['CLS', 'good', true],
    ['TBT', 'poor', false], ['SI', 'poor', false], ['TTFB', 'good', true],
  ]);
  const empty = buildSpeedResult('https://example.com/', null, null, { loadTime: 300 });
  assert.ok(empty.cwv.every((m) => m.status === null && m.good === null), 'nothing is green by default');
});

test('Jira findings follow the same bands, including for reports saved with the old good flag', () => {
  const findings = extractToolFindings('speed', {
    url: 'https://example.com/',
    sections: [],
    cwv: [
      { metric: 'LCP', full: 'Largest Contentful Paint', value: '2.6 s', good: true },
      { metric: 'TBT', full: 'Total Blocking Time', value: '1,150 ms', good: true },
      { metric: 'FCP', full: 'First Contentful Paint', value: '1.5 s', good: true },
    ],
  });
  assert.deepEqual(findings.map((f) => [f.findingType, f.severity]).sort(), [
    ['core-web-vitals-lcp', 'warning'], ['core-web-vitals-tbt', 'error'],
  ]);
});
