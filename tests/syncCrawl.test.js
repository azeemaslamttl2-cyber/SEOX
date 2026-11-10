import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCrawlText } from '../functions/_handlers/crawler-fetch.js';
import { urlHash, contentHash, classifyPage } from '../functions/_lib/sync-crawl-store.js';
import { fetchPage, matchesPatterns, parseRobots, isAllowedByRobots } from '../functions/_lib/sync-crawl-fetch.js';
import { crawlProject, crawlSource } from '../functions/_lib/sync-crawl.js';

// ---------- matchesPatterns ----------

test('matchesPatterns: include, exclude wins, empty include allows all', () => {
  assert.equal(matchesPatterns('https://e.com/blog/post', ['/blog/*'], []), true);
  assert.equal(matchesPatterns('https://e.com/shop/x', ['/blog/*'], []), false);
  assert.equal(matchesPatterns('https://e.com/anything', [], []), true);
  assert.equal(matchesPatterns('https://e.com/blog/post?utm_source=x', ['/blog/*'], ['*?utm_*']), false);
  assert.equal(matchesPatterns('https://e.com/blog/post', ['/blog/*'], ['*?utm_*']), true);
});

// ---------- robots ----------

const ROBOTS = [
  'User-agent: *', 'Disallow: /private', 'Allow: /private/ok', 'Crawl-delay: 2',
  'Sitemap: https://e.com/sm.xml', '',
  'User-agent: SEOXBot', 'Disallow: /bot-only', ''
].join('\n');

test('parseRobots: picks the specific group, longest match, sitemaps, crawl-delay', () => {
  const star = parseRobots(ROBOTS.split('User-agent: SEOXBot')[0], 'SEOXBot/1.0 (+x)');
  assert.deepEqual(star.disallow, ['/private']);
  assert.deepEqual(star.allow, ['/private/ok']);
  assert.deepEqual(star.sitemaps, ['https://e.com/sm.xml']);
  assert.equal(star.crawlDelayMs, 2000);
  assert.equal(isAllowedByRobots('/private/x', star), false);
  assert.equal(isAllowedByRobots('/private/ok/y', star), true);
  assert.equal(isAllowedByRobots('/public', star), true);
  const specific = parseRobots(ROBOTS, 'SEOXBot/1.0 (+x)');
  assert.deepEqual(specific.disallow, ['/bot-only']);
  assert.equal(isAllowedByRobots('/private', specific), true);
  assert.equal(isAllowedByRobots('/bot-only/a', specific), false);
  assert.deepEqual(specific.sitemaps, ['https://e.com/sm.xml']);
  assert.equal(parseRobots('', 'x').crawlDelayMs, null);
});

test('isAllowedByRobots: wildcard and end anchor', () => {
  const rules = { disallow: ['/*.pdf$', '/tmp*'], allow: [] };
  assert.equal(isAllowedByRobots('/a.pdf', rules), false);
  assert.equal(isAllowedByRobots('/a.pdf?x=1', rules), true);
  assert.equal(isAllowedByRobots('/tmpfoo', rules), false);
});

// ---------- fetchPage ----------

const resp = (status, headers = {}, body = '') => ({
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => body,
  arrayBuffer: async () => new TextEncoder().encode(body).buffer
});

test('fetchPage blocks private and metadata addresses without calling fetch', async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; return resp(200); };
  for (const u of ['http://127.0.0.1/', 'http://169.254.169.254/latest', 'http://localhost/']) {
    await assert.rejects(fetchPage(u, { fetchImpl, timeoutMs: 1000 }), (e) => e.code === 'SSRF_BLOCKED');
  }
  assert.equal(called, 0);
});

test('fetchPage blocks a redirect to a private address', async () => {
  const fetchImpl = async () => resp(302, { location: 'http://10.0.0.5/admin' });
  await assert.rejects(fetchPage('https://e.com/', { fetchImpl, timeoutMs: 1000 }), (e) => e.code === 'SSRF_BLOCKED');
});

test('fetchPage stops after maxRedirects', async () => {
  let n = 0;
  const fetchImpl = async () => { n += 1; return resp(302, { location: `https://e.com/r${n}` }); };
  await assert.rejects(fetchPage('https://e.com/', { fetchImpl, timeoutMs: 1000 }), (e) => e.code === 'TOO_MANY_REDIRECTS');
  assert.equal(n, 6);
});

test('fetchPage follows redirect, parses html, records finalUrl', async () => {
  const html = '<html><head><title>Hi</title></head><body><h1>H</h1><a href="/x">x</a></body></html>';
  const fetchImpl = async (u) => (u === 'https://e.com/'
    ? resp(301, { location: '/home' })
    : resp(200, { 'content-type': 'text/html; charset=utf-8' }, html));
  const p = await fetchPage('https://e.com/', { fetchImpl, timeoutMs: 1000 });
  assert.equal(p.status, 200);
  assert.equal(p.finalUrl, 'https://e.com/home');
  assert.equal(p.parsed.audit.titleText, 'Hi');
  assert.ok(p.loadMs >= 0);
});

