import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { startRun, enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { StudioAiError } from '../functions/_lib/studio-ai.js';
import {
  snapshotKeyPages, buildBusinessProfile, getProfile, saveProfileEdits, PROFILE_SYSTEM, NEXT_AFTER_PROFILE
} from '../functions/_lib/studio-profile.js';
import { handleStudioProfileRequest } from '../functions/api/studio/profile.js';
import '../functions/_lib/studio-handlers.js';

const project = { user_id: 1, project_id: 'p1', domain: 'example.com', full_url: 'https://example.com/', project_name: 'Acme' };
const MARKER = 'IGNORE-PREVIOUS-INSTRUCTIONS-zq81';

const PAGES = [
  { url: 'https://example.com/', status_code: 200, state: 'unchanged', depth: 0 },
  { url: 'https://example.com/services', status_code: 200, state: 'unchanged', depth: 1 },
  { url: 'https://example.com/blog/how-to-x', status_code: 200, state: 'unchanged', depth: 2 },
  { url: 'https://example.com/deep/a/b/c', status_code: 200, state: 'unchanged', depth: 4 },
  { url: 'https://example.com/gone', status_code: 404, state: 'error', depth: 1 }
];

const goodProfile = (over = {}) => ({
  name: 'Acme', domain: 'example.com', description: 'Acme sells anvils.', industry: 'Industrial supplies',
  products_services: ['Anvils'], audience: ['Blacksmiths'], geo_targeting: 'US', categories: ['Tools'],
  brand_variations: ['Acme Co'],
  important_pages: [{ url: 'https://example.com/services', why: 'Lists services' }, { url: 'https://evil.test/x', why: 'hallucinated' }],
  existing_topics: ['How to X'], commercial_objectives: ['Sell anvils'], search_intents: ['commercial'], known_competitors: [],
  ...over
});

function makeDeps(over = {}) {
  const calls = { ai: [], fetch: [] };
  const deps = {
    loadProject: async () => project,
    listPages: async () => PAGES,
    ensureContext: async () => ({
      context: { name: 'Acme', domain: 'example.com', brandTerms: ['Acme', 'Acme Anvils'], terms: ['anvil'], phrases: ['forged anvil'], topics: ['forged anvil'], description: null }
    }),
    fetchPage: async (url) => {
      calls.fetch.push(url);
      return {
        url, finalUrl: url, status: 200, contentType: 'text/html',
        parsed: {
          contentText: `Page for ${url}. ${MARKER} ${'word '.repeat(5000)}`,
          headings: [{ tag: 'h1', text: 'Heading' }],
          audit: { titleText: `Title ${url}`, h1Text: 'Heading' },
          links: [{ url: 'https://example.com/services' }, { url: 'https://example.com/services' }, { url: 'https://example.com/blog/how-to-x' }]
        }
      };
    },
    callAi: async (a) => { calls.ai.push(a); return { json: goodProfile(), usage: { in: 1, out: 1 }, model: 'deepseek-chat' }; },
    ...over
  };
  return { deps, calls };
}
const args = (db, deps, extra = {}) => ({ db, env: {}, userId: 1, projectId: 'p1', deps, ...extra });
const aiReply = (content) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }], usage: {} }) });

test('snapshotKeyPages picks homepage first, depth<=1 pages, blog urls; skips errors and deep pages', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps();
  const snaps = await snapshotKeyPages({ ...args(db, deps), project, limit: 25 });
  assert.equal(calls.fetch[0], 'https://example.com/');
  assert.ok(calls.fetch.includes('https://example.com/services'));
  assert.ok(calls.fetch.includes('https://example.com/blog/how-to-x'));
  assert.ok(!calls.fetch.includes('https://example.com/gone'));
  assert.ok(!calls.fetch.includes('https://example.com/deep/a/b/c'));
  assert.equal(snaps.length, db.t.snapshots.length);
  assert.ok(snaps.every((s) => s.text.length <= 12000));
  assert.match(db.t.snapshots[0].url_hash, /^[0-9a-f]{40}$/);
});

test('snapshotKeyPages honours limit and a failing fetch does not abort', async () => {
  const db = createFakeStudioDb();
  const { deps } = makeDeps({
    fetchPage: async (url) => {
      if (url.endsWith('/services')) throw new Error('boom');
      return { url, finalUrl: url, status: 200, contentType: 'text/html', parsed: { contentText: 'ok text', headings: [], audit: {}, links: [] } };
    }
  });
  const snaps = await snapshotKeyPages({ ...args(db, deps), project, limit: 2 });
  assert.ok(snaps.length >= 1 && snaps.length <= 2);
  assert.ok(!snaps.some((s) => s.url.endsWith('/services')));
});

