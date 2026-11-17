import test from 'node:test';
import assert from 'node:assert/strict';
import { extractEntitiesViaNlp } from '../functions/_lib/nlp-client.js';

const ok = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const SERVICE = {
  engine: 'hybrid',
  entities: [
    { entity: 'Tower Tech', type: 'Organization', mentions: 2, salience: 1, confidence: 0.99 },
    { entity: 'Lahore', type: 'Location', mentions: 1, salience: 0.5, confidence: 0.98 },
  ],
};

test('posts text and limit to the local service and returns app-shaped entities', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, body: JSON.parse(init.body), method: init.method }; return ok(SERVICE)(); };
  const out = await extractEntitiesViaNlp('Tower Tech is in Lahore.', { limit: 25, env: {}, fetchImpl });
  assert.equal(seen.url, 'http://127.0.0.1:8765/entities');
  assert.equal(seen.method, 'POST');
  assert.deepEqual(seen.body, { text: 'Tower Tech is in Lahore.', limit: 25 });
  assert.deepEqual(out.map((e) => [e.entity, e.type, e.mentions, e.salience]), [['Tower Tech', 'Organization', 2, 1], ['Lahore', 'Location', 1, 0.5]]);
  assert.equal(out.engine, 'hybrid');
});

test('NLP_SERVICE_URL overrides the address and "off" disables the service without any request', async () => {
  let url;
  await extractEntitiesViaNlp('x', { env: { NLP_SERVICE_URL: 'http://10.0.0.9:9000/' }, fetchImpl: async (u) => { url = u; return ok(SERVICE)(); } });
  assert.equal(url, 'http://10.0.0.9:9000/entities');

  let called = false;
  const off = await extractEntitiesViaNlp('x', { env: { NLP_SERVICE_URL: 'off' }, fetchImpl: async () => { called = true; return ok(SERVICE)(); } });
  assert.equal(off, null);
  assert.equal(called, false);
});

test('any failure returns null so callers fall back: refused, timeout, HTTP error, bad shape, empty text', async () => {
  const fail = async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); };
  assert.equal(await extractEntitiesViaNlp('hello world', { env: {}, fetchImpl: fail }), null);
  assert.equal(await extractEntitiesViaNlp('hello', { env: {}, fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }), null);
  assert.equal(await extractEntitiesViaNlp('hello', { env: {}, fetchImpl: ok({ nope: true }) }), null);
  assert.equal(await extractEntitiesViaNlp('hello', { env: {}, fetchImpl: ok({ entities: [{ entity: 5 }] }) }), null);
  assert.equal(await extractEntitiesViaNlp('   ', { env: {}, fetchImpl: ok(SERVICE) }), null);
  assert.equal(await extractEntitiesViaNlp('hello', { env: {}, fetchImpl: ok({ engine: 'spacy', entities: [] }) }) .then((r) => r), null, 'an empty answer is treated as unavailable so the local extractor can run');
});

test('a hung service is abandoned after the timeout', async () => {
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
  const started = Date.now();
  assert.equal(await extractEntitiesViaNlp('hello', { env: {}, fetchImpl: hang, timeoutMs: 80 }), null);
  assert.ok(Date.now() - started < 2000);
});

test('very long text is capped before being sent', async () => {
  let sent;
  await extractEntitiesViaNlp('a '.repeat(400000), { env: {}, fetchImpl: async (u, init) => { sent = JSON.parse(init.body).text; return ok(SERVICE)(); } });
  assert.ok(sent.length <= 200000);
});
