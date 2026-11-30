import test from 'node:test';
import assert from 'node:assert/strict';
import { runValidate, checkMetadata, checkHeadingHierarchy, checkDuplicateContent, shingles, overlap, MAX_LINK_CHECKS } from '../functions/_lib/studio-validate.js';
import { parseArticle } from '../functions/_lib/studio-scoring.js';
import { checkLinks } from '../functions/_lib/studio-links.js';
import { setupProject, articleHtml, scoreObj, prose } from './helpers/studio-article-seed.js';
import '../functions/_lib/studio-handlers.js';

const val = (a) => JSON.parse(a.validation);
const chk = (a, id) => val(a).checks.find((c) => c.id === id);
const strip = (h) => h.replace(/<[^>]+>/g, ' ');

async function validateOnce(opts = {}, over = {}) {
  const f = await setupProject({ topics: [{ id: 2, score: 85, status: 'optimizing', ...(opts.topic || {}) }], settings: opts.settings });
  if (opts.comp) f.db.t.compPages.push(...opts.comp.map((c, i) => ({ id: i + 1, user_id: 1, project_id: 'p1', topic_id: 2, url: c.url, content_text: c.text, serp_rank: i + 1 })));
  if (opts.snaps) f.db.t.snapshots.push(...opts.snaps.map((s, i) => ({ user_id: 1, project_id: 'p1', url_hash: `h${i}`, url: s.url, title: 't', h1: 'h', headings: '[]', text: s.text, fetched_at: 'x' })));
  await f.start(2, 'validate', { versionId: 1 });
  await f.drain(f.deps(over));
  return f;
}

test('handler registered and a clean article passes; approval required -> needs_review', async () => {
  const f = await validateOnce();
  const a = f.article();
  assert.equal(f.stage('validate').status, 'done');
  assert.equal(val(a).status, 'pass');
  assert.equal(val(a).summary.fail, 0);
  assert.equal(val(a).approvalRequired, true);
  assert.equal(a.status, 'needs_review');
  assert.equal(a.last_error, null);
  const ids = val(a).checks.map((c) => c.id);
  for (const id of ['topicRelevance', 'searchIntent', 'completeness', 'semanticCoverage', 'grammar', 'readability', 'metadata', 'headingHierarchy', 'internalLinks', 'externalReferences', 'brokenLinks', 'duplicateContent', 'factualConsistency']) assert.ok(ids.includes(id), id);
  assert.ok(val(a).checks.every((c) => ['pass', 'warn', 'fail'].includes(c.status) && Array.isArray(c.messages) && c.messages.length));
});

test('approval gating: ready_to_publish only when approval is not required', async () => {
  const f = await validateOnce({ settings: { requireArticleApproval: false } });
  assert.equal(f.article().status, 'ready_to_publish');
  assert.equal(val(f.article()).nextStatus, 'ready_to_publish');
  const g = await validateOnce({ settings: { requireArticleApproval: true } });
  assert.equal(g.article().status, 'needs_review');
  const h = await validateOnce({ settings: { requireArticleApproval: false }, topic: { meta_description: '' } });
  assert.equal(h.article().status, 'needs_review', 'failing checks always need review');
  const k = await validateOnce({ settings: { requireArticleApproval: true }, topic: { status: 'ready_to_publish' } });
  assert.equal(k.article().status, 'ready_to_publish', 'an approved article that still validates stays approved');
});

test('failing checks are listed and block ready_to_publish', async () => {
  const f = await validateOnce({ settings: { requireArticleApproval: false }, topic: { seo_title: '', slug: 'Bad Slug!' } });
  const a = f.article();
  assert.equal(val(a).status, 'fail');
  assert.equal(chk(a, 'metadata').status, 'fail');
  assert.equal(chk(a, 'metadata').blocking, true);
  assert.match(a.last_error, /Validation failed: .*Metadata/);
  assert.equal(a.status, 'needs_review');
});

test('originality is never claimed: always "not independently checked"', async () => {
  for (const settings of [{ requireArticleApproval: false }, {}]) {
    const f = await validateOnce({ settings });
    const v = val(f.article());
    assert.equal(v.originality.status, 'not independently checked');
    assert.equal(v.originality.checker, null);
    assert.ok(!/plagiarism-free|original content verified|passed/i.test(JSON.stringify(v.originality).replace(/not an originality check/gi, '')));
    assert.ok(!v.checks.some((c) => /plagiarism-free/i.test(c.messages.join(' '))));
  }
});

