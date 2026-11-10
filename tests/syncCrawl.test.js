import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCrawlText } from '../functions/_handlers/crawler-fetch.js';
import { urlHash, contentHash, classifyPage } from '../functions/_lib/sync-crawl-store.js';
import { fetchPage, matchesPatterns, parseRobots, isAllowedByRobots, isPublicAddress, makeSafeLookup, stripBrackets, isNonPublicIpLiteral } from '../functions/_lib/sync-crawl-fetch.js';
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
  assert.ok(Array.isArray(st.frontier.items) && st.frontier.items.length > 0);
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

test('crawlProject: queue stops growing at 5000 and flags frontierCapped (nothing queued is dropped)', async () => {
  const links = Array.from({ length: 5000 }, (_, i) => `/p${i}`);
  const more = Array.from({ length: 200 }, (_, i) => `/q${i}`);
  const ctx = { ...makeSite({ '/': page('Home', links), '/p0': page('P0', more) }), mem: makeStore() };
  let t = 0;
  const f = async (u, o) => { const r = await ctx.fakeFetch(u, o); t += 100; return r; };
  const r = await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 1, maxUrls: 100000 }, mode: 'incremental', now: NOW,
    options: { fetchPage: f, store: ctx.mem.store, sleep: async () => {}, clock: () => t, budgetMs: 350 }
  });
  assert.equal(r.summary.hasMore, true);
  assert.ok(ctx.mem.getState().frontier.items.length <= 5000 && ctx.mem.getState().frontier.items.length >= 4990);
  assert.equal(ctx.mem.getState().frontier.rootHost, 'example.com');
  assert.equal(r.summary.frontierCapped, true);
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

// ======================= review fixes =======================

const timed = (fn) => { const t = Date.now(); const out = fn(); return { ms: Date.now() - t, out }; };

// ---------- C-1: ReDoS ----------

test('ReDoS: sitemap scanner is linear on hostile input and handles CDATA/entities/caps', async () => {
  const { scanSitemapLocs } = await import('../functions/_handlers/crawler-fetch.js');
  for (const hostile of ['<loc>' + ' '.repeat(2_000_000) + 'x', '<loc>'.repeat(300_000), '<LOC ' .repeat(300_000)]) {
    assert.ok(timed(() => scanSitemapLocs(hostile)).ms < 1500);
  }
  const xml = '<URLSET><Url><LOC> https://e.com/a?x=1&amp;y=2 </LOC></Url><loc><![CDATA[https://e.com/c]]></loc></URLSET>';
  assert.deepEqual(scanSitemapLocs(xml), ['https://e.com/a?x=1&y=2', 'https://e.com/c']);
  const many = '<loc>https://e.com/x</loc>'.repeat(6000);
  assert.equal(scanSitemapLocs(many).length, 5000);
  assert.deepEqual(scanSitemapLocs(`<loc>https://e.com/${'a'.repeat(3000)}</loc>`), []);
});

test('ReDoS: robots and glob matching are linear on hostile patterns', () => {
  const path = '/' + 'a'.repeat(2000);
  const rules = { disallow: ['/*a*a*a*a*b', '/*a*a*a*a*a*a*a*a*b'], allow: [] };
  assert.ok(timed(() => isAllowedByRobots(path, rules)).ms < 500);
  assert.equal(isAllowedByRobots(path, rules), true);
  assert.ok(timed(() => matchesPatterns('https://e.com' + path, [], ['*a*a*a*a*b'])).ms < 500);
  // oversized URL is skipped before matching
  assert.equal(matchesPatterns('https://e.com/' + 'a'.repeat(3000), [], []), false);
  // semantics
  assert.equal(isAllowedByRobots('/x/y.pdf', { disallow: ['/*.pdf$'], allow: [] }), false);
  assert.equal(isAllowedByRobots('/x/y.pdf?z', { disallow: ['/*.pdf$'], allow: [] }), true);
  assert.equal(isAllowedByRobots('/shop', { disallow: ['/shop'], allow: ['/shop$'] }), true);
});

