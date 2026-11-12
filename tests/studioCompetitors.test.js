import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import { StudioAiError } from '../functions/_lib/studio-ai.js';
import { NotConfiguredError, SerpError } from '../functions/_lib/studio-serp.js';
import { extractPage } from '../functions/_lib/studio-competitors.js';
import { handleStudioCompetitorsRequest } from '../functions/api/studio/competitors.js';
import '../functions/_lib/studio-handlers.js';

const serpRow = (rank, host, path = '/guide') => ({ rank, url: `https://${host}${path}`, domain: host, title: `${host} title`, description: 'd' });
const HOSTS = ['a.com', 'b.com', 'c.com', 'd.com', 'e.com'];

const pageFor = (host) => ({
  status: 200, finalUrl: `https://${host}/guide`, contentType: 'text/html',
  parsed: {
    contentText: `How to choose running shoes. ${'Lots of useful words about shoes. '.repeat(40)}`,
    headings: [{ tag: 'h1', text: 'Running shoes guide' }, { tag: 'h2', text: 'What is pronation?' }, { tag: 'h2', text: 'Cushioning' }],
    audit: { titleText: `${host} guide`, metaDescriptionText: 'A guide', wordCount: 321 }
  }
});

function makeDeps({ serp, robots = {}, failHosts = [], ai, pages = {}, settings = {} } = {}) {
  const log = { serpKeywords: [], fetched: [], robotsFetched: [], aiCalls: 0, features: [] };
  return {
    log,
    deps: {
      getStudioSettings: async () => ({ geo: 'United Kingdom', stages: {}, ...settings }),
      getProfile: async () => ({ profile: { domain: 'mysite.com', geo_targeting: 'US', known_competitors: ['old.com'] } }),
      listPages: async () => [{ title: 'Our trail shoe page', h1: 'Trail shoes', url: 'https://mysite.com/trail' }],
      serpOrganic: async (params) => {
        log.serpKeywords.push({ keyword: params.keyword, location: params.location, ownDomain: params.ownDomain });
        return (serp || (async () => HOSTS.map((h, i) => serpRow(i + 1, h))))(params);
      },
      fetchPage: async (url) => {
        const u = new URL(url);
        if (u.pathname === '/robots.txt') {
          log.robotsFetched.push(u.hostname);
          return { status: 200, contentType: 'text/plain', text: robots[u.hostname] || '' };
        }
        log.fetched.push(u.hostname);
        if (failHosts.includes(u.hostname)) throw new Error('Connection failed');
        if (pages[u.hostname]) return typeof pages[u.hostname] === 'function' ? pages[u.hostname](url) : pages[u.hostname];
        return pageFor(u.hostname);
      },
      callAi: async (opts) => {
        const { data } = opts;
        log.aiCalls += 1;
        log.features.push(opts.feature);
        if (ai) return ai(data, opts);
        return { json: {
          covered_subtopics: ['pronation', 'cushioning'], common_structure: ['intro', 'buying guide'], faqs: ['What is pronation?'],
          depth_benchmark: { level: 'in_depth', notes: 'Typically 1,500+ words' }, content_gaps: ['trail-specific advice']
        } };
      }
    }
  };
}

async function setup({ topics = [{ name: 'Running shoes', kw: 'running shoes', secondary: ['best running shoes'] }], ...opts } = {}) {
  const db = createFakeStudioDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  const ids = [];
  for (const t of topics) {
    const id = db.t.topics.length + 1;
    db.t.topics.push({
      id, user_id: 1, project_id: 'p1', parent_id: null, kind: 'main', name: t.name, primary_keyword: t.kw,
      secondary_keywords: JSON.stringify(t.secondary || []), approval: 'approved', dedupe_key: `k${id}`
    });
    ids.push(id);
    await enqueueStageJob({ db }, run, { jobType: 'studio.competitors', stage: 'competitors', topicId: id });
  }
  db.t.profiles.push({ user_id: 1, project_id: 'p1', profile: JSON.stringify({ name: 'x', known_competitors: ['old.com'] }), source_hash: 'h', version: 1, status: 'ready', built_at: '2026-01-01 00:00:00' });
  return { db, run, ids, ...makeDeps(opts) };
}
const baselineJson = () => ({ json: {
  covered_subtopics: ['pronation', 'cushioning'], common_structure: ['intro', 'buying guide'], faqs: ['What is pronation?'],
  depth_benchmark: { level: 'in_depth', notes: 'Expect a thorough guide' }, content_gaps: ['trail-specific advice']
} });
const drain = async (db, deps, max = 30) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    const res = await runDueJobs({ db, deps, limit: 1 });
    if (!res.claimed) return;
  }
};
const stage = (db, id) => db.t.stages.find((s) => s.stage === 'competitors' && Number(s.topic_id) === id);
const pagesOf = (db, id) => db.t.compPages.filter((p) => p.topic_id === id);
const researchOf = (db, id) => db.t.research.find((r) => r.topic_id === id);

