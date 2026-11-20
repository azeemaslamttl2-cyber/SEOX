import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODULES, CATEGORIES, getModule, pruneForPrompt } from './registry.js';

const mod = (o = {}) => ({ omitKeys: ['html'], maxItems: 5, ...o });

test('registry has 20 unique modules with toolKeys', () => {
  assert.equal(MODULES.length, 20);
  assert.equal(new Set(MODULES.map((m) => m.id)).size, 20);
  for (const m of MODULES) assert.ok(m.toolKey && m.pagePath && m.promptFocus);
});

test('CATEGORIES groups 7/1/3/1/2/6 in registry order', () => {
  assert.equal(CATEGORIES.length, 6);
  assert.deepEqual(CATEGORIES.map((c) => c.modules.length), [7, 1, 3, 1, 2, 6]);
  assert.deepEqual(CATEGORIES.flatMap((c) => c.modules.map((m) => m.id)), MODULES.map((m) => m.id));
});

test('GTmetrix module is a Technical SEO tab next to Speed, links to the GTmetrix page and forbids INP / ranking claims', () => {
  const m = getModule('gtmetrix');
  assert.deepEqual([m.toolKey, m.category, m.categoryLabel, m.pagePath], ['gtmetrix', 'technical', 'Technical SEO', '/tech-seo/gtmetrix']);
  const tech = CATEGORIES.find((c) => c.id === 'technical').modules.map((x) => x.id);
  assert.equal(tech[tech.indexOf('speed') + 1], 'gtmetrix');
  assert.match(m.promptFocus, /does not report INP/);
  assert.match(m.promptFocus, /never treat TBT as INP/);
  assert.match(m.promptFocus, /never promise ranking or traffic gains/);
  assert.match(m.promptFocus, /Use only figures present in the data/);
});

test('getModule', () => {
  assert.equal(getModule('nope'), null);
  assert.equal(getModule('crawl').toolKey, 'crawlOptimization');
});

test("On-Page Analyzer module reads the analyzer's saved key and links to the on-page route", () => {
  const m = getModule('onpage');
  assert.equal(m.toolKey, 'onPageAnalysis');
  assert.equal(m.category, 'on-page');
  assert.equal(m.categoryLabel, 'On-Page SEO');
  assert.equal(m.pagePath, '/on-page/analyzer');
  assert.equal(getModule('speed').pagePath, '/tech-seo/speed'); // other modules keep the tech-seo default
});

test('Off-Page modules read the summaries the tools save, link to their own pages, and Expired Domains is not registered', () => {
  const c = getModule('backlink-cleaner');
  const i = getModule('backlink-indexer');
  assert.deepEqual([c.toolKey, c.category, c.categoryLabel, c.pagePath], ['backlinkCleanerAnalysis', 'off-page', 'Off-Page SEO', '/off-page/backlink-cleaner']);
  assert.deepEqual([i.toolKey, i.category, i.pagePath], ['backlinkIndexerRun', 'off-page', '/off-page/backlink-indexer']);
  assert.match(i.promptFocus, /cannot confirm that any URL was indexed/);
  assert.match(c.promptFocus, /heuristic, not proof/);
  assert.equal(getModule('expired-domains'), null); // its availability results are not real yet
});

test('Keywords modules link to their own pages and say what each tool cannot know', () => {
  const ids = ['keyword-research', 'keyword-suggest', 'keyword-ubersuggest', 'low-hanging', 'lost-keywords', 'cannibalization'];
  assert.deepEqual(CATEGORIES.find((c) => c.id === 'keywords').modules.map((m) => m.id), ids);
  assert.deepEqual(ids.map((id) => getModule(id).pagePath), ['/keywords/research', '/keywords/suggest', '/keywords/ubersuggest', '/keywords/low-hanging', '/keywords/lost', '/keywords/cannibalization']);
  assert.match(getModule('keyword-suggest').promptFocus, /no search volume or difficulty data/);
  assert.match(getModule('keyword-ubersuggest').promptFocus, /never invent metrics/);
  assert.match(getModule('keyword-research').promptFocus, /estimates/);
  assert.match(getModule('lost-keywords').promptFocus, /hypotheses to verify/);
  assert.match(getModule('low-hanging').promptFocus, /without promising/);
  assert.match(getModule('cannibalization').promptFocus, /confirm intent/);
});

