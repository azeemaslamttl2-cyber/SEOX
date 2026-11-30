import test from 'node:test';
import assert from 'node:assert/strict';
import { createPerformanceDb } from './helpers/studio-performance-db.js';
import { articleHtml } from './helpers/studio-article-seed.js';
import {
  normalizeUrl, sameUrl, likeNeedle, periodsFor, aggregateRows, evaluatePerformance, dayString, syncArticlePerformance, performanceContext,
  requestRefresh, listPublishedArticles, readArticlePerformance, maybeEnqueuePerformance, runPerformanceJob, ensureNextPerformanceJob, PERFORMANCE_JOB
} from '../functions/_lib/studio-performance.js';
import { handleStudioPerformanceRequest } from '../functions/api/studio/performance.js';
import { handleStudioArticlesRequest } from '../functions/api/studio/articles.js';
import { HANDLERS } from '../functions/_lib/studio-jobs.js';
import '../functions/_lib/studio-handlers.js';

const NOW = new Date('2026-11-11T10:00:00Z');
const AID = '00000000-0000-0000-0000-000000000002';
const URL_LIVE = 'https://blog.example.com/running-shoes';

// ---------------------------------------------------------------- pure

test('URL normalisation ignores scheme, www, host case, trailing slash, utm params and fragment', () => {
  const variants = [
    'https://blog.example.com/running-shoes', 'https://Blog.Example.com/running-shoes/', 'http://www.blog.example.com/running-shoes',
    'https://blog.example.com/running-shoes?utm_source=news&utm_medium=email', 'https://blog.example.com/running-shoes/#reviews',
    'https://blog.example.com:443/running-shoes?gclid=abc', 'https://blog.example.com//running-shoes'
  ];
  for (const v of variants) assert.equal(normalizeUrl(v), 'blog.example.com/running-shoes', v);
  assert.equal(sameUrl(variants[0], variants[3]), true);
  assert.equal(sameUrl(URL_LIVE, 'https://blog.example.com/running-shoes-for-kids'), false);
  assert.equal(sameUrl(URL_LIVE, 'https://other.example.com/running-shoes'), false);
  assert.equal(normalizeUrl('https://blog.example.com/?p=101&utm_source=x'), 'blog.example.com/?p=101');
  assert.notEqual(normalizeUrl('https://blog.example.com/?p=101'), normalizeUrl('https://blog.example.com/?p=102'));
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('not a url'), null);
  assert.equal(likeNeedle('https://blog.example.com/'), null); // site root cannot be attributed
  assert.equal(likeNeedle(URL_LIVE), 'running-shoes');
  assert.equal(likeNeedle('https://blog.example.com/?p=101'), 'p=101');
});

test('equivalent periods: 28 complete days ending 3 days ago and the 28 days before them', () => {
  const p = periodsFor(NOW);
  assert.deepEqual(p.current, { start: '2026-10-12', end: '2026-11-08' });
  assert.deepEqual(p.previous, { start: '2026-09-14', end: '2026-10-11' });
  const days = (a) => (Date.parse(`${a.end}T00:00:00Z`) - Date.parse(`${a.start}T00:00:00Z`)) / 86400000 + 1;
  assert.equal(days(p.current), 28);
  assert.equal(days(p.previous), 28);
  assert.equal(Date.parse(`${p.current.start}T00:00:00Z`) - Date.parse(`${p.previous.end}T00:00:00Z`), 86400000); // adjacent, no overlap
});

test('dayString reads mysql2 local-time DATE objects without a UTC shift', () => {
  assert.equal(dayString(new Date(2026, 10, 8)), '2026-11-08');
  assert.equal(dayString('2026-11-08'), '2026-11-08');
  assert.equal(dayString(null), null);
});

