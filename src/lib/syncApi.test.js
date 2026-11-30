import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchOverview, fetchProjectSync, saveProjectSync, setProjectPaused, runProjectSync, fetchCrawlPages, syncApiUrl, __setDeps
} from './syncApi.js';

function setup(status, payload) {
  const calls = [];
  const cleared = [];
  __setDeps({
    fetch: async (url, init) => { calls.push({ url, init }); return { status, ok: status >= 200 && status < 300, json: async () => payload }; },
    getSessionToken: () => 'tok123',
    clearSession: () => cleared.push(1),
    origin: 'https://app.test'
  });
  return { calls, cleared };
}

test('syncApiUrl skips empty values', () => {
  __setDeps({ origin: 'https://app.test' });
  assert.equal(syncApiUrl({ view: 'overview', limit: 50, status: '', failed: null }), '/api/sync?view=overview&limit=50');
});

test('fetchOverview builds URL and auth header', async () => {
  const { calls } = setup(200, { projects: [{ project_id: 'a' }] });
  const res = await fetchOverview({ limit: 50, offset: 100, status: 'failed', automation: 'on', mode: 'full', failed: true });
  assert.equal(res.projects.length, 1);
  assert.equal(calls[0].url, '/api/sync?view=overview&limit=50&offset=100&status=failed&automation=on&mode=full&failed=1');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.get('Authorization'), 'Bearer tok123');
});

test('fetchProjectSync and fetchCrawlPages URLs', async () => {
  const { calls } = setup(200, {});
  await fetchProjectSync('p 1');
  await fetchCrawlPages('p1', { state: 'new', limit: 25, offset: 0 });
  assert.equal(calls[0].url, '/api/sync?projectId=p+1');
  assert.equal(calls[1].url, '/api/sync?projectId=p1&view=pages&state=new&limit=25&offset=0');
});

test('save / pause / run send JSON bodies', async () => {
  const { calls } = setup(200, { settings: {} });
  await saveProjectSync('p1', { enabled: true });
  await setProjectPaused('p1', true);
  await runProjectSync('p1', { scope: 'gsc', mode: 'incremental' });
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { projectId: 'p1', settings: { enabled: true } });
  assert.equal(calls[0].init.headers.get('Content-Type'), 'application/json');
  assert.deepEqual(JSON.parse(calls[1].init.body), { projectId: 'p1', pause: true });
  assert.equal(calls[2].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[2].init.body), { projectId: 'p1', action: 'run', scope: 'gsc', mode: 'incremental' });
});

test('runProjectSync defaults scope to all and omits mode when absent', async () => {
  const { calls } = setup(202, { queued: true });
  await runProjectSync('p1');
  assert.deepEqual(JSON.parse(calls[0].init.body), { projectId: 'p1', action: 'run', scope: 'all' });
});

test('401 clears the session and throws the API message', async () => {
  const { cleared } = setup(401, { error: 'Unauthorized' });
  await assert.rejects(fetchOverview({}), /Unauthorized/);
  assert.equal(cleared.length, 1);
});

test('409 and 422 messages surface verbatim without clearing session', async () => {
  let s = setup(409, { error: 'A sync is already running for this project.' });
  await assert.rejects(runProjectSync('p1', { scope: 'all' }), (e) => e.message === 'A sync is already running for this project.' && e.status === 409);
  assert.equal(s.cleared.length, 0);
  s = setup(422, { error: 'No sync source is enabled for this scope.' });
  await assert.rejects(runProjectSync('p1', { scope: 'crawl' }), /No sync source is enabled for this scope\./);
});

test('non-JSON error falls back to HTTP status', async () => {
  __setDeps({ fetch: async () => ({ status: 500, ok: false, json: async () => { throw new Error('x'); } }), getSessionToken: () => null, clearSession() {}, origin: 'https://app.test' });
  await assert.rejects(fetchOverview({}), /HTTP 500/);
});