test('parseRobots caps rules per group and rule length', () => {
  const text = 'User-agent: *\n' + Array.from({ length: 800 }, (_, i) => `Disallow: /r${i}`).join('\n') + `\nDisallow: /${'x'.repeat(600)}\n`;
  const r = parseRobots(text, 'SEOXBot/1.0');
  assert.equal(r.disallow.length, 500);
});

test('parseRobots user-agent matching: empty/short tokens do not match, prefix >=4 does', () => {
  const t = (agent) => parseRobots(`User-agent: ${agent}\nDisallow: /x\n`, SEOX_UA_FOR_TEST).disallow.length;
  assert.equal(t(''), 0);
  assert.equal(t('s'), 0);
  assert.equal(t('bot'), 0);
  assert.equal(t('seox'), 1);
  assert.equal(t('SEOXBot'), 1);
  assert.equal(t('*'), 1);
  assert.equal(t('googlebot'), 0);
});
const SEOX_UA_FOR_TEST = 'SEOXBot/1.0 (+https://seox.local/crawler; compatible; site-audit)';

test('ReDoS: HTML parser stays fast on hostile 1MB inputs', () => {
  const N = 1_000_000;
  const inputs = {
    aRepeat: '<a'.repeat(N / 2),
    ltRepeat: '<'.repeat(N),
    unclosed: '<div'.repeat(N / 4),
    scripts: '<script'.repeat(N / 7),
    metas: '<meta '.repeat(N / 6),
    h1s: '<h1>'.repeat(N / 4),
    srcset: '<img ' + 'srcset="'.repeat(N / 8) + '>',
    longAttr: '<a ' + 'x'.repeat(N) + '>',
    manyEq: '<a ' + 'a='.repeat(N / 2) + '>'
  };
  for (const [name, html] of Object.entries(inputs)) {
    const { ms } = timed(() => parseCrawlText(html, 'text/html', 'https://e.com/'));
    assert.ok(ms < 2000, `${name} took ${ms}ms`);
  }
  assert.ok(timed(() => parseCrawlText('<loc>' + ' '.repeat(N) + 'x', 'application/xml', 'https://e.com/s.xml')).ms < 1500);
});

test('HTML parser output unchanged for normal pages', () => {
  const html = '<html><head><title>My &amp; Title</title><meta name="description" content="Desc"><link rel="canonical" href="/c"></head>' +
    '<body><h1>Head <b>one</b></h1><script>var a=1;</script><a href="/x" rel="nofollow">X <i>y</i></a><img src=/i.png alt=""></body></html>';
  const r = parseCrawlText(html, 'text/html', 'https://e.com/p');
  assert.equal(r.audit.titleText, 'My & Title');
  assert.equal(r.audit.h1Text, 'Head one');
  assert.equal(r.audit.metaDescriptionText, 'Desc');
  assert.equal(r.audit.canonicalUrl, 'https://e.com/c');
  assert.deepEqual(r.links.map((l) => [l.url, l.anchor, l.nofollow]), [['https://e.com/x', 'X y', true]]);
  assert.match(r.contentText, /Head one X y/);
  assert.equal(r.audit.missingImageAltCount, 1);
});

test('fetchPage does not run the HTML/XML parser for sitemaps', async () => {
  const fetchImpl = async () => resp(200, { 'content-type': 'application/xml' }, '<urlset><loc>' + ' '.repeat(50000) + 'x');
  const p = await fetchPage('https://e.com/sitemap.xml', { fetchImpl, timeoutMs: 1000 });
  assert.deepEqual(p.parsed.links, []);
  assert.ok(p.text.length > 50000);
});

// ---------- C-2: SSRF ----------

test('isPublicAddress: v4/v6 ranges', () => {
  const no = ['0.0.0.0', '10.1.1.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.1',
    '192.168.1.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '64:ff9b::7f00:1',
    '64:ff9b::10.0.0.1', '2001:db8::1', '::127.0.0.1', '2002:7f00:1::1', 'garbage', ''];
  for (const ip of no) assert.equal(isPublicAddress(ip), false, ip);
  const yes = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.0.1', '172.32.0.1', '100.63.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '2a00:1450:4001::200e'];
  for (const ip of yes) assert.equal(isPublicAddress(ip), true, ip);
});

