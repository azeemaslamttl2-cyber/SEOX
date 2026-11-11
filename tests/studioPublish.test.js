import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublishDb } from './helpers/studio-publish-db.js';
import { articleHtml } from './helpers/studio-article-seed.js';
import { publishArticle, maybeEnqueueAutoPublish, runPublishJob, encryptCredentials, PublishError } from '../functions/_lib/studio-publish.js';
import { handleStudioPublishRequest } from '../functions/api/studio/publish.js';
import { handleStudioCmsRequest } from '../functions/api/studio/cms.js';
import { getStudioSettings, saveStudioSettings, STUDIO_DEFAULTS } from '../functions/_lib/studio-settings.js';

const PW = 'abcd efgh ijkl mnop';
const PWC = PW.replace(/ /g, '');
const KEY = Buffer.alloc(32, 7).toString('base64');
const ENV = { STUDIO_CMS_ENCRYPTION_KEY: KEY };
const AID = '00000000-0000-0000-0000-000000000002';
const APPROVED = { versionId: 1, status: 'pass', checks: [{ id: 'grammar', status: 'pass' }], approval: { approved: true, versionId: 1, approvedBy: 1 } };
const res = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function fixture({ status = 'needs_review', validation = null, article = {}, connect = true, settings = {} } = {}) {
  const db = createPublishDb();
  db.t.articles.push({
    id: AID, user_id: 1, project_id: 'p1', topic_id: 2, status, current_version_id: 1, title: 'Running Shoes Guide', h1: 'Running Shoes Guide',
    seo_title: 'Running Shoes Guide: How To Choose', meta_description: 'Learn how to choose running shoes that fit your feet, your training and your budget with this guide.',
    slug: 'running-shoes', validation: validation ? JSON.stringify(validation) : null, internal_links: '[]', last_error: null, score: 80, score_json: null, ...article
  });
  db.t.versions.push({ id: 1, article_id: AID, version: 1, content_html: articleHtml(3), meta: '{}', score: 80, score_json: null });
  if (connect) db.t.cms.push({ id: 1, user_id: 1, project_id: 'p1', cms: 'wordpress', site_url: 'https://blog.example.com', credentials: await encryptCredentials(ENV, { username: 'editor', applicationPassword: PWC }), status: 'active', last_error: null });
  const calls = [];
  let next = 100;
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization });
    if (fetchImpl.reply) return fetchImpl.reply(url, init);
    const id = /posts\/(\d+)$/.exec(url)?.[1] || String(++next);
    return res(url.endsWith('/posts') ? 201 : 200, { id: Number(id), link: `https://blog.example.com/?p=${id}`, status: JSON.parse(init.body).status, slug: 'running-shoes', date_gmt: '2026-11-11T00:00:00' });
  };
  const sett = { requireArticleApproval: true, autoPublish: false, autoPublishAuthorizedAt: null, ...settings };
  const deps = { fetchImpl, getStudioSettings: async () => sett, now: () => Date.parse('2026-11-11T10:00:00Z') };
  const publish = (over = {}) => publishArticle({ db, env: ENV, userId: 1, projectId: 'p1', articleId: AID, deps, ...over });
  const article$ = () => db.t.articles.find((a) => a.id === AID);
  return { db, calls, fetchImpl, deps, publish, article: article$, sett };
}

test('draft success is recorded with remote url and post id; the article becomes draft; default mode is draft', async () => {
  const f = await fixture();
  const r = await f.publish();
  assert.equal(r.ok, true);
  assert.equal(r.confirmed, true);
  assert.equal(r.status, 'draft_saved');
  assert.equal(r.cmsPostId, '101');
  assert.equal(r.remoteUrl, 'https://blog.example.com/?p=101');
  assert.equal(f.calls[0].body.status, 'draft');
  assert.ok(!/<h1/i.test(f.calls[0].body.content), 'H1 is the WordPress title, not repeated in the body');
  assert.equal(f.calls[0].body.excerpt.startsWith('Learn how'), true);
  const row = f.db.t.pubs[0];
  assert.equal(row.status, 'draft_saved');
  assert.equal(row.remote_url, 'https://blog.example.com/?p=101');
  assert.equal(row.cms_post_id, '101');
  assert.equal(JSON.parse(row.cms_response).id, 101);
  assert.equal(f.article().status, 'draft');
});

