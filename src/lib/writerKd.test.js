import test from 'node:test';
import assert from 'node:assert/strict';
import { KD_COUNTRIES, defaultCountry, isHomeUrl, parseBacklinkCsv, rankingUrls, waitForKd } from './writerKd.js';

test('country defaults from the site ending', () => {
  assert.equal(defaultCountry('https://www.zerocarbon.com.pk/page'), 'Pakistan');
  assert.equal(defaultCountry('shop.co.uk'), 'United Kingdom');
  assert.equal(defaultCountry('example.com'), 'United States');
  assert.equal(defaultCountry(''), 'United States');
  assert.ok(KD_COUNTRIES.includes('Pakistan'));
});

test('inner pages are counted by default, home pages only when ticked', () => {
  assert.equal(isHomeUrl('https://a.com/'), true);
  assert.equal(isHomeUrl('https://a.com/solar'), false);
  const competitors = ['https://a.com/', 'https://b.com/solar', ' https://c.com/x ', '', 'https://d.com'];
  assert.deepEqual(rankingUrls(competitors, {}), ['https://b.com/solar', 'https://c.com/x']);
  assert.deepEqual(rankingUrls(competitors, { 'https://a.com/': true, 'https://c.com/x': false }), ['https://a.com/', 'https://b.com/solar']);
});

test('backlink CSV: url or domain with referring domains', () => {
  const csv = 'URL,Referring Domains,Other\n"https://a.com/x, y",12,z\nb.com,"1,200",\nc.com,n/a,\n,5,\n';
  assert.deepEqual(parseBacklinkCsv(csv), { entries: { 'https://a.com/x, y': 12, 'b.com': 1200 }, skipped: 2, error: null });
  assert.match(parseBacklinkCsv('name,value\nx,1').error, /referring domains/i);
  assert.match(parseBacklinkCsv('').error, /empty/i);
});

test('waiting ends when the analysis leaves "running"', async () => {
  const states = [{ status: 'running' }, { status: 'running' }, { status: 'done', id: 3 }];
  const run = await waitForKd(async () => states.shift(), { delay: 0 });
  assert.equal(run.id, 3);
  await assert.rejects(() => waitForKd(async () => ({ status: 'running' }), { delay: 0, attempts: 2 }), /still running/);
});
