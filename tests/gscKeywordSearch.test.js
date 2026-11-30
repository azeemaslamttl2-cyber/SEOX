import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runGscKeywordSearch, seedTerms, matchType, clearGscKeywordSearchCache, searchWindow } from '../functions/_lib/gsc-keyword-search.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const PROJECT = { project_id: 'p1', user_id: 7, domain: 'zerocarbon.com.pk', full_url: 'https://zerocarbon.com.pk/' };
const PK = { code: 2586, country: 'Pakistan', language: 'en' };
const row = (query, clicks, impressions, ctr, position) => ({ keys: [query], clicks, impressions, ctr, position });

function deps(rows, over = {}) {
  const bodies = [];
  return {
    bodies,
    now: NOW,
    loadProject: async (u, p) => (p === 'p1' ? PROJECT : null),
    loadSite: async () => ({ site: 'https://zerocarbon.com.pk/', token: 'ya29.secret' }),
    request: async (body) => { bodies.push(body); return rows.slice(body.startRow, body.startRow + body.rowLimit); },
    ...over,
  };
}
const run = (input, d) => { clearGscKeywordSearchCache(); return runGscKeywordSearch({ userId: 7, projectId: 'p1', mode: 'seed', location: PK, env: {}, ...input }, d); };

test('seed words ignore filler and plurals', () => {
  assert.deepEqual(seedTerms('Solar Panels price in Pakistan'), ['solar', 'panel', 'price', 'pakistan']);
  assert.deepEqual(seedTerms('the of'), ['the', 'of']);
});

test('queries are matched exactly, as a phrase, with all words, or with most words', () => {
  const m = (q) => matchType(q, 'solar panels price in pakistan');
  assert.equal(m('solar panels price in pakistan'), 'exact');
  assert.equal(m('best solar panels price in pakistan 2026'), 'phrase');
  assert.equal(m('pakistan solar panel prices'), 'all-words');
  assert.equal(m('solar panel price'), 'partial');
  assert.equal(m('solar ups'), null);
  assert.equal(matchType('solar ups', 'solar'), 'phrase');
});

test('a seed search returns real Search Console figures for the chosen country, best matches first', async () => {
  const d = deps([
    row('solar panel price', 3, 900, 0.00333, 8.44),
    row('solar ups', 2, 82, 0.0244, 13.6),
    row('solar panels price in pakistan', 5, 100, 0.05, 4.26),
  ]);
  const out = await run({ query: 'solar panels price in pakistan' }, d);
  assert.equal(out.ok, true);
  assert.equal(out.body.source, 'gsc');
  assert.equal(out.body.estimated, false);
  assert.deepEqual(out.body.results, [
    { keyword: 'solar panels price in pakistan', clicks: 5, impressions: 100, ctr: 5, position: 4.3, match: 'exact' },
    { keyword: 'solar panel price', clicks: 3, impressions: 900, ctr: 0.33, position: 8.4, match: 'partial' },
  ]);
  const [body] = d.bodies;
  assert.deepEqual(body.dimensions, ['query']);
  assert.deepEqual(body.dimensionFilterGroups[0].filters, [
    { dimension: 'country', operator: 'equals', expression: 'pak' },
    { dimension: 'query', operator: 'includingRegex', expression: 'solar|panel|price|pakistan' },
  ]);
  assert.deepEqual([out.body.window.startDate, out.body.window.endDate], ['2026-08-30', '2026-11-27']);
  assert.deepEqual(searchWindow(NOW), { startDate: '2026-08-30', endDate: '2026-11-27' });
});

test('every Search Console result page is read', async () => {
  const many = Array.from({ length: 2503 }, (_, i) => row(`solar item ${i}`, 0, 1, 0, 10));
  const d = deps(many, { rowLimit: 1000 });
  const out = await run({ query: 'solar' }, d);
  assert.equal(out.body.results.length, 2503);
  assert.deepEqual(d.bodies.map((b) => b.startRow), [0, 1000, 2000]);
});

test('no matching data is a successful empty result, not an error and not invented', async () => {
  const out = await run({ query: 'quantum computing' }, deps([]));
  assert.equal(out.ok, true);
  assert.deepEqual(out.body.results, []);
});

test('the same search within a few minutes does not call Google again', async () => {
  clearGscKeywordSearchCache();
  const d = deps([row('solar', 1, 2, 0.5, 1)]);
  const input = { userId: 7, projectId: 'p1', mode: 'seed', query: 'solar', location: PK, env: {} };
  await runGscKeywordSearch(input, d);
  await runGscKeywordSearch(input, d);
  assert.equal(d.bodies.length, 1);
  await runGscKeywordSearch({ ...input, location: { code: 2840, country: 'United States', language: 'en' } }, d);
  assert.equal(d.bodies.length, 2);
});

test('domain mode covers only the selected website', async () => {
  const d = deps([row('anything', 1, 2, 0.5, 1)]);
  const own = await run({ mode: 'domain', query: 'https://www.zerocarbon.com.pk/' }, d);
  assert.equal(own.body.results.length, 1);
  assert.equal(d.bodies[0].dimensionFilterGroups[0].filters.length, 1); // country only
  const page = deps([]);
  await run({ mode: 'domain', query: 'zerocarbon.com.pk/solar-panels' }, page);
  assert.deepEqual(page.bodies[0].dimensionFilterGroups[0].filters[1], { dimension: 'page', operator: 'contains', expression: '/solar-panels' });
  const other = await run({ mode: 'domain', query: 'example.com' }, deps([]));
  assert.equal(other.ok, false);
  assert.equal(other.code, 'GSC_NOT_YOUR_SITE');
});

test("another user's project is never searched", async () => {
  const out = await runGscKeywordSearch({ userId: 7, projectId: 'p2', mode: 'seed', query: 'solar', location: PK, env: {} }, deps([]));
  assert.equal(out.status, 404);
  const none = await runGscKeywordSearch({ userId: 7, projectId: '', mode: 'seed', query: 'solar', location: PK, env: {} }, deps([]));
  assert.equal(none.status, 400);
});

test('Search Console failures become clear messages without secrets', async () => {
  const failing = (error) => deps([], { loadSite: async () => { throw error; } });
  const coded = (code, extra = {}) => Object.assign(new Error(`boom ${code} ya29.abc`), { code, ...extra });
  const cases = [
    [coded('GSC_NOT_CONNECTED'), 409, /not connected/i],
    [coded('GSC_SITE_NOT_FOUND'), 409, /no Search Console property/i],
    [coded('GSC_TOKEN_INVALID'), 409, /reconnect/i],
    [coded('GSC_TOKEN_EXPIRED'), 409, /reconnect/i],
    [coded('GSC_API_ERROR', { status: 401 }), 409, /reconnect/i],
    [coded('GSC_API_ERROR', { status: 403 }), 403, /permission/i],
    [coded('GSC_API_ERROR', { status: 429 }), 429, /limit/i],
    [new TypeError('fetch failed'), 502, /could not reach Google/i],
  ];
  for (const [error, status, message] of cases) {
    const out = await run({ query: 'solar' }, failing(error));
    assert.equal(out.ok, false);
    assert.equal(out.status, status, error.message);
    assert.match(out.error, message);
    assert.doesNotMatch(out.error, /ya29|Claude|Anthropic/);
  }
});

test('the research search endpoint uses no AI provider', () => {
  for (const file of ['functions/api/keywords/research-search.js', 'functions/_lib/gsc-keyword-search.js']) {
    const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /runKeywordResearch|ai-provider|deepseek|anthropic|openai|gemini/i, file);
  }
});
