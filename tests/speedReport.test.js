import test from 'node:test';
import assert from 'node:assert/strict';
import { pagespeedSource } from '../functions/_lib/sync-pagespeed.js';
import { createSpeedReport } from '../functions/_lib/speed-report-store.js';

const project = { user_id: 7, project_id: 'p1', full_url: 'https://example.com/' };
const getApiKey = async () => 'KEY';
const lighthouse = (score) => ({ lighthouseResult: { categories: { performance: { score } }, audits: {} } });
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fakeReport = () => {
  const calls = { save: [], fail: [] };
  return {
    calls,
    crawl: async () => ({ resources: [] }),
    save: async (p, data) => calls.save.push(data),
    fail: async (p, message) => calls.fail.push(message),
  };
};
const run = (psiFetch, report) =>
  pagespeedSource.run({ env: {}, project, settings: {}, options: { psiFetch, getApiKey, report, listChanged: async () => [] } });

test('a scheduled run tests desktop too and saves the homepage report once', async () => {
  const report = fakeReport();
  const urls = [];
  const r = await run(async (u) => (urls.push(u), ok(lighthouse(u.includes('desktop') ? 0.9 : 0.6))), report);
  assert.equal(r.status, 'completed');
  assert.equal(r.recordsProcessed, 1);
  assert.equal(urls.filter((u) => u.includes('strategy=desktop')).length, 1);
  assert.equal(report.calls.save.length, 1);
  assert.equal(report.calls.save[0].url, 'https://example.com/');
  assert.equal(report.calls.save[0].desktop.lighthouseResult.categories.performance.score, 0.9);
  assert.equal(report.calls.fail.length, 0);
});

test('when desktop or mobile fails nothing is saved and the reason is recorded', async () => {
  for (const broken of ['desktop', 'mobile']) {
    const report = fakeReport();
    await run(async (u) => (u.includes(`strategy=${broken}`) ? { ok: false, status: 500, json: async () => ({}) } : ok(lighthouse(0.6))), report);
    assert.equal(report.calls.save.length, 0, broken);
    assert.match(report.calls.fail[0], /500/, broken);
  }
});

test('a save that throws is reported in the run, not raised', async () => {
  const report = fakeReport();
  report.save = async () => { throw new Error('db down'); };
  const r = await run(async () => ok(lighthouse(0.6)), report);
  assert.equal(r.status, 'completed');
  assert.match(r.summary.errors.join(' '), /db down/);
});

test('without a report writer only mobile is requested', async () => {
  let calls = 0;
  await run(async () => (calls++, ok(lighthouse(0.6))));
  assert.equal(calls, 1);
});

test('the stored report has real scores and a time; a failure only annotates an existing report', async () => {
  const writes = [];
  const report = createSpeedReport({ update: async (sql, params) => writes.push({ sql, params }) });
  await report.save(project, { url: project.full_url, mobile: lighthouse(0.6), desktop: lighthouse(0.9), crawl: null });
  const saved = JSON.parse(writes[0].params[0]);
  assert.deepEqual([saved.mobile.score, saved.desktop.score, saved.source], [60, 90, 'scheduled']);
  assert.equal(saved.syncedAt, saved.analyzedAt);
  assert.match(writes[0].sql, /'\$\.speed'/);
  assert.deepEqual(writes[0].params.slice(1), [7, 'p1']);

  await report.fail(project, 'PageSpeed analysis timed out');
  assert.match(writes[1].sql, /\$\.speed\.lastFailure/);
  assert.match(writes[1].sql, /JSON_EXTRACT\(project_data, '\$\.speed\.mobile'\) IS NOT NULL/);
  assert.equal(JSON.parse(writes[1].params[0]).error, 'PageSpeed analysis timed out');
  assert.ok(writes.every((w) => !/DELETE/i.test(w.sql)));
});

test('an unusable homepage address never gets a subpage saved as the site report', async () => {
  const report = fakeReport();
  await pagespeedSource.run({
    env: {}, project: { ...project, full_url: 'http://127.0.0.1/' }, settings: {},
    options: { psiFetch: async () => ok(lighthouse(0.6)), getApiKey, report, listChanged: async () => [{ url: 'https://example.com/a' }] },
  });
  assert.equal(report.calls.save.length + report.calls.fail.length, 0);
});
