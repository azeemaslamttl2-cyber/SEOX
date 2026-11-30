import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { issuesZip } from '../src/lib/auditorExport.js';

const categories = [
  { title: 'Internal pages', items: [
    { slug: '404-page', title: '404 page', severity: 'error', crawled: 2, change: 2, urls: [{ url: 'https://a.com/x', status: 404 }, { url: 'https://a.com/y', status: 404 }] },
    { slug: 'clean', title: 'Nothing here', severity: 'notice', crawled: 0, change: 0, urls: [] },
  ] },
  { title: 'Redirects', items: [{ slug: '3xx-redirect', title: '3XX redirect', severity: 'warning', crawled: 1, change: 1, urls: [{ url: 'https://a.com/old', status: 301 }] }] },
];

test('the export is a real ZIP holding the summary, every affected URL and one report per issue', () => {
  const bytes = issuesZip(categories);
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), 'PK');
  const files = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, data]) => [name, strFromU8(data)]));
  assert.deepEqual(Object.keys(files).sort(), ['all-issues.csv', 'issues/3xx-redirect.csv', 'issues/404-page.csv', 'summary.csv']);
  // the summary keeps the columns the old single CSV had
  assert.equal(files['summary.csv'].split('\n')[0].replace('﻿', ''), 'severity,title,crawled,change');
  assert.match(files['summary.csv'], /notice,Nothing here,0,0/);
  assert.equal(files['all-issues.csv'].trim().split('\n').length, 4);
  assert.match(files['issues/404-page.csv'], /https:\/\/a\.com\/y/);
  assert.doesNotMatch(files['issues/404-page.csv'], /a\.com\/old/);
});

test('with no detected issues the ZIP still holds the summary', () => {
  const files = unzipSync(issuesZip([{ title: 'x', items: [{ slug: 'clean', title: 'Nothing', severity: 'notice', crawled: 0 }] }]));
  assert.deepEqual(Object.keys(files), ['summary.csv']);
});

test('the Bulk export button downloads that ZIP, not a CSV named .zip', () => {
  const src = fs.readFileSync(new URL('../src/pages/auditor/BulkExport.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /zip\.csv/);
  assert.match(src, /issuesZip\(auditData\.issueCategories\)/);
  assert.match(src, /"application\/zip"/);
});