test('aggregation sums clicks/impressions, weights position by impressions and computes ctr from the sums', () => {
  const rows = [
    { page_url: 'https://blog.example.com/running-shoes/', query: 'Running Shoes', clicks: 10, impressions: 100, pos_weighted: 400 },
    { page_url: 'http://www.blog.example.com/running-shoes?utm_x=1', query: 'running shoes', clicks: 10, impressions: 100, pos_weighted: '800' },
    { page_url: 'https://blog.example.com/running-shoes-for-kids', query: 'kids shoes', clicks: 99, impressions: 999, pos_weighted: 1 }
  ];
  const a = aggregateRows(rows, [normalizeUrl(URL_LIVE)]);
  assert.equal(a.clicks, 20);
  assert.equal(a.impressions, 200);
  assert.equal(a.position, 6); // (400 + 800) / 200
  assert.equal(a.ctr, 10);
  assert.equal(a.queries.length, 1);
  assert.equal(a.queries[0].query, 'Running Shoes');
  assert.equal(a.queries[0].position, 6);
  const none = aggregateRows([], [normalizeUrl(URL_LIVE)]);
  assert.deepEqual([none.clicks, none.impressions, none.ctr, none.position], [0, 0, 0, 0]);
});

const agg = (impressions, clicks, queries = []) => ({ impressions, clicks, ctr: impressions ? Math.round((clicks / impressions) * 10000) / 100 : 0, position: 5, queries });
const q = (query, impressions, clicks = 0) => ({ query, impressions, clicks, ctr: 0, position: 8 });
const PERIODS = periodsFor(NOW);

test('insufficient data: a young article or too few impressions yields no decline / new-query / refresh conclusions', () => {
  const young = evaluatePerformance({ current: agg(10, 1), previous: agg(500, 50), publishedAt: new Date('2026-11-05T00:00:00Z'), now: NOW, periods: PERIODS });
  assert.equal(young.flags.insufficientData, true);
  assert.equal(young.flags.declining, false);
  assert.equal(young.recommended, false);
  assert.deepEqual(young.newQueries, []);
  assert.ok(young.flags.insufficientReasons.some((r) => r.code === 'recently_published'));
  const thin = evaluatePerformance({ current: agg(12, 1), previous: agg(500, 50), publishedAt: new Date('2026-08-01T00:00:00Z'), now: NOW, periods: PERIODS });
  assert.equal(thin.flags.insufficientData, true);
  assert.equal(thin.flags.declining, false); // a real 98% drop but the current period is below the floor: no premature call
  assert.ok(thin.flags.insufficientReasons.some((r) => r.code === 'low_impressions'));
  const behind = evaluatePerformance({ current: agg(200, 20), previous: agg(300, 30), publishedAt: new Date('2026-08-01T00:00:00Z'), now: NOW, periods: PERIODS, dataThrough: '2026-10-01' });
  assert.ok(behind.flags.insufficientReasons.some((r) => r.code === 'gsc_data_behind'));
});

test('declining: impressions or clicks down >= 30% with enough data; 29% is not flagged', () => {
  const pub = new Date('2026-08-01T00:00:00Z');
  const drop = evaluatePerformance({ current: agg(200, 20), previous: agg(400, 40), publishedAt: pub, now: NOW, periods: PERIODS });
  assert.equal(drop.flags.declining, true);
  assert.deepEqual(drop.flags.declines.map((d) => d.metric).sort(), ['clicks', 'impressions']);
  assert.equal(drop.recommended, true);
  assert.ok(drop.reasons[0].message.includes('50%'));
  const edge = evaluatePerformance({ current: agg(71, 20), previous: agg(100, 20), publishedAt: pub, now: NOW, periods: PERIODS });
  assert.equal(edge.flags.declining, false); // -29%
  const exact = evaluatePerformance({ current: agg(70, 20), previous: agg(100, 20), publishedAt: pub, now: NOW, periods: PERIODS });
  assert.equal(exact.flags.declining, true); // -30%
  const smallBase = evaluatePerformance({ current: agg(40, 1), previous: agg(29, 2), publishedAt: pub, now: NOW, periods: PERIODS });
  assert.equal(smallBase.flags.declining, false);
  const clicksNoise = evaluatePerformance({ current: agg(100, 1), previous: agg(100, 2), publishedAt: pub, now: NOW, periods: PERIODS });
  assert.equal(clicksNoise.flags.declining, false); // 2 -> 1 clicks is noise
  const grew = evaluatePerformance({ current: agg(400, 40), previous: agg(200, 20), publishedAt: pub, now: NOW, periods: PERIODS });
  assert.equal(grew.flags.declining, false);
});