const callLookup = (lookup, host, opts = {}) => new Promise((resolve) => lookup(host, opts, (err, a, f) => resolve({ err, a, f })));

test('makeSafeLookup: public only allowed, any private answer rejects, errors fail closed', async () => {
  const mk = (answers) => makeSafeLookup(async () => answers);
  let r = await callLookup(mk([{ address: '93.184.216.34', family: 4 }]), 'e.com', { all: true });
  assert.equal(r.err, null);
  assert.deepEqual(r.a, [{ address: '93.184.216.34', family: 4 }]);
  r = await callLookup(mk([{ address: '93.184.216.34', family: 4 }]), 'e.com');
  assert.equal(r.a, '93.184.216.34');
  assert.equal(r.f, 4);
  for (const bad of [
    [{ address: '10.0.0.5', family: 4 }],
    [{ address: 'fd00::1', family: 6 }],
    [{ address: '::ffff:127.0.0.1', family: 6 }],
    [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }],
    [{ address: '2606:4700::1', family: 6 }, { address: '169.254.169.254', family: 4 }],
    []
  ]) {
    r = await callLookup(mk(bad), 'evil.example', { all: true });
    assert.ok(r.err, JSON.stringify(bad));
    assert.equal(r.a, undefined);
  }
  r = await callLookup(makeSafeLookup(async () => { throw new Error('ESERVFAIL'); }), 'e.com', { all: true });
  assert.ok(r.err);
  r = await callLookup(mk([{ address: '93.184.216.34', family: 4 }, { address: '2606:4700::1', family: 6 }]), 'e.com', { all: true, family: 6 });
  assert.deepEqual(r.a.map((x) => x.family), [6]);
});

test('fetchPage default transport rejects private/mixed/error DNS even when no fetchImpl is injected', async () => {
  // No fetchImpl: the real node transport is used, but the injected resolver blocks before any socket opens.
  const priv = async () => [{ address: '10.0.0.7', family: 4 }];
  await assert.rejects(fetchPage('https://rebind.example/', { lookupImpl: priv, timeoutMs: 2000 }), (e) => e.code === 'SSRF_BLOCKED');
  const aaaa = async () => [{ address: '::1', family: 6 }];
  await assert.rejects(fetchPage('http://aaaa.example/', { lookupImpl: aaaa, timeoutMs: 2000 }), (e) => e.code === 'SSRF_BLOCKED');
  const mixed = async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }];
  await assert.rejects(fetchPage('http://mixed.example/', { lookupImpl: mixed, timeoutMs: 2000 }), (e) => e.code === 'SSRF_BLOCKED');
  const boom = async () => { throw new Error('SERVFAIL secret'); };
  await assert.rejects(fetchPage('http://err.example/', { lookupImpl: boom, timeoutMs: 2000 }), (e) => e.code === 'FETCH_FAILED' && !/secret/.test(e.message));
});

test('fetchPage only allows ports 80 and 443 on every hop', async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; return resp(200); };
  await assert.rejects(fetchPage('http://e.com:8080/', { fetchImpl, timeoutMs: 1000 }), (e) => e.code === 'SSRF_BLOCKED' && /port not allowed/.test(e.message));
  await assert.rejects(fetchPage('https://e.com:22/', { fetchImpl, timeoutMs: 1000 }), (e) => e.code === 'SSRF_BLOCKED');
  assert.equal(called, 0);
  const redir = async () => resp(302, { location: 'http://e.com:6379/' });
  await assert.rejects(fetchPage('https://e.com/', { fetchImpl: redir, timeoutMs: 1000 }), (e) => e.code === 'SSRF_BLOCKED' && /port not allowed/.test(e.message));
  const ok = async () => resp(200, { 'content-type': 'text/plain' }, 'x');
  assert.equal((await fetchPage('https://e.com:443/a', { fetchImpl: ok, timeoutMs: 1000 })).status, 200);
});

