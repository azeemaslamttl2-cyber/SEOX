import test from 'node:test';
import assert from 'node:assert/strict';
import { loadContentWriterProfile, saveContentWriterProfile, updateContentWriterProfile } from './contentWriterProfile.js';

const ok = (body = {}) => ({ ok: true, status: 200, json: async () => body, clone() { return this; } });
const fail = (status, body, { json = true } = {}) => ({ ok: false, status, json: async () => { if (!json) throw new SyntaxError('x'); return body; }, clone() { return this; } });

async function withFetch(handler, run) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined }); return handler(url, init, calls); };
  try { await run(calls); } finally { globalThis.fetch = real; }
}

test('a save sends only the changed fields to the merge endpoint, with no download of the profile first', async () => {
  await withFetch(() => ok({ ok: true }), async (calls) => {
    await updateContentWriterProfile({ contentWriterStates_article_1: { content: '<p>x</p>' } });
    assert.equal(calls.length, 1, 'one request, not a GET followed by a PUT');
    assert.deepEqual([calls[0].method, calls[0].url], ['PUT', '/api/content-writer-merge']);
    assert.deepEqual(Object.keys(calls[0].body), ['contentWriterStates_article_1']);
  });
});

test('a refused save explains itself: status and the server reason', async () => {
  await withFetch(() => fail(401, { error: 'Invalid or expired session.' }), async () => {
    await assert.rejects(() => updateContentWriterProfile({ contentWriterArticles: [] }), /Could not save articles\. \(HTTP 401: Invalid or expired session\.\)/);
  });
  await withFetch(() => fail(502, null, { json: false }), async () => {
    await assert.rejects(() => updateContentWriterProfile({ contentWriterArticles: [] }), /\(HTTP 502\)/);
  });
  await withFetch(() => fail(500, { error: 'The article could not be stored: ER_NET_PACKET_TOO_LARGE' }), async () => {
    await assert.rejects(() => updateContentWriterProfile({ contentWriterArticles: [] }), /ER_NET_PACKET_TOO_LARGE/);
  });
});

test('an older server without the merge endpoint falls back to read-merge-write', async () => {
  await withFetch((url, init) => {
    if (url === '/api/content-writer-merge') return fail(404, {});
    if (init.method === 'PUT') return ok({});
    return ok({ contentWriterStates_a: { keep: true } });
  }, async (calls) => {
    await updateContentWriterProfile({ contentWriterStates_b: { n: 1 } });
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), ['PUT /api/content-writer-merge', 'GET /api/content-writer', 'PUT /api/content-writer']);
    assert.deepEqual(Object.keys(calls[2].body).sort(), ['contentWriterStates_a', 'contentWriterStates_b'], 'the other article is carried along');
  });
});

test('the fallback NEVER writes after a failed read (that used to erase every other article)', async () => {
  await withFetch((url, init) => {
    if (url === '/api/content-writer-merge') return fail(405, {});
    return init.method === 'PUT' ? ok({}) : fail(500, { error: 'db down' });
  }, async (calls) => {
    await assert.rejects(() => updateContentWriterProfile({ contentWriterStates_b: { n: 1 } }), /Could not load saved articles\. \(HTTP 500: db down\)/);
    assert.ok(!calls.some((c) => c.method === 'PUT' && c.url === '/api/content-writer'), 'no replace-everything write happened');
  });
});

test('load and the full-replace save also report the real status', async () => {
  await withFetch(() => fail(403, { error: 'nope' }), async () => {
    await assert.rejects(() => loadContentWriterProfile(), /\(HTTP 403: nope\)/);
    await assert.rejects(() => saveContentWriterProfile({}), /Could not save articles\. \(HTTP 403: nope\)/);
  });
});