test('new queries (present now, >= min impressions, absent before) and content gaps (not covered by the text)', () => {
  const ev = evaluatePerformance({
    current: agg(300, 30, [q('running shoes', 200), q('plantar fasciitis insoles', 40), q('cushioning drop', 30), q('tiny query', 2), q('trail shoes', 28)]),
    previous: agg(300, 30, [q('Running Shoes', 250), q('trail shoes', 50)]),
    publishedAt: new Date('2026-08-01T00:00:00Z'), now: NOW, periods: PERIODS,
    articleText: 'A guide about running shoes with cushioning and a drop explanation for trail runners.'
  });
  assert.deepEqual(ev.newQueries.map((x) => x.query), ['plantar fasciitis insoles', 'cushioning drop']);
  assert.deepEqual(ev.contentGaps.map((x) => x.query), ['plantar fasciitis insoles']); // "cushioning drop" is covered by the text
  assert.equal(ev.recommended, true);
  assert.ok(ev.reasons.some((r) => r.code === 'content_gaps'));
});

test('an article that went live during the previous period is not compared against it', () => {
  const ev = evaluatePerformance({ current: agg(400, 40, [q('a b c', 100)]), previous: agg(50, 5), publishedAt: new Date('2026-10-01T00:00:00Z'), now: NOW, periods: PERIODS });
  assert.equal(ev.flags.previousComparable, false);
  assert.equal(ev.flags.declining, false);
  assert.deepEqual(ev.newQueries, []);
});

// ---------------------------------------------------------------- fixture

function addArticle(db, { id = AID, topicId = 2, status = 'published', title = 'Running Shoes Guide', html = articleHtml(3), validation = null } = {}) {
  db.t.articles.push({
    id, user_id: 1, project_id: 'p1', topic_id: topicId, status, current_version_id: topicId - 1, title, h1: title, primary_keyword: 'running shoes', slug: 'running-shoes',
    validation: validation ? JSON.stringify(validation) : null, internal_links: '[]', last_error: null, score: 80, score_json: null, created_at: '2026-08-01 00:00:00', updated_at: '2026-08-01 00:00:00'
  });
  db.t.versions.push({ id: topicId - 1, article_id: id, version: 1, content_html: html, meta: '{}', score: 80, score_json: null });
}
const addPub = (db, over = {}) => db.t.pubs.push({
  id: db.t.pubs.length + 1, article_id: AID, user_id: 1, project_id: 'p1', connection_id: 1, cms: 'wordpress', action: 'publish', status: 'published',
  cms_post_id: '101', remote_url: URL_LIVE, cms_response: null, error_json: null, attempt: 1, created_at: '2026-09-01 08:00:00', ...over
});
const gscRow = (over) => ({ user_id: '1', project_id: 'p1', page_url: URL_LIVE, query: 'running shoes', clicks: 0, impressions: 0, position: 5, snapshot_date: '2026-10-20', ...over });

