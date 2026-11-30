import test from 'node:test';
import assert from 'node:assert/strict';
import { applyProfileFields, validateProfileFields, MAX_FIELDS } from '../functions/_lib/content-writer-profile.js';
import { onRequest } from '../functions/api/content-writer-merge.js';

test('merging replaces only the keys sent; everything else is untouched; null deletes; the input is never mutated', () => {
  const current = { contentWriterStates_a: { content: 'A' }, contentWriterStates_b: { content: 'B' }, contentWriterArticles: [{ id: 'a' }], updatedAt: 'x' };
  const snapshot = JSON.stringify(current);
  const next = applyProfileFields(current, { contentWriterStates_b: { content: 'B2', extra: 1 }, contentWriterStates_c: { content: 'C' } });
  assert.deepEqual(next.contentWriterStates_a, { content: 'A' }, 'another article is not touched');
  assert.deepEqual(next.contentWriterStates_b, { content: 'B2', extra: 1 }, 'the changed key is replaced whole');
  assert.deepEqual(next.contentWriterArticles, [{ id: 'a' }]);
  assert.equal(next.updatedAt, 'x');
  assert.ok('contentWriterStates_c' in next);
  assert.equal(JSON.stringify(current), snapshot);
  const deleted = applyProfileFields(next, { contentWriterStates_a: null });
  assert.ok(!('contentWriterStates_a' in deleted) && 'contentWriterStates_b' in deleted);
  assert.deepEqual(applyProfileFields(null, { contentWriterArticles: [] }), { contentWriterArticles: [] });
  assert.deepEqual(applyProfileFields([], { contentWriterArticles: [] }), { contentWriterArticles: [] }, 'a corrupt (array) document is not extended');
});

test('only the Writer own keys with the right shapes are accepted', () => {
  assert.deepEqual(Object.keys(validateProfileFields({ contentWriterStates_article_1795: { a: 1 }, contentWriterArticles: [] })), ['contentWriterStates_article_1795', 'contentWriterArticles']);
  assert.deepEqual(validateProfileFields({ contentWriterStates_x: null }), { contentWriterStates_x: null }, 'null = delete');
  for (const bad of [null, [], 'x', {}, { other: 1 }, { 'contentWriterStates_ bad': {} }, { contentWriterArticles: {} }, { contentWriterStates_a: [] }, { contentWriterStates_a: 'text' }]) {
    assert.throws(() => validateProfileFields(bad), (e) => e.status === 400, JSON.stringify(bad));
  }
  const many = Object.fromEntries(Array.from({ length: MAX_FIELDS + 1 }, (_, i) => [`contentWriterStates_${i}`, {}]));
  assert.throws(() => validateProfileFields(many), /Too many fields/);
  assert.throws(() => validateProfileFields({ contentWriterStates_big: { text: 'x'.repeat(8 * 1024 * 1024 + 1) } }), /too large/);
});

const put = (body, deps) => onRequest({ request: new Request('http://x/api/content-writer-merge', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env: {} }, deps);

test('the route saves for the signed-in user only, and reports what it merged', async () => {
  let seen;
  const res = await put({ contentWriterStates_a1: { content: 'hi' } }, { requireUser: async () => ({ uid: 42 }), merge: async (env, userId, fields) => { seen = { userId, fields }; return { bytes: 123 }; } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, success: true, merged: ['contentWriterStates_a1'], bytes: 123 });
  assert.deepEqual(seen, { userId: '42', fields: { contentWriterStates_a1: { content: 'hi' } } });
});

test('the route rejects the unauthenticated, the malformed and other methods without touching the database', async () => {
  let touched = false;
  const merge = async () => { touched = true; return {}; };
  const unauth = await put({ contentWriterArticles: [] }, { requireUser: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); }, merge });
  assert.equal(unauth.status, 401);
  assert.equal((await put({ nope: 1 }, { requireUser: async () => ({ uid: 1 }), merge })).status, 400);
  assert.equal((await onRequest({ request: new Request('http://x/api/content-writer-merge', { method: 'GET' }), env: {} }, { merge })).status, 405);
  assert.equal(touched, false);
});

test('a database failure is reported with its reason (never a bare "could not save")', async () => {
  const res = await put({ contentWriterArticles: [] }, { requireUser: async () => ({ uid: 1 }), merge: async () => { throw new Error('ER_NET_PACKET_TOO_LARGE'); } });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /could not be stored: ER_NET_PACKET_TOO_LARGE/);
});
