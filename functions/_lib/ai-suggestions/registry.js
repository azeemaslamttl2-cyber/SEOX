// Module registry for AI suggestions. Shared by backend and browser bundle:
// keep free of Node-only imports.

const OMIT = ['html', 'rawHtml', 'body', 'resources', 'allResources', 'urls'];

const row = (id, toolKey, category, categoryLabel, slug, label, description, promptFocus) => ({
  id, category, categoryLabel, label, description, toolKey,
  pagePath: `/tech-seo/${slug}`,
  promptFocus,
  omitKeys: OMIT,
  maxItems: 25,
});

const T = ['technical', 'Technical SEO'];
const S = ['search-console', 'Search Console'];
const C = ['content-links', 'Content & Links'];

export const MODULES = [
  row('eeat', 'eeat', ...T, 'eeat', 'EEAT', 'Experience, expertise, authority and trust signals',
    'Assess experience, expertise, authority and trust signals on the site. Do not claim these are direct ranking factors.'),
  row('semantic', 'semantic', ...T, 'semantic', 'Semantic SEO', 'Semantic structure and topical coverage',
    'Assess semantic structure, entity/topic coverage and markup quality, and recommend improvements.'),
  row('robots', 'robots', ...T, 'robots', 'Robots', 'robots.txt and crawl directives',
    'Assess robots.txt rules, sitemap references and crawl directives for blocking or misconfiguration issues.'),
  row('crawl', 'crawlOptimization', ...T, 'crawl', 'Crawl Optimization', 'Crawl efficiency and site structure',
    'Assess crawl efficiency: redirects, depth, orphan or wasted-crawl URLs, and internal linking.'),
  row('speed', 'speed', ...T, 'speed', 'Speed', 'Core Web Vitals and performance',
    'Assess Core Web Vitals and the optimisation checks reported, prioritising fixes by impact.'),
  row('w3c', 'w3c-validation', ...T, 'w3c', 'W3C Validation', 'HTML/CSS validation errors',
    'Assess HTML/CSS validation errors and warnings, prioritising those that affect SEO or rendering.'),
  row('gsc', 'gsc', ...S, 'gsc-audit', 'Google Search Console', 'Clicks, impressions, CTR, position and indexing',
    'Assess clicks, impressions, CTR, average position and indexing status. Use only figures present in the data; never invent numbers.'),
  row('bing', 'bing', ...S, 'bing', 'Bing Webmaster', 'Bing search performance and indexing',
    'Assess Bing search performance and indexing data. Use only figures present in the data; never invent numbers.'),
  row('backlinks', 'backlinks', ...C, 'backlinks', 'Backlinks', 'Backlink profile quality',
    'Assess backlink profile quality, referring domains, anchor text distribution and risky links.'),
  row('duplicate', 'duplicate', ...C, 'duplicate', 'Duplicate Content', 'Duplicate and near-duplicate content',
    'Assess duplicate and near-duplicate content and recommend canonicalisation or consolidation.'),
  row('plagiarism', 'plagiarism', ...C, 'plagiarism', 'Plagiarism', 'Copied content detection',
    'Assess copied-content findings and recommend rewriting or attribution where needed.'),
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

function prune(value, omit, maxItems, strCap, flag) {
  if (typeof value === 'string') {
    if (value.length > strCap) { flag.t = true; return value.slice(0, strCap) + '…'; }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > maxItems) flag.t = true;
    return value.slice(0, maxItems).map((v) => prune(v, omit, maxItems, strCap, flag));
  }
  if (value && typeof value === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(value)) {
      if (omit.has(k)) { flag.t = true; continue; }
      o[k] = prune(v, omit, maxItems, strCap, flag);
    }
    return o;
  }
  return value;
}

export function pruneForPrompt(result, mod, maxChars = 24000) {
  const omit = new Set(mod?.omitKeys || []);
  let items = mod?.maxItems ?? 25;
  let strCap = STR_CAP;
  for (;;) {
    const flag = { t: false };
    const json = JSON.stringify(prune(result, omit, items, strCap, flag)) ?? 'null';
    if (json.length <= maxChars) {
      return { json, truncated: flag.t || items < (mod?.maxItems ?? 25) || strCap < STR_CAP };
    }
    if (items > 1) items = Math.max(1, Math.floor(items / 2));
    else if (strCap > 20) strCap = Math.max(20, Math.floor(strCap / 2));
    else {
      const j = JSON.stringify({ truncated: true, preview: json.slice(0, Math.max(0, maxChars - 40)) });
      return { json: j.slice(0, maxChars), truncated: true };
    }
  }
}
