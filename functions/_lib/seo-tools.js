const URL_EDITOR_OPERATIONS = new Set(['trim', 'params', 'dupes', 'serp', 'hash', 'amp', 'tld']);
const BOT_USER_AGENTS = {
  Googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  Bingbot: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  Facebook: 'facebookexternalhit/1.1',
  Twitter: 'Twitterbot/1.0',
  Baidu: 'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/bot.html)',
  Yandex: 'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
  DuckDuckGo: 'DuckDuckBot/1.0; (+http://duckduckgo.com/duckduckbot.html)',
  'GPTBot (OpenAI)': 'Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)',
};
const SEARCH_BOTS = ['Googlebot', 'Google Images', 'Google Mobile', 'Google AdsBot', 'Google Media Partners', 'Bingbot', 'DuckDuckBot', 'YandexBot'];
const SOCIAL_BOTS = ['Facebook', 'Instagram', 'WhatsApp', 'Telegram', 'Twitter', 'LinkedIn', 'Pinterest', 'Discord'];
const DUP_RULES = {
  json: ['Block JSON API', '/?rest_route='], search: ['Block Search URLs', '/?s='], params: ['Block Parameters', 'parameters'],
  feed: ['Block Feed URLs', 'etc.'], spam: ['Block Spam Directories', 'etc.'],
};
const WOO_RULES = {
  cart: ['Block Cart Page', '/cart/'], checkout: ['Block Checkout Page', '/checkout/'], account: ['Block My Account', '/my-account/'],
  login: ['Block Login Page', '/login/'], sort: ['Block Sorting Parameters', '&add-to-cart='],
};

function invalid(message) { const error = new Error(message); error.status = 400; throw error; }
function requireText(value, field = 'text') {
  if (typeof value !== 'string') invalid(`${field} is required and must be a string.`);
  return value;
}
function linesFromText(text) { return text.split('\n').map((line) => line.trim()).filter(Boolean); }

export function editUrls(input) {
  const text = requireText(input.text);
  const operation = String(input.operation || input.op || '').trim().toLowerCase();
  if (!URL_EDITOR_OPERATIONS.has(operation)) invalid(`operation must be one of: ${[...URL_EDITOR_OPERATIONS].join(', ')}.`);
  const lines = linesFromText(text);
  let result;
  switch (operation) {
    case 'trim': result = lines.map((url) => { try { return new URL(url).origin; } catch { return url; } }); break;
    case 'params': result = lines.map((url) => url.split('?')[0]); break;
    case 'dupes': result = [...new Set(lines)]; break;
    case 'serp': result = lines.map((url) => url.replace(/[?&](utm_[^=]+|gclid|fbclid)=[^&]*/g, '')); break;
    case 'hash': result = lines.filter((url) => !url.includes('#')); break;
    case 'amp': result = lines.filter((url) => !url.includes('&')); break;
    case 'tld': result = lines.map((url) => { try { return new URL(url).hostname.split('.').slice(-1)[0]; } catch { return url; } }); break;
    default: result = lines;
  }
  return { operation, input: text, result, text: result.join('\n'), inputLineCount: lines.length, outputLineCount: result.length };
}

export function estimateDaPa() {
  // The old implementation hashed the hostname into DA/PA/spam. Removed: use /api/seo-tools/da-pa-checker
  // (functions/_lib/domain-authority.js), which returns Open PageRank / DataForSEO Rank or UNAVAILABLE.
  const error = new Error('DA/PA estimation was removed. Use /api/seo-tools/da-pa-checker (Open PageRank / DataForSEO Rank).');
  error.status = 410;
  throw error;
}