test('duplicate content: flagged against a competitor text and against own pages', async () => {
  const html = articleHtml(10);
  const body = strip(html);
  const f = await validateOnce({ topic: { html }, comp: [{ url: 'https://rival.example/shoes', text: `Intro words. ${body} Outro words.` }, { url: 'https://rival.example/other', text: prose(77, 400) }] });
  const d = chk(f.article(), 'duplicateContent');
  assert.equal(d.status, 'fail');
  assert.match(d.messages.join(' '), /competitor https:\/\/rival\.example\/shoes/);
  assert.ok(!d.messages.join(' ').includes('rival.example/other'));
  assert.equal(val(f.article()).duplicateOverlap[0].kind, 'competitor');
  assert.equal(f.article().status, 'needs_review');

  const own = await validateOnce({ topic: { html }, snaps: [{ url: 'https://mysite.com/old-guide', text: body.slice(0, Math.floor(body.length * 0.4)) }], settings: { requireArticleApproval: false } });
  const dd = chk(own.article(), 'duplicateContent');
  assert.equal(dd.status, 'warn');
  assert.match(dd.messages.join(' '), /own page https:\/\/mysite\.com\/old-guide/);
  assert.equal(own.article().status, 'ready_to_publish', 'a warning alone does not block');

  const clean = await validateOnce({ topic: { html }, comp: [{ url: 'https://rival.example/x', text: prose(500, 500) }] });
  assert.equal(chk(clean.article(), 'duplicateContent').status, 'pass');
  assert.match(chk(clean.article(), 'duplicateContent').messages.join(' '), /not an originality check/);
  const none = await validateOnce();
  assert.equal(chk(none.article(), 'duplicateContent').status, 'warn', 'nothing to compare against is not a pass');
});

test('shingle containment math', () => {
  const a = shingles('one two three four five six seven eight');
  assert.equal(a.size, 4);
  assert.equal(overlap(a, shingles('one two three four five six')).containment, 0.5);
  assert.equal(overlap(a, shingles('nothing matches here at all friend')).containment, 0);
  assert.equal(checkDuplicateContent('<p>short</p>', []).status, 'warn');
});

test('broken links: HTTP errors fail validation; timeouts are only unchecked; cap respected', async () => {
  const links = ['ok', 'gone'].map((n) => `<a href="https://ext.example/${n}">${n}</a>`).join(' ');
  const html = articleHtml(11, `<p>${links}</p>`);
  const seen = [];
  const fetchPage = async (url) => { seen.push(url); if (url.includes('gone')) return { status: 404 }; if (url.includes('slow')) throw Object.assign(new Error('t'), { code: 'TIMEOUT' }); return { status: 200 }; };
  const f = await validateOnce({ topic: { html, internal_links: JSON.stringify([{ url: 'https://mysite.com/shoes/dead-page-gone', anchor: 'x', status: 'ok', planned: false }]) } }, { checkLinks, fetchPage });
  const b = chk(f.article(), 'brokenLinks');
  assert.equal(b.status, 'fail');
  assert.match(b.messages.join(' '), /404.*ext\.example\/gone/);
  assert.match(b.messages.join(' '), /dead-page-gone/, 'suggested internal links are re-checked too');
  assert.ok(!b.messages.join(' ').includes('ext.example/ok'));
  assert.equal(f.article().status, 'needs_review');
  assert.match(f.article().last_error, /Broken links/);

  const slow = await validateOnce({ topic: { html: articleHtml(12, '<p><a href="https://ext.example/slow">s</a></p>') } }, { checkLinks, fetchPage });
  assert.equal(chk(slow.article(), 'brokenLinks').status, 'warn');

  seen.length = 0;
  const many = Array.from({ length: 30 }, (_, i) => `<a href="https://ext.example/p${i}">p${i}</a>`).join(' ');
  const capped = await validateOnce({ topic: { html: articleHtml(13, `<p>${many}</p>`) } }, { checkLinks, fetchPage });
  assert.equal(seen.length, MAX_LINK_CHECKS);
  assert.equal(chk(capped.article(), 'brokenLinks').status, 'warn');
  assert.match(chk(capped.article(), 'brokenLinks').messages.join(' '), /over the 12-link cap/);
});