test('401 from WordPress records an error, never success, and leaves the article status unchanged', async () => {
  const f = await fixture();
  f.fetchImpl.reply = () => res(401, { code: 'incorrect_password', message: `no ${PW}` });
  const r = await f.publish();
  assert.equal(r.ok, false);
  assert.equal(r.confirmed, false);
  assert.equal(r.status, 'error');
  assert.equal(f.db.t.pubs[0].status, 'error');
  assert.equal(f.db.t.pubs[0].remote_url, null);
  assert.equal(JSON.parse(f.db.t.pubs[0].error_json).httpStatus, 401);
  assert.equal(f.article().status, 'needs_review');
  assert.match(f.article().last_error, /Publish failed/);
  assert.ok(!JSON.stringify([r, f.db.t.pubs, f.article()]).includes(PWC));
});

test('a 2xx without link or id is not a success', async () => {
  for (const body of [{ id: 9, status: 'draft' }, { link: 'https://blog.example.com/x', status: 'draft' }, {}]) {
    const f = await fixture();
    f.fetchImpl.reply = () => res(201, body);
    const r = await f.publish();
    assert.equal(r.ok, false);
    assert.equal(r.confirmed, false);
    assert.equal(f.db.t.pubs[0].status, 'error');
    assert.equal(f.article().status, 'needs_review');
  }
});

