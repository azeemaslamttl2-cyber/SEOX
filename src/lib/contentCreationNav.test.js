import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTENT_TOOLS, STUDIO_PAGES, CONTENT_CREATION_GROUPS, isRailActive } from './contentCreationNav.js';

test('the Content Creation menu holds both the content tools and the AI Content Studio pages', () => {
  assert.deepEqual(CONTENT_CREATION_GROUPS.map((g) => g.title), ['Content Creation', 'AI Content Studio']);
  assert.ok(CONTENT_TOOLS.length >= 14 && CONTENT_TOOLS.every((i) => i.to.startsWith('/content/')));
  assert.deepEqual(STUDIO_PAGES.map((i) => i.to), [
    '/studio/overview', '/studio/topics', '/studio/articles', '/studio/prompts', '/studio/calendar', '/studio/published', '/studio/settings'
  ]);
  const all = [...CONTENT_TOOLS, ...STUDIO_PAGES].map((i) => i.to);
  assert.equal(new Set(all).size, all.length, 'no duplicate links');
});

test('rail: Content Creation stays highlighted on /studio pages; other items keep prefix matching', () => {
  const content = { to: '/content', also: ['/studio'] };
  assert.equal(isRailActive('/content/ngrams', content), true);
  assert.equal(isRailActive('/studio/topics', content), true);
  assert.equal(isRailActive('/studio', content), true);
  assert.equal(isRailActive('/keywords/research', content), false);
  assert.equal(isRailActive('/keywords/research', { to: '/keywords' }), true);
  assert.equal(isRailActive('/dashboard', { to: '/keywords' }), false);
});
