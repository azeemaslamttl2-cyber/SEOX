import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classifyPageType } from '../src/lib/pageClassification.js';
import { parseCrawlText } from '../functions/_handlers/crawler-fetch.js';
import * as store from '../functions/_lib/page-urls-store.js';
import { handlePageUrlsRequest } from '../functions/api/page-urls.js';
import { configureMysqlConnection } from '../functions/_lib/mysql.js';
import { fetchFinalCrawlTarget } from '../src/lib/siteCrawler.js';

const t = (path, signals) => classifyPageType(`https://example.com${path}`, signals);
const body = (...bodyClasses) => ({ bodyClasses });

test('a query-string URL on the root path is not the homepage', () => {
  assert.equal(t('/'), 'homepage');
  assert.equal(t('/?utm_source=a'), 'homepage');
  assert.equal(t('/?p=10568'), 'other');
  assert.equal(t('/?page_id=4'), 'page');
  assert.equal(t('/?cat=3'), 'category');
  assert.equal(t('/?s=solar'), 'other');
});

test('WordPress body classes decide the type, whatever the permalink looks like', () => {
  assert.equal(t('/', body('home', 'page', 'page-id-2')), 'homepage');
  assert.equal(t('/world-without-solar-energy/', body('wp-singular', 'single', 'single-post')), 'blog');
  assert.equal(t('/about-us/', body('page', 'page-id-9', 'page-template-default')), 'page');
  assert.equal(t('/news/', body('page', 'page-id-9')), 'page');
  assert.equal(t('/solar/', body('archive', 'category', 'category-solar')), 'category');
  assert.equal(t('/topic/solar/', body('archive', 'tag', 'tag-solar')), 'tag');
  assert.equal(t('/x/', body('single', 'single-product')), 'product');
  assert.equal(t('/x/', body('archive', 'tax-product_cat')), 'category');
  assert.equal(t('/x/', body('archive', 'tax-product_tag')), 'tag');
  assert.equal(t('/x/', body('single', 'single-portfolio')), 'custom');
  assert.equal(t('/x/', body('archive', 'author')), 'other');
});

test('non-WordPress sites: structured data, og:type, then URL structure', () => {
  assert.equal(t('/x', { schemaTypes: ['Product'] }), 'product');
  assert.equal(t('/x', { schemaTypes: ['BlogPosting'] }), 'blog');
  assert.equal(t('/x', { schemaTypes: ['CollectionPage', 'Product'] }), 'category');
  assert.equal(t('/x', { ogType: 'product' }), 'product');
  assert.equal(t('/products/shoe'), 'product');
  assert.equal(t('/collections/summer'), 'category');
  assert.equal(t('/tag/solar'), 'tag');
  assert.equal(t('/pages/about'), 'page');
  assert.equal(t('/blog/hello'), 'blog');
  assert.equal(t('/contact'), 'other');
});

test('the crawler reports the page signals used for classification', () => {
  const html = `<html><head><meta property="og:type" content="article">
    <script type="application/ld+json">{"@graph":[{"@type":"Article"},{"@type":["WebPage","FAQPage"]}]}</script>
    </head><body class="wp-singular single single-post">x</body></html>`;
  const s = parseCrawlText(html, 'text/html', 'https://e.com/a').audit.pageSignals;
  assert.deepEqual(s.bodyClasses, ['wp-singular', 'single', 'single-post']);
  assert.equal(s.ogType, 'article');
  assert.deepEqual(s.schemaTypes.sort(), ['Article', 'FAQPage', 'WebPage']);
});

test('analysis follows redirects to the real page', async () => {
  const original = global.fetch;
  global.fetch = async (u) => {
    const target = decodeURIComponent(String(u).split('url=')[1]);
    const data = target.endsWith('?p=1')
      ? { status: 301, redirectedTo: 'https://e.com/real/', finalUrl: target }
      : { status: 200, finalUrl: target };
    return { ok: true, json: async () => data };
  };
  try {
    const r = await fetchFinalCrawlTarget('https://e.com/?p=1');
    assert.equal(r.status, 200);
    assert.equal(r.finalUrl, 'https://e.com/real/');
  } finally {
    global.fetch = original;
  }
});

