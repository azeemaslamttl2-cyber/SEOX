import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { handleStudioSettingsRequest } from '../functions/api/studio/settings.js';
import { STUDIO_DEFAULTS } from '../functions/_lib/studio-settings.js';

const authed = async () => ({ uid: '1' });
const unauth = async () => { const e = new Error('Unauthorized'); e.status = 401; throw e; };
const req = (method, path, body) => new Request(`http://x${path}`, {
  method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
});

function memStore() {
  const calls = [];
  return {
    calls,
    getStudioSettings: async (u, p) => { calls.push(['get', u, p]); return { ...STUDIO_DEFAULTS }; },
    saveStudioSettings: async (u, p, patch) => {
      calls.push(['save', u, p, patch]);
      if (patch.targetScore === 'bad') return { ok: false, errors: ['targetScore must be a number'] };
      return { ok: true, settings: { ...STUDIO_DEFAULTS, ...patch } };
    }
  };
}
const run = (r, deps) => handleStudioSettingsRequest({ request: r, env: {} }, { db: createFakeStudioDb(), requireUser: authed, ...deps });

test('settings: 401 without session, 405 for POST, 400 without projectId', async () => {
  assert.equal((await run(req('GET', '/api/studio/settings?projectId=p1'), { requireUser: unauth })).status, 401);
  assert.equal((await run(req('POST', '/api/studio/settings?projectId=p1', {}))).status, 405);
  assert.equal((await run(req('GET', '/api/studio/settings'))).status, 400);
});

test('settings: foreign project is 404 for GET and PUT and never touches the store', async () => {
  const settings = memStore();
  for (const r of [req('GET', '/api/studio/settings?projectId=other'), req('PUT', '/api/studio/settings?projectId=other', { settings: { targetScore: 90 } })]) {
    assert.equal((await run(r, { settings })).status, 404);
  }
  assert.equal(settings.calls.length, 0);
});

test('settings: GET returns settings, PUT saves and returns merged settings', async () => {
  const settings = memStore();
  const g = await run(req('GET', '/api/studio/settings?projectId=p1'), { settings });
  assert.equal(g.status, 200);
  assert.equal((await g.json()).settings.targetScore, 95);
  const p = await run(req('PUT', '/api/studio/settings?projectId=p1', { settings: { targetScore: 80 } }), { settings });
  assert.equal(p.status, 200);
  assert.equal((await p.json()).settings.targetScore, 80);
  assert.deepEqual(settings.calls[1].slice(0, 3), ['save', '1', 'p1']);
});

test('settings: invalid PUT is 400 with errors list', async () => {
  const res = await run(req('PUT', '/api/studio/settings?projectId=p1', { settings: { targetScore: 'bad' } }), { settings: memStore() });
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json()).errors, ['targetScore must be a number']);
});

test('settings: real validation rejects malformed settings and empty bodies', async () => {
  const res = await run(req('PUT', '/api/studio/settings?projectId=p1', { settings: { scoreWeights: { intent: 'x' } } }));
  assert.equal(res.status, 400);
  assert.ok((await res.json()).errors.length > 0);
  const res2 = await run(req('PUT', '/api/studio/settings?projectId=p1', {}));
  assert.equal(res2.status, 400);
});