function fixture({ gsc = true, published = true, seedGsc = true } = {}) {
  const db = createPerformanceDb();
  db.t.topics.push({ id: 1, user_id: 1, project_id: 'p1', parent_id: null, kind: 'main', name: 'Footwear', primary_keyword: 'footwear', secondary_keywords: '[]', approval: 'approved', dedupe_key: 'm' });
  db.t.topics.push({ id: 2, user_id: 1, project_id: 'p1', parent_id: 1, kind: 'supporting', name: 'Running shoes', primary_keyword: 'running shoes', secondary_keywords: JSON.stringify(['best running shoes']), approval: 'approved', dedupe_key: 's' });
  addArticle(db);
  if (published) addPub(db);
  if (seedGsc) {
    db.t.gsc.push(
      // previous period 2026-09-14..2026-10-11
      gscRow({ snapshot_date: '2026-09-20', clicks: 30, impressions: 300, position: 5 }),
      gscRow({ snapshot_date: '2026-10-05', clicks: 10, impressions: 100, position: 5, page_url: 'http://www.Blog.Example.com/running-shoes/#top' }),
      gscRow({ snapshot_date: '2026-09-22', query: 'trail shoes', clicks: 5, impressions: 100, position: 10 }),
      // current period 2026-10-12..2026-11-08
      gscRow({ snapshot_date: '2026-10-20', clicks: 10, impressions: 100, position: 4 }),
      gscRow({ snapshot_date: '2026-10-25', clicks: 10, impressions: 100, position: 8, page_url: 'https://blog.example.com/running-shoes/?utm_source=nl' }),
      gscRow({ snapshot_date: '2026-10-26', query: 'plantar fasciitis insoles', clicks: 2, impressions: 40, position: 12 }),
      gscRow({ snapshot_date: '2026-11-02', query: 'trail shoes', clicks: 1, impressions: 20, position: 11 }),
      // must NOT be attributed
      gscRow({ page_url: 'https://blog.example.com/running-shoes-for-kids', clicks: 500, impressions: 5000, snapshot_date: '2026-10-21' }),
      gscRow({ user_id: '2', clicks: 500, impressions: 5000, snapshot_date: '2026-10-21' }),
      gscRow({ project_id: 'p2', clicks: 500, impressions: 5000, snapshot_date: '2026-10-21' }),
      gscRow({ snapshot_date: '2026-11-10', clicks: 77, impressions: 777 }) // after the current period (GSC delay window)
    );
  }
  const readLastSynced = async () => (gsc ? '2026-11-10T03:00:00.000Z' : null);
  const deps = { now: () => NOW.getTime(), readLastSynced, getStudioSettings: async () => ({ syncFrequencyDays: 7 }) };
  const sync = (over = {}) => syncArticlePerformance({ db, userId: 1, projectId: 'p1', articleId: AID, now: NOW, deps, ...over });
  return { db, deps, sync };
}

test('sync aggregates the matched page for the current and the equivalent previous period and stores both', async () => {
  const f = fixture();
  const r = await f.sync();
  assert.equal(r.ok, true);
  assert.deepEqual(r.periods.current, { start: '2026-10-12', end: '2026-11-08' });
  assert.deepEqual([r.current.clicks, r.current.impressions, r.current.position, r.current.ctr], [23, 260, 7.31, 8.85]); // (400+800+480+220)/260
  assert.deepEqual([r.previous.clicks, r.previous.impressions], [45, 500]);
  assert.equal(f.db.t.perf.length, 2);
  const cur = f.db.t.perf.find((x) => x.period_end === '2026-11-08');
  assert.equal(cur.clicks, 23);
  assert.equal(cur.impressions, 260);
  assert.equal(JSON.parse(cur.queries)[0].query, 'running shoes');
  const ev = r.evaluation;
  assert.equal(ev.flags.insufficientData, false);
  assert.equal(ev.flags.declining, true); // 500 -> 260 impressions = -48%
  assert.equal(ev.newQueries[0].query, 'plantar fasciitis insoles');
  assert.equal(ev.contentGaps[0].query, 'plantar fasciitis insoles');
  assert.equal(ev.recommended, true);
  const stored = JSON.parse(f.db.t.articles[0].validation).refresh.evaluation;
  assert.equal(stored.recommended, true);
  assert.ok(stored.reasons.length >= 2);
});

test('top queries are capped at 25 by impressions', async () => {
  const f = fixture({ seedGsc: false });
  for (let i = 0; i < 40; i += 1) f.db.t.gsc.push(gscRow({ query: `query ${i}`, impressions: 100 + i, clicks: 1, snapshot_date: '2026-10-20' }));
  await f.sync();
  const cur = JSON.parse(f.db.t.perf.find((x) => x.period_end === '2026-11-08').queries);
  assert.equal(cur.length, 25);
  assert.equal(cur[0].query, 'query 39');
});

