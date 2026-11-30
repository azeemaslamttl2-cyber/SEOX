import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { onRequest } from './keywords.js';

const TEXT = 'Google improves search quality. Google search quality updates change ranking. Search quality raters review Google results.';

function call(body, { method = 'POST', deps = {}, env = {} } = {}) {
  const request = new Request('https://example.com/api/nlp/keywords', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
  return onRequest({ request, env: { NLP_SERVICE_URL: 'off', ...env } }, { requireUser: async () => ({ uid: 'u1' }), ...deps });
}

test('requires a signed-in user, POST only, OPTIONS preflight', async () => {
  const denied = await call({ mode: 'text', text: TEXT }, { deps: { requireUser: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); } } });
  assert.equal(denied.status, 401);
  assert.equal((await call(null, { method: 'GET' })).status, 405);
  assert.equal((await call(null, { method: 'OPTIONS' })).status, 204);
});

test('validates input (400 with a message)', async () => {
  const response = await call({ mode: 'text', text: '  ' });
  assert.equal(response.status, 400);
  assert.ok((await response.json()).error);
});

test('uses the NLP service entity types when available', async () => {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ engine: 'hybrid', entities: [{ entity: 'Google', type: 'Organization', mentions: 3, salience: 1 }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await call({ mode: 'text', text: TEXT }, { env: { NLP_SERVICE_URL: `http://127.0.0.1:${server.address().port}` } });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.data.engine, 'hybrid');
    assert.equal(payload.data.keywords.find((k) => k.keyword === 'Google').type, 'Organization');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('falls back to the local extractor when the NLP service is off', async () => {
  const response = await call({ mode: 'text', text: TEXT });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.data.engine, 'local');
  assert.ok(payload.data.keywordCount > 0);
});