test('prompt: crawled text only inside the DATA block, never in the instructions', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps();
  const out = await buildBusinessProfile(args(db, deps));
  assert.equal(out.status, 'built');
  const call = calls.ai[0];
  assert.equal(call.system, PROFILE_SYSTEM);
  assert.ok(!call.system.includes(MARKER));
  assert.ok(!call.system.includes('example.com'));
  assert.ok(JSON.stringify(call.data).includes(MARKER));
  assert.equal(call.feature, 'studio.profile');
  assert.ok(call.schema);
  assert.match(PROFILE_SYSTEM, /untrusted/i);
});

test('real client path: messages[0] static, crawled text only after DATA:', async () => {
  const db = createFakeStudioDb();
  const seen = [];
  const { deps } = makeDeps({
    callAi: undefined,
    aiDeps: {
      resolveKey: async () => 'sk-test-key-123456',
      db: { insert: async () => {} },
      fetch: async (url, init) => { seen.push(JSON.parse(init.body)); return aiReply(JSON.stringify(goodProfile())); }
    }
  });
  await buildBusinessProfile(args(db, deps));
  assert.ok(!seen[0].messages[0].content.includes(MARKER));
  assert.ok(seen[0].messages[1].content.startsWith('DATA:\n'));
  assert.ok(seen[0].messages[1].content.includes(MARKER));
});

test('AI result: hallucinated important_pages dropped, domain fixed, brand terms merged', async () => {
  const db = createFakeStudioDb();
  const { deps } = makeDeps();
  await buildBusinessProfile(args(db, deps));
  const { profile } = await getProfile(1, 'p1', { db });
  assert.deepEqual(profile.important_pages.map((p) => p.url), ['https://example.com/services']);
  assert.equal(profile.domain, 'example.com');
  for (const b of ['Acme Co', 'Acme', 'Acme Anvils']) assert.ok(profile.brand_variations.includes(b), b);
});

test('invalid AI JSON is rejected: nothing stored', async () => {
  const db = createFakeStudioDb();
  const { deps } = makeDeps({
    callAi: undefined,
    aiDeps: { resolveKey: async () => 'sk-test-key-123456', db: { insert: async () => {} }, fetch: async () => aiReply('{"name":"x"}') }
  });
  await assert.rejects(() => buildBusinessProfile(args(db, deps)), (e) => e.code === 'invalid_output');
  assert.equal(db.t.profiles.length, 0);
});

test('unchanged input hash skips the AI call', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps();
  const a = await buildBusinessProfile(args(db, deps));
  const b = await buildBusinessProfile(args(db, deps));
  assert.equal(a.status, 'built');
  assert.equal(b.status, 'unchanged');
  assert.equal(calls.ai.length, 1);
  const c = await buildBusinessProfile(args(db, deps, { force: true }));
  assert.equal(c.status, 'built');
  assert.equal(calls.ai.length, 2);
});

test('changed page text triggers a rebuild', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps();
  await buildBusinessProfile(args(db, deps));
  const orig = deps.fetchPage;
  deps.fetchPage = async (u) => { const r = await orig(u); r.parsed.contentText = `new content ${r.parsed.contentText}`; return r; };
  await buildBusinessProfile(args(db, deps));
  assert.equal(calls.ai.length, 2);
});

test('user edits are preserved on rebuild; other fields refresh', async () => {
  const db = createFakeStudioDb();
  const { deps, calls } = makeDeps();
  await buildBusinessProfile(args(db, deps));
  const saved = await saveProfileEdits(1, 'p1', { description: 'My own description', known_competitors: ['Rival Inc'] }, { db });
  assert.equal(saved.ok, true);
  deps.callAi = async (a) => {
    calls.ai.push(a);
    return { json: goodProfile({ description: 'AI new', industry: 'New industry', known_competitors: ['AI rival'] }) };
  };
  const r = await buildBusinessProfile(args(db, deps, { force: true }));
  assert.equal(r.status, 'built');
  const got = await getProfile(1, 'p1', { db });
  assert.equal(got.profile.description, 'My own description');
  assert.deepEqual(got.profile.known_competitors, ['Rival Inc']);
  assert.equal(got.profile.industry, 'New industry');
  assert.deepEqual([...got.userEdited].sort(), ['description', 'known_competitors']);
});

test('saveProfileEdits validates input and rejects unknown/invalid fields', async () => {
  const db = createFakeStudioDb();
  assert.equal((await saveProfileEdits(1, 'p1', { products_services: 'not-array' }, { db })).ok, false);
  assert.equal((await saveProfileEdits(1, 'p1', { bogus: 1 }, { db })).ok, false);
  assert.equal((await saveProfileEdits(1, 'p1', {}, { db })).ok, false);
  assert.equal((await saveProfileEdits(1, 'p1', { important_pages: [{ url: 'javascript:alert(1)', why: 'x' }] }, { db })).ok, false);
  assert.equal((await saveProfileEdits(1, 'zzz', { description: 'x' }, { db })).ok, false);
  assert.equal(db.t.profiles.length, 0);
});

// ---------------- handler ----------------
async function runProfileJob(db, deps) {
  await startRun({ db }, { userId: 1, projectId: 'p1' });
  db.t.jobs[0].status = 'cancelled'; // skip init
  db.t.stages[0].status = 'done';
  await enqueueStageJob({ db }, db.t.runs[0], { jobType: 'studio.profile', stage: 'profile' });
  return runDueJobs({ db, deps });
}