test('history is preserved: re-sync is an upsert, a later sync adds periods and never touches older rows', async () => {
  const f = fixture();
  await f.sync();
  await f.sync();
  assert.equal(f.db.t.perf.length, 2); // same periods -> updated in place
  const snapshot = JSON.stringify(f.db.t.perf);
  const later = new Date('2026-11-18T10:00:00Z');
  const r = await f.sync({ now: later });
  assert.equal(r.ok, true);
  assert.equal(f.db.t.perf.length, 4);
  for (const old of JSON.parse(snapshot)) {
    const now = f.db.t.perf.find((x) => x.article_id === old.article_id && x.period_start === old.period_start && x.period_end === old.period_end);
    assert.equal(now.clicks, old.clicks);
    assert.equal(now.impressions, old.impressions);
    assert.equal(now.synced_at, old.synced_at);
  }
  const detail = await readArticlePerformance({ db: f.db, userId: 1, projectId: 'p1', articleId: AID, deps: f.deps });
  assert.equal(detail.history.length, 4);
  assert.equal(detail.history[0].periodEnd, '2026-11-15'); // newest first
});

test('GSC not connected / not synced: no fake data is stored and nothing is evaluated', async () => {
  const f = fixture({ gsc: false, seedGsc: false });
  const r = await f.sync();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'gsc_not_connected');
  assert.equal(f.db.t.perf.length, 0);
  assert.equal(f.db.t.articles[0].validation, null);
  const job = await runPerformanceJob({ id: 9, user_id: 1, project_id: 'p1', payload: {} }, { db: f.db, deps: f.deps });
  assert.equal(job.outcome, 'awaiting');
  assert.match(job.message, /not connected/i);
  assert.equal(f.db.t.perf.length, 0);
});

test('GSC connected but no rows for the page: zeros are stored honestly and flagged as insufficient data', async () => {
  const f = fixture({ seedGsc: false });
  f.db.t.gsc.push(gscRow({ page_url: 'https://blog.example.com/other', snapshot_date: '2026-11-07', impressions: 5, clicks: 1 }));
  const r = await f.sync();
  assert.equal(r.ok, true);
  assert.equal(r.evaluation.flags.insufficientData, true);
  assert.equal(r.evaluation.recommended, false);
  assert.equal(r.current.impressions, 0);
});

test('draft-saved (and error / pending) publications are never synced or listed', async () => {
  const f = fixture({ published: false });
  addPub(f.db, { status: 'draft_saved', action: 'save_draft' });
  addPub(f.db, { status: 'error', cms_post_id: null, remote_url: null });
  addPub(f.db, { status: 'published', cms_post_id: null, remote_url: null }); // not confirmed: no id / link
  const r = await f.sync();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'not_published');
  assert.equal(f.db.t.perf.length, 0);
  const list = await listPublishedArticles({ db: f.db, userId: 1, projectId: 'p1', topics: f.db.t.topics, deps: f.deps });
  assert.deepEqual(list.rows, []);
  assert.equal(await readArticlePerformance({ db: f.db, userId: 1, projectId: 'p1', articleId: AID, deps: f.deps }), null);
});

// ---------------------------------------------------------------- API

