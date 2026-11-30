import test from 'node:test';
import assert from 'node:assert/strict';
import { setupProject, articleHtml, scoreObj } from './helpers/studio-article-seed.js';
import { handleStudioArticlesRequest } from '../functions/api/studio/articles.js';
import { handleStudioTopicsRequest } from '../functions/api/studio/topics.js';

const UUID = (n) => `00000000-0000-0000-0000-00000000000${n}`;
const PASS_CHECKS = [{ id: 'grammar', label: 'Grammar', status: 'pass', messages: [] }, { id: 'metadata', label: 'Metadata', status: 'warn', messages: ['short'] }];
const FAIL_CHECKS = [{ id: 'brokenLinks', label: 'Broken links', status: 'fail', blocking: true, messages: ['Broken link (404): https://x.example/a'] }];
const validationOf = (checks, over = {}) => JSON.stringify({
  versionId: 1, status: checks.some((c) => c.status === 'fail') ? 'fail' : 'pass', checkedAt: '2026-01-01T00:00:00.000Z', checks,
  summary: { pass: 1, warn: 0, fail: checks.filter((c) => c.status === 'fail').length }, originality: { status: 'not independently checked' }, ...over
});

async function fixture(topics = [{ id: 2, score: 70, status: 'needs_review' }], opts = {}) {
  const ctx = await setupProject({ topics, ...opts });
  const call = (method, qs = 'projectId=p1', body, uid = 1) => handleStudioArticlesRequest(
    { request: new Request(`http://x/api/studio/articles?${qs}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env: {} },
    { db: ctx.db, requireUser: async () => ({ uid }) }
  );
  const json = async (res) => res.json();
  return { ...ctx, call, json };
}

async function listFixture() {
  const f = await fixture([
    { id: 2, score: 90, status: 'ready_to_publish' }, { id: 3, score: 55, status: 'needs_review' }, { id: 4, score: null, status: 'generating' },
    { id: 5, score: 70, status: 'draft' }, { id: 6, score: 30, status: 'failed' }, { id: 7, score: 80, status: 'published' }
  ]);
  const set = (id, fields) => Object.assign(f.article(id), fields);
  set(2, { title: 'Zebra Running Guide', created_at: '2026-01-02 00:00:00', updated_at: '2026-03-01 00:00:00', article_type: 'guide' });
  set(3, { title: 'Alpha 100% Cotton Socks', created_at: '2026-01-03 00:00:00', updated_at: '2026-03-05 00:00:00', article_type: 'listicle', primary_keyword: 'cotton socks' });
  set(4, { title: 'Beta 100x Shoes', created_at: '2026-01-01 00:00:00', updated_at: '2026-03-03 00:00:00', article_type: 'guide' });
  set(5, { title: 'Gamma_Trail Shoes', created_at: '2026-01-05 00:00:00', updated_at: '2026-03-02 00:00:00', article_type: 'how-to' });
  set(6, { title: 'Delta Insoles', created_at: '2026-01-04 00:00:00', updated_at: '2026-03-04 00:00:00', article_type: 'guide' });
  set(7, { title: 'Epsilon Laces', created_at: '2026-01-06 00:00:00', updated_at: '2026-03-06 00:00:00', article_type: 'guide' });
  return f;
}

test('list: rows have required fields and never any content', async () => {
  const { call, json, db } = await listFixture();
  db.t.versions.forEach((v) => { v.content_html = `<p>SECRET-CONTENT-${v.id}</p>`; });
  db.t.articles.forEach((a) => { a.validation = validationOf(PASS_CHECKS); });
  const res = await call('GET');
  assert.equal(res.status, 200);
  const text = JSON.stringify(await json(await call('GET')));
  assert.ok(!text.includes('SECRET-CONTENT') && !text.includes('content_html') && !text.includes('"checks"'));
  const body = JSON.parse(text);
  assert.equal(body.total, 6);
  assert.equal(body.page, 1);
  assert.equal(body.pageSize, 25);
  const row = body.articles.find((a) => a.id === UUID(3));
  assert.equal(row.title, 'Alpha 100% Cotton Socks');
  assert.equal(row.mainTopic.name, 'Footwear');
  assert.equal(row.supportingTopic.name, 'Running shoes 3');
  assert.equal(row.primaryKeyword, 'cotton socks');
  assert.equal(row.articleType, 'listicle');
  assert.equal(row.score, 55);
  assert.equal(row.status, 'needs_review');
  assert.equal(row.optimization.state, 'not_started');
  assert.equal(row.publishingStatus, 'not_published');
  assert.equal(row.promptId, 103);
  assert.ok(row.createdAt && row.updatedAt);
  assert.ok('editorArticleId' in row);
  assert.equal(body.counts.draft, 1);
});

test('list: search is a literal substring over title, keyword, main and supporting topic (LIKE wildcards escaped)', async () => {
  const { call, json } = await listFixture();
  const q = async (s) => (await json(await call('GET', `projectId=p1&q=${encodeURIComponent(s)}`))).articles.map((a) => a.id).sort();
  assert.deepEqual(await q('100%'), [UUID(3)]);        // % is not a wildcard
  assert.deepEqual(await q('%'), [UUID(3)]);
  assert.deepEqual(await q('_'), [UUID(5)]);           // _ is not a wildcard
  assert.deepEqual(await q('cotton socks'), [UUID(3)]); // primary keyword
  assert.equal((await q('footwear')).length, 6);       // main topic name
  assert.deepEqual(await q('RUNNING SHOES 4'), [UUID(4)]); // supporting topic name, case-insensitive
  assert.deepEqual(await q('zebra'), [UUID(2)]);
  assert.deepEqual(await q('nomatch'), []);
});

test('list: filters topicId / mainTopicId / type / status and virtual statuses', async () => {
  const { call, json } = await listFixture();
  const ids = async (qs) => (await json(await call('GET', `projectId=p1&${qs}`))).articles.map((a) => a.id).sort();
  assert.deepEqual(await ids('topicId=3'), [UUID(3)]);
  assert.equal((await ids('mainTopicId=1')).length, 6);
  assert.deepEqual(await ids('mainTopicId=3'), [UUID(3)]); // a supporting topic id matches itself only
  assert.deepEqual(await ids('type=how-to'), [UUID(5)]);
  assert.deepEqual(await ids('status=draft'), [UUID(5)]);
  assert.deepEqual(await ids('status=needs_attention'), [UUID(3), UUID(6)]);
  assert.deepEqual(await ids('status=in_progress'), [UUID(4)]);
  assert.equal((await ids('status=not_published')).length, 5);
  assert.deepEqual(await ids('status=draft&type=guide'), []);
});

test('list: pagination, sorting (whitelist), unscored last', async () => {
  const { call, json } = await listFixture();
  const p1 = await json(await call('GET', 'projectId=p1&pageSize=4&sort=title&order=asc'));
  assert.equal(p1.total, 6); assert.equal(p1.totalPages, 2);
  assert.deepEqual(p1.articles.map((a) => a.title), ['Alpha 100% Cotton Socks', 'Beta 100x Shoes', 'Delta Insoles', 'Epsilon Laces']);
  const p2 = await json(await call('GET', 'projectId=p1&pageSize=4&page=2&sort=title&order=asc'));
  assert.deepEqual(p2.articles.map((a) => a.title), ['Gamma_Trail Shoes', 'Zebra Running Guide']);
  const byScore = await json(await call('GET', 'projectId=p1&sort=score&order=desc'));
  assert.deepEqual(byScore.articles.map((a) => a.score), [90, 80, 70, 55, 30, null]);
  const byScoreAsc = await json(await call('GET', 'projectId=p1&sort=score&order=asc'));
  assert.deepEqual(byScoreAsc.articles.map((a) => a.score), [30, 55, 70, 80, 90, null]);
  const upd = await json(await call('GET', 'projectId=p1'));
  assert.equal(upd.articles[0].title, 'Epsilon Laces'); // updated desc default
  const created = await json(await call('GET', 'projectId=p1&sort=created&order=asc'));
  assert.equal(created.articles[0].title, 'Beta 100x Shoes');
});

test('list: validation -> 400 (page, pageSize, sort, order, status, ids, q)', async () => {
  const { call } = await listFixture();
  for (const qs of ['page=0', 'page=x', 'pageSize=101', 'pageSize=0', 'sort=content_html', 'sort=score_json', 'order=sideways', 'status=bogus', 'topicId=abc', 'mainTopicId=-1', `q=${'a'.repeat(201)}`]) {
    assert.equal((await call('GET', `projectId=p1&${qs}`)).status, 400, qs);
  }
  assert.equal((await call('GET', '')).status, 400); // no projectId
  assert.equal((await call('GET', 'projectId=p1&id=bad id!')).status, 400);
});

test('list: optimisation + publishing derived per row', async () => {
  const { call, json, db, article } = await listFixture();
  article(3).validation = validationOf(PASS_CHECKS, { optimization: { iterations: 2, reason: 'target_reached', startScore: 40, finalScore: 96 } });
  db.t.publications.push({ id: 1, article_id: UUID(5), user_id: 1, project_id: 'p1', status: 'draft_saved', created_at: 'x' });
  const body = await json(await call('GET'));
  const a3 = body.articles.find((a) => a.id === UUID(3));
  assert.equal(a3.optimization.state, 'completed');
  assert.equal(a3.optimization.stopReason, 'target_reached');
  assert.equal(body.articles.find((a) => a.id === UUID(5)).publishingStatus, 'draft_saved');
  assert.equal(body.articles.find((a) => a.id === UUID(7)).publishingStatus, 'published');
});

// ---------------------------------------------------------------- detail

async function detailFixture() {
  const f = await fixture([{ id: 2, score: 82, status: 'needs_review' }]);
  const { db, article } = f;
  const a = article(2);
  a.validation = validationOf(PASS_CHECKS, { optimization: { iterations: 1, reason: 'no_improvement', note: 'n' } });
  a.internal_links = JSON.stringify([{ url: 'https://mysite.com/shoes', anchor: 'our shoes', status: 'suggested', planned: false }]);
  a.title = 'Running Shoes Guide';
  db.t.versions[0].content_html = `${articleHtml(1)}<script>alert(1)</script>`;
  db.t.versions[0].created_at = '2026-01-01 00:00:00';
  db.t.versions.push({
    id: 2, article_id: a.id, version: 2, source: 'optimized', content_html: `${articleHtml(1)}<h2>Added section</h2><p>New useful paragraph about insoles.</p>`,
    meta: JSON.stringify({ optimization: { iteration: 1, delta: 4, promoted: false } }), score: 78, score_json: null, change_summary: 'Added insoles section', tokens_in: 100, tokens_out: 200, created_at: '2026-01-02 00:00:00'
  });
  db.t.versions.push({ id: 3, article_id: a.id, version: 3, source: 'generated', content_html: null, meta: JSON.stringify({ generation: { state: 'partial', secret: 'PARTIAL' } }), score: null, score_json: null, tokens_in: 0, tokens_out: 0, created_at: 'x' });
  db.t.research.push({
    topic_id: 2, status: 'ready', serp: JSON.stringify({ keywords: ['running shoes'] }), gaps: JSON.stringify(['injury prevention']), researched_at: '2026-01-01 00:00:00',
    summary: JSON.stringify({ covered_subtopics: ['cushioning'], common_structure: ['intro'], faqs: ['How often?'], depth_benchmark: { level: 'in_depth', notes: 'x' } })
  });
  db.t.compPages.push({ id: 1, user_id: 1, project_id: 'p1', topic_id: 2, domain: 'rival.com', url: 'https://rival.com/shoes', title: 'Rival', headings: JSON.stringify(['H2 a']), faqs: '[]', word_count: 1500, serp_rank: 1, status: 'ok', content_text: 'FULL-COMPETITOR-TEXT' });
  for (const tool of ['entities_extractor', 'entities_generator', 'ngrams', 'nlp', 'grammar', 'unique_ngrams', 'skip_gram']) {
    db.t.semantic.push({ topic_id: 2, tool, status: tool === 'skip_gram' ? 'failed' : 'done', result: JSON.stringify({ data: { items: [tool] }, source: 'local' }), error: tool === 'skip_gram' ? 'boom' : null, tool_version: 'sem-1', analyzed_at: '2026-01-01 00:00:00' });
  }
  db.t.kwctx.push({ user_id: 1, project_id: 'p1', source: 'gsc', built_at: '2026-01-01 00:00:00', context: JSON.stringify({ source: 'gsc', keywords: [{ keyword: 'running shoes 2', clicks: 5, impressions: 100, position: 4.2 }, { keyword: 'other thing', clicks: 1, impressions: 9 }] }) });
  db.t.publications.push({ id: 1, article_id: a.id, user_id: 1, project_id: 'p1', cms: 'wordpress', action: 'draft', status: 'error', error_json: JSON.stringify({ message: 'HTTP 401' }), attempt: 1, created_at: '2026-01-03 00:00:00' });
  return f;
}

test('detail: composes every section of the spec', async () => {
  const { call, json } = await detailFixture();
  const res = await call('GET', `projectId=p1&id=${UUID(2)}`);
  assert.equal(res.status, 200);
  const d = await json(res);
  const text = JSON.stringify(d);
  assert.ok(!text.includes('FULL-COMPETITOR-TEXT'), 'no competitor full text');
  assert.ok(!text.includes('PARTIAL'), 'partial versions hidden');
  assert.ok(!/<script/i.test(d.content.html), 'content sanitised');
  assert.match(d.content.html, /<h2>Types of shoes<\/h2>/);
  assert.equal(d.content.versionId, 1);
  // article info
  assert.equal(d.article.id, UUID(2));
  assert.equal(d.article.status, 'needs_review');
  assert.equal(d.article.seoTitle, 'Running Shoes Guide: How To Choose');
  assert.equal(d.article.slug, 'running-shoes-2');
  assert.equal(d.article.primaryKeyword, 'running shoes 2');
  assert.deepEqual(d.article.approval, { approved: false, approvedAt: null, approvedBy: null, versionId: null });
  assert.equal(d.article.optimization.state, 'stopped');
  assert.equal(d.article.publishingStatus, 'error');
  assert.ok(d.article.availableActions.includes('approve') && !d.article.availableActions.includes('unapprove'));
  assert.equal(d.mainTopic.name, 'Footwear');
  assert.equal(d.supportingTopic.name, 'Running shoes 2');
  assert.equal(d.parentTopic.name, 'Footwear');
  // research
  assert.equal(d.research.status, 'ready');
  assert.deepEqual(d.research.contentGaps, ['injury prevention']);
  assert.deepEqual(d.research.summary.coveredSubtopics, ['cushioning']);
  assert.equal(d.research.competitors[0].domain, 'rival.com');
  assert.equal(d.research.searchIntent.intent, 'informational');
  // keywords + gsc
  assert.equal(d.keywords.gsc.available, true);
  assert.deepEqual(d.keywords.gsc.keywords.map((k) => k.keyword), ['running shoes 2']);
  // semantic: all 7 with status
  assert.equal(d.semantic.tools.length, 7);
  assert.equal(d.semantic.tools.find((t) => t.tool === 'skip_gram').status, 'failed');
  assert.equal(d.semantic.tools.find((t) => t.tool === 'nlp').status, 'done');
  // prompt
  assert.equal(d.prompt.id, 102);
  assert.match(d.prompt.text, /ORIGINAL PROMPT for 2/);
  assert.equal(d.prompt.status, 'approved');
  assert.equal(d.prompt.version, 1);
  // quality
  assert.equal(d.quality.score, 82);
  assert.deepEqual(d.quality.missingEntities, ['arch support']);
  assert.deepEqual(d.quality.missingConcepts, ['pronation']);
  assert.ok(d.quality.recommendations.includes('Add a practical example'));
  assert.deepEqual(d.quality.history.map((h) => h.version), [1, 2]);
  assert.equal(d.quality.history[1].score, 78);
  // versions
  assert.deepEqual(d.versions.map((v) => v.version), [2, 1]);
  assert.equal(d.versions.find((v) => v.version === 1).isCurrent, true);
  assert.equal(d.versions[0].changeSummary, 'Added insoles section');
  assert.deepEqual(d.versions[0].tokens, { in: 100, out: 200 });
  assert.equal(d.compare, null);
  // links, validation, publishing
  assert.equal(d.internalLinks[0].anchor, 'our shoes');
  assert.equal(d.validation.stale, false);
  assert.equal(d.validation.checks.length, 2);
  assert.deepEqual(d.validation.failingChecks, []);
  assert.equal(d.publishing.records[0].status, 'error');
  assert.equal(d.publishing.records[0].error, 'HTTP 401');
  assert.equal(d.publishing.cms.platform, 'wordpress');
});

test('detail: compare returns a diff between two versions', async () => {
  const { call, json } = await detailFixture();
  const d = await json(await call('GET', `projectId=p1&id=${UUID(2)}&compareA=1&compareB=2`));
  assert.equal(d.compare.a.version, 1);
  assert.equal(d.compare.b.version, 2);
  assert.equal(d.compare.scoreDelta, -4);
  assert.ok(d.compare.stats.linesAdded >= 2);
  assert.ok(d.compare.lines.some((l) => l.type === 'add' && /Added section/.test(l.text)));
  assert.ok(d.compare.lines.some((l) => l.type === 'equal'));
  assert.equal((await call('GET', `projectId=p1&id=${UUID(2)}&compareA=1`)).status, 400);
  assert.equal((await call('GET', `projectId=p1&id=${UUID(2)}&compareA=1&compareB=99`)).status, 404);
  assert.equal((await call('GET', `projectId=p1&id=${UUID(2)}&compareA=1&compareB=3`)).status, 404); // partial version is not comparable
});

test('detail: sections degrade honestly when research / prompt / semantic are absent', async () => {
  const f = await fixture([{ id: 2, score: null, status: 'needs_review' }]);
  f.db.t.prompts.length = 0;
  const d = await f.json(await f.call('GET', `projectId=p1&id=${UUID(2)}`));
  assert.equal(d.research.status, 'none');
  assert.equal(d.prompt, null);
  assert.equal(d.keywords.gsc.available, false);
  assert.equal(d.semantic.tools.length, 7);
  assert.equal(d.semantic.overall, 'pending');
  assert.equal(d.validation, null);
  assert.equal(d.quality.score, null);
});

// ---------------------------------------------------------------- ownership + isolation

test('ownership: foreign user / project / article -> 404; other-project articles never returned', async () => {
  const f = await fixture([{ id: 2, score: 70, status: 'needs_review' }]);
  const { db, call, json } = f;
  db.t.articles.push({ id: UUID(9), user_id: 1, project_id: 'p2', topic_id: 99, status: 'draft', title: 'OTHER PROJECT', score: 99, created_at: 'x', updated_at: 'x', primary_keyword: 'k' });
  db.t.articles.push({ id: UUID(8), user_id: 2, project_id: 'p1', topic_id: 98, status: 'draft', title: 'OTHER USER', score: 99, created_at: 'x', updated_at: 'x', primary_keyword: 'k' });
  const body = await json(await call('GET'));
  assert.equal(body.total, 1);
  assert.ok(!JSON.stringify(body).includes('OTHER'));
  assert.equal((await call('GET', 'projectId=p1', null, 2)).status, 404);                       // user 2 does not own p1
  assert.equal((await call('GET', 'projectId=p2')).status, 404);                                // p2 is not user 1's project
  assert.equal((await call('GET', `projectId=p1&id=${UUID(9)}`)).status, 404);                   // article of another project
  assert.equal((await call('GET', `projectId=p1&id=${UUID(8)}`)).status, 404);                   // article of another user
  assert.equal((await call('GET', `projectId=p1&id=${UUID(7)}`)).status, 404);                   // unknown
  for (const id of [UUID(9), UUID(8)]) assert.equal((await call('POST', 'projectId=p1', { id, action: 'approve' })).status, 404);
  assert.equal((await call('POST', 'projectId=p2', { id: UUID(2), action: 'save-draft' })).status, 404);
  assert.equal(f.article(2).status, 'needs_review');
});

test('auth: 401 without a user; 405 for PUT', async () => {
  const f = await fixture();
  const noUser = await handleStudioArticlesRequest({ request: new Request('http://x/api/studio/articles?projectId=p1'), env: {} }, { db: f.db, requireUser: async () => null });
  assert.equal(noUser.status, 401);
  const put = await handleStudioArticlesRequest({ request: new Request('http://x/api/studio/articles?projectId=p1', { method: 'PUT' }), env: {} }, { db: f.db, requireUser: async () => ({ uid: 1 }) });
  assert.equal(put.status, 405);
});

// ---------------------------------------------------------------- actions

test('actions: validation -> 400', async () => {
  const { call } = await fixture();
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2) })).status, 400);
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'publish' })).status, 400);
  assert.equal((await call('POST', 'projectId=p1', { action: 'approve' })).status, 400);
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version' })).status, 400);
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version', versionId: 'x' })).status, 400);
  assert.equal((await call('POST', 'projectId=p1', [1])).status, 400);
});

test('approve enqueues an auto-publish job ONLY when autoPublish AND autoPublishAuthorizedAt are set (never by default)', async () => {
  const run = async (settings) => {
    const f = await fixture();
    f.article(2).validation = validationOf(PASS_CHECKS);
    const before = f.db.t.jobs.filter((j) => j.job_type === 'studio.publish').length;
    const res = await handleStudioArticlesRequest(
      { request: new Request('http://x/api/studio/articles?projectId=p1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: UUID(2), action: 'approve' }) }), env: {} },
      { db: f.db, requireUser: async () => ({ uid: 1 }), getStudioSettings: async () => settings }
    );
    assert.equal(res.status, 200);
    return { body: await res.json(), jobs: f.db.t.jobs.filter((j) => j.job_type === 'studio.publish').length - before };
  };
  assert.equal((await run({ requireArticleApproval: true, autoPublish: false, autoPublishAuthorizedAt: null })).jobs, 0);
  assert.equal((await run({ requireArticleApproval: true, autoPublish: true, autoPublishAuthorizedAt: null })).jobs, 0);
  assert.equal((await run({ requireArticleApproval: true, autoPublish: false, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' })).jobs, 0);
  const on = await run({ requireArticleApproval: true, autoPublish: true, autoPublishAuthorizedAt: '2026-11-11T00:00:00Z' });
  assert.equal(on.jobs, 1);
  assert.equal(on.body.autoPublishQueued, true);
});

test('approve: needs_review -> ready_to_publish when validation has no fail; records approval', async () => {
  const { call, json, article } = await fixture();
  article(2).validation = validationOf(PASS_CHECKS);
  const res = await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.status, 'ready_to_publish');
  assert.equal(article(2).status, 'ready_to_publish');
  const stored = JSON.parse(article(2).validation);
  assert.equal(stored.approval.approved, true);
  assert.equal(stored.approval.approvedBy, 1);
  assert.ok(stored.approval.approvedAt);
  assert.equal(stored.checks.length, 2, 'validation checks preserved');
  const d = await json(await call('GET', `projectId=p1&id=${UUID(2)}`));
  assert.equal(d.article.approval.approved, true);
  assert.ok(d.article.availableActions.includes('unapprove'));
  // approving again is an illegal transition
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' })).status, 409);
});

test('approve: blocked (409 + failing checks) on a failing validation; blocked when missing or stale', async () => {
  const { call, json, article } = await fixture();
  article(2).validation = validationOf(FAIL_CHECKS);
  const res = await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' });
  assert.equal(res.status, 409);
  const body = await json(res);
  assert.equal(body.code, 'validation_failed');
  assert.equal(body.failingChecks[0].id, 'brokenLinks');
  assert.match(body.failingChecks[0].messages[0], /Broken link/);
  assert.equal(article(2).status, 'needs_review');
  article(2).validation = null;
  assert.equal((await json(await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' }))).code, 'validation_required');
  article(2).validation = validationOf(PASS_CHECKS, { versionId: 55 });
  assert.equal((await json(await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' }))).code, 'validation_required');
  assert.equal(article(2).status, 'needs_review');
});

test('unapprove and save-draft keep statuses consistent', async () => {
  const { call, json, article } = await fixture();
  article(2).validation = validationOf(PASS_CHECKS);
  await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' });
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'unapprove' })).status, 200);
  assert.equal(article(2).status, 'needs_review');
  assert.equal(JSON.parse(article(2).validation).approval.approved, false);
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'unapprove' })).status, 409);
  const draft = await call('POST', 'projectId=p1', { id: UUID(2), action: 'save-draft' });
  assert.equal(draft.status, 200);
  assert.deepEqual(await json(draft), { ok: true, action: 'save-draft', status: 'draft', published: false });
  assert.equal(article(2).status, 'draft');
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'save-draft' })).status, 200); // idempotent
  // a draft can be approved again (validated) and an approved article saved back as a draft revokes the approval
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' })).status, 200);
  await call('POST', 'projectId=p1', { id: UUID(2), action: 'save-draft' });
  const d = await json(await call('GET', `projectId=p1&id=${UUID(2)}`));
  assert.equal(d.article.status, 'draft');
  assert.equal(d.article.approval.approved, false);
});

test('illegal transitions -> 409 and the article is untouched', async () => {
  const f = await fixture([{ id: 2, status: 'published', score: 80 }, { id: 3, status: 'generating', score: null }, { id: 4, status: 'optimizing', score: 50 }, { id: 5, status: 'ready_to_publish', score: 60 }]);
  const { call, article, db } = f;
  const jobs = db.t.jobs.length;
  const cases = [[2, 'approve'], [2, 'improve'], [2, 'regenerate'], [2, 'save-draft'], [3, 'approve'], [3, 'improve'], [3, 'regenerate'], [3, 'rescore'], [4, 'improve'], [4, 'regenerate'], [4, 'save-draft'], [5, 'approve']];
  for (const [id, action] of cases) {
    const res = await call('POST', 'projectId=p1', { id: UUID(id), action });
    assert.equal(res.status, 409, `${action} on ${article(id).status}`);
    assert.equal((await res.json()).code, 'illegal_transition');
  }
  assert.equal(article(2).status, 'published');
  assert.equal(article(3).status, 'generating');
  assert.equal(db.t.jobs.length, jobs, 'nothing queued');
  // published articles can still be re-scored / re-validated (status unchanged)
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'rescore' })).status, 202);
  assert.equal(article(2).status, 'published');
});

test('improve / regenerate / rescore / revalidate enqueue the right job and set a consistent status', async () => {
  const { call, json, article, db } = await fixture([{ id: 2, score: 60, status: 'ready_to_publish' }, { id: 3, score: 60, status: 'draft' }]);
  const jobTypes = () => db.t.jobs.map((j) => j.job_type);
  let res = await call('POST', 'projectId=p1', { id: UUID(2), action: 'improve' });
  assert.equal(res.status, 202);
  assert.deepEqual({ queued: (await json(res)).queued }, { queued: true });
  assert.ok(jobTypes().includes('studio.optimize'));
  assert.equal(article(2).status, 'optimizing');
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'improve' })).status, 409); // already optimizing
  // draft -> optimizing too (no contradictory "draft + running")
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(3), action: 'improve' })).status, 202);
  assert.equal(article(3).status, 'optimizing');

  article(2).status = 'needs_review';
  res = await call('POST', 'projectId=p1', { id: UUID(2), action: 'regenerate' });
  assert.equal(res.status, 202);
  assert.ok(jobTypes().includes('studio.article'));
  assert.equal(article(2).status, 'generating');
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'regenerate' })).status, 409); // double click

  article(2).status = 'needs_review';
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'rescore' })).status, 202);
  assert.ok(jobTypes().includes('studio.score'));
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'revalidate' })).status, 202);
  assert.ok(jobTypes().includes('studio.validate'));
  assert.equal(article(2).status, 'needs_review');
});

test('queued actions report 409 (not a fake success) when the run cannot take a job', async () => {
  const { call, db, article } = await fixture();
  db.t.runs[0].status = 'paused';
  const res = await call('POST', 'projectId=p1', { id: UUID(2), action: 'improve' });
  assert.equal(res.status, 409);
  assert.equal(article(2).status, 'needs_review');
  db.t.runs.length = 0;
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'regenerate' })).status, 409);
  assert.equal(article(2).status, 'needs_review');
});

test('select-version: copies the chosen version as a new manual version (history preserved), then re-scores', async () => {
  const f = await detailFixture();
  const { call, json, db, article } = f;
  article(2).status = 'ready_to_publish';
  article(2).validation = validationOf(PASS_CHECKS, { approval: { approved: true, versionId: 1, approvedAt: 'x', approvedBy: 1 } });
  // switch to v2 first, then back to v1
  let res = await call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version', versionId: 2 });
  assert.equal(res.status, 200);
  let body = await json(res);
  assert.equal(body.version, 4); // v3 is the hidden partial row, so the copy is v4
  assert.equal(body.rescoreQueued, true);
  assert.equal(body.status, 'needs_review'); // approval no longer applies to the new current version
  const copy = db.t.versions.find((v) => v.id === body.versionId);
  assert.equal(copy.source, 'manual');
  assert.equal(copy.change_summary, 'Restored version 2');
  assert.match(copy.content_html, /Added section/);
  assert.equal(db.t.versions.length, 4, 'nothing deleted or overwritten');
  assert.equal(db.t.versions[0].content_html.includes('Added section'), false);
  assert.equal(article(2).current_version_id, copy.id);
  assert.equal(article(2).status, 'needs_review');
  assert.equal(JSON.parse(article(2).validation).approval.approved, false);
  const types = db.t.jobs.map((j) => j.job_type);
  assert.ok(types.includes('studio.score') && types.includes('studio.validate'));
  const d = await json(await call('GET', `projectId=p1&id=${UUID(2)}`));
  assert.equal(d.validation.stale, true);
  assert.equal(d.article.currentVersion, 4);
  assert.match(d.content.html, /Added section/);
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'approve' })).status, 409); // must revalidate first
  // errors
  res = await call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version', versionId: copy.id });
  assert.equal(res.status, 409);
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version', versionId: 3 })).status, 404); // partial
  assert.equal((await call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version', versionId: 999 })).status, 404);
  body = await json(await call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version', versionId: 1 }));
  assert.equal(body.version, 5);
});

test('select-version cannot reach a version of another article', async () => {
  const f = await fixture([{ id: 2, score: 70, status: 'needs_review' }, { id: 3, score: 70, status: 'needs_review' }]);
  const otherVersion = f.db.t.versions.find((v) => v.article_id === UUID(3));
  const res = await f.call('POST', 'projectId=p1', { id: UUID(2), action: 'select-version', versionId: otherVersion.id });
  assert.equal(res.status, 404);
  assert.equal(f.db.t.versions.length, 2);
});

// ---------------------------------------------------------------- topics API exposes article id / score

test('topics API derived statuses carry articleId, articleStatus and score', async () => {
  const f = await fixture([{ id: 2, score: 77.5, status: 'draft' }]);
  const call = (qs) => handleStudioTopicsRequest(
    { request: new Request(`http://x/api/studio/topics?${qs}`), env: {} }, { db: f.db, requireUser: async () => ({ uid: 1 }) }
  );
  const body = await (await call('projectId=p1')).json();
  const t = body.topics.find((x) => x.id === 2);
  assert.equal(t.statuses.articleId, UUID(2));
  assert.equal(t.statuses.articleStatus, 'draft');
  assert.equal(t.statuses.score, 77.5);
  assert.equal(body.topics.find((x) => x.id === 1).statuses.articleId, null);
});

test('scoreObj sanity (fixture)', () => { assert.equal(scoreObj(50).overall, 50); });

test('detail: quality exposes score details and the scored version; null when the score has none (old versions)', async () => {
  const { db, call, json } = await detailFixture();
  const old = await json(await call('GET', `projectId=p1&id=${UUID(2)}`));
  assert.equal(old.quality.details, null);
  assert.equal(old.quality.capApplied, null);
  assert.equal(old.quality.scoredVersionId, 1);
  assert.ok(old.quality.scoredAt, 'scoredAt comes from the scored version');
  const a = db.t.articles.find((x) => x.topic_id === 2);
  const sj = JSON.parse(a.score_json);
  sj.calculatedAt = '2026-11-23T10:00:00.000Z';
  sj.details = { entities: { total: 3, covered: ['a'], missing: ['b', 'c'] }, structure: { issues: ['No conclusion section'] }, wordCount: 400, capApplied: true };
  a.score_json = JSON.stringify(sj);
  const d = await json(await call('GET', `projectId=p1&id=${UUID(2)}`));
  assert.deepEqual(d.quality.details.entities.missing, ['b', 'c']);
  assert.equal(d.quality.capApplied, true);
  assert.equal(d.quality.calculatedAt, '2026-11-23T10:00:00.000Z');
  assert.equal(old.quality.calculatedAt, null);
  assert.equal(d.quality.scoredVersionId, 1);
});
