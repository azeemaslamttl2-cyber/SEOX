import test from 'node:test';
import assert from 'node:assert/strict';
import { filterItems, filterNav } from '../src/lib/filterNav.js';

const nav = [
  { section: 'Technical SEO', items: [{ label: 'Speed', to: '/tech-seo/speed' }, { label: 'Backlinks', to: '/tech-seo/backlinks' }] },
  { section: 'Keywords', items: [{ label: 'Research', to: '/keywords/research' }] },
  { section: 'Static', items: [{ label: 'Docs' }] },
];

test('filterNav hides links the role cannot open and drops sections that become empty', () => {
  const allowed = new Set(['/tech-seo/speed']);
  const out = filterNav(nav, (to) => allowed.has(to));
  assert.deepEqual(out.map((s) => s.section), ['Technical SEO', 'Static']);
  assert.deepEqual(out[0].items.map((i) => i.label), ['Speed']);
});

test('filterNav keeps everything when access is not restricted, and never mutates the source', () => {
  const out = filterNav(nav, () => true);
  assert.equal(out.length, 3);
  assert.equal(nav[0].items.length, 2);
  assert.deepEqual(filterNav(undefined, () => true), []);
});

test('filterItems works on flat lists', () => {
  const flat = [{ to: '/a' }, { to: '/b' }, { label: 'no link' }];
  assert.equal(filterItems(flat, (to) => to === '/a').length, 2);
});