test('crawlProject: other ports are out of scope', async () => {
  const ctx = { ...makeSite({ '/': page('Home', ['https://example.com:8443/x', '/ok']), '/ok': page('OK') }), mem: makeStore() };
  await run(ctx);
  assert.ok(!ctx.fetched.some((u) => u.includes(':8443')));
  assert.ok(ctx.fetched.includes(`${HOST}/ok`));
});

// ---------- I-5: fetch body handling ----------

function readerResp(chunks, { neverResolve = false } = {}) {
  const state = { reads: 0, cancelled: false };
  const body = {
    getReader() {
      let i = 0;
      return {
        read() {
          state.reads += 1;
          if (neverResolve) return new Promise(() => {});
          return Promise.resolve(i < chunks.length ? { done: false, value: chunks[i++] } : { done: true });
        },
        async cancel() { state.cancelled = true; }
      };
    },
    async cancel() { state.cancelled = true; }
  };
  return { state, response: { status: 200, headers: { get: (k) => ({ 'content-type': 'text/plain' })[k.toLowerCase()] ?? null }, body } };
}

test('fetchPage stops reading and cancels the stream once maxBytes is exceeded', async () => {
  const chunks = Array.from({ length: 10 }, () => Buffer.alloc(600, 97));
  const { state, response } = readerResp(chunks);
  const p = await fetchPage('https://e.com/big.txt', { fetchImpl: async () => response, timeoutMs: 1000, maxBytes: 1000 });
  assert.equal(p.text.length, 1000);
  assert.equal(p.truncated, true);
  assert.equal(state.cancelled, true);
  assert.equal(state.reads, 2);
});

test('fetchPage aborts a stalled body with TIMEOUT using a real short timer', async () => {
  const { state, response } = readerResp([], { neverResolve: true });
  const t = Date.now();
  await assert.rejects(fetchPage('https://e.com/slow.txt', { fetchImpl: async () => response, timeoutMs: 60 }), (e) => e.code === 'TIMEOUT');
  assert.ok(Date.now() - t < 1500);
  assert.equal(state.cancelled, true);
  await assert.rejects(fetchPage('https://e.com/', { fetchImpl: () => new Promise(() => {}), timeoutMs: 60 }), (e) => e.code === 'TIMEOUT');
});

// ---------- I-5a: resume must not refetch ----------

const resumeSite = () => ({
  '/': page('Home', ['/a', '/b']),
  '/a': page('A', ['/', '/c']),
  '/b': page('B', ['/']),
  '/c': page('C', ['/'])
});

async function twoSlices(storeOverride) {
  const ctx = { ...makeSite(resumeSite()), mem: makeStore() };
  const store = { ...ctx.mem.store, ...(storeOverride || {}) };
  let t = 0;
  const f = async (u, o) => { const r = await ctx.fakeFetch(u, o); t += 100; return r; };
  const base = { fetchPage: f, store, sleep: async () => {}, clock: () => t };
  const s = { ...SETTINGS, concurrency: 1 };
  await crawlProject({ env: {}, project: PROJECT, settings: s, mode: 'incremental', now: NOW, options: { ...base, budgetMs: 250 } });
  ctx.fetched.length = 0;
  const r2 = await crawlProject({ env: {}, project: PROJECT, settings: s, mode: 'incremental', now: new Date(NOW.getTime() + 300000), options: { ...base, budgetMs: 100000 } });
  return { ctx, r2 };
}

test('resume: links back to already crawled pages are not refetched in slice 2', async () => {
  const { ctx, r2 } = await twoSlices();
  assert.equal(r2.summary.hasMore, false);
  assert.ok(!ctx.fetched.includes(`${HOST}/`), 'home was refetched');
  assert.equal(ctx.fetched.filter((u) => u === `${HOST}/a`).length, 1);
});

test('resume negative control: without the DB-derived seen-set the home page IS refetched', async () => {
  const { ctx } = await twoSlices({ getCrawledHashesSince: async () => [] });
  assert.ok(ctx.fetched.includes(`${HOST}/`));
});

// ---------- I-3: resumed frontier validation ----------