// robots.txt product tokens (parseRobots matches on the first UA token, not the full browser-style string).
const BOT_ROBOTS_TOKENS = {
  Googlebot: 'Googlebot', Bingbot: 'bingbot', Facebook: 'facebookexternalhit', Twitter: 'Twitterbot',
  Baidu: 'Baiduspider', Yandex: 'YandexBot', DuckDuckGo: 'DuckDuckBot', 'GPTBot (OpenAI)': 'GPTBot',
};
const BOT_VIEW_NOTE = 'The user-agent is simulated from this server (the request does not come from the real bot network) and JavaScript is not rendered, so the page is shown as raw HTML.';

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ');
}
function stripTagsText(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function attrOf(tag, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '') : '';
}
function metaContent(html, name) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (attrOf(m[0], 'name').toLowerCase() === name) return attrOf(m[0], 'content').trim();
  }
  return '';
}

/** Pure HTML summary used by the Bot Viewer (title, meta, canonical, robots, H1s, word count). */
export function summariseBotHtml(html) {
  const source = String(html || '');
  const title = stripTagsText(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1] || '');
  let canonical = '';
  for (const m of source.matchAll(/<link\b[^>]*>/gi)) {
    if (attrOf(m[0], 'rel').toLowerCase().split(/\s+/).includes('canonical')) { canonical = attrOf(m[0], 'href').trim(); break; }
  }
  const h1s = [...source.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => stripTagsText(m[1])).filter(Boolean).slice(0, 20);
  const body = source.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<head\b[\s\S]*?<\/head>/i, ' ');
  const wordCount = stripTagsText(body).split(/\s+/).filter(Boolean).length;
  return { title, metaDescription: metaContent(source, 'description'), canonical, metaRobots: metaContent(source, 'robots'), h1s, wordCount };
}

/**
 * Real server-side "view as bot": one SSRF-safe fetch with the bot's user-agent plus a robots.txt verdict.
 * `deps` lets tests inject fetchPage/parseRobots/isAllowedByRobots; server code loads sync-crawl-fetch lazily
 * so this module stays importable from the browser bundle (BulkDaPaChecker imports estimateDaPa from here).
 * Failure => throws a 502 error (UNAVAILABLE); never returns stub values.
 */