test('prune: small input unchanged', () => {
  const input = { a: 1, b: ['x', 'y'], c: { d: 'z' } };
  const r = pruneForPrompt(input, mod());
  assert.equal(r.truncated, false);
  assert.deepEqual(JSON.parse(r.json), input);
});

test('prune: large input fits budget and flags truncated', () => {
  const big = { items: Array.from({ length: 5000 }, (_, i) => ({ i, t: 'x'.repeat(100) })) };
  const r = pruneForPrompt(big, mod({ maxItems: 4000 }));
  assert.ok(r.json.length <= 24000);
  assert.equal(r.truncated, true);
});

test('prune: caps arrays at maxItems', () => {
  const r = pruneForPrompt({ l: [1, 2, 3, 4, 5, 6, 7, 8] }, mod());
  assert.equal(JSON.parse(r.json).l.length, 5);
  assert.equal(r.truncated, true);
});

test('prune: omits keys at any depth', () => {
  const r = pruneForPrompt({ html: 'a', n: { html: 'b', k: [{ html: 'c', v: 1 }] } }, mod());
  assert.deepEqual(JSON.parse(r.json), { n: { k: [{ v: 1 }] } });
});

test('prune: caps long strings at 500 chars', () => {
  const r = pruneForPrompt({ s: 'a'.repeat(2000) }, mod());
  assert.ok(JSON.parse(r.json).s.length <= 520);
  assert.equal(r.truncated, true);
});

const validWithin = (r, max) => {
  assert.doesNotThrow(() => JSON.parse(r.json));
  assert.ok(r.json.length <= max);
};

test('prune: cyclic object does not throw', () => {
  const a = { n: 1 }; a.self = a; a.list = [a];
  const r = pruneForPrompt(a, mod());
  validWithin(r, 24000);
  assert.equal(JSON.parse(r.json).self, '[Circular]');
});

test('prune: depth-100 nesting does not throw', () => {
  let o = { leaf: 1 };
  for (let i = 0; i < 100; i++) o = { c: o };
  const r = pruneForPrompt(o, mod());
  validWithin(r, 24000);
  assert.equal(r.truncated, true);
  assert.ok(r.json.includes('[Truncated]'));
});

test('prune: BigInt converted to string', () => {
  const r = pruneForPrompt({ b: 10n }, mod());
  assert.deepEqual(JSON.parse(r.json), { b: '10' });
});

test('prune: null and undefined', () => {
  for (const v of [null, undefined]) {
    const r = pruneForPrompt(v, mod());
    assert.equal(r.json, 'null');
    assert.equal(r.truncated, false);
  }
});

test('prune: throwing toJSON does not throw', () => {
  const r = pruneForPrompt({ toJSON() { throw new Error('x'); } }, mod());
  validWithin(r, 24000);
});

test('prune: wide object capped at 50 keys', () => {
  const o = {};
  for (let i = 0; i < 5000; i++) o['k' + i] = i;
  const r = pruneForPrompt(o, mod());
  validWithin(r, 24000);
  assert.equal(Object.keys(JSON.parse(r.json)).length, 50);
  assert.equal(r.truncated, true);
});

test('prune: tiny maxChars yields valid JSON within budget', () => {
  const big = { items: Array.from({ length: 500 }, (_, i) => ({ i, t: 'q"\n'.repeat(50) })) };
  const r = pruneForPrompt(big, mod({ maxItems: 500 }), 120);
  validWithin(r, 120);
  assert.equal(r.truncated, true);
});

test('prune: single huge string value', () => {
  const r = pruneForPrompt({ s: 'x'.repeat(1e6) }, mod(), 300);
  validWithin(r, 300);
  assert.equal(r.truncated, true);
});

test('registry.js is valid UTF-8 and ASCII-only', async () => {
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(new URL('./registry.js', import.meta.url));
  assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  assert.deepEqual([...bytes].filter((x) => x >= 128), []);
});

test('prune: long string truncated with exact ellipsis suffix', () => {
  const r = pruneForPrompt({ s: 'a'.repeat(600) }, mod());
  assert.equal(JSON.parse(r.json).s, 'a'.repeat(500) + '\u2026');
});

test('prune: getter that throws does not throw', () => {
  const o = { ok: 1 };
  Object.defineProperty(o, 'bad', { enumerable: true, get() { throw new Error('x'); } });
  const r = pruneForPrompt(o, mod());
  validWithin(r, 24000);
});