test('resume re-validates frontier items and accepts the legacy array shape', async () => {
  const ctx = { ...makeSite({ '/ok': page('OK'), '/x.png': 'img' }), mem: makeStore() };
  const items = [
    { url: `${HOST}/ok`, depth: 1 },
    { url: 'https://evil.example/steal', depth: 1 },
    { url: `${HOST}/logo.png`, depth: 1 },
    { url: 'https://example.com:8443/p', depth: 1 },
    { url: 'http://127.0.0.1/admin', depth: 1 }
  ];
  const mem = ctx.mem;
  await mem.store.saveCrawlState(1, 'p1', { status: 'running', cycleStartedAt: NOW, frontier: items, pagesThisCycle: 1 });
  const r = await run(ctx);
  assert.deepEqual(ctx.fetched.filter((u) => !u.endsWith('robots.txt')), [`${HOST}/ok`]);
  assert.equal(r.summary.hasMore, false);
});

test('resume with a different persisted rootHost resets the cycle', async () => {
  const ctx = { ...makeSite({ '/': page('Home') }), mem: makeStore() };
  await ctx.mem.store.saveCrawlState(1, 'p1', {
    status: 'running', cycleStartedAt: NOW, pagesThisCycle: 9,
    frontier: { rootHost: 'old.example', items: [{ url: 'https://old.example/zzz', depth: 1 }] }
  });
  const r = await run(ctx);
  assert.ok(ctx.fetched.includes(`${HOST}/`));
  assert.ok(!ctx.fetched.some((u) => u.includes('old.example')));
  assert.equal(r.summary.pagesThisCycle, 1);
});

// ---------- I-1: time bounds / shared limiter ----------

test('worst case stays within budget + 35s (nearly spent budget, slow page, 10s crawl-delay)', async () => {
  let t = 0;
  const clock = () => t;
  const sleep = async (ms) => { t += ms; };
  const site = makeSite({ '/robots.txt': 'User-agent: *\nCrawl-delay: 10', '/': page('Home', ['/a', '/b', '/c']), '/a': page('A'), '/b': page('B'), '/c': page('C') });
  const seenTimeouts = [];
  const f = async (u, o) => {
    seenTimeouts.push(o.timeoutMs);
    const r = await site.fakeFetch(u, o);
    t += Math.min(o.timeoutMs, u.endsWith('/') ? 20000 : 1000); // slow home page: bounded by its timeout
    return r;
  };
  const mem = makeStore();
  const r = await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 3, delayMs: 250, timeoutMs: 60000 }, mode: 'incremental', now: NOW,
    options: { fetchPage: f, store: mem.store, sleep, clock, budgetMs: 60000 }
  });
  assert.equal(r.status, 'completed');
  assert.ok(t <= 60000 + 35000, `elapsed ${t}`);
  assert.ok(seenTimeouts.every((x) => x <= 30000));
  assert.ok(Math.min(...seenTimeouts) >= 1000);
});

test('per-request timeout shrinks as the budget is spent and no sleep happens once out of budget', async () => {
  let t = 0;
  const sleeps = [];
  const timeouts = [];
  const site = makeSite({ '/': page('Home', ['/a']), '/a': page('A') });
  const f = async (u, o) => { timeouts.push(o.timeoutMs); t += 4000; return site.fakeFetch(u, o); };
  await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 1, delayMs: 5000, timeoutMs: 15000 }, mode: 'incremental', now: NOW,
    options: { fetchPage: f, store: makeStore().store, sleep: async (ms) => { sleeps.push(ms); t += ms; }, clock: () => t, budgetMs: 6000 }
  });
  assert.ok(timeouts.every((x) => x <= 11000));
  assert.ok(sleeps.every((ms) => ms < 6000));
});

test('delay is a shared limiter across workers (one start per interval)', async () => {
  let t = 0;
  const starts = [];
  const site = makeSite({ '/': page('Home', ['/a', '/b', '/c', '/d']), '/a': page('A'), '/b': page('B'), '/c': page('C'), '/d': page('D') });
  const f = async (u, o) => { if (!u.endsWith('robots.txt') && !u.endsWith('sitemap.xml')) starts.push(t); return site.fakeFetch(u, o); };
  await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 4, delayMs: 100 }, mode: 'incremental', now: NOW,
    options: { fetchPage: f, store: makeStore().store, sleep: async (ms) => { t += ms; }, clock: () => t, budgetMs: 100000 }
  });
  assert.equal(starts.length, 5);
  for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] - starts[i - 1] >= 100, `gap ${starts[i] - starts[i - 1]}`);
});

