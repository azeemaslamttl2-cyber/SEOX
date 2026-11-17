import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { onRequest } from './entities.js';

const ARTICLE = 'Google announced a major update. Google said PageRank still matters. Moz and Ahrefs reviewed the Google announcement.';

function call(body, { method = 'POST', deps = {}, env = {}, headers = {} } = {}) {
  const request = new Request('https://example.com/api/nlp/entities', {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
  return onRequest({ request, env: { NLP_SERVICE_URL: 'off', ...env } }, { requireUser: async () => ({ uid: 'u1' }), ...deps });
}

test('requires a signed-in user', async () => {
  const response = await call({ mode: 'text', content: ARTICLE }, { deps: { requireUser: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); } } });
  assert.equal(response.status, 401);
});

test('only POST is accepted and OPTIONS answers the preflight', async () => {
  assert.equal((await call(null, { method: 'GET' })).status, 405);
  assert.equal((await call(null, { method: 'OPTIONS' })).status, 204);
});

test('validates input like the Entities Extractor (400 with a message)', async () => {
  const response = await call({ mode: 'text', content: '   ' });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /content is required/i);
});

test('returns the NLP service entities and the engine used', async () => {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ engine: 'hybrid', entities: [{ entity: 'Ahrefs', type: 'Organization', mentions: 1, salience: 1 }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await call({ mode: 'text', content: ARTICLE, limit: 5 }, { env: { NLP_SERVICE_URL: `http://127.0.0.1:${server.address().port}` } });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.success, true);
    assert.equal(payload.data.engine, 'hybrid');
    assert.equal(payload.data.entities[0].entity, 'Ahrefs');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('falls back to the local extractor when the NLP service is off', async () => {
  const response = await call({ mode: 'text', content: ARTICLE });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.engine, 'local');
  assert.ok(payload.data.entities.some((e) => e.entity === 'Google'));
});
