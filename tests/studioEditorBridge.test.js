import test from 'node:test';
import assert from 'node:assert/strict';
import { setupProject, articleHtml } from './helpers/studio-article-seed.js';
import { openInEditor, pullFromEditor, hashEditorContent, editorIdFor } from '../functions/_lib/studio-editor-bridge.js';
import { handleStudioEditorRequest } from '../functions/api/studio/editor.js';
import { validateArticleId } from '../functions/api/content/semantic-writer/editor.js';

const AID = '00000000-0000-0000-0000-000000000002';

async function fixture() {
  const ctx = await setupProject({ topics: [{ id: 2, score: 71.6, status: 'needs_review' }] });
  const { db } = ctx;
  db.t.research.push({ topic_id: 2, status: 'ready', summary: JSON.stringify({ covered_subtopics: ['fit'] }), serp: '{}', gaps: '[]' });
  db.t.compPages.push(
    { id: 1, topic_id: 2, user_id: 1, project_id: 'p1', url: 'https://a.example/shoes', domain: 'a.example', serp_rank: 1, title: 'A', status: 'fetched', headings: JSON.stringify([{ level: 2, text: 'Fit' }, { level: 3, text: 'Width' }]), faqs: '[]' },
    { id: 2, topic_id: 2, user_id: 1, project_id: 'p1', url: 'https://b.example/shoes', domain: 'b.example', serp_rank: 2, title: 'B', status: 'fetched', headings: '[]', faqs: '[]' }
  );
  const tool = (name, data, source = 'local') => db.t.semantic.push({ topic_id: 2, tool: name, status: 'done', result: JSON.stringify({ source, data }), error: null, tool_version: 'sem-1', analyzed_at: '2026-01-01 00:00:00' });
  tool('entities_extractor', { entities: [{ entity: 'Nike', type: 'ORG', salience: 1 }, { entity: 'Cushioning', type: 'X', salience: 0.5 }] });
  tool('entities_generator', { groups: [{ keyword: 'running shoes', entities: ['midsole', 'outsole'] }] }, 'deepseek');
  tool('ngrams', { ngrams: { unigrams: [], bigrams: [{ ngram: 'trail shoes', count: 4 }], trigrams: [{ ngram: 'best trail shoes', count: 3 }] }, unique: { applied: true, ngrams: ['gait lab'] } }, 'deepseek');
  tool('nlp', { keywords: [{ keyword: 'pronation', relevance: 80 }] });
  tool('grammar', { relations: { properNouns: ['Asics'], commonNouns: ['shoe'], synonyms: ['sneaker'], antonyms: [], hyponyms: [], hypernyms: [], meronyms: [], holonyms: [] }, totalTerms: 3 }, 'deepseek');
  tool('unique_ngrams', { ngrams: ['marathon taper'] }, 'deepseek');
  tool('skip_gram', { words: ['stride'] }, 'deepseek');
  const store = { profile: { someOtherKey: { keep: true }, contentWriterArticles: [{ id: 'old1', title: 'Old' }], contentWriterStates_old1: { a: 1 }, updatedAt: 'x' } };
  const calls = { rescore: 0, revalidate: 0, saves: 0 };
  const deps = {
    getProfile: async () => JSON.parse(JSON.stringify(store.profile)),
    saveProfile: async (env, userId, profile) => { calls.saves += 1; store.profile = JSON.parse(JSON.stringify(profile)); },
    requestRescore: async () => { calls.rescore += 1; return { ok: true }; },
    requestRevalidate: async () => { calls.revalidate += 1; return { ok: true }; }
  };
  const base = { db, env: {}, userId: 1, projectId: 'p1', articleId: AID, deps };
  const editorState = () => store.profile[`contentWriterStates_${editorIdFor(AID)}`];
  const edit = (content, extra = {}) => { store.profile[`contentWriterStates_${editorIdFor(AID)}`] = { ...editorState(), content, ...extra }; };
  return { ...ctx, store, calls, deps, base, editorState, edit };
}

test('editor id is valid for the editor and at most 80 chars', () => {
  const id = editorIdFor(AID);
  assert.equal(id, `studio_${AID}`);
  assert.ok(id.length <= 80);
  assert.equal(validateArticleId(id), id);
});

