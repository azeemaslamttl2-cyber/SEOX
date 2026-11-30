import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { issueExportRows, issuesCsv } from '../src/lib/auditorExport.js';

const categories = [
  {
    title: 'Internal pages',
    items: [
      { slug: '404-page', title: '404 page', severity: 'error', crawled: 2, urls: [
        { url: 'https://a.com/x', status: 404, title: 'Gone, really', indexable: false },
        { url: 'https://a.com/y', status: 404 },
      ] },
      { slug: 'clean', title: 'Nothing here', severity: 'notice', crawled: 0, urls: [] },
    ],
  },
  {
    title: 'Content',
    subgroups: [{ label: 'Titles', items: [
      { slug: '404-page', title: '404 page', severity: 'error', crawled: 2, urls: [{ url: 'https://a.com/x', status: 404 }] },
      { slug: 'formula', title: 'Title issue', severity: 'warning', crawled: 1, urls: [{ url: 'https://a.com/z', status: 200, title: '=HYPERLINK("http://evil")', indexable: true }] },
    ] }],
  },
];

test('one row per issue and affected URL; issues listed twice are exported once; empty ones are left out', () => {
  const rows = issueExportRows(categories);
  assert.deepEqual(rows.map((r) => [r.Issue, r.URL]), [['404 page', 'https://a.com/x'], ['404 page', 'https://a.com/y'], ['Title issue', 'https://a.com/z']]);
  assert.deepEqual(rows[0], {
    Category: 'Internal pages', Group: '', Issue: '404 page', Severity: 'error', 'Affected URLs': 2,
    URL: 'https://a.com/x', 'HTTP status': 404, 'Page title': 'Gone, really', Indexable: 'No',
  });
  assert.equal(rows[1].Indexable, '');
  assert.equal(rows[2].Group, 'Titles');
});

test('the CSV opens in Excel, quotes commas and never runs a crawled title as a formula', () => {
  const csv = issuesCsv(categories);
  assert.ok(csv.startsWith('﻿Category,Group,Issue,Severity,Affected URLs,URL,HTTP status,Page title,Indexable'));
  assert.match(csv, /"Gone, really"/);
  assert.match(csv, /"'=HYPERLINK\(""http:\/\/evil""\)"/);
  assert.equal(issuesCsv([]), '');
});

test('both "Export all issues" buttons do something', () => {
  for (const file of ['AuditorIssues.jsx', 'AuditorOverview.jsx']) {
    const src = fs.readFileSync(new URL(`../src/pages/auditor/${file}`, import.meta.url), 'utf8');
    const button = src.slice(0, src.indexOf('Export all issues')).split('<button').pop();
    assert.match(button, /onClick=\{/, file);
  }
});
