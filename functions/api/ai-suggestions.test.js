import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from './ai-suggestions.js';
import { fingerprintResult } from '../_lib/ai-suggestions/schema.js';

const authed = (id) => async () => ({ id, uid: `u${id}` });
const unauth = async () => { const e = new Error('Unauthorized'); e.status = 401; throw e; };

function fakeDb({ toolResult = null, analyses = [], owners = {} } = {}) {
  return {
    async queryOne(sql, params) {
      if (sql.includes('FROM tool_results')) return toolResult ? { result: JSON.stringify(toolResult), updated_at: 'x' } : null;
      if (sql.includes('SELECT id FROM ai_analyses')) return owners[params[0]] === params[1] ? { id: params[0] } : null;
      if (sql.includes('FROM ai_analyses') && sql.includes('data_fingerprint')) {
        const a = analyses[0];
        return a ? { id: a.id, data_fingerprint: a.fp, response_json: '{"recommendations":[]}', model: 'm', created_at: 'c' } : null;
      }
      return null;
    },
    async query(sql) {
      if (sql.includes('FROM ai_analyses')) return analyses.map((a) => ({ id: a.id, created_at: 'c' }));
      return [];
    },
    async insert() { return { insertId: 1 }; },
  };
}

const req = (method, url, body, headers = {}) => new Request(`http://x${url}`, {
  method,
  headers: { 'content-type': 'application/json', ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const okResult = { status: 'ok', analysis: { id: 1, fingerprint: 'f', response: {}, model: 'm', createdAt: 'c' } };
const mk = (over = {}) => createHandler({
  requireUser: authed(1),
  db: fakeDb(),
  generate: async () => okResult,
  consumeRateLimit: async () => {},
  ...over,
});
const getReq = () => ({ request: req('GET', '/?action=get&module=eeat&projectId=p'), env: {} });
const post = (body) => ({ request: req('POST', '/', body), env: {} });

test('unauthenticated -> 401', async () => {
  const res = await mk({ requireUser: unauth })(getReq());
  assert.equal(res.status, 401);
  assert.equal((await res.json()).status, 'unauthorized');
});

test('get with no row -> hasResult false, analysis null', async () => {
  const res = await mk()(getReq());
  const b = await res.json();
  assert.equal(res.status, 200);
  assert.equal(b.hasResult, false);
  assert.equal(b.analysis, null);
  assert.equal(b.stale, false);
});

test('get stale when tool_result changed', async () => {
  const db = fakeDb({ toolResult: { a: 2 }, analyses: [{ id: 5, fp: fingerprintResult({ a: 1 }) }] });
  const b = await (await mk({ db })(getReq())).json();
  assert.equal(b.hasResult, true);
  assert.equal(b.stale, true);
  const db2 = fakeDb({ toolResult: { a: 1 }, analyses: [{ id: 5, fp: fingerprintResult({ a: 1 }) }] });
  const b2 = await (await mk({ db: db2 })(getReq())).json();
  assert.equal(b2.stale, false);
});

test('bad module / missing projectId -> 400', async () => {
  let res = await mk()({ request: req('GET', '/?action=get&module=nope&projectId=p'), env: {} });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).status, 'validation_error');
  res = await mk()({ request: req('GET', '/?action=get&module=eeat'), env: {} });
  assert.equal(res.status, 400);
});

test('status for another users analysis -> 404', async () => {
  const db = fakeDb({ owners: { 7: 1 } });
  const body = { action: 'status', analysisId: 7, recommendationId: 'r1', status: 'Resolved' };
  assert.equal((await mk({ db, requireUser: authed(2) })(post(body))).status, 404);
  assert.equal((await mk({ db })(post(body))).status, 200);
  assert.equal((await mk({ db })(post({ ...body, status: 'Nope' }))).status, 400);
  assert.equal((await mk({ db })(post({ ...body, analysisId: 'x' }))).status, 400);
});

test('generate status mapping', async () => {
  const map = { busy: 409, invalid_output: 422, no_key: 424, model_error: 502, no_data: 200 };
  for (const [status, code] of Object.entries(map)) {
    const h = mk({ generate: async () => ({ status, message: 'm' }) });
    const res = await h(post({ action: 'generate', module: 'eeat', projectId: 'p' }));
    assert.equal(res.status, code, status);
    assert.equal((await res.json()).status, status);
  }
});

test('generate ok returns full shape and passes project', async () => {
  let args;
  const h = mk({ generate: async (a) => { args = a; return { status: 'ok', analysis: { ...okResult.analysis, id: 3 } }; } });
  const res = await h(post({ action: 'generate', module: 'eeat', projectId: ' p ', projectUrl: 'https://a.com', projectName: 'A' }));
  const b = await res.json();
  assert.equal(res.status, 200);
  assert.equal(b.analysis.id, 3);
  assert.equal(b.stale, false);
  assert.equal(b.hasResult, true);
  assert.deepEqual(b.statuses, {});
  assert.equal(args.projectId, 'p');
  assert.equal(args.moduleId, 'eeat');
  assert.deepEqual(args.project, { url: 'https://a.com', name: 'A' });
  assert.equal(args.user.id, 1);
});

test('generate rate limit first -> 429, no generate call', async () => {
  let called = false;
  const h = mk({
    consumeRateLimit: async () => { const e = new Error('slow'); e.status = 429; throw e; },
    generate: async () => { called = true; return {}; },
  });
  const res = await h(post({ action: 'generate', module: 'eeat', projectId: 'p' }));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).status, 'rate_limited');
  assert.equal(called, false);
});

test('5xx does not leak internal message', async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    const h = mk({ generate: async () => { throw new Error('secret sk-123'); } });
    const res = await h(post({ action: 'generate', module: 'eeat', projectId: 'p' }));
    assert.equal(res.status, 500);
    assert.doesNotMatch(JSON.stringify(await res.json()), /sk-123/);
  } finally {
    console.error = orig;
  }
});

test('OPTIONS -> 200, other -> 405', async () => {
  assert.equal((await mk()({ request: req('OPTIONS', '/'), env: {} })).status, 200);
  assert.equal((await mk()({ request: req('DELETE', '/'), env: {} })).status, 405);
});
