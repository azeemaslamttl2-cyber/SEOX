import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOtherReport } from '../src/lib/auditorOtherReport.js';
import { runPageChanges, clearPageChangesCache } from '../functions/_lib/gsc-page-changes.js';
import { handleKeywordIntelRequest } from '../functions/api/keywords/intel.js';

const page = (url, clicks, prevClicks, position = 5, prevPosition = 5, impressions = 100) =>
  ({ url, clicks, prevClicks, position, prevPosition, impressions, prevImpressions: 100 });

const crawl = [
  { url: 'https://www.a.com/ok/', status: 200 },
  { url: 'https://a.com/hidden', status: 200, audit: { noindex: true } },
  { url: 'https://a.com/gone', status: 404 },
  { url: 'https://a.com/old', status: 301 },
  { url: 'https://a.com/a//b', status: 200 },
  { url: 'https://a.com/gone-quiet', status: 404 },
];

test('traffic and top-10 drops come from the two Search Console periods', () => {
  const report = buildOtherReport(crawl, [
    page('https://a.com/ok', 5, 20),
    page('https://a.com/up', 30, 10),
    page('https://a.com/fell', 3, 3, 14, 6),
    page('https://a.com/vanished', 0, 2, 0, 3, 0),
    page('https://a.com/was-low', 1, 1, 30, 25),
  ]);
  assert.deepEqual(report.trafficDropped.map((r) => r.url), ['https://a.com/ok', 'https://a.com/vanished']);
  assert.deepEqual(report.droppedTop10.map((r) => r.url), ['https://a.com/fell', 'https://a.com/vanished']);
});

test('crawl problems that still receive clicks are matched whatever the protocol, www or trailing slash', () => {
  const report = buildOtherReport(crawl, [
    page('http://a.com/hidden/', 4, 4), page('https://www.a.com/gone', 2, 2), page('https://a.com/old', 1, 1), page('https://a.com/gone-quiet', 0, 0),
  ]);
  assert.deepEqual(report.noindexWithTraffic.map((r) => r.url), ['https://a.com/hidden']);
  assert.deepEqual(report.errorsWithTraffic.map((r) => [r.url, r.status, r.clicks]), [['https://a.com/gone', 404, 2]]);
  assert.deepEqual(report.redirectsWithTraffic.map((r) => r.url), ['https://a.com/old']);
  assert.deepEqual(report.doubleSlash.map((r) => r.url), ['https://a.com/a//b']);
});

test('without Search Console data the traffic checks are unknown, not zero', () => {
  const report = buildOtherReport(crawl, null);
  for (const key of ['trafficDropped', 'droppedTop10', 'noindexWithTraffic', 'errorsWithTraffic', 'redirectsWithTraffic']) assert.equal(report[key], null, key);
  assert.equal(report.doubleSlash.length, 1);
  assert.equal(buildOtherReport([], null).doubleSlash, null);
});

const NOW = new Date('2026-11-30T10:00:00Z');
const deps = (over = {}) => {
  const bodies = [];
  return {
    bodies, now: NOW,
    loadProject: async (u, p) => (p === 'p1' ? { project_id: 'p1', user_id: 7, domain: 'a.com' } : null),
    loadSite: async () => ({ site: 'https://a.com/', token: 't' }),
    request: async (body) => {
      bodies.push(body);
      return body.startDate === '2026-10-31'
        ? [{ keys: ['https://a.com/x'], clicks: 2, impressions: 50, position: 8.26 }]
        : [{ keys: ['https://a.com/x'], clicks: 9, impressions: 90, position: 4 }, { keys: ['https://a.com/only-before'], clicks: 1, impressions: 5, position: 9 }];
    },
    ...over,
  };
};

test('page changes ask Search Console for two 28-day periods and join them by page', async () => {
  clearPageChangesCache();
  const d = deps();
  const out = await runPageChanges({ userId: 7, projectId: 'p1', env: {} }, d);
  assert.deepEqual(d.bodies.map((b) => [b.startDate, b.endDate, b.dimensions[0]]), [['2026-10-31', '2026-11-27', 'page'], ['2026-10-03', '2026-10-30', 'page']]);
  assert.deepEqual(out.body.pages, [
    { url: 'https://a.com/x', clicks: 2, impressions: 50, position: 8.3, prevClicks: 9, prevImpressions: 90, prevPosition: 4 },
    { url: 'https://a.com/only-before', clicks: 0, impressions: 0, position: 0, prevClicks: 1, prevImpressions: 5, prevPosition: 9 },
  ]);
});

test('another user’s project is refused and a missing connection is explained', async () => {
  clearPageChangesCache();
  assert.equal((await runPageChanges({ userId: 7, projectId: 'nope', env: {} }, deps())).status, 404);
  const failed = await runPageChanges({ userId: 7, projectId: 'p1', env: {} }, deps({ loadSite: async () => { throw Object.assign(new Error('x'), { code: 'GSC_NOT_CONNECTED' }); } }));
  assert.equal(failed.status, 409);
  assert.match(failed.error, /not connected/i);
});

test('the API serves view=page-changes for the signed-in user', async () => {
  const seen = [];
  const call = (outcome) => handleKeywordIntelRequest(
    { request: new Request('http://x/api/keywords/intel?view=page-changes&projectId=p1'), env: {} },
    { verifyAccessToken: async () => ({ uid: '7' }), service: { pageChanges: async (args) => { seen.push(args); return outcome; } } }
  );
  const ok = await call({ ok: true, body: { pages: [] } });
  assert.equal(ok.status, 200);
  assert.deepEqual([seen[0].userId, seen[0].projectId], ['7', 'p1']);
  const bad = await call({ ok: false, status: 409, error: 'Search Console is not connected for this website.', code: 'GSC_NOT_CONNECTED' });
  assert.equal(bad.status, 409);
  assert.match((await bad.json()).error, /not connected/);
});
