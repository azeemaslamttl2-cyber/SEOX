import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { autoGenerateSuggestions, resetAutoGenerateCooldown, RETRY_COOLDOWN_MS } from './autorun.js';

const user = { id: 2 };
const base = { user, projectId: 'p1', project: { url: 'https://a.com', name: '' }, moduleId: 'gsc', env: {}, db: {} };

beforeEach(() => resetAutoGenerateCooldown());

test('generates when the project has no saved analysis', async () => {
  let calls = 0;
  const r = await autoGenerateSuggestions({
    ...base,
    getLatest: async () => null,
    generate: async () => { calls += 1; return { status: 'ok' }; },
  });
  assert.equal(calls, 1);
  assert.deepEqual(r, { started: true, status: 'ok' });
});

test('never regenerates when an analysis already exists', async () => {
  let calls = 0;
  const r = await autoGenerateSuggestions({
    ...base,
    getLatest: async () => ({ id: 9 }),
    generate: async () => { calls += 1; return { status: 'ok' }; },
  });
  assert.equal(calls, 0);
  assert.equal(r.reason, 'exists');
});

test('a failed attempt backs off, then retries after the cooldown', async () => {
  let calls = 0;
  const opts = { ...base, getLatest: async () => null, generate: async () => { calls += 1; return { status: 'model_error' }; } };
  assert.equal((await autoGenerateSuggestions({ ...opts, now: 1000 })).reason, 'model_error');
  assert.equal((await autoGenerateSuggestions({ ...opts, now: 2000 })).reason, 'cooldown');
  assert.equal(calls, 1);
  await autoGenerateSuggestions({ ...opts, now: 1000 + RETRY_COOLDOWN_MS + 1 });
  assert.equal(calls, 2);
});

test('busy does not start the cooldown and errors never throw', async () => {
  let calls = 0;
  await autoGenerateSuggestions({ ...base, getLatest: async () => null, generate: async () => { calls += 1; return { status: 'busy' }; } });
  await autoGenerateSuggestions({ ...base, getLatest: async () => null, generate: async () => { calls += 1; return { status: 'ok' }; } });
  assert.equal(calls, 2);

  const r = await autoGenerateSuggestions({ ...base, projectId: 'p2', getLatest: async () => { throw new Error('db down'); } });
  assert.equal(r.reason, 'error');
});