test('factual claims flagged for review, never removed; unverified references warned', async () => {
  const html = articleHtml(14);
  const risky = scoreObj(85, { aiAssessment: { searchIntent: 85, topicRelevance: 90, completeness: 80, factualRisks: [{ claim: 'Shoes last exactly 500 miles', reason: 'no source' }], missingSections: [], recommendations: [] } });
  const f = await setupProject({ topics: [{ id: 2, score: 85, html, meta: { externalReferences: [{ description: 'APMA guidance', verified: false }] } }] });
  f.db.t.versions[0].score_json = JSON.stringify(risky);
  await f.start(2, 'validate', { versionId: 1 });
  await f.drain(f.deps());
  const a = f.article();
  assert.equal(chk(a, 'factualConsistency').status, 'warn');
  assert.match(chk(a, 'factualConsistency').messages.join(' '), /Shoes last exactly 500 miles/);
  assert.equal(val(a).factualFlags[0].claim, 'Shoes last exactly 500 miles');
  assert.equal(f.db.t.versions[0].content_html, html, 'content is not edited');
  assert.equal(chk(a, 'externalReferences').status, 'warn');
  assert.match(chk(a, 'externalReferences').messages.join(' '), /unverified/);
});

test('without an AI assessment, judged checks are "not assessed" warnings, never passes', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 85 }] });
  f.db.t.versions[0].score_json = JSON.stringify(scoreObj(85, { aiAssessment: null, partial: true }));
  await f.start(2, 'validate', { versionId: 1 });
  await f.drain(f.deps());
  for (const id of ['topicRelevance', 'searchIntent', 'completeness', 'factualConsistency']) assert.equal(chk(f.article(), id).status, 'warn', id);
});

test('metadata, heading hierarchy and length checks', () => {
  assert.equal(checkMetadata({ seoTitle: 'A decent running shoes guide', metaDescription: 'x'.repeat(120), slug: 'running-shoes' }).status, 'pass');
  assert.equal(checkMetadata({ seoTitle: 'x'.repeat(90), metaDescription: 'x'.repeat(120), slug: 'a-b' }).status, 'warn');
  assert.equal(checkMetadata({ seoTitle: 't'.repeat(30), metaDescription: '', slug: 'a' }).status, 'fail');
  const h = (html) => checkHeadingHierarchy(parseArticle(html));
  assert.equal(h('<h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2>').status, 'pass');
  assert.equal(h('<h1>A</h1><h1>B</h1>').status, 'fail');
  assert.equal(h('<h2>B</h2><p>x</p>').status, 'fail');
  assert.equal(h('<h1>A</h1><h2>B</h2><h4>C</h4>').status, 'warn');
});

test('short articles fail completeness', async () => {
  const f = await validateOnce({ topic: { html: '<h1>T</h1><h2>S</h2><p>Only a few words here.</p>' } });
  assert.equal(chk(f.article(), 'completeness').status, 'fail');
});

test('keeps the optimisation record and does not move a published article', async () => {
  const f = await validateOnce({ topic: { validation: JSON.stringify({ optimization: { reason: 'target_reached', cycle: 'v1' } }), status: 'published' } });
  assert.equal(val(f.article()).optimization.reason, 'target_reached');
  assert.equal(f.article().status, 'published');
});

test('one article failing does not affect another', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 85 }, { id: 3, score: 85 }] });
  f.db.t.articles.find((a) => a.topic_id === 3).current_version_id = null;
  await f.start(3, 'validate');
  await f.start(2, 'validate');
  await f.drain(f.deps());
  assert.equal(f.stage('validate', 3).status, 'blocked');
  assert.equal(f.stage('validate', 2).status, 'done');
  assert.equal(val(f.article(2)).status, 'pass');
  assert.equal(f.article(3).validation, null);
});

test('scores a version that has none (validation needs the breakdown)', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: null }], scores: [88] });
  await f.start(2, 'validate');
  await f.drain(f.deps());
  assert.equal(f.calls.score, 1);
  assert.equal(val(f.article()).status, 'pass');
  assert.equal(typeof runValidate, 'function');
});
