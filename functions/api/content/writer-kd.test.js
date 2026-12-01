import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from './writer-kd.js';
import { StudioError } from '../../_lib/studio-access.js';

function harness() {
  const runs = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const analyses = [];
  const store = {
    startRun: async (db, key, meta) => {
      const running = runs.find((r) => r.status === 'running' && r.articleId === key.articleId);
      if (running) return { id: running.id, alreadyRunning: true };
      runs.push({ id: runs.length + 1, status: 'running', ...key, ...meta });
      return { id: runs.length, alreadyRunning: false };
    },
    finishRun: async (db, id, result) => Object.assign(runs[id - 1], { status: 'done', result }),
    failRun: async (db, id, message) => Object.assign(runs[id - 1], { status: 'failed', error: message }),
    latestRun: async () => runs.at(-1) || null,
    listRuns: async () => [...runs].reverse(),
    getRun: async (db, key, id) => runs[Number(id) - 1] || null,
  };
  const deps = {
    store,
    db: { queryOne: async () => ({ full_url: 'https://own.com', domain: 'own.com' }) },
    requireUser: async () => ({ uid: 7 }),
    assertProjectAccess: async (db, uid, projectId) => { if (projectId !== 'p1') throw new StudioError('Project not found.', 404); },
    runKdAnalysis: async (input) => { analyses.push(input); await gate; return { version: 'kd-1', scores: { overall: 10 } }; },
  };
  return { deps, runs, analyses, release: () => release() };
}

const url = 'https://x.test/api/content/writer-kd';
const post = (body) => new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const good = { action: 'analyze', projectId: 'p1', articleId: 'article_1', keyword: 'solar', country: 'Pakistan', competitorUrls: ['https://a.com/x'] };
const call = async (deps, request) => { const response = await onRequest({ request, env: {} }, deps); return { status: response.status, body: await response.json() }; };

test('input is checked', async () => {
  const { deps } = harness();
  assert.equal((await call({ ...deps, requireUser: async () => null }, post(good))).status, 401);
  assert.equal((await call(deps, post({ ...good, projectId: 'other' }))).status, 404);
  assert.equal((await call(deps, post({ ...good, keyword: '  ' }))).status, 400);
  assert.equal((await call(deps, post({ ...good, country: 'Narnia' }))).status, 400);
  assert.equal((await call(deps, post({ ...good, articleId: '../x' }))).status, 400);
});

test('analyze answers at once, runs in the background once, and the result can be read', async () => {
  const { deps, runs, analyses, release } = harness();
  const first = await call(deps, post(good));
  assert.deepEqual([first.status, first.body.id, first.body.status], [202, 1, 'running']);
  const second = await call(deps, post(good));
  assert.equal(second.body.id, 1);
  assert.equal(analyses.length, 1, 'no duplicate paid analysis');
  assert.deepEqual([analyses[0].userId, analyses[0].ownDomain, analyses[0].keyword], [7, 'own.com', 'solar']);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs[0].status, 'done');
  const read = await call(deps, new Request(`${url}?projectId=p1&articleId=article_1`));
  assert.equal(read.body.run.result.scores.overall, 10);
  const history = await call(deps, new Request(`${url}?projectId=p1&articleId=article_1&history=1`));
  assert.equal(history.body.runs.length, 1);
  assert.equal(history.body.runs[0].result, undefined);
});

test('a failing analysis is recorded as failed', async () => {
  const { deps, runs } = harness();
  await call({ ...deps, runKdAnalysis: async () => { throw new Error('exploded'); } }, post(good));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([runs[0].status, runs[0].error], ['failed', 'exploded']);
});
