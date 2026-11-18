// Module registry for AI suggestions. Shared by backend and browser bundle:
// keep free of Node-only imports.

// Keys dropped at any depth before a result is sent to the model. Every module
// drops raw markup; the per-module lists below add that module's bulky,
// low-signal or duplicated fields (tuned against saved-result fixtures).
const BASE_OMIT = ['html', 'rawHtml', 'body'];

const row = (id, toolKey, category, categoryLabel, slug, label, description, promptFocus, tune = {}) => ({
  id, category, categoryLabel, label, description, toolKey,
  pagePath: tune.pagePath || `/tech-seo/${slug}`,
  promptFocus,
  omitKeys: [...BASE_OMIT, ...(tune.omit || [])],
  maxItems: tune.maxItems ?? 25,
  ...(tune.strCap ? { strCap: tune.strCap } : {}),
});

const T = ['technical', 'Technical SEO'];
const S = ['search-console', 'Search Console'];
const C = ['content-links', 'Content & Links'];
const P = ['on-page', 'On-Page SEO'];
const O = ['off-page', 'Off-Page SEO'];

export const MODULES = [
  row('eeat', 'eeat', ...T, 'eeat', 'EEAT', 'Experience, expertise, authority and trust signals',
    'Assess the EEAT score, the failed and passed checks per section (authority, schema, content, trust) and what is left for manual review. Present these as experience, expertise, authority and trust signals, not direct ranking factors.',
    { maxItems: 30 }),
  row('semantic', 'semantic', ...T, 'semantic', 'Semantic SEO', 'Semantic structure and topical coverage',
    'Assess the semantic and SEO scores, target keyword placement (title, meta, headings, alt, URL), heading hierarchy, detected entities, on-page SEO criteria and performance checks, then recommend improvements. Lists such as images and headings may be a sample.',
    { omit: ['plainText', 'hyperlinks', 'keywordCloud', 'keywordOccurrences', 'chartData', 'wikiUrl', 'color'], maxItems: 30 }),
  row('robots', 'robots', ...T, 'robots', 'Robots', 'robots.txt and crawl directives',
    'Assess the robots.txt checks (accessibility, blocked paths, crawler access, sitemap declarations) and the robots.txt content itself for blocking or misconfiguration issues. The content may be shortened.',
    { strCap: 3000 }),
  row('crawl', 'crawlOptimization', ...T, 'crawl', 'Crawl Optimization', 'Crawl efficiency and site structure',
    'Assess the crawl-optimisation checks by section and priority (unnecessary metadata, wasted code and requests that waste crawl budget) and the page source size. Recommend the high-priority fixes first.'),
  row('speed', 'speed', ...T, 'speed', 'Speed', 'Core Web Vitals and performance',
    'Assess Core Web Vitals (LCP, FCP, CLS, TBT, Speed Index, TTFB), mobile and desktop scores, the optimisation checks per section and the problematic resources, prioritising fixes by impact.',
    { omit: ['problems', 'resourceDetails', 'cdnExamples'], maxItems: 15 }),
  row('w3c', 'w3c-validation', ...T, 'w3c', 'W3C Validation', 'HTML/CSS validation errors',
    'Assess the validation error and warning totals and the reported messages (type, message, line), grouping repeated messages and prioritising those that affect SEO or rendering. The message list may be a sample.',
    { omit: ['source', 'extract', 'location', 'validator'], maxItems: 60 }),
  row('gsc', 'gsc', ...S, 'gsc-audit', 'Google Search Console', 'Clicks, impressions, CTR, position and indexing',
    'Assess clicks, impressions, CTR and average position, top queries and pages, quick-win queries, high-potential, declining, dead and rising pages, and indexing issues. Use only figures present in the data; never invent numbers.',
    { omit: ['chartData', 'positionTotal', 'count', 'key'], maxItems: 15 }),
  row('backlinks', 'backlinks', ...C, 'backlinks', 'Backlinks', 'Backlink profile quality',
    'Assess the imported backlink rows (domain, TLD, DR, country, backlink count, traffic) against the enabled quality checks and niche keywords for spammy, foreign, low-quality or irrelevant referring domains. Only a sample of rows is shown; do not infer totals.',
    { omit: ['pasteInput', 'sourceUrl', 'id', 'updatedAt'], maxItems: 40 }),
  row('duplicate', 'duplicate', ...C, 'duplicate', 'Duplicate Content', 'Duplicate and near-duplicate content',
    'Assess the duplicate-content summary (unique, common and duplicate percentages, pages with duplicates) and per-page word and match statistics, then recommend canonicalisation or consolidation. Page lists may be a sample.',
    { omit: ['text', 'discoveredUrls'], maxItems: 20 }),
  row('plagiarism', 'plagiarism', ...C, 'plagiarism', 'Plagiarism', 'Copied content detection',
    'Assess the unique score, phrases checked versus phrases with matches, and the matching sources (domain, match score, snippets), then recommend rewriting or attribution where needed. Any scan warning means the check may be incomplete.',
    { omit: ['sourceText'], maxItems: 15 }),
  // The On-Page Analyzer saves its result as project_data.onPageAnalysis (read through the legacy project_data fallback).
  row('onpage', 'onPageAnalysis', ...P, 'analyzer', 'On-Page Analyzer', 'Keyword, title, headings, URL, images, schema and content depth of one page',
    'Assess the on-page score and the pass/fail checks per section (primary keyword placement, title tag, H1, URL structure, core SEO factors, image SEO, advanced on-page, schema markup, content depth) for the single analysed URL and its primary keyword. Prioritise the failed checks by likely SEO impact and give concrete fixes (target lengths, tags to add, wording direction). The result covers one page only, so do not generalise to the whole site, and never promise ranking changes.',
    { pagePath: '/on-page/analyzer', omit: ['icon', 'hasDetails', 'detailTitle', 'metaTags', 'pageSource', 'manual', 'analyzedAt'], maxItems: 30 }),
  // Off-Page tools keep no result of their own; they save a compact summary of the last run (src/lib/offPageSnapshots.js).
  // Expired Domain Finder is deliberately not registered: its availability results are not real yet.
  row('backlink-cleaner', 'backlinkCleanerAnalysis', ...O, 'backlink-cleaner', 'Backlink Cleaner', 'Toxic, low-authority and broken backlinks in an uploaded list',
    'Assess the backlink-cleaning summary: total, clean and flagged links, average DR, the issue breakdown (spammy TLDs, adult or gambling, low authority, HTTP errors), the TLD and DR distributions and the flagged sample rows. Recommend which kinds of links to remove or disavow, which to keep, and what to verify by hand first. The flagged rows are a sample, so rely on the provided counts and never infer totals. A flag is a heuristic, not proof that a link is harmful: advise manual review before any disavow.',
    { pagePath: '/off-page/backlink-cleaner', omit: ['analyzedAt'], maxItems: 40 }),
  row('backlink-indexer', 'backlinkIndexerRun', ...O, 'backlink-indexer', 'Backlink Indexer', 'How backlinks were submitted for faster discovery',
    'Assess the indexing submission: how many URLs were submitted, invalid URLs, the ping services enabled versus available, whether an IndexNow key was provided, ping links generated and opened, and Google API submissions. Recommend improvements to the submission approach (fix invalid URLs, enable and configure services, supply an IndexNow key) and the wider factors that decide indexing (quality of the linking pages, internal links, sitemaps). The tool opens ping links in new tabs and cannot confirm that any URL was indexed, and pinging never guarantees indexing: say so, and never claim a URL is or is not indexed.',
    { pagePath: '/off-page/backlink-indexer', omit: ['analyzedAt'], maxItems: 30 }),
];

