/**
 * Deterministic, AI-free page checks for AI readiness (used by /api/geo/ai-compatibility).
 * Pure functions: no network, no randomness. Every result is MEASURED (observed fact) or CALCULATED (rule over facts).
 * robots evaluation reuses parseRobots / isAllowedByRobots from sync-crawl-fetch.js (injected so tests need no network).
 */

export const AI_CRAWLER_TOKENS = ['GPTBot', 'ChatGPT-User', 'OAI-SearchBot', 'ClaudeBot', 'anthropic-ai', 'PerplexityBot', 'Google-Extended', 'CCBot'];

const decode = (v) => String(v || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ');
const stripTags = (v) => decode(String(v || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function attr(tag, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? '') : '';
}

function jsonLdTypes(html) {
  const types = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (node) => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node !== 'object') return;
        const t = node['@type'];
        if (t) (Array.isArray(t) ? t : [t]).forEach((x) => types.push(String(x)));
        Object.values(node).forEach((v) => { if (v && typeof v === 'object') walk(v); });
      };
      walk(JSON.parse(m[1].trim()));
    } catch { types.push('(invalid JSON-LD)'); }
  }
  return types;
}

export function extractPageFacts(html) {
  const source = String(html || '');
  const title = stripTags(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1] || '');
  let description = '';
  for (const m of source.matchAll(/<meta\b[^>]*>/gi)) {
    if (attr(m[0], 'name').toLowerCase() === 'description') { description = attr(m[0], 'content').trim(); break; }
  }
  const headings = [...source.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => ({ level: Number(m[1]), text: stripTags(m[2]) })).filter((h) => h.text);
  const ld = jsonLdTypes(source);
  const microdata = [...source.matchAll(/\sitemtype\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].split('/').pop());
  const body = source.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<head\b[\s\S]*?<\/head>/i, ' ');
  const text = stripTags(body);
  const questionHeadings = headings.filter((h) => h.level >= 2 && /\?\s*$/.test(h.text)).length;
  const details = (source.match(/<details\b/gi) || []).length;
  return {
    title, description, headings, ldTypes: ld, microdataTypes: microdata,
    textLength: text.length, htmlLength: source.length, wordCount: text ? text.split(/\s+/).length : 0,
    questionHeadings, details,
    hasFaqSchema: ld.some((t) => /^(FAQPage|QAPage|Question)$/i.test(t)),
  };
}

function headingIssues(headings) {
  const issues = [];
  const h1 = headings.filter((h) => h.level === 1).length;
  if (h1 === 0) issues.push('no H1');
  if (h1 > 1) issues.push(`${h1} H1 headings`);
  let prev = 0;
  for (const h of headings) {
    if (prev && h.level > prev + 1) { issues.push(`skips from H${prev} to H${h.level}`); break; }
    prev = h.level;
  }
  return issues;
}

const check = (id, name, passed, detail, provenance = 'MEASURED') => ({ id, name, passed, detail, provenance });

/**
 * @param {object} input { url, html, llms:{status,contentType,text}|null, robots:{status,text}|null }
 * @param {object} deps  { parseRobots, isAllowedByRobots }
 */
export function runDeterministicChecks({ url, html, llms, robots }, deps) {
  const facts = extractPageFacts(html);
  const checks = [];

  const ldAll = [...facts.ldTypes.filter((t) => t !== '(invalid JSON-LD)'), ...facts.microdataTypes];
  checks.push(check('structured_data', 'Structured data (Schema.org)', ldAll.length > 0,
    ldAll.length ? `Found: ${[...new Set(ldAll)].slice(0, 8).join(', ')}` : 'No JSON-LD or microdata types found in the HTML.'));

  const issues = headingIssues(facts.headings);
  checks.push(check('heading_structure', 'Heading structure', facts.headings.length > 0 && issues.length === 0,
    facts.headings.length === 0 ? 'No headings found.' : issues.length ? `${facts.headings.length} headings; ${issues.join(', ')}.` : `${facts.headings.length} headings, one H1, no skipped levels.`));

  const titleOk = facts.title.length >= 10 && facts.title.length <= 70;
  const descOk = facts.description.length >= 50 && facts.description.length <= 180;
  checks.push(check('title_meta', 'Title and meta description', titleOk && descOk,
    `Title ${facts.title ? `${facts.title.length} chars` : 'missing'} (10-70 expected); meta description ${facts.description ? `${facts.description.length} chars` : 'missing'} (50-180 expected).`));

  const ratio = facts.htmlLength ? facts.textLength / facts.htmlLength : 0;
  checks.push(check('text_ratio', 'Text-to-HTML ratio', ratio >= 0.1,
    `${(ratio * 100).toFixed(1)}% of the HTML is visible text (10% or more passes). Rendered by JavaScript text is not counted.`, 'CALCULATED'));

  if (llms) {
    const isText = llms.status >= 200 && llms.status < 300 && !/html/i.test(llms.contentType || '') && String(llms.text || '').trim().length > 0;
    checks.push(check('llms_txt', 'llms.txt reachable', isText, isText ? `/llms.txt returned HTTP ${llms.status}.` : `/llms.txt not found as a text file (HTTP ${llms.status}).`));
  } else {
    checks.push(check('llms_txt', 'llms.txt reachable', null, '/llms.txt could not be fetched.'));
  }

  let crawlerDetail = [];
  if (robots) {
    let path = '/';
    try { const u = new URL(url); path = `${u.pathname}${u.search}`; } catch { /* keep / */ }
    if (robots.status >= 200 && robots.status < 300) {
      crawlerDetail = AI_CRAWLER_TOKENS.map((token) => ({ token, allowed: deps.isAllowedByRobots(path, deps.parseRobots(robots.text, token)) }));
    } else if (robots.status === 404 || robots.status === 410) {
      crawlerDetail = AI_CRAWLER_TOKENS.map((token) => ({ token, allowed: true }));
    }
  }
  if (crawlerDetail.length) {
    const blocked = crawlerDetail.filter((c) => !c.allowed).map((c) => c.token);
    checks.push(check('robots_ai', 'robots.txt allows AI crawlers', blocked.length === 0,
      blocked.length ? `Blocked for: ${blocked.join(', ')}.` : `All ${AI_CRAWLER_TOKENS.length} checked AI crawlers are allowed for this path.`));
  } else {
    checks.push(check('robots_ai', 'robots.txt allows AI crawlers', null, 'robots.txt could not be evaluated.'));
  }

  const qa = facts.hasFaqSchema || facts.questionHeadings >= 2 || facts.details >= 2;
  checks.push(check('qa_markup', 'Answerable Q&A / FAQ markup', qa,
    facts.hasFaqSchema ? 'FAQPage/QAPage structured data present.' : `${facts.questionHeadings} question headings, ${facts.details} <details> blocks.`));

  const evaluated = checks.filter((c) => c.passed !== null);
  const passed = evaluated.filter((c) => c.passed).length;
  return {
    checks, passed, total: checks.length, evaluated: evaluated.length,
    score: evaluated.length ? Math.round((passed / evaluated.length) * 100) : null,
    facts: { title: facts.title, wordCount: facts.wordCount, headingCount: facts.headings.length },
    provenance: 'CALCULATED',
  };
}
