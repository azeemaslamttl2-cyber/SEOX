/**
 * Safe single-page fetcher + robots/pattern helpers for the server-side crawler.
 * Every redirect hop is re-validated (SSRF); bodies are size-capped; errors are
 * coded and carry fixed, sanitised messages (never raw upstream text).
 */
import dns from 'node:dns/promises';
import { fetchPublicHttpUrl, parsePublicHttpUrl, resolvePublicRedirect, isBlockedFetchHostname } from './url-security.js';
import { parseCrawlText } from '../_handlers/crawler-fetch.js';

export const SEOX_UA = 'SEOXBot/1.0 (+https://seox.local/crawler; compatible; site-audit)';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TEXT_TYPES = ['text/', 'application/json', 'application/javascript', 'application/xml', 'application/xhtml+xml', 'application/rss+xml', 'application/atom+xml'];
const MESSAGES = {
  SSRF_BLOCKED: 'URL is not a public http(s) address',
  TIMEOUT: 'Request timed out',
  TOO_MANY_REDIRECTS: 'Too many redirects',
  FETCH_FAILED: 'Request failed'
};

function codedError(code) {
  const err = new Error(MESSAGES[code]);
  err.code = code;
  return err;
}

const isTextType = (ct) => TEXT_TYPES.some((t) => String(ct || '').toLowerCase().includes(t));

// ---------- patterns ----------

function globToRegExp(glob) {
  const escaped = String(glob).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

/** Glob (`*` only) match against path+query and the full URL. Exclude wins; empty include allows all. */
export function matchesPatterns(url, includePatterns = [], excludePatterns = []) {
  let targets;
  try {
    const u = new URL(url);
    targets = [u.pathname + u.search, u.toString()];
  } catch {
    return false;
  }
  const hit = (patterns) => (patterns || []).filter(Boolean).some((p) => {
    const re = globToRegExp(p);
    return targets.some((t) => re.test(t));
  });
  if (hit(excludePatterns)) return false;
  const inc = (includePatterns || []).filter(Boolean);
  return inc.length === 0 || hit(inc);
}

// ---------- robots ----------

export function parseRobots(text, userAgent = SEOX_UA) {
  const token = String(userAgent).split(/[\s/]/)[0].toLowerCase();
  const groups = [];
  const sitemaps = [];
  let current = null;
  let lastWasAgent = false;

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'sitemap') {
      try { sitemaps.push(new URL(value).toString()); } catch { /* ignore invalid */ }
      continue;
    }
    if (field === 'user-agent') {
      if (!lastWasAgent || !current) {
        current = { agents: [], disallow: [], allow: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === 'disallow' && value) current.disallow.push(value);
    else if (field === 'allow' && value) current.allow.push(value);
    else if (field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }

  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && (token.includes(a) || a.includes(token))));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'));
  const delays = chosen.map((g) => g.crawlDelay).filter((d) => d != null);
  return {
    disallow: chosen.flatMap((g) => g.disallow),
    allow: chosen.flatMap((g) => g.allow),
    sitemaps: [...new Set(sitemaps)],
    crawlDelayMs: delays.length ? Math.round(Math.max(...delays) * 1000) : null
  };
}

function robotsPatternToRegExp(pattern) {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = body.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}${anchored ? '$' : ''}`);
}

/** Longest matching rule wins; ties go to Allow. `path` should include the query string. */
export function isAllowedByRobots(path, rules = {}) {
  const longest = (list) => (list || []).reduce((best, p) => (robotsPatternToRegExp(p).test(path) ? Math.max(best, p.length) : best), -1);
  const d = longest(rules.disallow);
  if (d < 0) return true;
  return longest(rules.allow) >= d;
}

// ---------- fetch ----------

async function readCapped(response, maxBytes) {
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      chunks.push(value);
      if (total > maxBytes) { truncated = true; try { await reader.cancel(); } catch { /* ignore */ } break; }
    }
    const buf = Buffer.concat(chunks);
    return { text: buf.subarray(0, maxBytes).toString('utf8'), bytes: Math.min(buf.length, maxBytes), truncated };
  }
  const buf = typeof response.arrayBuffer === 'function'
    ? Buffer.from(await response.arrayBuffer())
    : Buffer.from(String(await response.text()), 'utf8');
  const truncated = buf.length > maxBytes;
  const cut = buf.subarray(0, maxBytes);
  return { text: cut.toString('utf8'), bytes: cut.length, truncated };
}

async function assertPublicDns(url, lookupImpl) {
  const host = url.hostname;
  if (/^[\d.]+$/.test(host) || host.includes(':')) return; // IP literal: already validated
  let addrs;
  try {
    addrs = await lookupImpl(host, { all: true, family: 4 });
  } catch {
    throw codedError('FETCH_FAILED');
  }
  if (!addrs || !addrs.length) throw codedError('FETCH_FAILED');
  if (addrs.some((a) => isBlockedFetchHostname(a.address))) throw codedError('SSRF_BLOCKED');
}

const defaultFetch = (url, init) => fetchPublicHttpUrl(url, { ...init, maxRedirects: 0 });

export async function fetchPage(url, {
  timeoutMs = 15000,
  userAgent = SEOX_UA,
  maxBytes = 2_000_000,
  maxRedirects = 5,
  fetchImpl,
  lookupImpl = dns.lookup
} = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const validate = (value, hop) => {
    try {
      return hop ? resolvePublicRedirect(value.location, value.base) : parsePublicHttpUrl(value);
    } catch {
      throw codedError('SSRF_BLOCKED');
    }
  };

  try {
    let current = validate(url, false);
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (!fetchImpl) await assertPublicDns(current, lookupImpl);
      const response = await (fetchImpl || defaultFetch)(current.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': userAgent,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5'
        }
      });
      const location = response.headers?.get?.('location');
      if (REDIRECT_STATUSES.has(response.status) && location) {
        if (hop >= maxRedirects) throw codedError('TOO_MANY_REDIRECTS');
        current = validate({ location, base: current }, true);
        continue;
      }

      const contentType = response.headers?.get?.('content-type') || 'unknown';
      let text = '';
      let bytes = 0;
      let truncated = false;
      if (isTextType(contentType)) {
        ({ text, bytes, truncated } = await readCapped(response, maxBytes));
      } else {
        bytes = Number(response.headers?.get?.('content-length')) || 0;
        try { await response.body?.cancel?.(); } catch { /* ignore */ }
      }
      const finalUrl = current.toString();
      return {
        url,
        finalUrl,
        status: response.status,
        contentType,
        sizeKb: Math.round((bytes / 1024) * 10) / 10,
        loadMs: Date.now() - started,
        xRobotsTag: response.headers?.get?.('x-robots-tag') || '',
        truncated,
        text,
        parsed: parseCrawlText(text, contentType, finalUrl)
      };
    }
    throw codedError('TOO_MANY_REDIRECTS');
  } catch (error) {
    if (error?.code && MESSAGES[error.code]) throw error;
    if (error?.name === 'AbortError' || controller.signal.aborted) throw codedError('TIMEOUT');
    throw codedError('FETCH_FAILED');
  } finally {
    clearTimeout(timer);
  }
}