const call = (f, method, qs = 'projectId=p1', body, uid = 1, deps = {}) => handleStudioPerformanceRequest(
  { request: new Request(`http://x/api/studio/performance?${qs}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env: {} },
  { db: f.db, requireUser: async () => ({ uid }), performanceDeps: f.deps, now: () => NOW.getTime(), ...deps }
);

test('list=published returns only confirmed rows with topics, keywords, latest metrics, deltas, flags and last sync', async () => {
  const f = fixture();
  addArticle(f.db, { id: '00000000-0000-0000-0000-000000000003', topicId: 3, status: 'draft', title: 'Saved draft only' });
  f.db.t.pubs.push({ id: 50, article_id: '00000000-0000-0000-0000-000000000003', user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'save_draft', status: 'draft_saved', cms_post_id: '9', remote_url: 'https://blog.example.com/?p=9', created_at: '2026-09-02 08:00:00' });
  await f.sync();
  const res = await call(f, 'GET', 'projectId=p1&list=published');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 1);
  const row = body.rows[0];
  assert.equal(row.articleId, AID);
  assert.equal(row.remoteUrl, URL_LIVE);
  assert.equal(row.cms, 'wordpress');
  assert.equal(row.mainTopic.name, 'Footwear');
  assert.equal(row.supportingTopic.name, 'Running shoes');
  assert.deepEqual(row.targetKeywords, ['running shoes', 'best running shoes']);
  assert.equal(row.lastGscSync, '2026-11-10T03:00:00.000Z');
  assert.equal(row.metrics.impressions, 260);
  assert.equal(row.metrics.deltas.impressionsPct, -48);
  assert.equal(row.flags.declining, true);
  assert.ok(!JSON.stringify(body).includes('Saved draft only'));
});

test('list=published before any sync shows the article with metrics null (not zeros)', async () => {
  const f = fixture();
  const body = await (await call(f, 'GET', 'projectId=p1&list=published')).json();
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].metrics, null);
  assert.equal(body.rows[0].flags, null);
});

test('detail returns history, latest with queries, flags and refresh recommendations; 404 for a draft-only article', async () => {
  const f = fixture();
  await f.sync();
  const body = await (await call(f, 'GET', `projectId=p1&articleId=${AID}`)).json();
  assert.equal(body.article.remoteUrl, URL_LIVE);
  assert.equal(body.gsc.connected, true);
  assert.equal(body.history.length, 2);
  assert.equal(body.latest.queries[0].query, 'running shoes');
  assert.equal(body.insufficientData, false);
  assert.equal(body.refresh.recommended, true);
  assert.equal(body.contentGaps[0].query, 'plantar fasciitis insoles');
  const g = fixture({ published: false });
  addPub(g.db, { status: 'draft_saved' });
  assert.equal((await call(g, 'GET', `projectId=p1&articleId=${AID}`)).status, 404);
});

test('ownership and isolation: foreign user, foreign project and unknown article are 404; unauthenticated 401', async () => {
  const f = fixture();
  await f.sync();
  assert.equal((await call(f, 'GET', 'projectId=p1&list=published', null, 2)).status, 404);
  assert.equal((await call(f, 'GET', `projectId=p1&articleId=${AID}`, null, 2)).status, 404);
  assert.equal((await call(f, 'GET', 'projectId=other&list=published')).status, 404);
  assert.equal((await call(f, 'GET', 'projectId=p1&articleId=00000000-0000-0000-0000-0000000000ff')).status, 404);
  assert.equal((await call(f, 'POST', 'projectId=p1', { action: 'sync', articleId: AID }, 2)).status, 404);
  const anon = await handleStudioPerformanceRequest({ request: new Request('http://x/api/studio/performance?projectId=p1&list=published'), env: {} }, { db: f.db, requireUser: async () => null });
  assert.equal(anon.status, 401);
  // data of another user / project never leaks into the aggregate (seeded rows with 5000 impressions)
  const body = await (await call(f, 'GET', `projectId=p1&articleId=${AID}`)).json();
  assert.ok(body.latest.impressions < 1000);
});

test('POST sync enqueues one idempotent job; 409 when GSC is not connected; 404 when unpublished', async () => {
  const f = fixture();
  const a = await call(f, 'POST', 'projectId=p1', { action: 'sync', articleId: AID });
  assert.equal(a.status, 202);
  await call(f, 'POST', 'projectId=p1', { action: 'sync', articleId: AID });
  const jobs = f.db.t.jobs.filter((j) => j.job_type === PERFORMANCE_JOB);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].article_id, AID);
  const g = fixture({ gsc: false, seedGsc: false });
  const r = await call(g, 'POST', 'projectId=p1', { action: 'sync', articleId: AID });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'gsc_not_connected');
  const h = fixture({ published: false });
  assert.equal((await call(h, 'POST', 'projectId=p1', { action: 'sync', articleId: AID })).status, 404);
  assert.equal((await call(f, 'POST', 'projectId=p1', { action: 'nope', articleId: AID })).status, 400);
});

// ---------------------------------------------------------------- refresh

const articlesCall = (f, body, uid = 1, deps = {}) => handleStudioArticlesRequest(
  { request: new Request('http://x/api/studio/articles?projectId=p1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env: {} },
  { db: f.db, requireUser: async () => ({ uid }), ...deps }
);
const regen = () => {
  const calls = [];
  return {
    calls,
    requestPromptRegeneration: async (a) => { calls.push(['prompt', a.topicId]); return { ok: true, runId: 7 }; },
    requestArticleRegeneration: async (a) => { calls.push(['article', a.topicId]); return { ok: true, runId: 7 }; }
  };
};

test('request-refresh: 409 when the article was never published (draft_saved only), nothing is queued or marked', async () => {
  const f = fixture({ published: false });
  addPub(f.db, { status: 'draft_saved' });
  const r = regen();
  const res = await articlesCall(f, { id: AID, action: 'request-refresh' }, 1, r);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'not_published');
  assert.deepEqual(r.calls, []);
  assert.equal(f.db.t.articles[0].validation, null);
});

test('request-refresh on a published article marks it, queues prompt then article regeneration, and exposes performance context', async () => {
  const f = fixture();
  await f.sync();
  const r = regen();
  const res = await articlesCall(f, { id: AID, action: 'request-refresh' }, 1, r);
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.queued, true);
  assert.deepEqual(r.calls, [['prompt', 2], ['article', 2]]); // prompt first so the article regeneration uses the new prompt
  const refresh = JSON.parse(f.db.t.articles[0].validation).refresh;
  assert.ok(refresh.requested.at);
  assert.ok(refresh.requested.reasons.length > 0);
  const ctx = await performanceContext({ db: f.db, userId: 1, projectId: 'p1', topicId: 2 });
  assert.equal(ctx.source, 'google_search_console');
  assert.equal(ctx.declining, true);
  assert.equal(ctx.contentGaps[0].query, 'plantar fasciitis insoles');
  assert.equal(ctx.periods.current.impressions, 260);
  assert.ok(ctx.reasons.length > 0);
});

test('performanceContext is null without a refresh request (default), without an evaluation, or for an unknown topic', async () => {
  const f = fixture();
  assert.equal(await performanceContext({ db: f.db, userId: 1, projectId: 'p1', topicId: 2 }), null);
  await f.sync();
  assert.equal(await performanceContext({ db: f.db, userId: 1, projectId: 'p1', topicId: 2 }), null); // evaluated but no request
  assert.ok(await performanceContext({ db: f.db, userId: 1, projectId: 'p1', topicId: 2, requestedOnly: false }));
  assert.equal(await performanceContext({ db: f.db, userId: 1, projectId: 'p1', topicId: 99 }), null);
});

test('request-refresh: 409 while generating, 404 for a foreign user, failed queueing clears the mark', async () => {
  const f = fixture();
  f.db.t.articles[0].status = 'generating';
  assert.equal((await articlesCall(f, { id: AID, action: 'request-refresh' }, 1, regen())).status, 409);
  f.db.t.articles[0].status = 'published';
  assert.equal((await articlesCall(f, { id: AID, action: 'request-refresh' }, 2, regen())).status, 404);
  const bad = { requestPromptRegeneration: async () => ({ ok: false, status: 409, reason: 'No Studio run exists for this project yet.' }), requestArticleRegeneration: async () => ({ ok: true }) };
  const res = await articlesCall(f, { id: AID, action: 'request-refresh' }, 1, bad);
  assert.equal(res.status, 409);
  assert.equal(JSON.parse(f.db.t.articles[0].validation).refresh.requested, undefined);
});

test('requestRefresh needs the injected helpers (no silent no-op)', async () => {
  const f = fixture();
  await assert.rejects(() => requestRefresh({ db: f.db, userId: 1, projectId: 'p1', article: f.db.t.articles[0], deps: {} }));
});

// ---------------------------------------------------------------- job + scheduling

test('handler studio.performance is registered', () => assert.equal(typeof HANDLERS[PERFORMANCE_JOB], 'function'));

test('recurring job: syncs every published article, reschedules after syncFrequencyDays with a per-day key, one chain per project', async () => {
  const f = fixture();
  const first = await maybeEnqueuePerformance({ db: f.db, userId: 1, projectId: 'p1', deps: f.deps });
  assert.equal(first.enqueued, true);
  const again = await maybeEnqueuePerformance({ db: f.db, userId: 1, projectId: 'p1', deps: f.deps });
  assert.equal(again.enqueued, false); // already scheduled
  assert.equal(f.db.t.jobs.filter((j) => j.job_type === PERFORMANCE_JOB).length, 1);
  const job = f.db.t.jobs.find((j) => j.job_type === PERFORMANCE_JOB);
  assert.equal(job.run_after, '2026-11-18 10:00:00'); // now + 7 days
  assert.equal(job.idempotency_key, 'studio:performance:1:p1:2026-11-18');

  job.status = 'running';
  const due = { ...f.deps, now: () => Date.parse('2026-11-18T10:05:00Z') }; // the job runs when it is due
  const res = await runPerformanceJob({ ...job, payload: { recurring: true } }, { db: f.db, deps: due });
  assert.equal(res.outcome, 'done');
  assert.equal(res.resultRef.synced, 1);
  assert.equal(f.db.t.perf.length, 2);
  const next = f.db.t.jobs.filter((j) => j.job_type === PERFORMANCE_JOB && j.id !== job.id);
  assert.equal(next.length, 1);
  assert.equal(next[0].run_after, '2026-11-25 10:05:00');
  await runPerformanceJob({ ...job, payload: { recurring: true } }, { db: f.db, deps: due });
  assert.equal(f.db.t.jobs.filter((j) => j.job_type === PERFORMANCE_JOB && j.id !== job.id).length, 1);
});

test('frequency is at least one day', async () => {
  const f = fixture();
  const r = await maybeEnqueuePerformance({ db: f.db, userId: 1, projectId: 'p1', deps: { ...f.deps, getStudioSettings: async () => ({ syncFrequencyDays: 0 }) } });
  assert.equal(r.runAfter, '2026-11-18T10:00:00.000Z'); // 0 is not a valid setting: falls back to the default of 7
  const g = fixture();
  const s = await maybeEnqueuePerformance({ db: g.db, userId: 1, projectId: 'p1', deps: { ...g.deps, getStudioSettings: async () => ({ syncFrequencyDays: 0.4 }) } });
  assert.equal(s.runAfter, '2026-11-12T10:00:00.000Z'); // floor, never below one day
});

test('job without GSC still reschedules (so it resumes once connected) but collects nothing', async () => {
  const f = fixture({ gsc: false, seedGsc: false });
  const job = { id: 5, user_id: 1, project_id: 'p1', payload: { recurring: true } };
  const res = await runPerformanceJob(job, { db: f.db, deps: f.deps });
  assert.equal(res.outcome, 'awaiting');
  assert.equal(f.db.t.jobs.filter((j) => j.job_type === PERFORMANCE_JOB).length, 1);
  assert.equal(f.db.t.perf.length, 0);
});

test('ensureNextPerformanceJob excludes the running job itself', async () => {
  const f = fixture();
  const a = await ensureNextPerformanceJob({ db: f.db, userId: 1, projectId: 'p1', runAfter: new Date('2026-11-18T10:00:00Z') });
  assert.equal(a.enqueued, true);
  const b = await ensureNextPerformanceJob({ db: f.db, userId: 1, projectId: 'p1', runAfter: new Date('2026-11-19T10:00:00Z'), excludeJobId: a.id });
  assert.equal(b.enqueued, true); // the only open job is the excluded one -> next link created
});