test('open writes the full editor state shape with mapped keywordData', async () => {
  const f = await fixture();
  const res = await openInEditor(f.base);
  const id = editorIdFor(AID);
  assert.equal(res.editorArticleId, id);
  assert.equal(res.url, `/content/semantic-writer/editor?article=${id}&studioArticle=${AID}&project=p1`);
  const s = f.editorState();
  assert.equal(s.currentStep, 13);
  assert.equal(s.writerMode, 'express');
  assert.equal(s.mainKeyword, 'running shoes 2');
  assert.deepEqual(s.competitors, ['https://a.example/shoes', 'https://b.example/shoes']);
  assert.equal(s.extractedOutlines['https://a.example/shoes'].headings[0].text, 'Fit');
  assert.equal(s.articleTitle, 'Running Shoes Guide');
  assert.ok(!/<h1/i.test(s.content));
  assert.ok(/<h2>Types of shoes<\/h2>/.test(s.content));
  assert.match(s.masterPrompt, /ORIGINAL PROMPT for 2/);
  assert.equal(s.contentScore, 72);
  assert.deepEqual(s.combinedOutline.slice(0, 2), [{ level: 2, text: 'Types of shoes' }, { level: 2, text: 'Fit and sizing' }]);
  assert.equal(s.studioArticleId, AID);
  assert.equal(s.studioProjectId, 'p1');
  assert.equal(s.studioTopicId, 2);
  assert.equal(s.studioVersionId, 1);
  assert.equal(s.studioContentHash, hashEditorContent(s.articleTitle, s.content));
  const k = s.keywordData;
  assert.deepEqual(k.competitorEntities, ['Nike', 'Cushioning']);
  assert.deepEqual(k.aiEntities, ['midsole', 'outsole']);
  assert.deepEqual(k.competitorNgrams, ['trail shoes', 'best trail shoes']);
  assert.deepEqual(k.aiGeneratedNgrams, ['gait lab']);
  assert.deepEqual(k.uniqueNgrams, ['marathon taper']);
  assert.deepEqual(k.nlpKeywords, ['pronation']);
  assert.deepEqual(k.skipGrams, ['stride']);
  assert.deepEqual(k.grammar.properNouns, ['Asics']);
  assert.deepEqual(s.grammarResults.proper_nouns, ['Asics']);
  assert.deepEqual(s.grammarResults.synonyms, ['sneaker']);
  for (const key of ['competitorEntities', 'aiEntities', 'competitorNgrams', 'uniqueNgrams', 'nlpKeywords', 'skipGrams', 'grammar']) assert.ok(Array.isArray(s.excludedItems[key]));
  const meta = f.store.profile.contentWriterArticles.find((a) => a.id === id);
  assert.equal(meta.title, 'Running Shoes Guide');
  assert.equal(meta.mode, 'express');
  assert.equal(meta.currentStep, 13);
  assert.equal(f.article().editor_article_id, id);
});

test('open preserves every other profile key and other editor articles', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  assert.deepEqual(f.store.profile.someOtherKey, { keep: true });
  assert.deepEqual(f.store.profile.contentWriterStates_old1, { a: 1 });
  assert.ok(f.store.profile.contentWriterArticles.some((a) => a.id === 'old1'));
  assert.equal(f.store.profile.contentWriterArticles.length, 2);
  assert.ok(!('updatedAt' in f.store.profile));
});

test('reopen is idempotent (one list entry, same state)', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  const first = JSON.stringify(f.editorState());
  const res = await openInEditor(f.base);
  assert.equal(JSON.stringify(f.editorState()), first);
  assert.equal(f.store.profile.contentWriterArticles.filter((a) => a.id === res.editorArticleId).length, 1);
  assert.equal(f.versions().length, 1);
});

test('reopen with unpulled editor edits pulls them first instead of overwriting', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  f.edit(`${f.editorState().content}<p>Edited in the editor.</p>`);
  await openInEditor(f.base);
  assert.equal(f.versions().length, 2);
  assert.equal(f.versions()[1].source, 'editor');
  assert.match(f.editorState().content, /Edited in the editor/);
  assert.match(f.versions()[1].content_html, /Edited in the editor/);
});

test('reopen after studio produced a newer version refreshes an untouched editor copy', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  f.db.t.versions.push({ id: 2, article_id: AID, version: 2, source: 'optimized', content_html: articleHtml(77), meta: '{}', score: 80, score_json: null, change_summary: null, tokens_in: 0, tokens_out: 0, created_at: 'x' });
  f.article().current_version_id = 2;
  delete f.editorState().studioContentHash; // the editor autosave drops the extra keys
  await openInEditor(f.base);
  assert.equal(f.versions().length, 2);
  assert.equal(f.editorState().studioVersionId, 2);
  assert.equal(f.editorState().studioContentHash, hashEditorContent(f.editorState().articleTitle, f.editorState().content));
});

test('pull turns edited content into exactly one new editor version and is not duplicated on repeat', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  f.edit(`${f.editorState().content}<p>New paragraph.</p>`, { articleTitle: 'Better Title' });
  const r1 = await pullFromEditor(f.base);
  assert.equal(r1.changed, true);
  const vs = f.versions();
  assert.equal(vs.length, 2);
  assert.equal(vs[1].source, 'editor');
  assert.match(vs[1].content_html, /^<h1>Better Title<\/h1>/);
  assert.equal(r1.versionId, vs[1].id);
  const a = f.article();
  assert.equal(a.current_version_id, vs[1].id);
  assert.equal(a.title, 'Better Title');
  assert.equal(a.h1, 'Better Title');
  assert.equal(a.status, 'needs_review');
  assert.equal(f.calls.rescore, 1);
  assert.equal(f.calls.revalidate, 1);
  const r2 = await pullFromEditor(f.base);
  assert.equal(r2.changed, false);
  assert.equal(f.versions().length, 2);
  assert.equal(f.calls.rescore, 1);
});

