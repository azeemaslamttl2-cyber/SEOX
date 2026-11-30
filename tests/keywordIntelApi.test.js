import test from 'node:test';
import assert from 'node:assert/strict';
import { handleKeywordIntelRequest } from '../functions/api/keywords/intel.js';

const USER = { uid: '7', admin: false };
const ADMIN = { uid: '1', admin: true };

function harness(user = USER, svcOver = {}) {
  const calls = [];
  const rec = (name, ret) => async (...args) => { calls.push({ name, args }); return typeof ret === 'function' ? ret(...args) : ret; };
  const service = {
    listKeywords: rec('listKeywords', { rows: [], total: 0 }),
    keywordCounts: rec('keywordCounts', { counts: {} }),
    dashboardSummary: rec('dashboardSummary', { top: [] }),
    relevanceDetail: rec('relevanceDetail', { keywordId: 5 }),
    setOverride: rec('setOverride', { id: 5, override_state: 'relevant' }),
    getSettings: rec('getSettings', { defaultLimit: 10 }),
    saveSettings: rec('saveSettings', { defaultLimit: 20 }),
    ...svcOver
  };
  const verifyAccessToken = async (req) => {
    if (!req.headers.get('authorization')) { const e = new Error('Unauthorized'); e.status = 401; throw e; }
    return user;
  };
  const call = (method, path, body) => handleKeywordIntelRequest({
    request: new Request(`http://x/api/keywords/intel${path}`, {
      method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
    }),
    env: {}
  }, { service, verifyAccessToken });
  return { calls, call, service, verifyAccessToken };
}

test('auth required, no-store everywhere, OPTIONS preflight', async () => {
  const h = harness();
  const res = await handleKeywordIntelRequest({ request: new Request('http://x/api/keywords/intel?projectId=p', { method: 'GET' }), env: {} }, { service: h.service, verifyAccessToken: h.verifyAccessToken });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const ok = await h.call('GET', '?view=new&projectId=p1');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const opt = await handleKeywordIntelRequest({ request: new Request('http://x/api/keywords/intel', { method: 'OPTIONS' }), env: {} }, { service: h.service });
  assert.equal(opt.status, 204);
});

test('view routing and parameter pass-through', async () => {
  const h = harness();
  await h.call('GET', '?view=new&projectId=p1&range=3m&limit=5&offset=10&sort=clicks&dir=asc&brand=branded&q=shoes');
  const c = h.calls.at(-1);
  assert.equal(c.name, 'listKeywords');
  assert.deepEqual(c.args.slice(0, 3), ['7', 'p1', 'new']);
  assert.equal(c.args[3].range, '3m');
  assert.equal(c.args[3].limit, '5');
  assert.equal(c.args[3].q, 'shoes');
  assert.equal(c.args[4], 'user');
  for (const v of ['low-hanging', 'lost', 'all']) {
    await h.call('GET', `?view=${v}&projectId=p1`);
    assert.equal(h.calls.at(-1).args[2], v);
  }
  await h.call('GET', '?projectId=p1');
  assert.equal(h.calls.at(-1).name, 'dashboardSummary');
  await h.call('GET', '?view=dashboard&projectId=p1&from=2026-10-01&to=2026-10-10');
  assert.equal(h.calls.at(-1).args[2].from, '2026-10-01');
  await h.call('GET', '?view=counts&projectId=p1');
  assert.equal(h.calls.at(-1).name, 'keywordCounts');
  await h.call('GET', '?view=settings&projectId=p1');
  assert.equal(h.calls.at(-1).name, 'getSettings');
});

test('400 for bad view / missing projectId; service 400/404 surface with their message', async () => {
  const h = harness();
  assert.equal((await h.call('GET', '?view=nope&projectId=p1')).status, 400);
  assert.equal((await h.call('GET', '?view=new')).status, 400);
  const h2 = harness(USER, {
    listKeywords: async () => { const e = new Error('limit must be an integer'); e.status = 400; throw e; },
    keywordCounts: async () => { const e = new Error('Project not found'); e.status = 404; throw e; }
  });
  const r = await h2.call('GET', '?view=new&projectId=p1&limit=zz');
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'limit must be an integer');
  assert.equal((await h2.call('GET', '?view=counts&projectId=other')).status, 404);
});

test('hidden categories: service 403 passes through; detail view and PUT are admin only', async () => {
  const h = harness(USER, { listKeywords: async () => { const e = new Error('You do not have access to hidden keywords.'); e.status = 403; throw e; } });
  assert.equal((await h.call('GET', '?view=all&projectId=p1&relevance=all')).status, 403);
  assert.equal((await h.call('GET', '?view=detail&projectId=p1&keywordId=5')).status, 403);
  assert.equal((await h.call('PUT', '', { projectId: 'p1', keywordId: 5, state: 'relevant' })).status, 403);
  assert.equal((await h.call('PUT', '', { projectId: 'p1', settings: { defaultLimit: 20 } })).status, 403);
  assert.ok(!h.calls.some((c) => c.name === 'setOverride' || c.name === 'saveSettings' || c.name === 'relevanceDetail'));
});

