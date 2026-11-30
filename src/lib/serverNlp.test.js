import test from 'node:test';
import assert from 'node:assert/strict';

import { fetchServerNlp, fetchServerEntities } from './serverNlp.js';

const reply = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('posts JSON with the session token and returns data', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init, body: JSON.parse(init.body) }; return reply(200, { data: { engine: 'hybrid', entities: [{ entity: 'A' }] } })(); };
  const data = await fetchServerNlp('/api/nlp/entities', { mode: 'text' }, { token: 'tok', fetchImpl });
  assert.equal(seen.url, '/api/nlp/entities');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  assert.deepEqual(seen.body, { mode: 'text' });
  assert.equal(data.engine, 'hybrid');
});

test('returns null (so callers use their local engine) when signed out, on HTTP errors, bad bodies and network errors', async () => {
  let called = false;
  assert.equal(await fetchServerNlp('/x', {}, { token: '', fetchImpl: async () => { called = true; } }), null);
  assert.equal(called, false, 'no request without a session token');
  assert.equal(await fetchServerNlp('/x', {}, { token: 't', fetchImpl: reply(401, { error: 'no' }) }), null);
  assert.equal(await fetchServerNlp('/x', {}, { token: 't', fetchImpl: reply(200, { nothing: true }) }), null);
  assert.equal(await fetchServerNlp('/x', {}, { token: 't', fetchImpl: async () => { throw new Error('offline'); } }), null);
});

test('a hung server is abandoned after the timeout', async () => {
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const started = Date.now();
  assert.equal(await fetchServerNlp('/x', {}, { token: 't', fetchImpl: hang, timeoutMs: 60 }), null);
  assert.ok(Date.now() - started < 2000);
});

test('fetchServerEntities sends capped text and returns entities only when there are some', async () => {
  let sent;
  const fetchImpl = async (url, init) => { sent = JSON.parse(init.body); return reply(200, { data: { entities: [{ entity: 'Google', type: 'Organization' }] } })(); };
  const out = await fetchServerEntities('x '.repeat(100000), 12, { token: 't', fetchImpl });
  assert.deepEqual(out, [{ entity: 'Google', type: 'Organization' }]);
  assert.equal(sent.mode, 'text');
  assert.equal(sent.limit, 12);
  assert.ok(sent.content.length <= 60000);
  assert.equal(await fetchServerEntities('hello', 12, { token: 't', fetchImpl: reply(200, { data: { entities: [] } }) }), null);
});
