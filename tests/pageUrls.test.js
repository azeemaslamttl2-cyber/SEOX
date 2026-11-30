import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as store from '../functions/_lib/page-urls-store.js';
import { handlePageUrlsRequest } from '../functions/api/page-urls.js';
import { configureMysqlConnection } from '../functions/_lib/mysql.js';

// ---------- pure helpers ----------

test('pageKey ignores protocol, www, trailing slash, fragment, tracking params and param order', () => {
  const a = store.pageKey('http://www.Example.com/about/?utm_source=x#top');
  const b = store.pageKey('https://example.com/about');
  assert.equal(a, b);
  assert.equal(store.pageKey('https://example.com/p?b=2&a=1'), store.pageKey('https://example.com/p?a=1&b=2'));
  assert.notEqual(store.pageKey('https://example.com/a'), store.pageKey('https://example.com/b'));
  assert.equal(store.pageKey(''), '');
});

test('classifyPageType', () => {
  const t = (p) => store.classifyPageType(`https://example.com${p}`);
  assert.equal(t('/'), 'homepage');
  assert.equal(t('/blog/hello'), 'blog');
  assert.equal(t('/2024/05/post'), 'blog');
  assert.equal(t('/product/shoe'), 'product');
  assert.equal(t('/category/shoes'), 'category');
  assert.equal(t('/services/seo'), 'service');
  assert.equal(t('/lp/offer'), 'landing');
  assert.equal(t('/contact'), 'other');
});

test('isPageRow keeps html, redirects and errors, drops assets and sitemaps', () => {
  assert.ok(store.isPageRow({ url: 'https://e.com/a', status: 200, contentType: 'text/html; charset=utf-8' }));
  assert.ok(store.isPageRow({ url: 'https://e.com/old', status: 301, contentType: '' }));
  assert.ok(store.isPageRow({ url: 'https://e.com/gone', status: 404, contentType: 'unknown' }));
  assert.ok(!store.isPageRow({ url: 'https://e.com/sitemap.xml', status: 200, contentType: 'application/xml' }));
  assert.ok(!store.isPageRow({ url: 'https://e.com/a.png', status: 200, contentType: 'image/png' }));
  assert.ok(!store.isPageRow({ url: 'https://e.com/robots.txt', status: 200, contentType: 'text/plain' }));
  assert.ok(!store.isPageRow({ url: 'mailto:x@e.com', status: 200, contentType: 'text/html' }));
});

test('hostAllowed: same host, www-insensitive; subdomains only with subdomain scope', () => {
  assert.ok(store.hostAllowed('https://www.e.com/a', 'https://e.com', 'exact'));
  assert.ok(!store.hostAllowed('https://evil.com/a', 'https://e.com', 'exact'));
  assert.ok(!store.hostAllowed('https://blog.e.com/a', 'https://e.com', 'exact'));
  assert.ok(store.hostAllowed('https://blog.e.com/a', 'https://e.com', 'subdomains'));
});

test('classifyIndexability', () => {
  assert.equal(store.classifyIndexability({ status: 200 }), 'indexable');
  assert.equal(store.classifyIndexability({ status: 200, robotsMeta: 'noindex,follow' }), 'noindex');
  assert.equal(store.classifyIndexability({ status: 200, xRobotsTag: 'noindex' }), 'noindex');
  assert.equal(store.classifyIndexability({ status: 404 }), 'unknown');
});

test('toPageRecord: sitemap vs internal_link source, homepage', () => {
  const sm = new Set([store.pageKey('https://e.com/a')]);
  assert.equal(store.toPageRecord({ url: 'https://e.com/a', status: 200, contentType: 'text/html' }, { sitemapKeys: sm }).source, 'sitemap');
  assert.equal(store.toPageRecord({ url: 'https://e.com/b', status: 200, contentType: 'text/html' }, { sitemapKeys: sm }).source, 'internal_link');
  assert.equal(store.toPageRecord({ url: 'https://e.com/', status: 200, contentType: 'text/html' }).pageType, 'homepage');
  assert.equal(store.toPageRecord({ url: 'https://e.com/x.css', status: 200, contentType: 'text/css' }), null);
});

// ---------- handler: auth + ownership ----------