test('sync: a redirecting or shortlink URL becomes an alias, never a page', async () => {
  let upserted;
  const redirects = [];
  const deps = {
    verifyAccessToken: async () => ({ uid: 7 }),
    store: {
      getOwnedProject: async () => ({ full_url: 'https://e.com', scope: 'exact' }),
      applyRedirect: async (u, p, from, to) => { redirects.push([from, to]); },
      upsertDiscoveredPages: async (u, p, s, a, records) => { upserted = records; return { received: records.length }; },
      pageSummary: async () => ({}),
    },
  };
  const html = 'text/html';
  const rows = [
    { url: 'https://e.com/?p=1', status: 301, contentType: html, redirectTo: 'https://e.com/real/' },
    { url: 'https://e.com/?p=2', status: 200, contentType: html, canonicalUrl: 'https://e.com/second/' },
    { url: 'http://e.com/real', status: 301, contentType: html, redirectTo: 'https://e.com/real/' },
    { url: 'https://e.com/old', status: 301, contentType: '' },
    { url: 'https://e.com/real/', status: 200, contentType: html, signals: body('single', 'single-post') },
  ];
  await handlePageUrlsRequest(
    { request: new Request('http://x/api/page-urls', { method: 'POST', body: JSON.stringify({ projectId: 'p', action: 'sync', auditId: 'A', rows }) }), env: {} },
    deps,
  );
  assert.deepEqual(upserted.map((r) => [r.url, r.pageType]), [['https://e.com/real/', 'blog']]);
  assert.deepEqual(redirects, [['https://e.com/?p=1', 'https://e.com/real/'], ['https://e.com/?p=2', 'https://e.com/second/']]);
});

// ---------- real MySQL ----------

const env = {};
for (const f of ['.env', '.env.local']) {
  try {
    for (const line of fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^(MYSQL_\w+)=(.*)$/);
      if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  } catch { /* none */ }
}
const dbAvailable = env.MYSQL_HOST === '127.0.0.1' && Boolean(env.MYSQL_DATABASE);

test('MySQL: redirects are merged or renamed without losing reports or creating duplicates', { skip: !dbAvailable }, async () => {
  configureMysqlConnection(env);
  const PID = `__test_alias_${Date.now()}`;
  const U = 987654333;
  const SITE = 'https://e.com';
  const rec = (url, extra = {}) => store.toPageRecord({ url, status: 200, contentType: 'text/html', ...extra });
  const analyse = async (url) => {
    const p = await store.findPageByUrl(U, PID, url);
    await store.saveReport(U, PID, p.id, { result: { score: 43, sections: [] } });
    return p.id;
  };
  try {
    // the state production is in today: shortlinks stored as 301 pages with their own reports
    await store.upsertDiscoveredPages(U, PID, SITE, 'A1', [
      rec('https://e.com/?p=1', { status: 301 }), rec('https://e.com/first/', { signals: body('single', 'single-post') }),
      rec('https://e.com/?p=2', { status: 301 }),
    ]);
    const aliasId = await analyse('https://e.com/?p=1');
    const renamedId = await analyse('https://e.com/?p=2');

    await store.applyRedirect(U, PID, 'https://e.com/?p=1', 'https://e.com/first/', SITE);
    await store.applyRedirect(U, PID, 'https://e.com/?p=2', 'https://e.com/second/', SITE);

    const list = await store.listPages(U, PID, { sort: 'url' });
    assert.deepEqual(list.items.map((i) => i.url), ['https://e.com/first/', 'https://e.com/second/']);
    assert.equal((await store.pageSummary(U, PID)).total, 2);
    // old URL resolves to the real page; the alias row and its report are still there
    assert.equal((await store.findPageByUrl(U, PID, 'https://e.com/?p=1')).url, 'https://e.com/first/');
    assert.equal((await store.listReports(U, PID, aliasId)).length, 1);
    // no target row existed: the same row now carries the permalink, history kept, redirect score dropped
    const renamed = await store.getPage(U, PID, renamedId);
    assert.equal(renamed.url, 'https://e.com/second/');
    assert.equal(renamed.score, null);
    assert.equal(renamed.analysisStatus, 'not_analyzed');
    assert.equal((await store.listReports(U, PID, renamedId)).length, 1);

    // re-sync: no duplicates, aliases stay aliases, a signal-less sync keeps the CMS type
    await store.upsertDiscoveredPages(U, PID, SITE, 'A2', [rec('https://e.com/first/'), rec('https://e.com/second/')]);
    await store.markUnseenPages(U, PID, 'A2');
    assert.equal((await store.listPages(U, PID)).total, 2);
    assert.equal((await store.findPageByUrl(U, PID, 'https://e.com/first/')).pageType, 'blog');

    // repair updates the facts of an existing page without touching audit bookkeeping
    await store.refreshPage(U, PID, rec('https://e.com/second/', { title: 'Second', signals: body('page') }));
    const second = await store.findPageByUrl(U, PID, 'https://e.com/second/');
    assert.deepEqual([second.pageType, second.title, second.lastAuditId], ['page', 'Second', 'A2']);
  } finally {
    await store.defaultDb.update('DELETE FROM project_page_reports WHERE project_id = ?', [PID]);
    await store.defaultDb.update('DELETE FROM project_page_urls WHERE project_id = ?', [PID]);
  }
});

test.after(async () => {
  if (!dbAvailable) return;
  const { getPool } = await import('../functions/_lib/mysql.js');
  await getPool().end().catch(() => {});
});
