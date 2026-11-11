import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchDashboard, fetchKeywords, fetchCounts, fetchRelevanceDetail, setRelevanceOverride,
  fetchKeywordSettings, saveKeywordSettings, keywordIntelUrl, __setDeps
} from './keywordIntelApi.js';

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

test('url builder omits empty params', () => {
  __setDeps({ origin: 'https://app.test' });
  assert.equal(keywordIntelUrl({ view: 'new', projectId: 'p1', q: '', limit: null, offset: undefined }), '/api/keywords/intel?view=new&projectId=p1');
});

test('dashboard URL and bearer header', async () => {
  const { calls } = setup(200, { top: [] });
  await fetchDashboard('p 1', { range: '7d' });
  assert.equal(calls[0].url, '/api/keywords/intel?view=dashboard&projectId=p+1&range=7d');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.get('Authorization'), 'Bearer tok123');
});

test('custom range sends from/to; preset drops them', async () => {
  const { calls } = setup(200, {});
  await fetchDashboard('p1', { range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  await fetchDashboard('p1', { range: '28d', from: '2026-01-01', to: '2026-01-31' });
  assert.equal(calls[0].url, '/api/keywords/intel?view=dashboard&projectId=p1&range=custom&from=2026-01-01&to=2026-01-31');
  assert.equal(calls[1].url, '/api/keywords/intel?view=dashboard&projectId=p1&range=28d');
});

test('list URLs for every kind', async () => {
  const { calls } = setup(200, { rows: [] });
  for (const kind of ['new', 'low-hanging', 'lost', 'all']) {
    await fetchKeywords(kind, { projectId: 'p1', range: '3m', limit: 10, offset: 20, sort: 'clicks', dir: 'desc', relevance: 'irrelevant', brand: 'branded', q: 'seo tips' });
  }
  assert.equal(calls[0].url, '/api/keywords/intel?view=new&projectId=p1&range=3m&limit=10&offset=20&sort=clicks&dir=desc&relevance=irrelevant&brand=branded&q=seo+tips');
  assert.match(calls[1].url, /view=low-hanging/);
  assert.match(calls[2].url, /view=lost/);
  assert.match(calls[3].url, /view=all/);
});

test('fetchKeywords rejects unknown kind', () => {
  setup(200, {});
  assert.throws(() => fetchKeywords('bogus', { projectId: 'p1' }), /kind must be one of/);
});

test('counts, detail, settings GET URLs', async () => {
  const { calls } = setup(200, {});
  await fetchCounts('p1', { range: '12m', brand: 'non-branded' });
  await fetchRelevanceDetail('p1', 42);
  await fetchKeywordSettings('p1');
  assert.equal(calls[0].url, '/api/keywords/intel?view=counts&projectId=p1&range=12m&brand=non-branded');
  assert.equal(calls[1].url, '/api/keywords/intel?view=detail&projectId=p1&keywordId=42');
  assert.equal(calls[2].url, '/api/keywords/intel?view=settings&projectId=p1');
});

test('override and settings PUT bodies', async () => {
  const { calls } = setup(200, {});
  await setRelevanceOverride('p1', 7, 'irrelevant');
  await setRelevanceOverride('p1', 7, null);
  await saveKeywordSettings('p1', { defaultLimit: 10 });
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { projectId: 'p1', keywordId: 7, state: 'irrelevant' });
  assert.deepEqual(JSON.parse(calls[1].init.body), { projectId: 'p1', keywordId: 7, state: null });
  assert.deepEqual(JSON.parse(calls[2].init.body), { projectId: 'p1', settings: { defaultLimit: 10 } });
  assert.equal(calls[2].init.headers.get('Content-Type'), 'application/json');
  assert.equal(calls[0].url, '/api/keywords/intel');
});

test('401 clears the session', async () => {
  const { cleared } = setup(401, { error: 'Unauthorized' });
  await assert.rejects(fetchDashboard('p1', {}), (e) => e.status === 401 && /Unauthorized/.test(e.message));
  assert.equal(cleared.length, 1);
});

test('403 and 400 messages verbatim without clearing', async () => {
  let s = setup(403, { error: 'You do not have access to hidden keywords.' });
  await assert.rejects(fetchKeywords('new', { projectId: 'p1', relevance: 'irrelevant' }), (e) => e.message === 'You do not have access to hidden keywords.' && e.status === 403);
  assert.equal(s.cleared.length, 0);
  s = setup(400, { error: 'projectId is required' });
  await assert.rejects(fetchCounts(''), (e) => e.message === 'projectId is required' && e.status === 400);
});

test('non-JSON error falls back to HTTP status', async () => {
  __setDeps({ fetch: async () => ({ status: 500, ok: false, json: async () => { throw new Error('x'); } }), getSessionToken: () => null, clearSession() {}, origin: 'https://app.test' });
  await assert.rejects(fetchDashboard('p1'), /HTTP 500/);
});

test('AbortSignal is passed to fetch and abort rejects', async () => {
  const ctrl = new AbortController();
  let seen;
  __setDeps({
    fetch: async (url, init) => {
      seen = init.signal;
      if (init.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return { status: 200, ok: true, json: async () => ({}) };
    },
    getSessionToken: () => 't', clearSession() {}, origin: 'https://app.test'
  });
  ctrl.abort();
  await assert.rejects(fetchKeywords('new', { projectId: 'p1', signal: ctrl.signal }), { name: 'AbortError' });
  assert.equal(seen, ctrl.signal);
});

test('fetchCounts exact URL incl. filters', async () => {
  const { calls } = setup(200, {});
  await fetchCounts('p1', { range: '6m', relevance: 'irrelevant', brand: 'branded', q: 'shoes' });
  assert.equal(calls[0].url, '/api/keywords/intel?view=counts&projectId=p1&range=6m&relevance=irrelevant&brand=branded&q=shoes');
});

test('range normalised like the UI helpers', async () => {
  const { calls } = setup(200, {});
  await fetchCounts('p1', { range: 'bogus', from: '2026-01-01', to: '2026-01-31' });
  await fetchCounts('p1', { range: 'custom', from: '2026-01-01' });
  await fetchCounts('p1', {});
  assert.equal(calls[0].url, '/api/keywords/intel?view=counts&projectId=p1&range=28d');
  assert.equal(calls[1].url, '/api/keywords/intel?view=counts&projectId=p1&range=28d');
  assert.equal(calls[2].url, '/api/keywords/intel?view=counts&projectId=p1&range=28d');
});

test('fetchRelevanceDetail unwraps { detail } and passes bare payloads through', async () => {
  const inner = { keywordId: 42, category: 'relevant', score: 71, override: { state: 'irrelevant' } };
  setup(200, { detail: inner });
  assert.deepEqual(await fetchRelevanceDetail('p1', 42), inner);
  setup(200, inner);
  assert.deepEqual(await fetchRelevanceDetail('p1', 42), inner);
  setup(200, null);
  assert.equal(await fetchRelevanceDetail('p1', 42), null);
});
