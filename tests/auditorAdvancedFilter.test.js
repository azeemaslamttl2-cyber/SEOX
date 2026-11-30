import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { activeRules, matchesRules } from '../src/lib/auditorAdvancedFilter.js';

const row = { url: 'https://a.com/solar', status: 301, title: 'Solar panels', depth: 2 };
const value = (r, field) => r[field];
const rule = (field, operator, v = '') => ({ field, operator, value: v });
const match = (rules, logic = 'and', r = row) => matchesRules(r, rules, logic, value);

test('AND needs every rule, OR needs one', () => {
  const rules = [rule('url', 'contains', 'SOLAR'), rule('status', 'equals', '200')];
  assert.equal(match(rules, 'and'), false);
  assert.equal(match(rules, 'or'), true);
});

test('each operator does what it says', () => {
  assert.equal(match([rule('title', 'exists')]), true);
  assert.equal(match([rule('title', 'not-exists')]), false);
  assert.equal(match([rule('url', 'not-contains', 'wind')]), true);
  assert.equal(match([rule('status', 'not-equals', '301')]), false);
  assert.equal(match([rule('status', 'greater-than', '300')]), true);
  assert.equal(match([rule('depth', 'less-than', '2')]), false);
  // a number comparison on text matches nothing, rather than everything
  assert.equal(match([rule('url', 'greater-than', '5')]), false);
});

test('a rule still missing its value is ignored, and no rules means everything', () => {
  assert.deepEqual(activeRules([rule('url', 'contains', '  '), rule('url', 'exists')]), [rule('url', 'exists')]);
  assert.equal(match([rule('url', 'contains')]), true);
  assert.equal(match([], 'or'), true);
});

test('Page explorer: no dead buttons are left in the result toolbar or the filter form', () => {
  const src = fs.readFileSync(new URL('../src/pages/auditor/PageExplorer.jsx', import.meta.url), 'utf8');
  const area = src.slice(src.indexOf('function AdvancedFilterPanel'), src.indexOf('<thead>', src.indexOf('export default function PageExplorer')));
  const buttons = area.split('<button').slice(1).map((b) => b.slice(0, b.indexOf('</button>')));
  assert.ok(buttons.length >= 8);
  for (const button of buttons) assert.match(button, /onClick=\{/, button.slice(0, 120));
  assert.doesNotMatch(src, /> Patches|Changes: Don't show|\/> Group|key: "previous"/);
});