export async function viewAsBot(input, deps = {}) {
  const url = requireText(input?.url, 'url').trim();
  if (!url) invalid('url is required.');
  const bot = String(input.bot || input.selectedBot || 'Googlebot');
  if (!Object.prototype.hasOwnProperty.call(BOT_USER_AGENTS, bot)) invalid('Unsupported bot.');
  let target;
  try { target = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`); } catch { invalid('url must be a valid HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(target.protocol)) invalid('url must be a valid HTTP or HTTPS URL.');
  const userAgent = BOT_USER_AGENTS[bot];
  const mod = deps.fetchPage ? null : await import('./sync-crawl-fetch.js');
  const fetchPage = deps.fetchPage || mod.fetchPage;
  const parseRobots = deps.parseRobots || mod.parseRobots;
  const isAllowedByRobots = deps.isAllowedByRobots || mod.isAllowedByRobots;
  const now = deps.now || (() => new Date());

  let page;
  try {
    page = await fetchPage(target.toString(), { userAgent, timeoutMs: 15000, maxBytes: 2_000_000 });
  } catch (error) {
    const failure = new Error(`Page could not be fetched as ${bot}: ${error?.message || 'fetch failed'}`);
    failure.status = 502;
    failure.provenance = 'UNAVAILABLE';
    throw failure;
  }
  const fetchedAt = now().toISOString();

  // robots.txt verdict for the REQUESTED path (the verdict never blocks the single page fetch above).
  let robots = { decision: 'unknown', allowed: null, robotsUrl: `${target.origin}/robots.txt`, reason: 'robots.txt could not be fetched.' };
  try {
    const r = await fetchPage(robots.robotsUrl, { userAgent, timeoutMs: 10000, maxBytes: 500_000 });
    if (r.status === 404 || r.status === 410) {
      robots = { ...robots, decision: 'allowed', allowed: true, reason: `No robots.txt (HTTP ${r.status}); everything is allowed by default.`, httpStatus: r.status };
    } else if (r.status >= 200 && r.status < 300) {
      const rules = parseRobots(r.text, BOT_ROBOTS_TOKENS[bot] || bot);
      const allowed = isAllowedByRobots(`${target.pathname}${target.search}`, rules);
      robots = {
        ...robots, decision: allowed ? 'allowed' : 'blocked', allowed, httpStatus: r.status,
        reason: allowed ? `robots.txt allows ${bot} to crawl this path.` : `robots.txt disallows ${bot} from crawling this path.`,
        matchedRules: { disallow: rules.disallow.slice(0, 50), allow: rules.allow.slice(0, 50) },
      };
    } else {
      robots = { ...robots, httpStatus: r.status, reason: `robots.txt returned HTTP ${r.status}; verdict unknown.` };
    }
  } catch (error) {
    robots = { ...robots, reason: `robots.txt could not be fetched: ${error?.message || 'fetch failed'}` };
  }

  const isHtml = /html/i.test(page.contentType || '');
  const summary = isHtml ? summariseBotHtml(page.text) : { title: '', metaDescription: '', canonical: '', metaRobots: '', h1s: [], wordCount: 0 };
  return {
    bot, url: target.toString(), requestedUrl: url, finalUrl: page.finalUrl, redirected: page.finalUrl !== target.toString(),
    userAgent, status: page.status,
    headers: { contentType: page.contentType || '', xRobotsTag: page.xRobotsTag || '', sizeKb: page.sizeKb, truncated: !!page.truncated },
    title: summary.title, meta: summary.metaDescription, metaDescription: summary.metaDescription,
    canonical: summary.canonical, metaRobots: summary.metaRobots, h1s: summary.h1s, wordCount: summary.wordCount,
    htmlParsed: isHtml, robots, loadMs: page.loadMs, fetchedAt,
    provenance: 'MEASURED', note: BOT_VIEW_NOTE, schema_version: 2,
  };
}

export function generateRobots(input = {}) {
  const wp = String(input.wp || 'none');
  if (!['none', 'basic', 'advanced'].includes(wp)) invalid('wp must be none, basic, or advanced.');
  const dup = input.dup && typeof input.dup === 'object' ? input.dup : {};
  const woo = input.woo && typeof input.woo === 'object' ? input.woo : {};
  const search = input.search && typeof input.search === 'object' ? input.search : {};
  const social = input.social && typeof input.social === 'object' ? input.social : {};
  const out = ['# robots.txt generated by PGC'];
  if (wp !== 'none') {
    out.push('\n# WordPress defaults', 'User-agent: *', 'Disallow: /wp-admin/', 'Allow: /wp-admin/admin-ajax.php');
    if (wp === 'advanced') out.push('Disallow: /wp-content/plugins/', 'Disallow: /readme.html');
  }
  Object.entries(dup).filter(([, value]) => value).forEach(([key]) => { const rule = DUP_RULES[key]; if (rule) out.push(`\n# ${rule[0]}`, `Disallow: ${rule[1]}`); });
  Object.entries(woo).filter(([, value]) => value).forEach(([key]) => { const rule = WOO_RULES[key]; if (rule) out.push(`\n# ${rule[0]}`, `Disallow: ${rule[1]}`); });
  [...SEARCH_BOTS, ...SOCIAL_BOTS].forEach((bot) => { const value = search[bot] || social[bot]; if (value && value !== 'off') out.push(`\nUser-agent: ${bot}`, `${value === 'allow' ? 'Allow' : 'Disallow'}: /`); });
  if (input.sitemap) out.push(`\nSitemap: ${input.sitemap}`);
  if (input.newsSitemap) out.push(`Sitemap: ${input.newsSitemap}`);
  return { robots: out.join('\n') };
}

export { BOT_USER_AGENTS, SEARCH_BOTS, SOCIAL_BOTS };