// ---- Per-module tuning against saved-result fixtures ----
// *.local.json: exported from the local tool_results table and anonymised.
// *.synthetic.json: built from the page's own result-building code.
const FIXTURES = [
  { id: 'eeat', file: 'eeat.local.json', keep: ['score', 'rating', 'sections', 'failedChecks'], omitted: [], bulky: false },
  { id: 'semantic', file: 'semantic.local.json', keep: ['semanticScore', 'seoScore', 'seoAnalysis', 'relevantKeywords', 'summaryAlert'], omitted: ['plainText', 'hyperlinks', 'keywordCloud', 'keywordOccurrences', 'chartData'], bulky: true },
  { id: 'robots', file: 'robots.local.json', keep: ['checks', 'sitemaps', 'robotsContent', 'totalChecks'], omitted: [], bulky: false },
  { id: 'crawl', file: 'crawl.local.json', keep: ['sections', 'totalChecks', 'highPriority'], omitted: [], bulky: false },
  { id: 'speed', file: 'speed.local.json', keep: ['cwv', 'mobile', 'desktop', 'opportunities', 'problem_summary', 'problematic_resources'], omitted: ['problems', 'resourceDetails', 'cdnExamples'], bulky: true },
  { id: 'w3c', file: 'w3c.local.json', keep: ['totalErrors', 'totalMessages', 'status', 'messages'], omitted: ['source', 'extract', 'location', 'validator'], bulky: true },
  { id: 'gsc', file: 'gsc.synthetic.json', keep: ['metrics', 'topQueries', 'quickWins', 'highPotentialPages'], omitted: ['chartData', 'positionTotal'], bulky: true },
  { id: 'backlinks', file: 'backlinks.synthetic.json', keep: ['backlinks', 'enabledChecks', 'nicheKeywords'], omitted: ['pasteInput', 'sourceUrl'], bulky: true },
  { id: 'duplicate', file: 'duplicate.local.json', keep: ['summary', 'duplicatePages', 'status'], omitted: ['rawHtml', 'text', 'discoveredUrls'], bulky: true },
  { id: 'onpage', file: 'onpage.synthetic.json', keep: ['score', 'totalChecks', 'passed', 'failed', 'keyword', 'sections'], omitted: ['metaTags', 'detailTitle', 'hasDetails', 'icon', 'pageSource'], bulky: true },
  { id: 'backlink-cleaner', file: 'backlink-cleaner.synthetic.json', keep: ['totalLinks', 'flagged', 'issueBreakdown', 'flaggedSample'], omitted: ['analyzedAt'], bulky: false },
  { id: 'backlink-indexer', file: 'backlink-indexer.synthetic.json', keep: ['urlsSubmitted', 'servicesEnabled', 'pingLinksGenerated', 'note'], omitted: ['analyzedAt'], bulky: false },
  { id: 'plagiarism', file: 'plagiarism.local.json', keep: ['uniqueScore', 'matches', 'totalPhrases', 'phrasesWithMatches'], omitted: ['sourceText'], bulky: true },
];

function allKeys(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) { out.add(k); allKeys(v[k], out); }
  }
  return out;
}

for (const f of FIXTURES) {
  test(`fixture ${f.id} (${f.file}): valid JSON within budget`, async () => {
    const { readFileSync } = await import('node:fs');
    const raw = readFileSync(new URL(`./fixtures/${f.file}`, import.meta.url), 'utf8');
    const m = getModule(f.id);
    const r = pruneForPrompt(JSON.parse(raw), m);
    const out = JSON.parse(r.json);
    assert.ok(r.json.length <= 24000, `${f.id} pruned size ${r.json.length}`);
    for (const k of f.keep) assert.ok(k in out, `${f.id} missing headline key ${k}`);
    const keys = allKeys(out);
    for (const k of f.omitted) {
      assert.ok(m.omitKeys.includes(k), `${f.id} omitKeys should declare ${k}`);
      assert.ok(!keys.has(k), `${f.id} should not contain ${k}`);
    }
    if (f.bulky) assert.ok(JSON.stringify(JSON.parse(raw)).length > r.json.length * 1.5, `${f.id} not pruned`);
  });
}

test('fixtures with a whole headline array keep real content', async () => {
  const { readFileSync } = await import('node:fs');
  const load = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
  const sp = JSON.parse(pruneForPrompt(load('speed.local.json'), getModule('speed')).json);
  assert.equal(sp.cwv[0].metric, 'LCP');
  const ro = JSON.parse(pruneForPrompt(load('robots.local.json'), getModule('robots')).json);
  assert.ok(ro.robotsContent.includes('User-agent'));
  const w = JSON.parse(pruneForPrompt(load('w3c.local.json'), getModule('w3c')).json);
  assert.ok(w.messages[0].message && w.messages[0].line);
});