test('admin: detail, override (numeric actor = own id), clear with null, settings save', async () => {
  const h = harness(ADMIN);
  const d = await h.call('GET', '?view=detail&projectId=p1&keywordId=5');
  assert.equal(d.status, 200);
  assert.equal(h.calls.at(-1).name, 'relevanceDetail');
  assert.equal(h.calls.at(-1).args[2], '5');
  const o = await h.call('PUT', '', { projectId: 'p1', keywordId: 5, state: 'relevant' });
  assert.equal(o.status, 200);
  const call = h.calls.at(-1);
  assert.equal(call.name, 'setOverride');
  assert.deepEqual(call.args.slice(0, 4), ['1', 'p1', 5, 'relevant']);
  assert.deepEqual(call.args[4], { role: 'admin', actorId: 1 });
  await h.call('PUT', '', { projectId: 'p1', keywordId: 5, state: null });
  assert.equal(h.calls.at(-1).args[3], null);
  const s = await h.call('PUT', '', { projectId: 'p1', settings: { defaultLimit: 20 } });
  assert.equal(s.status, 200);
  assert.equal(h.calls.at(-1).name, 'saveSettings');
  // relevance filter for admins is forwarded with the admin role
  await h.call('GET', '?view=all&projectId=p1&relevance=needs_review');
  assert.equal(h.calls.at(-1).args[4], 'admin');
});

test('PUT validation: 400s', async () => {
  const h = harness(ADMIN);
  assert.equal((await h.call('PUT', '', { keywordId: 5, state: 'relevant' })).status, 400);
  assert.equal((await h.call('PUT', '', { projectId: 'p1' })).status, 400);
  assert.equal((await h.call('PUT', '', { projectId: 'p1', keywordId: 5 })).status, 400); // state missing
  assert.equal((await h.call('PUT', '', { projectId: 'p1', keywordId: 5, state: 'x', settings: {} })).status, 400);
  assert.equal((await h.call('PUT', '', { projectId: 'p1', settings: [] })).status, 400);
  assert.equal((await h.call('POST', '?projectId=p1')).status, 405);
});

test('5xx is generic: no stack, no internal message, no keys', async () => {
  const h = harness(USER, { listKeywords: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5 password=hunter2 Bearer abc.def'); } });
  const orig = console.error; const logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const res = await h.call('GET', '?view=new&projectId=p1');
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), { error: 'Internal server error' });
    assert.doesNotMatch(text, /ECONNREFUSED|hunter2|stack|at /);
    assert.ok(logged.every((l) => !/abc\.def/.test(l)));
  } finally { console.error = orig; }
});

test('non-numeric uid is rejected as 401', async () => {
  const h = harness({ uid: 'abc', admin: true });
  assert.equal((await h.call('GET', '?view=new&projectId=p1')).status, 401);
});

test('auth-lookup 503 is propagated with a generic message; unexpected errors stay 500', async () => {
  const h = harness();
  const orig = console.error; console.error = () => {};
  try {
    const res = await handleKeywordIntelRequest({ request: new Request('http://x/api/keywords/intel?projectId=p1', { headers: { authorization: 'Bearer t' } }), env: {} }, {
      service: h.service,
      verifyAccessToken: async () => { const e = new Error('mysql password=hunter2 down'); e.status = 503; throw e; }
    });
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.doesNotMatch(text, /hunter2/);
    assert.equal(JSON.parse(text).error, 'Service temporarily unavailable');
  } finally { console.error = orig; }
});

test('cannibalization view: routing, options pass-through, isAdmin flag', async () => {
  const h = harness(USER, { listCannibalization: async (...args) => { h.calls.push({ name: 'listCannibalization', args }); return { rows: [], total: 0 }; } });
  const res = await h.call('GET', '?view=cannibalization&projectId=p1&range=3m&limit=25&offset=25&q=shoes&status=likely&sort=impressions&minImpressions=10');
  assert.equal(res.status, 200);
  const c = h.calls.at(-1);
  assert.equal(c.name, 'listCannibalization');
  assert.deepEqual(c.args.slice(0, 2), ['7', 'p1']);
  assert.equal(c.args[2].range, '3m');
  assert.equal(c.args[2].limit, '25');
  assert.equal(c.args[2].offset, '25');
  assert.equal(c.args[2].q, 'shoes');
  assert.equal(c.args[2].status, 'likely');
  assert.equal(c.args[2].sort, 'impressions');
  assert.equal(c.args[2].minImpressions, '10');
  assert.deepEqual(c.args[3], { isAdmin: false });
  const a = harness(ADMIN, { listCannibalization: async (...args) => { a.calls.push({ name: 'listCannibalization', args }); return { rows: [] }; } });
  await a.call('GET', '?view=cannibalization&projectId=p1&relevance=all');
  assert.deepEqual(a.calls.at(-1).args[3], { isAdmin: true });
  assert.equal(a.calls.at(-1).args[2].relevance, 'all');
});

test('cannibalization view: status whitelist is a 400, missing projectId is a 400, service errors surface', async () => {
  const h = harness(USER, { listCannibalization: async () => { const e = new Error('You do not have access to hidden keywords.'); e.status = 403; throw e; } });
  const bad = await h.call('GET', '?view=cannibalization&projectId=p1&status=critical');
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /status must be one of/);
  assert.equal((await h.call('GET', '?view=cannibalization')).status, 400);
  assert.equal((await h.call('GET', '?view=cannibalization&projectId=p1&relevance=all')).status, 403);
  for (const s of ['all', 'likely', 'possible', 'normal']) {
    assert.notEqual((await h.call('GET', `?view=cannibalization&projectId=p1&status=${s}`)).status, 400);
  }
});
