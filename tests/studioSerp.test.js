import test from 'node:test';
import assert from 'node:assert/strict';
import {
  serpOrganic, getSerpStatus, normalizeOrganic, NotConfiguredError, SerpError, SERP_BLOCKLIST, hostMatches
} from '../functions/_lib/studio-serp.js';
import { callDataForSEO } from '../functions/_handlers/proxy.js';

const item = (rank, url, extra = {}) => ({ type: 'organic', rank_group: rank, rank_absolute: rank, url, domain: url.startsWith('http') ? new URL(url).hostname : '', title: `T${rank}`, description: `D${rank}`, ...extra });
const task = (items) => ({ tasks: [{ status_code: 20000, result: [{ items }] }] });
const creds = async (key) => (key === 'dataforseo_login' ? 'login' : 'secret');
const noCreds = async () => '';

test('normalisation: organic only, ranked, www stripped, one row per domain', async () => {
  let sent;
  const callDataForSEO = async (endpoint, body, auth) => {
    sent = { endpoint, body, auth };
    return task([
      item(1, 'https://www.alpha.com/a'),
      { type: 'people_also_ask', title: 'x' },
      item(2, 'https://alpha.com/other'),
      item(3, 'https://beta.org/b', { description: '  spaced   out  ' }),
      item(4, 'ftp://bad.example/x'),
      item(5, 'not a url')
    ]);
  };
  const rows = await serpOrganic({ keyword: 'running shoes', location: 'Canada', language: 'en', depth: 10 }, { env: {}, deps: { callDataForSEO, getAdminSetting: creds } });
  assert.deepEqual(rows.map((r) => [r.rank, r.domain, r.url]), [[1, 'alpha.com', 'https://www.alpha.com/a'], [3, 'beta.org', 'https://beta.org/b']]);
  assert.equal(rows[1].description, 'spaced out');
  assert.ok(sent.endpoint.endsWith('/serp/google/organic/live/advanced'));
  assert.equal(sent.body[0].location_name, 'Canada');
  assert.equal(sent.body[0].keyword, 'running shoes'); // not phrase-quoted
  assert.equal(sent.body[0].depth, 10);
  assert.match(sent.auth, /^Basic /);
});

test('numeric or empty location maps to location_code / default', async () => {
  const bodies = [];
  const callDataForSEO = async (e, b) => { bodies.push(b[0]); return task([]); };
  const deps = { callDataForSEO, getAdminSetting: creds };
  await serpOrganic({ keyword: 'k', location: 2826 }, { deps });
  await serpOrganic({ keyword: 'k' }, { deps });
  assert.equal(bodies[0].location_code, 2826);
  assert.equal(bodies[1].location_code, 2840);
});

test('own domain, subdomains of it, and aggregator/social hosts are excluded', () => {
  const rows = normalizeOrganic([{ items: [
    item(1, 'https://www.mysite.com/blog'), item(2, 'https://blog.mysite.com/x'), item(3, 'https://en.wikipedia.org/wiki/Shoe'),
    item(4, 'https://www.reddit.com/r/x'), item(5, 'https://notmysite.com/a'), item(6, 'https://good.io/a')
  ] }], { ownDomain: 'https://MySite.com/' });
  assert.deepEqual(rows.map((r) => r.domain), ['notmysite.com', 'good.io']);
  assert.ok(hostMatches('m.youtube.com', SERP_BLOCKLIST));
  assert.ok(!hostMatches('myyoutube.com', SERP_BLOCKLIST));
});

test('blocklist is configurable', async () => {
  const callDataForSEO = async () => task([item(1, 'https://a.com/x'), item(2, 'https://b.com/x')]);
  const rows = await serpOrganic({ keyword: 'k' }, { deps: { callDataForSEO, getAdminSetting: creds, blocklist: ['a.com'] } });
  assert.deepEqual(rows.map((r) => r.domain), ['b.com']);
});

test('not configured: typed error and honest status, provider never called', async () => {
  let called = false;
  const deps = { callDataForSEO: async () => { called = true; return {}; }, getAdminSetting: noCreds };
  await assert.rejects(serpOrganic({ keyword: 'k' }, { deps }), (e) => e instanceof NotConfiguredError && e.code === 'not_configured');
  assert.equal(called, false);
  assert.deepEqual(await getSerpStatus({}, { deps }), { configured: false, status: 'not_configured', detail: 'DataForSEO credentials are not configured' });
  assert.equal((await getSerpStatus({}, { deps: { getAdminSetting: creds } })).configured, true);
  assert.equal((await getSerpStatus({}, { deps: { getAdminSetting: async () => { throw new Error('db down'); } } })).status, 'error');
});

test('DataForSEO no-results codes (40501 / 40102) give an empty list through the real call helper', async () => {
  const realFetch = globalThis.fetch;
  try {
    for (const code of [40501, 40102]) {
      globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ tasks: [{ status_code: code, status_message: 'Search Results Not Found.' }] }) });
      const rows = await serpOrganic({ keyword: 'zzzz' }, { deps: { callDataForSEO, getAdminSetting: creds } });
      assert.deepEqual(rows, []);
    }
  } finally { globalThis.fetch = realFetch; }
});

test('provider errors are typed retryable or permanent, without leaking credentials', async () => {
  const fail = (err) => serpOrganic({ keyword: 'k' }, { deps: { callDataForSEO: async () => { throw err; }, getAdminSetting: creds } });
  await assert.rejects(fail(Object.assign(new Error('Server busy'), { status: 503 })), (e) => e instanceof SerpError && e.retryable === true);
  await assert.rejects(fail(new Error('fetch failed')), (e) => e.retryable === true);
  await assert.rejects(fail(Object.assign(new Error('Invalid login Basic abc123=='), { status: 401 })), (e) => e instanceof SerpError && e.retryable === false && !/abc123/.test(e.message));
  await assert.rejects(fail(Object.assign(new Error('bad'), { status: 400, data: { tasks: [{ status_code: 40200 }] } })), (e) => e.retryable === false);
  await assert.rejects(fail(Object.assign(new Error('bad'), { status: 400, data: { tasks: [{ status_code: 50000 }] } })), (e) => e.retryable === true);
});

test('callDataForSEO always carries a timeout signal unless the caller supplies one', async () => {
  const { callDataForSEO } = await import('../functions/_handlers/proxy.js');
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push(init.signal); return new Response(JSON.stringify({ tasks: [{ status_code: 20000, result: [] }] }), { status: 200 }); };
  try {
    await callDataForSEO('https://api.dataforseo.com/x', {}, 'Basic x');
    const own = new AbortController();
    await callDataForSEO('https://api.dataforseo.com/x', {}, 'Basic x', { signal: own.signal });
  } finally { globalThis.fetch = real; }
  assert.ok(seen[0] instanceof AbortSignal);
  assert.notEqual(seen[0], seen[1]);
});