const req = (method, qs = '', body) =>
  new Request(`http://x/api/page-urls${qs}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

test('handler: 401 passthrough, missing project, and cross-user project is 404', async () => {
  const denied = await handlePageUrlsRequest(
    { request: req('GET', '?projectId=p1'), env: {} },
    { verifyAccessToken: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); }, store: {} }
  );
  assert.equal(denied.status, 401);

  const calls = [];
  const deps = {
    verifyAccessToken: async () => ({ uid: 7 }),
    store: {
      getOwnedProject: async (u, p) => { calls.push([u, p]); return null; },
      listPages: async () => { throw new Error('must not be reached'); }
    }
  };
  const res = await handlePageUrlsRequest({ request: req('GET', '?projectId=someone-elses'), env: {} }, deps);
  assert.equal(res.status, 404);
  assert.deepEqual(calls, [[7, 'someone-elses']]);
  assert.equal((await handlePageUrlsRequest({ request: req('GET', ''), env: {} }, deps)).status, 400);
});

test('handler sync: filters foreign hosts and non-pages, passes only eligible records, finalize marks unseen', async () => {
  let upserted;
  let unseenFor = null;
  const deps = {
    verifyAccessToken: async () => ({ uid: 7 }),
    store: {
      getOwnedProject: async () => ({ project_id: 'p1', full_url: 'https://e.com', scope: 'exact' }),
      upsertDiscoveredPages: async (u, p, site, audit, records) => { upserted = records; return { received: records.length, affected: records.length }; },
      markUnseenPages: async (u, p, a) => { unseenFor = a; return 3; },
      pageSummary: async () => ({ total: 1 })
    }
  };
  const rows = [
    { url: 'https://e.com/', status: 200, contentType: 'text/html' },
    { url: 'https://e.com/sitemap_index.xml', status: 200, contentType: 'application/xml', links: [{ url: 'https://e.com/in-sitemap' }] },
    { url: 'https://e.com/in-sitemap', status: 200, contentType: 'text/html' },
    { url: 'https://other.com/x', status: 200, contentType: 'text/html' },
    { url: 'https://e.com/a.png', status: 200, contentType: 'image/png' }
  ];
  const res = await handlePageUrlsRequest({ request: req('POST', '', { projectId: 'p1', action: 'sync', auditId: 'A1', rows, finalize: true }), env: {} }, deps);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(upserted.map((r) => [r.url, r.source]), [['https://e.com/', 'homepage'], ['https://e.com/in-sitemap', 'sitemap']]);
  assert.equal(json.skipped, 3);
  assert.equal(json.unseen, 3);
  assert.equal(unseenFor, 'A1');
  const bad = await handlePageUrlsRequest({ request: req('POST', '', { projectId: 'p1', action: 'sync', rows }), env: {} }, deps);
  assert.equal(bad.status, 400);
});

// ---------- real MySQL integration (skipped when no local DB) ----------

function loadEnv() {
  const env = {};
  for (const f of ['.env', '.env.local']) {
    try {
      for (const line of fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^(MYSQL_\w+)=(.*)$/);
        if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    } catch { /* none */ }
  }
  return env;
}

const env = loadEnv();
const dbAvailable = Boolean(env.MYSQL_HOST && env.MYSQL_DATABASE && env.MYSQL_HOST === '127.0.0.1');

test('MySQL: sync is idempotent, keeps history, never deletes, isolates users', { skip: !dbAvailable }, async () => {
  configureMysqlConnection(env);
  const PID = `__test_pageurls_${Date.now()}`;
  const U1 = 987654321;
  const U2 = 987654322;
  const db = store.defaultDb;
  try {
    const mk = (url, extra = {}) => store.toPageRecord({ url, status: 200, contentType: 'text/html', title: `T ${url}`, ...extra });
    const first = [mk('https://e.com/'), mk('https://e.com/blog/a'), mk('https://e.com/blog/a/'), mk('http://www.e.com/blog/a?utm_source=z'), mk('https://e.com/b')];
    const r1 = await store.upsertDiscoveredPages(U1, PID, 'https://e.com', 'A1', first);
    assert.equal(r1.received, 3, 'duplicates collapse to 3 unique pages');
    let s = await store.pageSummary(U1, PID);
    assert.equal(s.total, 3);

    // analyse /b twice -> two history rows, page points at newest
    const b = await store.findPageByUrl(U1, PID, 'https://e.com/b');
    assert.deepEqual(await store.claimPages(U1, PID, [b.id]), [b.id]);
    assert.deepEqual(await store.claimPages(U1, PID, [b.id]), [], 'second claim is rejected while analysing');
    const mkResult = (score) => ({ url: 'https://e.com/b', score, sections: [{ title: 'Core', checks: [{ name: 'H1', status: score > 50 ? 'pass' : 'fail', desc: 'Has H1' }] }] });
    const rep1 = await store.saveReport(U1, PID, b.id, { result: mkResult(40), keyword: 'k' }, new Date(Date.now() - 60000));
    const rep2 = await store.saveReport(U1, PID, b.id, { result: mkResult(80), keyword: 'k' });
    assert.notEqual(rep1.reportId, rep2.reportId);
    const hist = await store.listReports(U1, PID, b.id);
    assert.equal(hist.length, 2);
    assert.equal(hist[0].score, 80);
    const old = await store.getReport(U1, PID, rep1.reportId);
    assert.equal(old.score, 40);
    assert.equal(old.issues.length, 1);
    const pb = await store.getPage(U1, PID, b.id);
    assert.equal(pb.latestReportId, rep2.reportId);
    assert.equal(pb.analysisStatus, 'completed');
    assert.equal(pb.score, 80);

    // second audit: /b missing, /c new, /blog/a updated. Nothing deleted, analysis state kept.
    await store.upsertDiscoveredPages(U1, PID, 'https://e.com', 'A2', [mk('https://e.com/'), mk('https://e.com/blog/a', { status: 404 }), mk('https://e.com/c')]);
    const unseen = await store.markUnseenPages(U1, PID, 'A2');
    assert.equal(unseen, 1);
    s = await store.pageSummary(U1, PID);
    assert.equal(s.total, 4);
    assert.equal(s.analyzed, 1);
    assert.equal(s.notSeen, 1);
    const pb2 = await store.getPage(U1, PID, b.id);
    assert.equal(pb2.lastCrawlStatus, 'not_seen');
    assert.equal(pb2.score, 80, 'analysis result survives re-sync');
    assert.equal((await store.listReports(U1, PID, b.id)).length, 2);
    const a = await store.findPageByUrl(U1, PID, 'https://e.com/blog/a');
    assert.equal(a.statusCode, 404);
    assert.ok(a.firstDiscoveredAt <= a.lastDiscoveredAt);

    // list: homepage first, filters, sort, pagination
    const all = await store.listPages(U1, PID, { sort: 'url', dir: 'asc' });
    assert.equal(all.items[0].pageType, 'homepage');
    assert.equal(all.total, 4);
    assert.equal((await store.listPages(U1, PID, { q: 'blog' })).total, 1);
    assert.equal((await store.listPages(U1, PID, { analysis: 'completed' })).total, 1);
    assert.equal((await store.listPages(U1, PID, { status: '4xx' })).total, 1);
    const pg = await store.listPages(U1, PID, { pageSize: 2, page: 2 });
    assert.equal(pg.items.length, 2);
    const byScore = await store.listPages(U1, PID, { sort: 'score', dir: 'desc' });
    assert.equal(byScore.items[0].pageType, 'homepage');
    assert.equal(byScore.items[1].score, 80);

    // isolation
    assert.equal((await store.pageSummary(U2, PID)).total, 0);
    assert.equal(await store.getPage(U2, PID, b.id), null);
    assert.equal(await store.getReport(U2, PID, rep1.reportId), null);
    assert.equal(await store.saveReport(U2, PID, b.id, { result: mkResult(10) }), null);
    assert.deepEqual(await store.claimPages(U2, PID, [b.id]), []);

    // failed state
    const c = await store.findPageByUrl(U1, PID, 'https://e.com/c');
    await store.claimPages(U1, PID, [c.id]);
    assert.equal(await store.setAnalysisFailed(U1, PID, [c.id]), 1);
    assert.equal((await store.getPage(U1, PID, c.id)).analysisStatus, 'failed');
  } finally {
    await db.update('DELETE FROM project_page_reports WHERE project_id = ? AND user_id IN (?, ?)', [PID, U1, U2]);
    await db.update('DELETE FROM project_page_urls WHERE project_id = ? AND user_id IN (?, ?)', [PID, U1, U2]);
  }
});

test.after(async () => {
  try {
    const { getPool } = await import('../functions/_lib/mysql.js');
    if (dbAvailable) await getPool().end();
  } catch { /* ignore */ }
});

test('MySQL: timestamps round-trip as the UTC instant that was written', { skip: !dbAvailable }, async () => {
  configureMysqlConnection(env);
  const PID = `__test_pageurls_tz_${Date.now()}`;
  try {
    const at = new Date('2026-03-04T05:06:07Z');
    await store.upsertDiscoveredPages(55555, PID, 'https://e.com', 'A', [store.toPageRecord({ url: 'https://e.com/', status: 200, contentType: 'text/html' })], at);
    const p = (await store.listPages(55555, PID)).items[0];
    assert.equal(p.firstDiscoveredAt, '2026-03-04T05:06:07.000Z');
    assert.equal(p.lastDiscoveredAt, '2026-03-04T05:06:07.000Z');
  } finally {
    await store.defaultDb.update('DELETE FROM project_page_urls WHERE project_id = ?', [PID]);
  }
});