// ---------- robots availability, failures ----------

test('robots.txt 5xx with respectRobots: nothing is crawled, robotsUnavailable reported, state untouched', async () => {
  const ctx = { ...makeSite({ '/': page('Home') }), mem: makeStore() };
  const orig = ctx.fakeFetch;
  ctx.fakeFetch = async (u, o) => (u.endsWith('/robots.txt')
    ? { url: u, finalUrl: u, status: 503, contentType: 'text/html', sizeKb: 0, loadMs: 1, text: '', parsed: { links: [] } }
    : orig(u, o));
  const r = await run(ctx);
  assert.equal(r.status, 'completed');
  assert.equal(r.summary.robotsUnavailable, true);
  assert.equal(r.recordsProcessed, 0);
  assert.ok(!ctx.fetched.includes(`${HOST}/`));
  assert.equal(ctx.mem.log.saves.length, 0);
  const r2 = await run(ctx, {}, { respectRobots: false });
  assert.equal(r2.summary.newPages, 1);
});

test('a failing flush fails the run and stops the other workers', async () => {
  const links = Array.from({ length: 200 }, (_, i) => `/p${i}`);
  const ctx = { ...makeSite({ '/': page('Home', links) }), mem: makeStore() };
  let upserts = 0;
  const store = { ...ctx.mem.store, async upsertPages() { upserts += 1; throw new Error('db down'); } };
  const r = await crawlProject({
    env: {}, project: PROJECT, settings: { ...SETTINGS, concurrency: 5 }, mode: 'incremental', now: NOW,
    options: { fetchPage: ctx.fakeFetch, store, sleep: async () => {} }
  });
  assert.equal(r.status, 'failed');
  assert.ok(!/db down/.test(r.error));
  const after = upserts;
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(upserts, after);
});

// ---------- N-1 / N-2 ----------

test('2MB hostile HTML parses within the time bound and stays within caps', () => {
  const N = 2_000_000;
  const inputs = {
    srcsetFlood: '<img srcset="' + 'a,'.repeat(N / 2) + '">',
    imgSrcRepeat: '<img src=x>'.repeat(N / 11),
    imgAltRepeat: '<img src=/a.png alt>'.repeat(N / 20),
    ltRepeat: '<'.repeat(N),
    aRepeat: '<a'.repeat(N / 2),
    validAnchors: Array.from({ length: N / 30 }, (_, i) => `<a href="/p${i}">t</a>`).join('')
  };
  for (const [name, html] of Object.entries(inputs)) {
    const { ms, out } = timed(() => parseCrawlText(html, 'text/html', 'https://e.com/'));
    assert.ok(ms < 1500, `${name} took ${ms}ms`);
    assert.ok(out.links.length <= 5000, name);
    assert.ok(out.resources.length <= 5000 + 2000, name);
  }
  assert.equal(parseCrawlText(inputs.validAnchors, 'text/html', 'https://e.com/').truncatedForParse, true);
  assert.equal(parseCrawlText('<a href=/x>t</a>', 'text/html', 'https://e.com/').truncatedForParse, undefined);
});

test('seeded random HTML never throws, terminates fast and respects caps', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const frags = ['<a href="/x">', '</a>', '<img src=/i.png>', '<img srcset="/a 1x, /b 2x">', '<script>', '</script>', '<', '>', '"', '=', ' ', '<h1>', '</h1>', '<meta name=robots content=noindex>', '<title>', '</title>', '<body>', 'text'];
  const t0 = Date.now();
  for (let i = 0; i < 300; i += 1) {
    let html = '';
    const n = 1 + Math.floor(rnd() * 400);
    for (let k = 0; k < n; k += 1) html += frags[Math.floor(rnd() * frags.length)];
    const r = parseCrawlText(html, 'text/html', 'https://e.com/');
    assert.ok(Array.isArray(r.links) && Array.isArray(r.resources));
    assert.ok(r.links.length <= 5000);
  }
  assert.ok(Date.now() - t0 < 3000);
});

