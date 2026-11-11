import test from 'node:test';
import assert from 'node:assert/strict';
import { testConnection, createPost, updatePost, listCategories, confirmPost, redactSecrets, WpError } from '../functions/_lib/studio-wp.js';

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