test('double publish is prevented: the second call updates the same post and keeps one post id', async () => {
  const f = await fixture();
  await f.publish();
  const again = await f.publish();
  assert.equal(again.ok, true);
  assert.equal(again.cmsPostId, '101');
  assert.equal(f.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/posts')).length, 1);
  assert.match(f.calls[1].url, /\/posts\/101$/);
  assert.deepEqual(f.db.t.pubs.map((p) => p.action), ['save_draft', 'update']);
  assert.deepEqual(f.db.t.pubs.map((p) => p.attempt), [1, 1]);
});

test('retry history keeps one row per attempt', async () => {
  const f = await fixture();
  f.fetchImpl.reply = () => res(500, { message: 'boom' });
  await f.publish();
  await f.publish();
  assert.deepEqual(f.db.t.pubs.map((p) => [p.status, p.attempt]), [['error', 1], ['error', 2]]);
});

test('a fresh pending publication blocks a concurrent publish (409)', async () => {
  const f = await fixture();
  f.db.t.pubs.push({ id: 50, article_id: AID, user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'save_draft', status: 'pending', created_at: '2026-11-11 09:59:00', attempt: 1 });
  await assert.rejects(f.publish(), (e) => e instanceof PublishError && e.status === 409 && e.code === 'in_progress');
  assert.equal(f.calls.length, 0);
});

test('approval gate: publish needs the approved current version; draft does not', async () => {
  const none = await fixture({ status: 'needs_review' });
  await assert.rejects(none.publish({ mode: 'publish' }), (e) => e.status === 409 && e.code === 'illegal_status');
  const unapproved = await fixture({ status: 'ready_to_publish', validation: { versionId: 1, status: 'pass', checks: [] } });
  await assert.rejects(unapproved.publish({ mode: 'publish' }), (e) => e.status === 409 && e.code === 'approval_required');
  const stale = await fixture({ status: 'ready_to_publish', validation: { ...APPROVED, approval: { approved: true, versionId: 99 } } });
  await assert.rejects(stale.publish({ mode: 'publish' }), (e) => e.code === 'approval_required');
  assert.equal(none.calls.length + unapproved.calls.length + stale.calls.length, 0);
  const draft = await fixture({ status: 'needs_review' });
  assert.equal((await draft.publish({ mode: 'draft' })).status, 'draft_saved');
  const ok = await fixture({ status: 'ready_to_publish', validation: APPROVED });
  const r = await ok.publish({ mode: 'publish' });
  assert.equal(r.status, 'published');
  assert.equal(r.confirmed, true);
  assert.equal(ok.calls[0].body.status, 'publish');
  assert.equal(ok.article().status, 'published');
  const bad = await fixture({ status: 'generating' });
  await assert.rejects(bad.publish(), (e) => e.code === 'illegal_status');
});

test('when approval is not required an unapproved validated article may be published by the owner', async () => {
  const f = await fixture({ status: 'draft', validation: { versionId: 1, status: 'pass', checks: [] }, settings: { requireArticleApproval: false } });
  assert.equal((await f.publish({ mode: 'publish' })).status, 'published');
});

test('stale-pending guard works with mysql2-style local-time Dates (TZ-independent)', async () => {
  const f = await fixture({ status: 'needs_review' });
  // stored UTC wall-clock 09:59:00 (1 minute before now=10:00Z); mysql2 hands back a LOCAL-time Date with those components
  f.db.t.pubs.push({ id: 50, article_id: AID, user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'save_draft', status: 'pending', created_at: new Date(2026, 10, 11, 9, 59, 0), attempt: 1 });
  await assert.rejects(f.publish(), (e) => e instanceof PublishError && e.status === 409 && e.code === 'in_progress');
  assert.equal(f.calls.length, 0);
});

test('retry after an unknown-outcome create (timeout) adopts the existing WordPress post by slug instead of creating a second one', async () => {
  const f = await fixture({ status: 'needs_review' });
  f.db.t.pubs.push({ id: 60, article_id: AID, user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'save_draft', status: 'error', created_at: '2026-11-11 09:00:00', attempt: 1, error_json: JSON.stringify({ code: 'timeout', message: 'WordPress did not answer' }) });
  f.fetchImpl.reply = (url, init) => {
    if (init.method === 'GET') return res(200, [{ id: 55, link: 'https://blog.example.com/?p=55', status: 'draft', slug: 'running-shoes' }]);
    return res(200, { id: 55, link: 'https://blog.example.com/?p=55', status: 'draft', slug: 'running-shoes' });
  };
  const r = await f.publish();
  assert.equal(r.ok, true);
  assert.equal(r.cmsPostId, '55');
  assert.match(f.calls[0].url, /\/wp-json\/wp\/v2\/posts\?slug=running-shoes&status=any/);
  assert.equal(f.calls[0].method, 'GET');
  assert.equal(f.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/posts')).length, 0, 'no second post created');
  assert.match(f.calls[1].url, /posts\/55$/);
});

test('an unknown-outcome retry never adopts a post whose slug differs from the requested one', async () => {
  const f = await fixture({ status: 'needs_review' });
  f.db.t.pubs.push({ id: 60, article_id: AID, user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'save_draft', status: 'error', created_at: '2026-11-11 09:00:00', attempt: 1, error_json: JSON.stringify({ code: 'timeout' }) });
  f.fetchImpl.reply = (url, init) => (init.method === 'GET'
    ? res(200, [{ id: 99, link: 'https://blog.example.com/?p=99', status: 'draft', slug: 'running-shoes-2' }])
    : res(201, { id: 78, link: 'https://blog.example.com/?p=78', status: 'draft' }));
  const r = await f.publish();
  assert.equal(r.cmsPostId, '78');
  assert.equal(f.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/posts')).length, 1);
  assert.ok(!f.calls.some((c) => /posts\/99/.test(c.url)));
});

test('retry after unknown outcome with no matching post creates normally; a failed lookup does not create blindly', async () => {
  const f = await fixture({ status: 'needs_review' });
  f.db.t.pubs.push({ id: 60, article_id: AID, user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'save_draft', status: 'error', created_at: '2026-11-11 09:00:00', attempt: 1, error_json: JSON.stringify({ code: 'network' }) });
  f.fetchImpl.reply = (url, init) => (init.method === 'GET' ? res(200, []) : res(201, { id: 77, link: 'https://blog.example.com/?p=77', status: 'draft' }));
  const r = await f.publish();
  assert.equal(r.cmsPostId, '77');
  const g = await fixture({ status: 'needs_review' });
  g.db.t.pubs.push({ id: 60, article_id: AID, user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'save_draft', status: 'error', created_at: '2026-11-11 09:00:00', attempt: 1, error_json: JSON.stringify({ code: 'timeout' }) });
  g.fetchImpl.reply = () => res(500, { message: 'boom' });
  await assert.rejects(g.publish(), (e) => e instanceof PublishError && e.code === 'wp_lookup_failed');
  assert.equal(g.calls.filter((c) => c.method === 'POST').length, 0);
});

test('WordPress saving a post as pending instead of publishing is NOT reported as published', async () => {
  const f = await fixture({ status: 'ready_to_publish', validation: APPROVED });
  f.fetchImpl.reply = () => res(201, { id: 5, link: 'https://blog.example.com/?p=5', status: 'pending' });
  const r = await f.publish({ mode: 'publish' });
  assert.equal(r.status, 'draft_saved');
  assert.equal(r.confirmed, false);
  assert.match(r.warning, /NOT live/);
  assert.notEqual(f.article().status, 'published');
});

test('pre-publish validation failures are all listed', async () => {
  const f = await fixture({ connect: false, article: { seo_title: '', slug: 'Bad Slug!', meta_description: '', internal_links: JSON.stringify([{ url: 'https://s.test/x', status: 'broken' }]) } });
  await assert.rejects(f.publish(), (e) => {
    assert.equal(e.status, 400);
    assert.equal(e.code, 'prepublish_failed');
    const ids = e.failingChecks.map((c) => c.id);
    for (const id of ['metadata', 'internalLinks', 'destination']) assert.ok(ids.includes(id), id);
    return true;
  });
  const noH1 = await fixture();
  noH1.db.t.versions[0].content_html = '<h2>Only h2</h2><p>' + 'word '.repeat(120) + '</p>';
  await assert.rejects(noH1.publish(), (e) => e.failingChecks.some((c) => c.id === 'headings'));
  const empty = await fixture();
  empty.db.t.versions[0].content_html = '<p>short</p>';
  await assert.rejects(empty.publish(), (e) => e.failingChecks.some((c) => c.id === 'content'));
  const inactive = await fixture();
  inactive.db.t.cms[0].status = 'error';
  await assert.rejects(inactive.publish(), (e) => e.failingChecks.some((c) => c.id === 'destination'));
});

test('credentials never appear in results, rows, articles or the stored connection', async () => {
  const f = await fixture();
  const r = await f.publish();
  const blob = JSON.stringify([r, f.db.t.pubs, f.article()]);
  assert.ok(!blob.includes(PWC) && !blob.includes(PW));
  assert.ok(!f.db.t.cms[0].credentials.includes(PWC) && f.db.t.cms[0].credentials.startsWith('v1.'));
  assert.equal(f.calls[0].auth, `Basic ${Buffer.from(`editor:${PWC}`).toString('base64')}`);
});

test('foreign article or project is 404', async () => {
  const f = await fixture();
  await assert.rejects(f.publish({ articleId: '00000000-0000-0000-0000-00000000dead' }), (e) => e.status === 404);
  await assert.rejects(f.publish({ userId: 2 }), (e) => e.status === 404);
  await assert.rejects(f.publish({ projectId: 'other' }), (e) => e.status === 404);
});

test('only the project owner may publish (mode publish); drafts are not owner-gated', async () => {
  const f = await fixture({ status: 'ready_to_publish', validation: APPROVED });
  const deps = { ...f.deps, isOwner: async () => false };
  await assert.rejects(f.publish({ mode: 'publish', deps }), (e) => e.status === 403 && e.code === 'owner_required');
  assert.equal(f.calls.length, 0);
  assert.equal((await f.publish({ mode: 'draft', deps })).status, 'draft_saved');
});

test('API: publish returns confirmed shape, 502 on WordPress failure, 404 foreign, 400 bad mode, 401 without session', async () => {
  const f = await fixture();
  const call = (body, over = {}) => handleStudioPublishRequest(
    { request: new Request('http://x/api/studio/publish?projectId=p1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env: ENV },
    { db: f.db, requireUser: async () => ({ uid: 1 }), publishDeps: f.deps, ...over }
  );
  const ok = await call({ projectId: 'p1', articleId: AID });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.confirmed, true);
  assert.equal(body.status, 'draft_saved');
  assert.equal(body.cmsPostId, '101');
  assert.equal(body.publication.publishedUrl, 'https://blog.example.com/?p=101');
  assert.equal((await call({ articleId: AID, mode: 'nope' })).status, 400);
  assert.equal((await call({ articleId: AID }, { requireUser: async () => ({ uid: 2 }) })).status, 404);
  assert.equal((await call({ articleId: AID }, { requireUser: async () => null })).status, 401);
  f.fetchImpl.reply = () => res(403, { message: 'nope' });
  const bad = await call({ articleId: AID });
  assert.equal(bad.status, 502);
  const badBody = await bad.json();
  assert.equal(badBody.confirmed, false);
  assert.equal(badBody.status, 'error');
  const gate = await call({ articleId: AID, mode: 'publish' });
  assert.equal(gate.status, 409);
});

// ---------------------------------------------------------------- cms API

const cmsCall = (db, method, body, { env = ENV, ...over } = {}) => handleStudioCmsRequest(
  { request: new Request('http://x/api/studio/cms?projectId=p1', { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env },
  { db, requireUser: async () => ({ uid: 1 }), testConnection: async () => ({ ok: true, user: { id: 1, name: 'Ed', canPublish: true } }), ...over }
);

test('cms: saving without an encryption key is 503 and stores nothing', async () => {
  const db = createPublishDb();
  const r = await cmsCall(db, 'PUT', { siteUrl: 'https://blog.example.com', username: 'ed', applicationPassword: PW }, { env: {} });
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /Encryption key not configured/);
  assert.equal(db.t.cms.length, 0);
  const g = await (await cmsCall(db, 'GET', null, { env: {} })).json();
  assert.equal(g.encryptionConfigured, false);
});

test('cms: connect tests first, stores encrypted, and GET never returns credentials', async () => {
  const db = createPublishDb();
  const r = await cmsCall(db, 'PUT', { siteUrl: 'https://blog.example.com/', username: 'ed', applicationPassword: PW });
  assert.equal(r.status, 200);
  const text = JSON.stringify(await r.json());
  assert.ok(!text.includes(PWC) && !text.includes('credentials'));
  assert.ok(!db.t.cms[0].credentials.includes(PWC) && db.t.cms[0].credentials.startsWith('v1.'));
  assert.equal(db.t.cms[0].site_url, 'https://blog.example.com');
  const g = await (await cmsCall(db, 'GET')).json();
  assert.deepEqual([g.connection.connected, g.connection.siteUrl, g.connection.username, g.connection.status, g.encryptionConfigured], [true, 'https://blog.example.com', 'ed', 'active', true]);
  assert.ok(!JSON.stringify(g).includes(PWC));
  const t = await (await cmsCall(db, 'POST', { action: 'test' })).json();
  assert.equal(t.ok, true);
  const d = await (await cmsCall(db, 'DELETE')).json();
  assert.equal(d.connection.connected, false);
  assert.equal(db.t.cms.length, 0);
});

test('cms: failed test is not saved; a failing re-test marks the connection error with a scrubbed message', async () => {
  const db = createPublishDb();
  const fail = async () => { const e = new Error(`HTTP 401 ${PW}`); e.code = 'unauthorized'; throw e; };
  const r = await cmsCall(db, 'PUT', { siteUrl: 'https://blog.example.com', username: 'ed', applicationPassword: PW }, { testConnection: fail });
  assert.equal(r.status, 400);
  assert.ok(!JSON.stringify(await r.json()).includes(PWC));
  assert.equal(db.t.cms.length, 0);
  await cmsCall(db, 'PUT', { siteUrl: 'https://blog.example.com', username: 'ed', applicationPassword: PW });
  const t = await (await cmsCall(db, 'POST', { action: 'test' }, { testConnection: fail })).json();
  assert.equal(t.ok, false);
  assert.equal(db.t.cms[0].status, 'error');
  assert.ok(!db.t.cms[0].last_error.includes(PW));
});

test('cms: SSRF and bad input are 400; non-owner is 403; foreign project 404', async () => {
  const db = createPublishDb();
  for (const siteUrl of ['https://192.168.0.10', 'https://127.0.0.1', 'http://blog.example.com', 'https://localhost', 'not a url']) {
    const r = await cmsCall(db, 'PUT', { siteUrl, username: 'ed', applicationPassword: PW }, { testConnection: async () => { throw new Error('must not be called'); } });
    assert.equal(r.status, 400, siteUrl);
  }
  assert.equal((await cmsCall(db, 'PUT', { siteUrl: 'https://blog.example.com', username: '', applicationPassword: PW })).status, 400);
  assert.equal((await cmsCall(db, 'PUT', { siteUrl: 'https://blog.example.com', username: 'ed', applicationPassword: PW }, { isOwner: async () => false })).status, 403);
  assert.equal((await cmsCall(db, 'DELETE', null, { isOwner: async () => false })).status, 403);
  assert.equal((await cmsCall(db, 'GET', null, { requireUser: async () => ({ uid: 2 }) })).status, 404);
  assert.equal(db.t.cms.length, 0);
});

// ---------------------------------------------------------------- auto publish

const approvedArticle = { id: AID, topic_id: 2, current_version_id: 1, validation: JSON.stringify(APPROVED) };

test('auto-publish hook is off by default and needs autoPublish + owner authorization + satisfied approval', async () => {
  const db = createPublishDb();
  const run = (settings, extra = {}) => maybeEnqueueAutoPublish({ db, userId: 1, projectId: 'p1', article: approvedArticle, settings, failing: 0, nextStatus: 'ready_to_publish', ...extra });
  assert.equal((await run({ ...STUDIO_DEFAULTS })).enqueued, false);
  assert.equal((await run({ ...STUDIO_DEFAULTS, autoPublish: true })).reason, 'not_authorized');
  assert.equal((await run({ ...STUDIO_DEFAULTS, autoPublish: true, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' }, { failing: 1 })).reason, 'validation_failed');
  assert.equal((await run({ ...STUDIO_DEFAULTS, autoPublish: true, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' }, { nextStatus: 'needs_review' })).reason, 'approval_pending');
  assert.equal(db.t.jobs.length, 0);
  const on = await run({ ...STUDIO_DEFAULTS, autoPublish: true, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' });
  assert.equal(on.enqueued, true);
  assert.equal(db.t.jobs[0].job_type, 'studio.publish');
  await run({ ...STUDIO_DEFAULTS, autoPublish: true, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' });
  assert.equal(db.t.jobs.length, 1, 'idempotent per article version');
});

test('studio.publish job re-checks authorization and publishes with auto:true; skips when switched off', async () => {
  const off = await fixture({ status: 'ready_to_publish', validation: APPROVED });
  const skipped = await runPublishJob({ user_id: 1, project_id: 'p1', article_id: AID, payload: {} }, { db: off.db, env: ENV, deps: off.deps });
  assert.equal(skipped.outcome, 'done');
  assert.equal(skipped.skipped, 'auto_publish_off');
  assert.equal(off.calls.length, 0);
  const on = await fixture({ status: 'ready_to_publish', validation: APPROVED, settings: { autoPublish: true, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' } });
  const done = await runPublishJob({ user_id: 1, project_id: 'p1', article_id: AID, payload: {} }, { db: on.db, env: ENV, deps: on.deps });
  assert.equal(done.outcome, 'done');
  assert.equal(on.article().status, 'published');
  const retry = await fixture({ status: 'ready_to_publish', validation: APPROVED, settings: { autoPublish: true, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' } });
  retry.fetchImpl.reply = () => res(503, {});
  assert.equal((await runPublishJob({ user_id: 1, project_id: 'p1', article_id: AID, payload: {} }, { db: retry.db, env: ENV, deps: retry.deps })).outcome, 'retry');
});

test('settings: autoPublishAuthorizedAt is server-managed (never taken from the request, set only when autoPublish turns on)', async () => {
  const store = { row: null };
  const db = {
    query: async () => [],
    queryOne: async (sql, p) => (/FROM user_projects/.test(sql) ? { project_id: p[1] } : /FROM studio_settings/.test(sql) ? (store.row ? { settings: store.row } : null) : null),
    insert: async (sql, p) => { store.row = p[2]; return { insertId: 1 }; },
    update: async () => ({ affectedRows: 1 })
  };
  assert.equal(STUDIO_DEFAULTS.autoPublishAuthorizedAt, null);
  let r = await saveStudioSettings(1, 'p1', { autoPublishAuthorizedAt: '2020-01-01T00:00:00Z', targetScore: 90 }, { db });
  assert.equal(r.settings.autoPublishAuthorizedAt, null);
  r = await saveStudioSettings(1, 'p1', { autoPublishAuthorizedAt: '2020-01-01T00:00:00Z', autoPublish: true }, { db });
  assert.ok(r.settings.autoPublishAuthorizedAt && !r.settings.autoPublishAuthorizedAt.startsWith('2020'));
  const stamp = r.settings.autoPublishAuthorizedAt;
  r = await saveStudioSettings(1, 'p1', { autoPublish: true, targetScore: 91 }, { db });
  assert.equal(r.settings.autoPublishAuthorizedAt, stamp, 'unchanged while it stays on');
  assert.equal((await getStudioSettings(1, 'p1', { db })).autoPublishAuthorizedAt, stamp);
  r = await saveStudioSettings(1, 'p1', { autoPublish: false }, { db });
  assert.equal(r.settings.autoPublishAuthorizedAt, null);
});
