import test, { mock } from 'node:test';
import http from 'node:http';
import https from 'node:https';
import assert from 'node:assert/strict';
import { safeNodeFetch, findPostBySlug, testConnection, createPost, updatePost, listCategories, confirmPost, redactSecrets, WpError } from '../functions/_lib/studio-wp.js';

const PW = 'abcd efgh ijkl mnop';
const conn = { siteUrl: 'https://blog.example.com', username: 'editor', applicationPassword: PW };
const res = (status, body, raw) => new Response(raw ?? JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fakeFetch = (handler) => { const calls = []; const fn = async (url, init) => { calls.push({ url, init }); return handler(url, init, calls.length); }; fn.calls = calls; return fn; };

test('testConnection sends Basic auth to /wp-json/wp/v2/users/me and returns the user', async () => {
  const f = fakeFetch(() => res(200, { id: 7, name: 'Ed', capabilities: { publish_posts: true, edit_posts: true } }));
  const r = await testConnection(conn, { fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(r.user.id, 7);
  assert.equal(r.user.canPublish, true);
  assert.match(f.calls[0].url, /^https:\/\/blog\.example\.com\/wp-json\/wp\/v2\/users\/me/);
  assert.equal(f.calls[0].init.headers.Authorization, `Basic ${Buffer.from(`editor:${PW.replace(/ /g, '')}`).toString('base64')}`);
});

test('401 is a normalised WpError and never contains the password or the Basic token', async () => {
  const f = fakeFetch(() => res(401, { code: 'incorrect_password', message: `Bad password ${PW} for editor` }));
  await assert.rejects(() => testConnection(conn, { fetchImpl: f }), (e) => {
    assert.ok(e instanceof WpError);
    assert.equal(e.code, 'unauthorized');
    assert.equal(e.httpStatus, 401);
    const blob = JSON.stringify({ m: e.message, s: e.stack });
    assert.ok(!blob.includes(PW) && !blob.includes(PW.replace(/ /g, '')));
    assert.ok(!blob.includes(Buffer.from(`editor:${PW.replace(/ /g, '')}`).toString('base64')));
    return true;
  });
});

test('a 200 that is not JSON, or has no post id, is not a success', async () => {
  await assert.rejects(() => testConnection(conn, { fetchImpl: fakeFetch(() => res(200, null, '<html>maintenance</html>')) }), (e) => e.code === 'invalid_response');
  await assert.rejects(() => testConnection(conn, { fetchImpl: fakeFetch(() => res(200, { name: 'x' })) }), (e) => e.code === 'invalid_response');
});

test('confirmPost: success only with 2xx AND numeric id AND a link', () => {
  assert.equal(confirmPost({ httpStatus: 201, json: { id: 5, link: 'https://x.test/a' } }).confirmed, true);
  assert.equal(confirmPost({ httpStatus: 201, json: { id: 5 } }).confirmed, false);
  assert.equal(confirmPost({ httpStatus: 201, json: { link: 'https://x.test/a' } }).confirmed, false);
  assert.equal(confirmPost({ httpStatus: 201, json: { id: 'abc', link: 'https://x.test/a' } }).confirmed, false);
  assert.equal(confirmPost({ httpStatus: 500, json: { id: 5, link: 'https://x.test/a' } }).confirmed, false);
});

test('createPost / updatePost / listCategories hit the right endpoints with the right bodies', async () => {
  const f = fakeFetch((url) => (url.includes('/categories') ? res(200, [{ id: 3, name: 'News', slug: 'news' }]) : res(201, { id: 11, link: 'https://blog.example.com/p', status: 'draft' })));
  const c = await createPost(conn, { title: 'T', content: '<p>x</p>', slug: 's', excerpt: 'e', status: 'draft', categories: [3] }, { fetchImpl: f });
  assert.equal(c.json.id, 11);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.match(f.calls[0].url, /\/wp-json\/wp\/v2\/posts$/);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { title: 'T', content: '<p>x</p>', slug: 's', excerpt: 'e', status: 'draft', categories: [3] });
  await updatePost(conn, 11, { status: 'publish' }, { fetchImpl: f });
  assert.match(f.calls[1].url, /\/wp-json\/wp\/v2\/posts\/11$/);
  assert.deepEqual(await listCategories(conn, { fetchImpl: f }), [{ id: 3, name: 'News', slug: 'news' }]);
  await assert.rejects(() => updatePost(conn, 'x', {}, { fetchImpl: f }), (e) => e.code === 'invalid_input');
});

test('SSRF: private, local and non-http hosts are rejected before any request is made', async () => {
  for (const siteUrl of ['https://127.0.0.1', 'http://localhost', 'https://192.168.1.5', 'https://10.0.0.8/blog', 'https://169.254.169.254', 'ftp://x.example.com', 'https://[::1]']) {
    const f = fakeFetch(() => res(200, { id: 1 }));
    await assert.rejects(() => testConnection({ ...conn, siteUrl }, { fetchImpl: f }), (e) => e instanceof WpError && e.code === 'invalid_site_url');
    assert.equal(f.calls.length, 0, siteUrl);
  }
});

test('redirects are not followed (the Authorization header can never reach another host)', async () => {
  const f = fakeFetch(() => new Response(null, { status: 301, headers: { location: 'https://evil.example.net/' } }));
  await assert.rejects(() => testConnection(conn, { fetchImpl: f }), (e) => e.code === 'redirected');
  assert.equal(f.calls.length, 1);
});

test('network errors and timeouts are normalised and scrubbed', async () => {
  await assert.rejects(() => testConnection(conn, { fetchImpl: async () => { throw new TypeError(`connect failed for editor:${PW}`); } }), (e) => e.code === 'network' && !e.message.includes(PW));
  await assert.rejects(() => testConnection(conn, { timeoutMs: 10, fetchImpl: (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) }), (e) => e.code === 'timeout');
});

test('redactSecrets removes password, base64 token and authorization headers', () => {
  const tok = Buffer.from(`editor:${PW.replace(/ /g, '')}`).toString('base64');
  const out = redactSecrets(`x ${PW} y ${PW.replace(/ /g, '')} Authorization: Basic ${tok} z`, conn);
  assert.ok(!out.includes('abcd') && !out.includes(tok));
});

test('SSRF: a public-looking hostname that RESOLVES to a private address is refused at connect time (no request sent)', async () => {
  for (const address of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '192.168.1.10', '::1']) {
    const lookupImpl = async () => [{ address, family: address.includes(':') ? 6 : 4 }];
    await assert.rejects(() => testConnection(conn, { lookupImpl }), (e) => e instanceof WpError && e.code === 'blocked_url', address);
  }
  // mixed answers (one public, one private) also fail closed
  const mixed = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }];
  await assert.rejects(() => testConnection(conn, { lookupImpl: mixed }), (e) => e.code === 'blocked_url');
});