test('happy path: SERP -> up to 5 distinct domains -> pages stored -> research ready', async () => {
  const { db, deps, ids, log } = await setup();
  await drain(db, deps);
  const [id] = ids;
  assert.equal(log.serpKeywords[0].keyword, 'running shoes');
  assert.equal(log.serpKeywords[0].location, 'United Kingdom'); // settings.geo wins over profile geo
  assert.equal(log.serpKeywords[0].ownDomain, 'mysite.com');
  assert.equal(log.serpKeywords.length, 1); // enough domains, no secondary keyword lookup
  const pages = pagesOf(db, id);
  assert.equal(pages.length, 5);
  assert.ok(pages.every((p) => p.status === 'fetched' && p.word_count === 321));
  assert.deepEqual(JSON.parse(pages[0].faqs), ['What is pronation?']);
  assert.ok(pages[0].content_text.length <= 60000);
  const r = researchOf(db, id);
  assert.equal(r.status, 'ready');
  const summary = JSON.parse(r.summary);
  assert.deepEqual(summary.covered_subtopics, ['pronation', 'cushioning']);
  assert.equal(summary.depth_benchmark.words.median, 321);
  assert.deepEqual(JSON.parse(r.gaps), ['trail-specific advice']);
  assert.equal(stage(db, id).status, 'done');
  assert.deepEqual(JSON.parse(db.t.profiles[0].profile).known_competitors, ['old.com', ...HOSTS]);
});

test('user-edited known_competitors is never overwritten', async () => {
  const { db, deps } = await setup();
  db.t.profiles[0].profile = JSON.stringify({ name: 'x', known_competitors: ['mine.com'], user_edited: ['known_competitors'] });
  await drain(db, deps);
  assert.deepEqual(JSON.parse(db.t.profiles[0].profile).known_competitors, ['mine.com']);
});

test('a hallucinated URL in the AI output is ignored; only SERP URLs are stored', async () => {
  const fake = 'https://hallucinated.example/made-up';
  const ai = async () => ({ json: {
    covered_subtopics: [`pronation see ${fake}`], common_structure: ['intro'], faqs: [], depth_benchmark: { level: 'moderate', notes: `per ${fake}` },
    content_gaps: ['gap one'], competitors: [{ url: fake, domain: 'hallucinated.example' }], urls: [fake]
  } });
  const { db, deps, ids } = await setup({ ai });
  await drain(db, deps);
  const r = researchOf(db, ids[0]);
  assert.equal(r.status, 'ready');
  assert.ok(!/hallucinated/.test(`${r.summary}${r.gaps}${r.serp}`));
  assert.ok(!pagesOf(db, ids[0]).some((p) => /hallucinated/.test(p.url)));
  const urls = JSON.parse(r.summary).competitors.map((c) => c.url);
  assert.ok(urls.length && urls.every((u) => HOSTS.some((h) => u === `https://${h}/guide`)));
});

