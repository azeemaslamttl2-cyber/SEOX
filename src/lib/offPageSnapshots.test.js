import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBacklinkCleanerSnapshot, buildBacklinkIndexerSnapshot } from './offPageSnapshots.js';

const row = (i, over = {}) => ({ id: `r${i}`, domain: `site${i}.example.${i % 2 ? 'xyz' : 'com'}`, url: `https://site${i}.example.com/page-${i}`, dr: i % 70, category: 'Blog', title: 't', status: '200', issues: 'Clean', ...over });

test('cleaner snapshot: counts come from the rows, the sample is flagged-only, lowest authority first, and capped', () => {
  const rows = [
    ...Array.from({ length: 10 }, (_, i) => row(i + 1)),
    ...Array.from({ length: 100 }, (_, i) => row(i + 11, { issues: i % 2 ? 'Spammy TLD' : 'Low Authority', dr: i % 19 })),
  ];
  const s = buildBacklinkCleanerSnapshot(rows, 'links.csv - 110 rows', '2026-11-18T10:00:00.000Z');
  assert.equal(s.totalLinks, 110);
  assert.equal(s.clean, 10);
  assert.equal(s.flagged, 100);
  assert.equal(s.issueBreakdown['Spammy TLD'], 50);
  assert.equal(s.issueBreakdown.Clean, 10);
  assert.equal(s.flaggedSample.length, 60);
  assert.equal(s.sampleIsPartial, true);
  assert.ok(s.flaggedSample.every((r) => r.issues !== 'Clean'));
  assert.ok(s.flaggedSample[0].dr <= s.flaggedSample[59].dr);
  assert.equal(Object.values(s.drDistribution).reduce((a, b) => a + b, 0), 110);
  assert.ok(Object.keys(s.tldBreakdown).length <= 10);
  assert.equal(s.source, 'links.csv - 110 rows');
  assert.ok(JSON.stringify(s).length < 20000, 'snapshot stays small enough for project_data');
});

test('cleaner snapshot: nothing to save for an empty list; a small list is not marked partial', () => {
  assert.equal(buildBacklinkCleanerSnapshot([], 'x'), null);
  assert.equal(buildBacklinkCleanerSnapshot(undefined, 'x'), null);
  const s = buildBacklinkCleanerSnapshot([row(1, { issues: 'HTTP Error', dr: 5 }), row(2)], 'f');
  assert.equal(s.sampleIsPartial, false);
  assert.equal(s.avgDR, Math.round((5 + 2) / 2));
});

test('indexer snapshot: records submissions, never the IndexNow key, and says it cannot confirm indexing', () => {
  const links = [
    { url: 'https://a.example.com/1', service: 'Google Ping', href: 'https://x?key=SECRET-KEY-123' },
    { url: 'https://a.example.com/1', service: 'Bing Ping', href: 'https://y' },
    { url: 'https://b.example.com/2', service: 'Bing Ping', href: 'https://z' },
  ];
  const s = buildBacklinkIndexerSnapshot({
    urls: ['https://a.example.com/1', 'https://b.example.com/2'], invalidUrls: ['nope'],
    services: ['Google Ping', 'Bing Ping', 'IndexNow'], enabledServices: ['Google Ping', 'Bing Ping'],
    indexNowKeyProvided: false, pingLinks: links, opened: 2, googleSubmitted: 1,
  }, '2026-11-18T10:00:00.000Z');
  assert.equal(s.urlsSubmitted, 2);
  assert.equal(s.invalidUrlCount, 1);
  assert.equal(s.distinctDomains, 2);
  assert.deepEqual(s.servicesDisabled, ['IndexNow']);
  assert.deepEqual(s.pingLinksPerService, { 'Google Ping': 1, 'Bing Ping': 2 });
  assert.equal(s.pingLinksGenerated, 3);
  assert.equal(s.pingLinksOpened, 2);
  assert.equal(s.googleApiSubmissions, 1);
  assert.equal(s.indexNowKeyProvided, false);
  assert.doesNotMatch(JSON.stringify(s), /SECRET-KEY-123|href/);
  assert.match(s.note, /cannot confirm/);
});

test('indexer snapshot: nothing to save before anything was submitted; the URL sample is capped', () => {
  assert.equal(buildBacklinkIndexerSnapshot({}), null);
  const urls = Array.from({ length: 80 }, (_, i) => `https://s${i}.example.com/p`);
  const s = buildBacklinkIndexerSnapshot({ urls, services: ['IndexNow'], enabledServices: ['IndexNow'], indexNowKeyProvided: true });
  assert.equal(s.urlSample.length, 30);
  assert.equal(s.urlsSubmitted, 80);
  assert.equal(s.indexNowKeyProvided, true);
});