test('fetchPage truncates body at maxBytes', async () => {
  const fetchImpl = async () => resp(200, { 'content-type': 'text/plain' }, 'a'.repeat(5000));
  const p = await fetchPage('https://e.com/robots.txt', { fetchImpl, timeoutMs: 1000, maxBytes: 1000 });
  assert.equal(p.text.length, 1000);
  assert.equal(p.truncated, true);
});

test('fetchPage maps abort to TIMEOUT and other failures to sanitised FETCH_FAILED', async () => {
  const abort = async () => { const e = new Error('x'); e.name = 'AbortError'; throw e; };
  await assert.rejects(fetchPage('https://e.com/', { fetchImpl: abort, timeoutMs: 1000 }), (e) => e.code === 'TIMEOUT');
  const boom = async () => { throw new Error('connect ECONNREFUSED secret-token=abc'); };
  await assert.rejects(fetchPage('https://e.com/', { fetchImpl: boom, timeoutMs: 1000 }), (e) => e.code === 'FETCH_FAILED' && !/secret/.test(e.message));
});

// ---------- crawlProject ----------

const HOST = 'https://example.com';
const page = (title, links = []) =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1>${links.map((l) => `<a href="${l}">l</a>`).join('')}</body></html>`;

function makeSite(initial) {
  const site = { ...initial };
  const fetched = [];
  const fakeFetch = async (url) => {
    const u = new URL(url);
    fetched.push(url);
    const body = site[u.pathname === '/' ? '/' : u.pathname];
    if (u.hostname !== 'example.com' && u.hostname !== 'www.example.com') throw Object.assign(new Error('off'), { code: 'FETCH_FAILED' });
    if (body === undefined) {
      return { url, finalUrl: url, status: 404, contentType: 'text/html', sizeKb: 0, loadMs: 1, text: '', parsed: { links: [] } };
    }
    const isText = u.pathname.endsWith('.txt');
    const isXml = u.pathname.endsWith('.xml');
    const contentType = isText ? 'text/plain' : isXml ? 'application/xml' : 'text/html';
    return {
      url, finalUrl: url, status: 200, contentType, sizeKb: 1, loadMs: 1, text: body,
      parsed: parseCrawlText(body, contentType, url)
    };
  };
  return { site, fetched, fakeFetch };
}

function makeStore() {
  const pages = new Map();
  const failures = [];
  const touched = new Map();
  const log = { inserts: 0, saves: [] };
  let state = null;
  const store = {
    async upsertPages(u, p, list, now) {
      const counts = { new: 0, updated: 0, unchanged: 0 };
      for (const pg of list) {
        if (Number(pg.status) >= 400) continue;
        const h = urlHash(pg.url);
        const c = pg.contentHash || contentHash(pg);
        const { state: st } = classifyPage(pages.get(h) || null, { status: pg.status, contentHash: c });
        counts[st] += 1;
        if (st !== 'unchanged') log.inserts += 1;
        pages.set(h, { url: pg.url, content_hash: c, state: st });
        touched.set(h, now);
      }
      return counts;
    },
    async recordFailures(u, p, list, now) {
      for (const f of list) {
        failures.push(f);
        const h = urlHash(f.url);
        if (!pages.has(h)) pages.set(h, { url: f.url, content_hash: null, state: f.blocked ? 'blocked' : 'error' });
        touched.set(h, now);
      }
    },
    async loadCrawlState() { return state; },
    async saveCrawlState(u, p, s) { state = { ...s }; log.saves.push({ ...s }); },
    async getKnownUrls(u, p, limit, { includeRemoved } = {}) {
      return [...pages.entries()]
        .filter(([, v]) => includeRemoved || v.state !== 'removed')
        .map(([h, v]) => ({ url: v.url, url_hash: h, state: v.state }))
        .slice(0, limit);
    },
    async getCrawledHashesSince(u, p, since) {
      return [...touched.entries()].filter(([, t]) => t >= since).map(([h]) => h);
    },
    async crawlStats() { return { total: pages.size, byState: {}, lastCrawledAt: null }; }
  };
  return { store, pages, failures, log, getState: () => state };
}

const PROJECT = { user_id: 1, project_id: 'p1', full_url: `${HOST}/` };
const SETTINGS = { crawlEnabled: true, maxUrls: 100, maxDepth: 10, concurrency: 2, delayMs: 0, timeoutMs: 1000, respectRobots: true, includePatterns: [], excludePatterns: [] };
const NOW = new Date('2026-03-04T05:06:07Z');

function run(ctx, extra = {}, settings = {}, mode = 'incremental') {
  return crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, ...settings }, mode, now: NOW,
    options: { fetchPage: ctx.fakeFetch, store: ctx.mem.store, sleep: async () => {}, ...extra }
  });
}

const basic = () => ({
  '/': page('Home', ['/a', '/b', 'https://other.com/x', '/logo.png']),
  '/a': page('A', ['/deep']),
  '/b': page('B'),
  '/deep': page('Deep', ['/deeper']),
  '/deeper': page('Deeper')
});

test('crawlSource registry shape', () => {
  assert.equal(crawlSource.key, 'crawl');
  assert.equal(crawlSource.enabled({ crawlEnabled: true }), true);
  assert.equal(crawlSource.enabled({ crawlEnabled: false }), false);
  assert.equal(typeof crawlSource.run, 'function');
});

test('crawlProject: crawls site, ignores offsite and assets, then second run is unchanged', async () => {
  const ctx = { ...makeSite({ ...basic(), '/deep': undefined, '/deeper': undefined }), mem: makeStore() };
  delete ctx.site['/deep'];
  const r1 = await run(ctx);
  assert.equal(r1.status, 'completed');
  assert.equal(r1.summary.newPages, 3);
  assert.equal(r1.summary.hasMore, false);
  assert.equal(r1.summary.failedPages, 1); // /deep is 404
  assert.ok(!ctx.fetched.some((u) => u.includes('other.com') || u.endsWith('.png')));
  assert.equal(ctx.mem.getState().status, 'idle');
  const inserts = ctx.mem.log.inserts;
  const r2 = await run(ctx, {}, {}, 'incremental');
  assert.equal(r2.summary.unchangedPages, 3);
  assert.equal(r2.summary.newPages, 0);
  assert.equal(ctx.mem.log.inserts, inserts);
  assert.equal(r2.recordsChanged, 0);
});

test('crawlProject: 404 is recorded as failure, not upserted', async () => {
  const ctx = { ...makeSite({ '/': page('Home', ['/gone']) }), mem: makeStore() };
  const r = await run(ctx);
  assert.equal(r.summary.newPages, 1);
  assert.equal(r.summary.failedPages, 1);
  assert.deepEqual(ctx.mem.failures.map((f) => [f.url, f.status]), [[`${HOST}/gone`, 404]]);
});

test('crawlProject: changed title is one updated page', async () => {
  const ctx = { ...makeSite({ '/': page('Home', ['/a']), '/a': page('A') }), mem: makeStore() };
  await run(ctx);
  ctx.site['/a'] = page('A changed');
  const r = await run(ctx);
  assert.equal(r.summary.updatedPages, 1);
  assert.equal(r.summary.unchangedPages, 1);
  assert.equal(r.recordsChanged, 1);
});

test('crawlProject: maxUrls caps pages crawled', async () => {
  const ctx = { ...makeSite(basic()), mem: makeStore() };
  const r = await run(ctx, {}, { maxUrls: 2 });
  assert.equal(r.recordsProcessed, 2);
  assert.equal(r.summary.hasMore, false);
  assert.equal(ctx.mem.getState().status, 'idle');
});

test('crawlProject: maxDepth 1 does not fetch depth-2 links', async () => {
  const ctx = { ...makeSite(basic()), mem: makeStore() };
  await run(ctx, {}, { maxDepth: 1 });
  assert.ok(ctx.fetched.includes(`${HOST}/a`));
  assert.ok(!ctx.fetched.includes(`${HOST}/deep`));
});

test('crawlProject: robots-disallowed path is not fetched and counted blocked', async () => {
  const ctx = { ...makeSite({ '/robots.txt': 'User-agent: *\nDisallow: /b', '/': page('Home', ['/a', '/b']), '/a': page('A') }), mem: makeStore() };
  const r = await run(ctx);
  assert.ok(!ctx.fetched.includes(`${HOST}/b`));
  assert.equal(r.summary.blockedPages, 1);
  assert.equal(r.summary.newPages, 2);
  assert.equal(ctx.mem.failures.find((f) => f.url === `${HOST}/b`).blocked, true);
});

test('crawlProject: respectRobots false ignores robots.txt', async () => {
  const ctx = { ...makeSite({ '/robots.txt': 'User-agent: *\nDisallow: /b', '/': page('Home', ['/b']), '/b': page('B') }), mem: makeStore() };
  const r = await run(ctx, {}, { respectRobots: false });
  assert.equal(r.summary.newPages, 2);
});

test('crawlProject: sitemap urls are seeded (one level of index)', async () => {
  const ctx = {
    ...makeSite({
      '/robots.txt': `Sitemap: ${HOST}/sitemap_index.xml`,
      '/sitemap_index.xml': `<sitemapindex><sitemap><loc>${HOST}/s1.xml</loc></sitemap></sitemapindex>`,
      '/s1.xml': `<urlset><url><loc>${HOST}/orphan</loc></url></urlset>`,
      '/': page('Home'), '/orphan': page('Orphan')
    }),
    mem: makeStore()
  };
  const r = await run(ctx);
  assert.equal(r.summary.newPages, 2);
});

test('crawlProject: budget exhausted saves frontier and the next call resumes', async () => {
  const ctx = { ...makeSite(basic()), mem: makeStore() };
  let t = 0;
  const clock = () => t;
  const slowFetch = async (u, o) => { const r = await ctx.fakeFetch(u, o); t += 100; return r; };
  const r1 = await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 1 }, mode: 'incremental', now: NOW,
    options: { fetchPage: slowFetch, store: ctx.mem.store, sleep: async () => {}, clock, budgetMs: 250 }
  });
  assert.equal(r1.summary.hasMore, true);
  assert.ok(r1.summary.queueLeft > 0);
  const st = ctx.mem.getState();
  assert.equal(st.status, 'running');
  assert.ok(Array.isArray(st.frontier) && st.frontier.length > 0);
  const firstRound = new Set(ctx.fetched.filter((u) => !u.endsWith('robots.txt') && !u.endsWith('sitemap.xml')));
  ctx.fetched.length = 0;

  const r2 = await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 1 }, mode: 'incremental', now: new Date(NOW.getTime() + 300000),
    options: { fetchPage: slowFetch, store: ctx.mem.store, sleep: async () => {}, clock, budgetMs: 100000 }
  });
  assert.equal(r2.summary.hasMore, false);
  assert.equal(ctx.mem.getState().status, 'idle');
  for (const u of ctx.fetched) assert.ok(!firstRound.has(u), `refetched ${u}`);
  assert.equal(ctx.mem.pages.size, 5);
});

test('crawlProject: persisted frontier is capped at 5000 and flags frontierTrimmed', async () => {
  const links = Array.from({ length: 5200 }, (_, i) => `/p${i}`);
  const ctx = { ...makeSite({ '/': page('Home', links) }), mem: makeStore() };
  let t = 0;
  const f = async (u, o) => { const r = await ctx.fakeFetch(u, o); t += 100; return r; };
  const r = await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 1, maxUrls: 100000 }, mode: 'incremental', now: NOW,
    options: { fetchPage: f, store: ctx.mem.store, sleep: async () => {}, clock: () => t, budgetMs: 350 }
  });
  assert.equal(r.summary.hasMore, true);
  assert.equal(ctx.mem.getState().frontier.length, 5000);
  assert.equal(r.summary.frontierTrimmed, true);
});

test('crawlProject: concurrency is hard-capped at 5', async () => {
  const links = Array.from({ length: 30 }, (_, i) => `/p${i}`);
  const ctx = { ...makeSite({ '/': page('Home', links) }), mem: makeStore() };
  let active = 0; let peak = 0;
  const f = async (u, o) => {
    active += 1; peak = Math.max(peak, active);
    await new Promise((res) => setTimeout(res, 2));
    active -= 1;
    return ctx.fakeFetch(u, o);
  };
  await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 50 }, mode: 'incremental', now: NOW,
    options: { fetchPage: f, store: ctx.mem.store, sleep: async () => {} }
  });
  assert.ok(peak <= 5, `peak ${peak}`);
});

test('crawlProject: invalid or private project URL fails without throwing', async () => {
  const ctx = { ...makeSite({}), mem: makeStore() };
  const bad = await crawlProject({
    env: {}, project: { ...PROJECT, full_url: 'http://127.0.0.1/' }, settings: SETTINGS, mode: 'incremental', now: NOW,
    options: { fetchPage: ctx.fakeFetch, store: ctx.mem.store }
  });
  assert.equal(bad.status, 'failed');
  const none = await crawlProject({
    env: {}, project: { ...PROJECT, full_url: '' }, settings: SETTINGS, mode: 'incremental', now: NOW,
    options: { fetchPage: ctx.fakeFetch, store: ctx.mem.store }
  });
  assert.equal(none.status, 'failed');
  assert.equal(ctx.fetched.length, 0);
});

test('crawlProject: full mode re-queues removed known URLs', async () => {
  const ctx = { ...makeSite({ '/': page('Home'), '/old': page('Old') }), mem: makeStore() };
  ctx.mem.pages.set(urlHash(`${HOST}/old`), { url: `${HOST}/old`, content_hash: 'x', state: 'removed' });
  await run(ctx, {}, {}, 'incremental');
  assert.ok(!ctx.fetched.includes(`${HOST}/old`));
  await run(ctx, {}, {}, 'full');
  assert.ok(ctx.fetched.includes(`${HOST}/old`));
});