test('robots-blocked page is recorded as skipped and replaced by the next candidate', async () => {
  const serp = async () => ['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'f.com'].map((h, i) => serpRow(i + 1, h));
  const { db, deps, ids, log } = await setup({ serp, robots: { 'b.com': 'User-agent: *\nDisallow: /' } });
  await drain(db, deps);
  const b = pagesOf(db, ids[0]).find((p) => p.domain === 'b.com');
  assert.equal(b.status, 'skipped');
  assert.match(b.error, /robots/i);
  assert.ok(!log.fetched.includes('b.com'));
  assert.equal(pagesOf(db, ids[0]).filter((p) => p.status === 'fetched').length, 5);
  assert.equal(log.robotsFetched.filter((h) => h === 'a.com').length, 1); // robots fetched once per domain
  assert.equal(researchOf(db, ids[0]).status, 'ready');
});

test('few SERP domains: at most 2 secondary keywords are used', async () => {
  const serp = async ({ keyword }) => (keyword === 'running shoes' ? [serpRow(1, 'a.com'), serpRow(2, 'b.com')] : [serpRow(1, 'b.com'), serpRow(2, 'c.com'), serpRow(3, 'd.com')]);
  const { db, deps, ids, log } = await setup({ serp, topics: [{ name: 'Running shoes', kw: 'running shoes', secondary: ['best running shoes', 'shoe guide', 'third one'] }] });
  await drain(db, deps);
  assert.deepEqual(log.serpKeywords.map((k) => k.keyword), ['running shoes', 'best running shoes', 'shoe guide']);
  assert.deepEqual(pagesOf(db, ids[0]).map((p) => p.domain).sort(), ['a.com', 'b.com', 'c.com', 'd.com']);
});

test('SERP not configured: falls back to an AI baseline (nothing faked), the stage completes', async () => {
  const serp = async () => { throw new NotConfiguredError(); };
  const seen = [];
  const { db, deps, ids } = await setup({ serp, ai: (data, opts) => { if (opts.feature !== 'studio.competitor_discovery') seen.push(data); return baselineJson(); } });
  await drain(db, deps);
  const [id] = ids;
  assert.equal(stage(db, id).status, 'done');
  assert.equal(pagesOf(db, id).length, 0);
  const r = researchOf(db, id);
  assert.equal(r.status, 'ready');
  const summary = JSON.parse(r.summary);
  assert.equal(summary.sources.basis, 'ai_baseline');
  assert.deepEqual(summary.competitors, []);
  assert.deepEqual(summary.covered_subtopics, ['pronation', 'cushioning']);
  assert.equal(summary.depth_benchmark.words.pages, 0);
  assert.equal(JSON.parse(r.serp).source, 'ai_baseline');
  assert.notEqual(db.t.runs[0].status, 'failed');
  // the AI sees the topic and own pages, never competitor material
  assert.equal(seen.length, 1);
  assert.equal(seen[0].competitors, undefined);
  assert.equal(seen[0].baseline, true);
  assert.ok(seen[0].ownPages.length > 0);
});

test('baseline output is scrubbed: URLs are stripped and no competitor entries are ever created', async () => {
  const serp = async () => { throw new SerpError('We noticed some unusual activity in your DataForSEO account', { retryable: false }); };
  const ai = () => ({ json: { ...baselineJson().json, covered_subtopics: ['pronation see https://evil.example/x', 'cushioning'], content_gaps: ['visit www.rival.com for more'] } });
  const { db, deps, ids } = await setup({ serp, ai });
  await drain(db, deps);
  const r = researchOf(db, ids[0]);
  assert.equal(r.status, 'ready');
  const text = JSON.stringify([JSON.parse(r.summary), JSON.parse(r.gaps)]);
  assert.doesNotMatch(text, /https?:|www./);
  assert.deepEqual(JSON.parse(r.summary).competitors, []);
  assert.equal(pagesOf(db, ids[0]).length, 0);
});

test('baseline without a DeepSeek key waits (awaiting), it does not fail or fake output', async () => {
  const serp = async () => { throw new NotConfiguredError(); };
  const ai = () => { throw new StudioAiError('no_key', 'no key'); };
  const { db, deps, ids } = await setup({ serp, ai });
  await drain(db, deps);
  assert.equal(stage(db, ids[0]).status, 'awaiting');
  assert.equal(researchOf(db, ids[0])?.status === 'ready', false);
});

test('a baseline is replaced by real competitor research once SERP works again', async () => {
  let down = true;
  const serp = async () => { if (down) throw new NotConfiguredError(); return HOSTS.map((h, i) => serpRow(i + 1, h)); };
  const { db, run, deps, ids } = await setup({ serp });
  await drain(db, deps);
  assert.equal(JSON.parse(researchOf(db, ids[0]).summary).sources.basis, 'ai_baseline');
  down = false;
  await enqueueStageJob({ db }, run, { jobType: 'studio.competitors', stage: 'competitors', topicId: ids[0], idempotencyKey: 'retry-1' });
  await drain(db, deps);
  const summary = JSON.parse(researchOf(db, ids[0]).summary);
  assert.notEqual(summary.sources.basis, 'ai_baseline');
  assert.equal(summary.competitors.length, 5);
  assert.equal(pagesOf(db, ids[0]).length, 5);
});

test('zero SERP results fail that topic only; the other topic completes', async () => {
  const serp = async ({ keyword }) => (keyword === 'empty topic' ? [] : HOSTS.map((h, i) => serpRow(i + 1, h)));
  const { db, deps, ids } = await setup({ serp, topics: [{ name: 'Empty', kw: 'empty topic' }, { name: 'Running shoes', kw: 'running shoes' }] });
  await drain(db, deps);
  assert.equal(stage(db, ids[0]).status, 'failed');
  assert.match(stage(db, ids[0]).error, /No usable organic SERP results/);
  assert.equal(researchOf(db, ids[0]).status, 'failed');
  assert.equal(stage(db, ids[1]).status, 'done');
  assert.equal(researchOf(db, ids[1]).status, 'ready');
});

test('a permanent SERP error falls back to the AI baseline; a retryable one is retried then recovers', async () => {
  let calls = 0;
  const serp = async () => {
    calls += 1;
    if (calls === 1) throw new SerpError('rate limited', { retryable: true });
    return HOSTS.map((h, i) => serpRow(i + 1, h));
  };
  const { db, deps, ids } = await setup({ serp });
  await drain(db, deps);
  assert.equal(calls, 2);
  assert.equal(stage(db, ids[0]).status, 'done');

  // a non-retryable provider error (bad credentials / suspended account) means "provider unavailable": AI baseline, not a failure
  const bad = await setup({ serp: async () => { throw new SerpError('bad credentials', { retryable: false }); } });
  await drain(bad.db, bad.deps);
  assert.equal(stage(bad.db, bad.ids[0]).status, 'done');
  assert.equal(JSON.parse(researchOf(bad.db, bad.ids[0]).summary).sources.basis, 'ai_baseline');
});

test('fewer than 2 fetched pages: stage failed with the reason, partial pages kept; 2 is enough', async () => {
  const serp = async () => ['a.com', 'b.com', 'c.com'].map((h, i) => serpRow(i + 1, h));
  const few = await setup({ serp, failHosts: ['b.com', 'c.com'] });
  await drain(few.db, few.deps);
  assert.equal(stage(few.db, few.ids[0]).status, 'failed');
  assert.match(stage(few.db, few.ids[0]).error, /Only 1 competitor page/);
  assert.equal(pagesOf(few.db, few.ids[0]).filter((p) => p.status === 'failed').length, 2);
  assert.equal(few.log.aiCalls, 0);

  const partial = await setup({ serp, failHosts: ['c.com'] });
  await drain(partial.db, partial.deps);
  assert.equal(stage(partial.db, partial.ids[0]).status, 'done');
  assert.equal(researchOf(partial.db, partial.ids[0]).status, 'ready');
});

test('research AI: no key -> awaiting; invalid output is retried then fails', async () => {
  const nokey = await setup({ ai: async () => { throw new StudioAiError('no_key', 'no key'); } });
  await drain(nokey.db, nokey.deps);
  assert.equal(stage(nokey.db, nokey.ids[0]).status, 'awaiting');
  assert.equal(pagesOf(nokey.db, nokey.ids[0]).length, 5); // collected pages are kept

  const bad = await setup({ ai: async () => { throw new StudioAiError('invalid_output', 'bad json'); } });
  await drain(bad.db, bad.deps);
  assert.equal(stage(bad.db, bad.ids[0]).status, 'failed');
  assert.equal(researchOf(bad.db, bad.ids[0]).status, 'failed');
});

test('idempotent re-run upserts pages and research instead of duplicating', async () => {
  const { db, deps, ids, run } = await setup();
  await drain(db, deps);
  const before = JSON.stringify(pagesOf(db, ids[0]).map((p) => p.url_hash).sort());
  await enqueueStageJob({ db }, run, { jobType: 'studio.competitors', stage: 'competitors', topicId: ids[0], idempotencyKey: 'again:1' });
  await drain(db, deps);
  assert.equal(pagesOf(db, ids[0]).length, 5);
  assert.equal(JSON.stringify(pagesOf(db, ids[0]).map((p) => p.url_hash).sort()), before);
  assert.equal(db.t.research.length, 1);
  const n = db.t.jobs.length;
  await enqueueStageJob({ db }, run, { jobType: 'studio.competitors', stage: 'competitors', topicId: ids[0] });
  assert.equal(db.t.jobs.length, n); // same approval enqueued twice: no second job
});

test('studio.semantic is enqueued after research only when a handler is registered', async () => {
  const real = HANDLERS['studio.semantic']; // the real handler is registered by studio-handlers.js
  delete HANDLERS['studio.semantic'];
  const a = await setup();
  await drain(a.db, a.deps);
  assert.ok(!a.db.t.jobs.some((j) => j.job_type === 'studio.semantic'));

  HANDLERS['studio.semantic'] = async () => ({ outcome: 'done' });
  try {
    const b = await setup();
    await drain(b.db, b.deps);
    assert.equal(b.db.t.jobs.filter((j) => j.job_type === 'studio.semantic').length, 1);
  } finally { if (real) HANDLERS['studio.semantic'] = real; else delete HANDLERS['studio.semantic']; }
});

test('disabled stage flags skip without calling the provider', async () => {
  const { db, deps, ids, log } = await setup();
  deps.getStudioSettings = async () => ({ stages: { serp: false } });
  await drain(db, deps);
  assert.equal(log.serpKeywords.length, 0);
  assert.equal(stage(db, ids[0]).status, 'done');
});

test('extractPage: FAQ headings, text cap, word count', () => {
  const p = extractPage({ parsed: { contentText: 'x '.repeat(50000), headings: [{ tag: 'H2', text: 'Why? ' }, { tag: 'h2', text: 'Plain' }], audit: { titleText: 'T' } } });
  assert.deepEqual(p.faqs, ['Why?']);
  assert.equal(p.text.length, 60000);
  assert.equal(p.wordCount, 50000);
  assert.equal(p.headings[0].tag, 'h2');
});

const req = (qs) => new Request(`http://x/api/studio/competitors?${qs}`);
test('API: returns pages without text by default, ownership is 404', async () => {
  const { db, deps, ids } = await setup();
  await drain(db, deps);
  db.t.topics.push({ id: 99, user_id: 2, project_id: 'p2', kind: 'main', name: 'other', approval: 'approved', dedupe_key: 'z' });
  const asUser = (uid) => ({ db, requireUser: async () => ({ uid }) });

  const ok = await handleStudioCompetitorsRequest({ request: req(`projectId=p1&topicId=${ids[0]}`), env: {} }, asUser(1));
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.pages.length, 5);
  assert.equal(body.pages[0].rank, 1);
  assert.ok(!('text' in body.pages[0]));
  assert.ok(body.pages[0].headings.length);
  assert.equal(body.research.status, 'ready');
  assert.deepEqual(body.research.gaps, ['trail-specific advice']);

  const full = await (await handleStudioCompetitorsRequest({ request: req(`projectId=p1&topicId=${ids[0]}&full=1`), env: {} }, asUser(1))).json();
  assert.ok(full.pages[0].text.length > 100);

  assert.equal((await handleStudioCompetitorsRequest({ request: req(`projectId=p1&topicId=${ids[0]}`), env: {} }, asUser(2))).status, 404);
  assert.equal((await handleStudioCompetitorsRequest({ request: req('projectId=p1&topicId=99'), env: {} }, asUser(1))).status, 404);
  assert.equal((await handleStudioCompetitorsRequest({ request: req('projectId=p1&topicId=abc'), env: {} }, asUser(1))).status, 400);
  const anon = await handleStudioCompetitorsRequest({ request: req(`projectId=p1&topicId=${ids[0]}`), env: {} }, { db, requireUser: async () => { throw Object.assign(new Error('no'), { status: 401 }); } });
  assert.equal(anon.status, 401);
});

