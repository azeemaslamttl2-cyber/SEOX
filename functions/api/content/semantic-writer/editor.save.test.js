// Saving through the editor API must only touch its own article (it used to replace the whole profile).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { onRequest } from './editor.js';
import { applyProfileFields } from '../../../_lib/content-writer-profile.js';

const profile = () => ({
  contentWriterArticles: [{ id: 'article_a', title: 'A' }, { id: 'article_b', title: 'B' }],
  contentWriterStates_article_a: { mainKeyword: 'alpha', content: '<p>a</p>' },
  contentWriterStates_article_b: { mainKeyword: 'beta', content: '<p>b</p>', studioArticleId: 'x' },
});

function harness({ getProfile } = {}) {
  const store = { doc: profile(), merges: 0 };
  const deps = {
    authenticate: async () => ({ id: '7' }),
    getProfile: getProfile || (async () => structuredClone(store.doc)),
    merge: async (env, userId, fields) => { store.merges += 1; store.doc = applyProfileFields(store.doc, fields); },
  };
  return { store, deps };
}

const post = (body) => new Request('https://example.com/api/content/semantic-writer/editor', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('saving one article leaves the others exactly as they were', async () => {
  const { store, deps } = harness();
  const response = await onRequest({ request: post({ article: 'article_a', action: 'save', content: '<p>new</p>' }), env: {} }, deps);
  assert.equal(response.status, 200);
  assert.equal(store.doc.contentWriterStates_article_a.content, '<p>new</p>');
  assert.deepEqual(store.doc.contentWriterStates_article_b, profile().contentWriterStates_article_b);
  assert.deepEqual(store.doc.contentWriterArticles.map((a) => a.id).sort(), ['article_a', 'article_b']);
});

test('no save path replaces the whole profile', () => {
  const source = fs.readFileSync(new URL('./editor.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /patchMySqlDocument/);
});

test('when the profile cannot be read nothing is written', async () => {
  const { store, deps } = harness({ getProfile: async () => { throw new Error('db down'); } });
  for (const body of [
    { article: 'article_a', action: 'save', content: '<p>new</p>' },
    { article: 'article_a', action: 'generate', state: { mainKeyword: 'alpha' } },
    { article: 'article_a', action: 'discover_competitors', url: 'https://example.com', save: true },
  ]) {
    const response = await onRequest({ request: post(body), env: {} }, deps);
    assert.equal(response.status, 503, body.action);
  }
  assert.equal(store.merges, 0);
});

test('the article list written back is read again just before writing, not before the slow work', async () => {
  const { store, deps } = harness();
  let reads = 0;
  deps.getProfile = async () => {
    const snapshot = structuredClone(store.doc);
    // another article is created while this request is still working
    if (reads++ === 0) store.doc.contentWriterArticles.push({ id: 'article_c', title: 'C' });
    return snapshot;
  };
  const response = await onRequest({ request: post({ article: 'article_a', action: 'save', content: '<p>new</p>' }), env: {} }, deps);
  assert.equal(response.status, 200);
  assert.deepEqual(store.doc.contentWriterArticles.map((a) => a.id).sort(), ['article_a', 'article_b', 'article_c']);
});

test('generate that saves nothing is not blocked by an unreadable profile', async () => {
  const { deps } = harness({ getProfile: async () => { throw new Error('db down'); } });
  const response = await onRequest({ request: post({ article: 'article_a', action: 'generate', save: false }), env: {} }, deps);
  assert.equal(response.status, 400, 'reaches the normal "keyword required" check');
});