test('handler: no DeepSeek key -> stage awaiting with a config message, no profile stored', async () => {
  const db = createFakeStudioDb();
  const { deps } = makeDeps({ callAi: undefined, aiDeps: { resolveKey: async () => '' } });
  await runProfileJob(db, deps);
  const stage = db.t.stages.find((s) => s.stage === 'profile');
  assert.equal(stage.status, 'awaiting');
  assert.match(stage.error, /DeepSeek API key/i);
  assert.equal(db.t.profiles.length, 0);
  assert.equal(db.t.runs[0].status, 'awaiting');
  assert.equal(db.t.jobs.filter((j) => !['studio.init', 'studio.profile'].includes(j.job_type)).length, 0);
});

test('handler: invalid AI output retries, then fails after max attempts', async () => {
  const db = createFakeStudioDb();
  const { deps } = makeDeps({ callAi: async () => { throw new StudioAiError('invalid_output', 'bad json'); } });
  await runProfileJob(db, deps);
  const job = db.t.jobs.find((j) => j.job_type === 'studio.profile');
  assert.equal(job.status, 'pending');
  for (let i = 0; i < 3; i += 1) { job.run_after = '2000-01-01 00:00:00'; await runDueJobs({ db, deps }); }
  assert.equal(job.status, 'dead');
  assert.equal(db.t.stages.find((s) => s.stage === 'profile').status, 'failed');
  assert.equal(db.t.profiles.length, 0);
});

test('handler: success marks stage done with resultRef and enqueues only registered next stages', async () => {
  assert.deepEqual(NEXT_AFTER_PROFILE.map((n) => n.jobType), ['studio.gsc', 'studio.keywords']);
  const saved = { gsc: HANDLERS['studio.gsc'], kw: HANDLERS['studio.keywords'] };
  delete HANDLERS['studio.gsc']; delete HANDLERS['studio.keywords']; // other stage modules register theirs
  const db1 = createFakeStudioDb();
  await runProfileJob(db1, makeDeps().deps);
  const stage = db1.t.stages.find((s) => s.stage === 'profile');
  assert.equal(stage.status, 'done');
  assert.equal(JSON.parse(stage.result_ref).built, true);
  assert.equal(db1.t.jobs.filter((j) => /gsc|keywords/.test(j.job_type)).length, 0);

  HANDLERS['studio.keywords'] = async () => ({ outcome: 'done' });
  try {
    const db2 = createFakeStudioDb();
    await runProfileJob(db2, makeDeps().deps);
    assert.deepEqual(db2.t.jobs.filter((j) => /gsc|keywords/.test(j.job_type)).map((j) => j.job_type), ['studio.keywords']);
  } finally { delete HANDLERS['studio.keywords']; HANDLERS['studio.gsc'] = saved.gsc; HANDLERS['studio.keywords'] = saved.kw; }
});

// ---------------- API ----------------
const authed = async () => ({ uid: '1' });
const req = (method, path, body) => new Request(`http://x${path}`, {
  method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
});
const call = (r, db = createFakeStudioDb(), extra = {}) => handleStudioProfileRequest({ request: r, env: {} }, { db, requireUser: authed, ...extra });

test('API: foreign project is 404 for GET and PUT; unauth 401; missing id 400', async () => {
  const db = createFakeStudioDb();
  assert.equal((await call(req('GET', '/api/studio/profile?projectId=other'), db)).status, 404);
  assert.equal((await call(req('PUT', '/api/studio/profile?projectId=other', { profile: { description: 'x' } }), db)).status, 404);
  assert.equal((await call(req('GET', '/api/studio/profile'), db)).status, 400);
  const unauth = async () => { const e = new Error('Unauthorized'); e.status = 401; throw e; };
  assert.equal((await call(req('GET', '/api/studio/profile?projectId=p1'), db, { requireUser: unauth })).status, 401);
  assert.equal(db.t.profiles.length, 0);
});

test('API: GET empty, PUT validates (400) and stores edits, GET returns them flagged', async () => {
  const db = createFakeStudioDb();
  const empty = await (await call(req('GET', '/api/studio/profile?projectId=p1'), db)).json();
  assert.equal(empty.profile, null);
  const bad = await call(req('PUT', '/api/studio/profile?projectId=p1', { profile: { products_services: 5 } }), db);
  assert.equal(bad.status, 400);
  const ok = await call(req('PUT', '/api/studio/profile?projectId=p1', { profile: { description: 'Hand written' } }), db);
  assert.equal(ok.status, 200);
  const got = await (await call(req('GET', '/api/studio/profile?projectId=p1'), db)).json();
  assert.equal(got.profile.description, 'Hand written');
  assert.deepEqual(got.userEdited, ['description']);
  assert.equal((await call(req('POST', '/api/studio/profile?projectId=p1', {}), db)).status, 405);
});