// ---- manual competitor URL fallback
import { discoverCompetitors, manualRows } from '../functions/_lib/studio-competitors.js';
import { validateStudioSettings } from '../functions/_lib/studio-settings.js';

test('manualRows keeps one valid http(s) URL per domain and drops the own domain', () => {
  const rows = manualRows(['https://a.com/x', 'https://www.a.com/y', 'ftp://b.com/z', 'nonsense', 'https://own.com/p', 'https://c.com/q'], 'own.com', 'kw');
  assert.deepEqual(rows.map((r) => r.domain), ['a.com', 'c.com']);
  assert.ok(rows.every((r) => r.source === 'manual' && r.keyword === 'kw'));
});

test('discoverCompetitors falls back to manual URLs when SERP is unavailable, but not on retryable errors', async () => {
  const topic = { primary_keyword: 'running shoes', secondary_keywords: [] };
  const settings = { manualCompetitorUrls: ['https://a.com/guide', 'https://b.com/guide'] };
  const base = { topic, settings, profile: {}, env: {}, projectDomain: 'own.com' };
  const out = await discoverCompetitors({ ...base, deps: { serpOrganic: async () => { throw new NotConfiguredError(); } } });
  assert.equal(out.source, 'manual');
  assert.equal(out.rows.length, 2);
  const paused = await discoverCompetitors({ ...base, deps: { serpOrganic: async () => { throw new SerpError('account paused', { retryable: false }); } } });
  assert.equal(paused.source, 'manual');
  await assert.rejects(() => discoverCompetitors({ ...base, deps: { serpOrganic: async () => { throw new SerpError('timeout', { retryable: true }); } } }), /timeout/);
  await assert.rejects(() => discoverCompetitors({ ...base, settings: {}, deps: { serpOrganic: async () => { throw new NotConfiguredError(); } } }), NotConfiguredError);
});