test('fetchPage rejects IP-literal hosts in reserved ranges and allows public literals', async () => {
  const ok = async () => resp(200, { 'content-type': 'text/plain' }, 'x');
  for (const u of ['http://198.51.100.10/', 'http://203.0.113.5/', 'http://192.0.2.1/', 'http://[::1]/', 'http://[2001:db8::1]/']) {
    await assert.rejects(fetchPage(u, { fetchImpl: ok, timeoutMs: 1000 }), (e) => e.code === 'SSRF_BLOCKED', u);
  }
  assert.equal((await fetchPage('http://93.184.216.34/', { fetchImpl: ok, timeoutMs: 1000 })).status, 200);
  const redir = async () => resp(302, { location: 'http://203.0.113.5/x' });
  await assert.rejects(fetchPage('https://e.com/', { fetchImpl: redir, timeoutMs: 1000 }), (e) => e.code === 'SSRF_BLOCKED');
});

test('bracketed IPv6 literals are judged by the new helper, not only by isBlockedFetchHostname', () => {
  assert.equal(stripBrackets('[::1]'), '::1');
  assert.equal(stripBrackets('example.com'), 'example.com');
  for (const h of ['[::1]', '[2001:db8::1]', '[fc00::1]', '[::ffff:198.51.100.10]', '198.51.100.10']) {
    assert.equal(isNonPublicIpLiteral(h), true, h);
  }
  assert.equal(isNonPublicIpLiteral('[2606:4700:4700::1111]'), false);
  assert.equal(isNonPublicIpLiteral('93.184.216.34'), false);
  assert.equal(isNonPublicIpLiteral('example.com'), false);
  assert.equal(isPublicAddress(stripBrackets('[2606:4700:4700::1111]')), true);
});

test('crawlProject summary counts pages truncated for parsing', async () => {
  const ctx = { ...makeSite({ '/': page('Home', ['/a']), '/a': page('A') }), mem: makeStore() };
  const orig = ctx.fakeFetch;
  ctx.fakeFetch = async (u, o) => {
    const r = await orig(u, o);
    if (u.endsWith('/a')) r.parsed = { ...r.parsed, truncatedForParse: true };
    return r;
  };
  const r = await run(ctx);
  assert.equal(r.summary.truncatedForParse, 1);
  const none = { ...makeSite({ '/': page('Home') }), mem: makeStore() };
  assert.equal((await run(none)).summary.truncatedForParse, 0);
});

test('matchesPatterns: cumulative budget exhausts and flags exceeded; per-call limit is small', () => {
  const budget = { left: 40, exceeded: false };
  const pats = ['/a/*/b/*/c/*'];
  let seen = 0;
  for (let i = 0; i < 50; i += 1) {
    matchesPatterns(`https://e.com/a/x${i}/b/y/c/z`, pats, [], budget);
    seen += 1;
    if (budget.exceeded) break;
  }
  assert.equal(budget.exceeded, true);
  assert.ok(seen < 50);
  assert.equal(matchesPatterns('https://e.com/a/x/b/y/c/z', pats, [], budget), false);
  // without a budget behaviour is unchanged
  assert.equal(matchesPatterns('https://e.com/a/x/b/y/c/z', pats, []), true);
});

test('crawlProject: exhausted pattern budget treats further links as out of scope and flags it', async () => {
  const ctx = { ...makeSite({ '/': page('Home', ['/a', '/b', '/c', '/d']), '/a': page('A'), '/b': page('B'), '/c': page('C'), '/d': page('D') }), mem: makeStore() };
  const r = await run(ctx, { patternBudgetSteps: 5 }, { includePatterns: ['/*'] });
  assert.equal(r.status, 'completed');
  assert.equal(r.summary.patternBudgetExceeded, true);
  const full = await run({ ...makeSite({ '/': page('Home', ['/a', '/b']), '/a': page('A'), '/b': page('B') }), mem: makeStore() }, {}, { includePatterns: ['/*'] });
  assert.equal(full.summary.patternBudgetExceeded, undefined);
});