test('prune: optional per-module strCap is honoured', () => {
  const r = pruneForPrompt({ s: 'a'.repeat(900) }, { omitKeys: [], maxItems: 5, strCap: 1000 });
  assert.equal(JSON.parse(r.json).s.length, 900);
  assert.equal(r.truncated, false);
});

test('fixtures contain no identifying strings from their source sites', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('./fixtures/', import.meta.url);
  const banned = [
    'towertech', 'tower tech', 'tower-security', 'tower security', 'azeem', 'aismart', 'smartclients', 'usman',
    'fhss', 'sheba', 'takhleeq', 'ruxitagent', 'pegasus', 'kinsta', 'ucp', 'zerocarbon', 'flypgs', 'nrpl',
    'schatoff', '1947421902202757', '669009296637097', 'gtm-n3ggxc8', 'gtm-w9f7s27', 'g-k85y27lyc6',
    'g-slb6jn8tqe', 'aw-497071810', 'aw-871522718',
    'ahmed jamal', 'rehan', 'hadaf', 'packages limited', 'canadian solar', 'leicester', '.pk/', '.pk"', 'examplesitepk',
    'cnn academy', 'huawei', 'sigenergy', 'goodwe', 'jauharabad', 'interloop', 'sapphire', 'al-khair',
    '+92', 'pk%2f', '"pk"', 'khayaban', 'cnn', 'mianamer', 'qs-ranking', '.pk', 'cnn-academy',
  ];
  const bannedWord = /\boric\b/;
  // File names / slugs in URL-like strings must not carry news, people or programme wording.
  const bannedInUrl = /(qs-ranking|senior-leadership|art-jam|pharmacys|achievement|women-in|cnn|mianamer|oric\b)/;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 13);
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8').toLowerCase();
    for (const b of banned) assert.ok(!text.includes(b), `${f} contains ${b}`);
    // Every alt value (HTML attribute or JSON key) must be a neutral placeholder.
    assert.ok(!bannedWord.test(text), `${f} contains oric`);
    for (const u of text.match(/https?:\/\/[^"'\s<>)\\]+/g) || []) {
      assert.ok(!bannedInUrl.test(u), `${f} has identifying URL ${u}`);
    }
    const allowedAlt = new Set(['', 'Client Logo', 'Example - Example University']);
    const alts = [...text.matchAll(/alt=\\?["']([^"'\\]*)/g)].map((m) => m[1]);
    alts.push(...[...text.matchAll(/"alt": "([^"]*)"/g)].map((m) => m[1]));
    const allowedLower = new Set([...allowedAlt].map((a) => a.toLowerCase()));
    for (const a of alts) assert.ok(allowedLower.has(a), `${f} has non-placeholder alt: ${a}`);
  }
});

test('truncated: dropping only omitKeys is not a lossy cut', () => {
  const r = pruneForPrompt({ keep: 1, html: '<p>x</p>', nested: { html: 'y', a: 2 } }, mod());
  assert.equal(r.truncated, false);
  assert.deepEqual(JSON.parse(r.json), { keep: 1, nested: { a: 2 } });
});

test('truncated: lossy cuts are flagged', () => {
  assert.equal(pruneForPrompt({ l: [1, 2, 3, 4, 5, 6] }, mod()).truncated, true);
  assert.equal(pruneForPrompt({ s: 'a'.repeat(501) }, mod()).truncated, true);
  const wide = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i]));
  assert.equal(pruneForPrompt(wide, mod()).truncated, true);
  let deep = { v: 1 };
  for (let i = 0; i < 20; i++) deep = { d: deep };
  assert.equal(pruneForPrompt(deep, mod()).truncated, true);
  const cyc = { a: 1 }; cyc.self = cyc;
  assert.equal(pruneForPrompt(cyc, mod()).truncated, true);
});

test('truncated: omit-only fixtures report false', async () => {
  const { readFileSync } = await import('node:fs');
  for (const [id, file] of [['eeat', 'eeat.local.json'], ['robots', 'robots.local.json'], ['crawl', 'crawl.local.json']]) {
    const raw = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'));
    assert.equal(pruneForPrompt(raw, getModule(id)).truncated, false, id);
  }
});