export const CATEGORIES = (() => {
  const out = [];
  for (const m of MODULES) {
    let c = out.find((x) => x.id === m.category);
    if (!c) { c = { id: m.category, label: m.categoryLabel, modules: [] }; out.push(c); }
    c.modules.push(m);
  }
  return out;
})();

export function getModule(id) {
  return MODULES.find((m) => m.id === id) || null;
}

const STR_CAP = 500;
const MAX_DEPTH = 12;
const MAX_KEYS = 50;

function prune(value, omit, maxItems, strCap, flag, depth, seen) {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') {
    if (value.length > strCap) { flag.t = true; return value.slice(0, strCap) + '\u2026'; }
    return value;
  }
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) { flag.t = true; return '[Circular]'; }
  if (depth >= MAX_DEPTH) { flag.t = true; return '[Truncated]'; }
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    if (value.length > maxItems) flag.t = true;
    out = value.slice(0, maxItems).map((v) => prune(v, omit, maxItems, strCap, flag, depth + 1, seen));
  } else {
    out = {};
    let n = 0;
    for (const k of Object.keys(value)) {
      if (omit.has(k)) continue;
      if (n >= MAX_KEYS) { flag.t = true; break; }
      n++;
      out[k] = prune(value[k], omit, maxItems, strCap, flag, depth + 1, seen);
    }
  }
  seen.delete(value);
  return out;
}

function stub(text, maxChars) {
  let len = Math.max(0, Math.min(text.length, maxChars));
  for (;;) {
    const j = JSON.stringify({ truncated: true, preview: text.slice(0, len) });
    if (j.length <= maxChars) return { json: j, truncated: true };
    if (len === 0) return { json: maxChars >= 2 ? '{}' : '0', truncated: true };
    len = Math.floor(len / 2);
  }
}

export function pruneForPrompt(result, mod, maxChars = 24000) {
  try {
    const omit = new Set(mod?.omitKeys || []);
    const base = mod?.maxItems ?? 25;
    let items = base;
    const capBase = mod?.strCap ?? STR_CAP;
    let strCap = capBase;
    for (;;) {
      const flag = { t: false };
      const json = JSON.stringify(prune(result, omit, items, strCap, flag, 0, new WeakSet())) ?? 'null';
      if (json.length <= maxChars) {
        return { json, truncated: flag.t || items < base || strCap < capBase };
      }
      if (items > 1) items = Math.max(1, Math.floor(items / 2));
      else if (strCap > 20) strCap = Math.max(20, Math.floor(strCap / 2));
      else return stub(json, maxChars);
    }
  } catch {
    return stub('[unserializable result]', maxChars);
  }
}
