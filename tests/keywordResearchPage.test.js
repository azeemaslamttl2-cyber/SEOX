import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPredicate, listKeywords, normalizeOptions, publicRow, VISIBLE_SQL } from '../functions/_lib/keyword-intelligence.js';
import { handleKeywordIntelRequest } from '../functions/api/keywords/intel.js';
import { latestQueriesByMode } from '../functions/_lib/keyword-research-store.js';
import { DEFAULT_COUNTRY_CODE, pickCountry, readCountryChoice, writeCountryChoice } from '../src/lib/keywordResearchPrefs.js';

const base = { windowDays: 28, userId: 7, projectId: 'p1' };

test('the Search Console scope lists every keyword with impressions in the range, whatever its relevance', () => {
  const { where, matches } = buildPredicate({ ...base, kind: 'all', scope: 'gsc' });
  assert.match(where, /r\.impressions > 0$|r\.impressions > 0 AND/);
  assert.doesNotMatch(where, /r\.visible|relevance_category/);
  assert.equal(matches({ impressions: 5, prevImpressions: 0, visible: false, keyword: 'x' }), true);
  assert.equal(matches({ impressions: 0, prevImpressions: 9, visible: true, keyword: 'x' }), false);
});

test('"relevant only" keeps the existing visibility rule inside that scope', () => {
  const { where, matches } = buildPredicate({ ...base, kind: 'all', scope: 'gsc-relevant' });
  assert.ok(where.includes(VISIBLE_SQL));
  assert.equal(matches({ impressions: 5, prevImpressions: 0, visible: false, keyword: 'x' }), false);
});

test('without a scope the existing lists are unchanged', () => {
  const { where } = buildPredicate({ ...base, kind: 'new' });
  assert.ok(where.includes(VISIBLE_SQL));
  assert.equal(normalizeOptions('new', {}).scope, null);
});

test('scope is validated and only applies to the full keyword list', () => {
  assert.equal(normalizeOptions('all', { scope: 'gsc' }, { isAdmin: false }).scope, 'gsc');
  assert.throws(() => normalizeOptions('all', { scope: 'everything' }), (e) => e.status === 400);
  assert.throws(() => normalizeOptions('lost', { scope: 'gsc' }), (e) => e.status === 400);
});

test('the Search Console list shows the owner the real rating, never relabelled', () => {
  const item = { keyword: 'x', kinds: [], relevanceCategory: 'irrelevant', overrideState: null, flags: {}, visible: false };
  assert.equal(publicRow(item, false).relevanceCategory, null);
  assert.equal(publicRow(item, false, true).relevanceCategory, 'irrelevant');
  assert.equal(publicRow({ ...item, overrideState: 'irrelevant', relevanceCategory: 'relevant' }, false, true).relevanceCategory, 'irrelevant');
  assert.equal('relevanceReason' in publicRow(item, false, true), false);
});

test('scope reaches the list service from the API, and a user may use it', async () => {
  const seen = [];
  const res = await handleKeywordIntelRequest(
    { request: new Request('http://x/api/keywords/intel?view=all&projectId=p1&scope=gsc&limit=10'), env: {} },
    { verifyAccessToken: async () => ({ uid: '7' }), service: { listKeywords: async (...args) => { seen.push(args); return { rows: [] }; } } }
  );
  assert.equal(res.status, 200);
  assert.equal(seen[0][3].scope, 'gsc');
});

test('listKeywords counts and pages the Search Console scope with the same predicate', async () => {
  const calls = [];
  const db = {
    query: async (sql) => { calls.push(sql.replace(/\s+/g, ' ')); return []; },
    queryOne: async (sql) => {
      const text = sql.replace(/\s+/g, ' ');
      calls.push(text);
      if (/FROM user_projects/.test(text)) return { project_id: 'p1' };
      if (/^SELECT COUNT\(\*\) AS n FROM project_keyword_rollups r/.test(text)) return { n: 2121 };
      return null;
    },
    insert: async () => ({}), update: async () => ({}),
  };
  const res = await listKeywords(7, 'p1', 'all', { scope: 'gsc', limit: '10', offset: '2120', sort: 'impressions' }, 'user', db);
  assert.equal(res.total, 2121);
  const page = calls.find((c) => /LIMIT 10 OFFSET 2120$/.test(c));
  assert.match(page, /r\.impressions > 0 .*ORDER BY r\.impressions DESC, k\.id ASC/);
  assert.doesNotMatch(page, /r\.visible/);
});

test('the last query of each search mode is restored separately', async () => {
  const run = async (sql, params) => {
    assert.match(sql, /GROUP BY mode/);
    assert.deepEqual(params, ['7', 'p1', '7', 'p1']);
    return [{ mode: 'domain', query: 'example.com' }, { mode: 'seed', query: 'solar panels price in pakistan' }];
  };
  assert.deepEqual(await latestQueriesByMode(7, 'p1', run), { seed: 'solar panels price in pakistan', domain: 'example.com' });
  assert.deepEqual(await latestQueriesByMode(7, 'p1', async () => []), { seed: '', domain: '' });
});

test('Pakistan is the default; an explicit choice wins and is kept per project', () => {
  assert.equal(DEFAULT_COUNTRY_CODE, '2586');
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(readCountryChoice('p1', storage), '');
  writeCountryChoice('p1', '2826', storage);
  assert.equal(readCountryChoice('p1', storage), '2826');
  assert.equal(readCountryChoice('p2', storage), '');
  assert.equal(pickCountry({ choice: '', saved: null }), '2586');
  assert.equal(pickCountry({ choice: '', saved: 2840 }), '2840');
  assert.equal(pickCountry({ choice: '2826', saved: 2840 }), '2826');
  assert.equal(pickCountry({ choice: '999999', saved: null }), '2586');
  // storage being unavailable must not break the page
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(readCountryChoice('p1', broken), '');
  assert.doesNotThrow(() => writeCountryChoice('p1', '2826', broken));
});
