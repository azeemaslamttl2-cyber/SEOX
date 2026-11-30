import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tableCsv } from '../src/lib/auditorExport.js';

const columns = [['URL', (r) => r.url], ['HTTP status code', (r) => r.status], ['Title', (r) => r.title], ['Is indexable page', (r) => (r.indexable ? 'Yes' : 'No')]];

test('a table export holds every row it is given, with the chosen columns', () => {
  const rows = Array.from({ length: 1223 }, (_, i) => ({ url: `https://a.com/${i}`, status: 200, title: 'Solar, panels', indexable: true }));
  const csv = tableCsv(columns, rows);
  const lines = csv.split('\n');
  assert.equal(lines[0], '﻿URL,HTTP status code,Title,Is indexable page');
  assert.equal(lines.length, 1224);
  assert.equal(lines.at(-1), 'https://a.com/1222,200,"Solar, panels",Yes');
});

test('crawled text can never run as a spreadsheet formula; missing values stay empty', () => {
  const csv = tableCsv(columns, [{ url: '=cmd()', status: null, title: '@x', indexable: false }]);
  assert.equal(csv.split('\n')[1], "'=cmd(),,'@x,No");
});

test('every Export button in the auditor tables has a click action', () => {
  for (const file of ['PageExplorer', 'LinkExplorer', 'InternalLinks', 'AuditorIssueDetail']) {
    const src = fs.readFileSync(new URL(`../src/pages/auditor/${file}.jsx`, import.meta.url), 'utf8');
    const buttons = src.split('<button').slice(1).map((b) => b.slice(0, b.indexOf('</button>')))
      .filter((b) => /<Download [^>]*\/> Export\s*$/.test(b));
    assert.ok(buttons.length >= 1, file);
    for (const button of buttons) assert.match(button, /onClick=\{/, file);
  }
});