test('settings validation cleans manualCompetitorUrls', () => {
  const ok = validateStudioSettings({ manualCompetitorUrls: [' https://a.com/x ', 'bad', 'https://a.com/x', 'javascript:alert(1)'] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.manualCompetitorUrls, ['https://a.com/x']);
  assert.equal(validateStudioSettings({ manualCompetitorUrls: 'x' }).ok, false);
});

// ---------------------------------------------------------------- DeepSeek-suggested competitors, verified by fetching

const discoveryAi = (candidates, research = baselineJson().json) => (data, opts) =>
  (opts.feature === 'studio.competitor_discovery' ? { json: { candidates } } : { json: research });
const notConfigured = async () => { throw new NotConfiguredError(); };
const cand = (host, path = '/guide') => ({ domain: host, url: `https://${host}${path}`, why: 'known publisher' });

test('DeepSeek suggestion that loads on-topic is stored as a verified (fetched) page, provider deepseek_suggestion; research is NOT baseline', async () => {
  const { db, deps, ids } = await setup({ serp: notConfigured, ai: discoveryAi([cand('a.com'), cand('b.com'), cand('c.com')]) });
  await drain(db, deps);
  const [id] = ids;
  const pages = pagesOf(db, id);
  assert.equal(pages.length, 3);
  assert.ok(pages.every((p) => p.status === 'fetched' && JSON.parse(p.source).provider === 'deepseek_suggestion'));
  const r = researchOf(db, id);
  assert.equal(r.status, 'ready');
  assert.notEqual(JSON.parse(r.summary).sources.basis, 'ai_baseline');
  assert.equal(JSON.parse(r.summary).competitors.length, 3);
  assert.equal(stage(db, id).status, 'done');
});

test('unverifiable suggestions get an honest status and reason and are never treated as competitors', async () => {
  const off = { status: 200, finalUrl: 'https://e.com/guide', contentType: 'text/html', parsed: { contentText: 'Pizza dough and flour. '.repeat(60), headings: [{ tag: 'h1', text: 'Pizza' }], audit: { titleText: 'Pizza', wordCount: 300 } } };
  const empty = { status: 200, finalUrl: 'https://d.com/guide', contentType: 'text/html', parsed: { contentText: '', headings: [], audit: { titleText: 'Shell', wordCount: 0 } } };
  const redirected = { ...pageFor('c.com'), finalUrl: 'https://elsewhere.org/landing' };
  const { db, deps, ids } = await setup({
    serp: notConfigured,
    robots: { 'b.com': 'User-agent: *\nDisallow: /' },
    pages: { 'a.com': { status: 404, finalUrl: 'https://a.com/guide', contentType: 'text/html', parsed: {} }, 'c.com': redirected, 'd.com': empty, 'e.com': off },
    ai: discoveryAi([cand('a.com'), cand('b.com'), cand('c.com'), cand('d.com'), cand('e.com'), cand('f.com'), cand('g.com')])
  });
  await drain(db, deps);
  const by = Object.fromEntries(pagesOf(db, ids[0]).map((p) => [p.domain, p]));
  assert.equal(by['a.com'].status, 'unreachable');
  assert.match(by['a.com'].error, /404/);
  assert.equal(by['b.com'].status, 'blocked_robots');
  assert.equal(by['c.com'].status, 'unverified');
  assert.match(by['c.com'].error, /another domain/i);
  assert.equal(by['d.com'].status, 'unreachable');
  assert.equal(by['e.com'].status, 'off_topic');
  assert.equal(by['f.com'].status, 'fetched');
  assert.equal(by['g.com'].status, 'fetched');
  assert.equal(JSON.parse(researchOf(db, ids[0]).summary).competitors.length, 2);
});

test('a domain-only suggestion is stored unverified and its article is never fetched', async () => {
  const { db, deps, ids, log } = await setup({ serp: notConfigured, ai: discoveryAi([{ domain: 'only.com', why: 'no url' }, cand('a.com'), cand('b.com')]) });
  await drain(db, deps);
  const only = pagesOf(db, ids[0]).find((p) => p.domain === 'only.com');
  assert.equal(only.status, 'unverified');
  assert.match(only.error, /no article url/i);
  assert.ok(!log.fetched.includes('only.com'));
});

test('fewer than MIN_PAGES verified: the topic continues on the AI baseline, candidate rows stay, stage not failed', async () => {
  const { db, deps, ids } = await setup({ serp: notConfigured, pages: { 'b.com': { status: 404, finalUrl: 'https://b.com/guide', contentType: 'text/html', parsed: {} } }, ai: discoveryAi([cand('a.com'), cand('b.com')]) });
  await drain(db, deps);
  const [id] = ids;
  assert.equal(stage(db, id).status, 'done');
  assert.equal(pagesOf(db, id).length, 2);
  const r = researchOf(db, id);
  assert.equal(r.status, 'ready');
  assert.equal(JSON.parse(r.summary).sources.basis, 'ai_baseline');
  assert.deepEqual(JSON.parse(r.summary).competitors, []);
});

test('source order: manual URLs win and DeepSeek discovery is not called; a working SERP also skips it', async () => {
  const manual = await setup({ serp: notConfigured, settings: { manualCompetitorUrls: ['https://m1.com/a', 'https://m2.com/b'] } });
  await drain(manual.db, manual.deps);
  assert.ok(!manual.log.features.includes('studio.competitor_discovery'));
  assert.equal(pagesOf(manual.db, manual.ids[0]).filter((p) => JSON.parse(p.source).provider === 'manual').length, 2);

  const serp = await setup({});
  await drain(serp.db, serp.deps);
  assert.ok(!serp.log.features.includes('studio.competitor_discovery'));
});

test('DeepSeek discovery unavailable (no key): baseline hand-off, SERP never required, stage not failed', async () => {
  const ai = (data, opts) => {
    if (opts.feature === 'studio.competitor_discovery') throw new StudioAiError('no_key', 'DeepSeek API key is not configured.');
    return baselineJson();
  };
  const { db, deps, ids } = await setup({ serp: notConfigured, ai });
  await drain(db, deps);
  assert.equal(stage(db, ids[0]).status, 'done');
  assert.equal(JSON.parse(researchOf(db, ids[0]).summary).sources.basis, 'ai_baseline');
});

test('after research is ready the topic also gets website keyword analysis and competitor analysis jobs, exactly once each, also on the AI baseline', async () => {
  for (const opts of [{}, { serp: async () => { throw new NotConfiguredError(); } }]) {
    const { db, deps, ids } = await setup(opts);
    await drain(db, deps);
    const types = db.t.jobs.filter((j) => Number(j.topic_id) === ids[0]).map((j) => j.job_type);
    for (const type of ['studio.semantic', 'studio.keyword_analysis', 'studio.competitor_analysis']) {
      assert.equal(types.filter((t) => t === type).length, 1, `${type} enqueued once`);
    }
  }
});

test('the new analysis stages are independent: a failing keyword analysis does not stop the semantic stage', async () => {
  const { db, deps, ids } = await setup();
  deps.getKeywordContext = async () => { throw new Error('keyword context down'); };
  await drain(db, deps, 60);
  const semantic = db.t.jobs.find((j) => j.job_type === 'studio.semantic' && Number(j.topic_id) === ids[0]);
  assert.ok(semantic && semantic.status !== 'pending', 'semantic job was processed');
  const kw = db.t.stages.find((s) => s.stage === 'keyword_analysis' && Number(s.topic_id) === ids[0]);
  assert.equal(kw.status, 'failed');
});

test('stages.intelligence=false: the new stages finish without writing any rows', async () => {
  const { db, deps, ids } = await setup({ settings: { stages: { intelligence: false } } });
  await drain(db, deps, 60);
  assert.equal(db.t.kwAnalysis.length, 0);
  assert.equal(db.t.compAnalysis.length, 0);
  for (const name of ['keyword_analysis', 'competitor_analysis']) {
    assert.equal(db.t.stages.find((s) => s.stage === name && Number(s.topic_id) === ids[0]).status, 'done');
  }
});

const shell = (host, { title, h1, text, words, finalUrl }) => ({
  status: 200, finalUrl: finalUrl || `https://${host}/guide`, contentType: 'text/html',
  parsed: { contentText: text, headings: h1 ? [{ tag: 'h1', text: h1 }] : [], audit: { titleText: title, wordCount: words } }
});

test('I1: a suggested article URL that lands on a different page of the same site is unverified, not a competitor', async () => {
  const { db, deps, ids } = await setup({
    serp: notConfigured,
    pages: { 'a.com': { ...pageFor('a.com'), finalUrl: 'https://a.com/' } },
    ai: discoveryAi([cand('a.com'), cand('b.com'), cand('c.com')])
  });
  await drain(db, deps);
  const a = pagesOf(db, ids[0]).find((p) => p.domain === 'a.com');
  assert.equal(a.status, 'unverified');
  assert.match(a.error, /different page/i);
});

test('I1: a soft-404 (HTTP 200, keyword only in body text) is off_topic; a thin JS shell is unverified', async () => {
  const soft = shell('a.com', { title: 'Page not found', h1: '404', text: 'Running shoes available in our store today. '.repeat(60), words: 400 });
  const thin = shell('b.com', { title: 'Running shoes guide', h1: 'Running shoes guide', text: 'Enable JavaScript to view running shoes.', words: 7 });
  const { db, deps, ids } = await setup({ serp: notConfigured, pages: { 'a.com': soft, 'b.com': thin }, ai: discoveryAi([cand('a.com'), cand('b.com'), cand('c.com'), cand('d.com')]) });
  await drain(db, deps);
  const by = Object.fromEntries(pagesOf(db, ids[0]).map((p) => [p.domain, p]));
  assert.equal(by['a.com'].status, 'off_topic');
  assert.equal(by['b.com'].status, 'unverified');
  assert.match(by['b.com'].error, /too little/i);
  assert.equal(by['c.com'].status, 'fetched');
});

test('I2: DeepSeek\'s "why" is kept in the source JSON and never stored as the competitor\'s meta description', async () => {
  const { db, deps, ids } = await setup({ serp: notConfigured, ai: discoveryAi([cand('a.com'), cand('b.com')]) });
  await drain(db, deps);
  const a = pagesOf(db, ids[0]).find((p) => p.domain === 'a.com');
  assert.equal(a.status, 'fetched');
  assert.equal(a.meta_description, 'A guide', "the page's own meta description, never DeepSeek's why");
  assert.notEqual(a.meta_description, 'known publisher');
  assert.equal(JSON.parse(a.source).why, 'known publisher');
});