test('pull of unchanged editor content creates no version', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  const r = await pullFromEditor(f.base);
  assert.equal(r.changed, false);
  assert.equal(r.versionId, 1);
  assert.equal(f.versions().length, 1);
  assert.equal(f.calls.rescore, 0);
});

test('pull sanitises HTML coming from the editor', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  f.edit(`${f.editorState().content}<p onclick="x()">Hi</p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a>`);
  await pullFromEditor(f.base);
  const html = f.versions()[1].content_html;
  assert.ok(!/<script|onclick|onerror|javascript:|<img/i.test(html));
  assert.match(html, /Hi/);
});

test('approved article falls back to needs_review and published is refused on pull', async () => {
  const f = await fixture();
  await openInEditor(f.base);
  f.article().status = 'ready_to_publish';
  f.article().validation = JSON.stringify({ approval: { approved: true, versionId: 1 } });
  f.edit(`${f.editorState().content}<p>More.</p>`);
  await pullFromEditor(f.base);
  assert.equal(f.article().status, 'needs_review');
  assert.equal(JSON.parse(f.article().validation).approval, undefined);
  f.article().status = 'published';
  f.edit(`${f.editorState().content}<p>Even more.</p>`);
  await assert.rejects(() => pullFromEditor(f.base), (e) => e.status === 409);
  assert.equal(f.versions().length, 2);
});

test('foreign user or project gets 404 and never reads the profile', async () => {
  const f = await fixture();
  let reads = 0;
  const deps = { ...f.deps, getProfile: async () => { reads += 1; return {}; } };
  await assert.rejects(() => openInEditor({ ...f.base, userId: 2, deps }), (e) => e.status === 404);
  await assert.rejects(() => pullFromEditor({ ...f.base, projectId: 'other', deps }), (e) => e.status === 404);
  await assert.rejects(() => openInEditor({ ...f.base, articleId: 'nope', deps }), (e) => e.status === 404);
  assert.equal(reads, 0);
});

const call = (f, body, uid = 1, method = 'POST') => handleStudioEditorRequest(
  { request: new Request('http://x/api/studio/editor', { method, headers: { 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) }), env: {} },
  { db: f.db, requireUser: async () => ({ uid }), assertProjectAccess: async (db, u, p) => { if (u !== 1 || p !== 'p1') throw Object.assign(new Error('nf'), { status: 404 }); }, ...f.deps }
);

test('API: open / pull / validation / ownership', async () => {
  const f = await fixture();
  const ok = await call(f, { projectId: 'p1', articleId: AID, action: 'open' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).editorArticleId, editorIdFor(AID));
  const pulled = await call(f, { projectId: 'p1', articleId: AID, action: 'pull' });
  assert.equal(pulled.status, 200);
  assert.equal((await pulled.json()).changed, false);
  assert.equal((await call(f, { projectId: 'p1', articleId: AID, action: 'nope' })).status, 400);
  assert.equal((await call(f, { projectId: 'p1', articleId: '../x', action: 'open' })).status, 400);
  assert.equal((await call(f, { articleId: AID, action: 'open' })).status, 400);
  assert.equal((await call(f, { projectId: 'p1', articleId: AID, action: 'open' }, 2)).status, 404);
  assert.equal((await call(f, { projectId: 'p1', articleId: '00000000-0000-0000-0000-0000000000ff', action: 'open' })).status, 404);
  assert.equal((await call(f, {}, 1, 'GET')).status, 405);
});

test('I2: only verified (fetched) competitor pages reach the editor; unverified/off_topic/unreachable candidates do not', async () => {
  const f = await fixture();
  for (const [i, status] of ['unverified', 'off_topic', 'unreachable', 'blocked_robots'].entries()) {
    f.db.t.compPages.push({ id: 10 + i, topic_id: 2, user_id: 1, project_id: 'p1', url: `https://bad${i}.example/x`, domain: `bad${i}.example`, serp_rank: null, title: 'X', status, headings: '[]', faqs: '[]' });
  }
  await openInEditor(f.base);
  const s = f.editorState();
  assert.deepEqual(s.competitors, ['https://a.example/shoes', 'https://b.example/shoes']);
  assert.ok(!Object.keys(s.extractedOutlines).some((u) => u.includes('bad')));
});

test('open with review adds review=1 to the editor address so the editor starts at step 1; without it the address is unchanged', async () => {
  const f = await fixture();
  const plain = await openInEditor(f.base);
  assert.doesNotMatch(plain.url, /review=1/);
  const review = await openInEditor({ ...f.base, review: true });
  assert.equal(review.url, `${plain.url}&review=1`);
});

test('API: review:true is passed through to the editor address; anything else (string, absent) is not', async () => {
  const f = await fixture();
  const url = async (body) => (await (await call(f, { projectId: 'p1', articleId: AID, action: 'open', ...body })).json()).url;
  assert.match(await url({ review: true }), /&review=1$/);
  assert.doesNotMatch(await url({}), /review=1/);
  assert.doesNotMatch(await url({ review: 'true' }), /review=1/);
});