test('SSRF: IP-literal private site URLs are refused and redirects are never followed', async () => {
  await assert.rejects(() => testConnection({ ...conn, siteUrl: 'http://127.0.0.1' }, {}), (e) => e instanceof WpError);
  const f = fakeFetch(() => new Response('', { status: 302, headers: { location: 'http://169.254.169.254/' } }));
  await assert.rejects(() => testConnection(conn, { fetchImpl: f }), (e) => e.code === 'redirected');
  assert.equal(f.calls.length, 1);
});

test('error text reflects at most a short sanitized snippet of the remote response', async () => {
  const f = fakeFetch(() => res(500, { message: `<script>alert(1)</script> ${'x'.repeat(5000)} Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==` }));
  await assert.rejects(() => testConnection(conn, { fetchImpl: f }), (e) => {
    assert.ok(e.message.length < 450, String(e.message.length));
    assert.doesNotMatch(e.message, /QWxhZGRpbjpvcGVuIHNlc2FtZQ/);
    return true;
  });
});

test('safeNodeFetch sets Content-Length from the byte length of the body (no chunked bodies)', async () => {
  const body = JSON.stringify({ title: 'Café ☃' });
  const seen = [];
  const fake = (_u, opts, cb) => {
    seen.push(opts);
    return { on() {}, write() {}, end() { setImmediate(() => { const { EventEmitter } = http; void EventEmitter; cb({ statusCode: 200, headers: {}, on(ev, fn) { if (ev === 'end') setImmediate(fn); } }); }); } };
  };
  const m1 = mock.method(https, 'request', fake);
  try {
    await safeNodeFetch('https://blog.example.com/wp-json/wp/v2/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, { lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }] });
    await safeNodeFetch('https://blog.example.com/wp-json/wp/v2/posts', { method: 'GET', headers: { Accept: 'x' } }, { lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }] });
  } finally { m1.mock.restore(); }
  assert.equal(seen[0].headers['Content-Length'], Buffer.byteLength(body));
  assert.ok(Buffer.byteLength(body) > body.length);
  assert.equal(seen[1].headers['Content-Length'], undefined);
});

test('findPostBySlug only returns an exact slug match in an adoptable status', async () => {
  const f = (list) => ({ fetchImpl: async () => res(200, list) });
  assert.equal(await findPostBySlug(conn, 'a', f([{ id: 1, slug: 'a-2', status: 'draft' }])), null);
  assert.equal(await findPostBySlug(conn, 'a', f([{ id: 1, slug: 'a', status: 'trash' }])), null);
  assert.equal((await findPostBySlug(conn, 'a', f([{ id: 2, slug: 'b', status: 'draft' }, { id: 1, slug: 'a', status: 'future' }]))).id, 1);
});
