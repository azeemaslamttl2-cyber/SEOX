/**
 * Safe single-page fetcher + robots/pattern helpers for the server-side crawler.
 *
 * Safety properties:
 *  - every hop is re-validated (scheme, host, port 80/443 only, no credentials);
 *  - DNS answers are validated at CONNECT time by a custom `lookup` (all
 *    addresses must be public) and the socket only ever connects to those
 *    validated addresses, so AAAA records and rebinding cannot reach private space;
 *  - bodies are size-capped and read under the same abort timer as the request;
 *  - wildcard matching is a linear, regex-free matcher with hard length/work caps;
 *  - errors are coded and carry fixed, sanitised messages (never upstream text).
 */
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { parsePublicHttpUrl, resolvePublicRedirect } from './url-security.js';
import { parseCrawlText } from '../_handlers/crawler-fetch.js';

export const SEOX_UA = 'SEOXBot/1.0 (+https://seox.local/crawler; compatible; site-audit)';

export const MAX_URL_LENGTH = 2048;
const MAX_RULES_PER_GROUP = 500;
const MAX_RULE_LENGTH = 500;
const MAX_STARS = 10;
const MAX_PATTERNS = 100;
const MATCH_WORK_LIMIT = 50_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TEXT_TYPES = ['text/', 'application/json', 'application/javascript', 'application/xml', 'application/xhtml+xml', 'application/rss+xml', 'application/atom+xml'];
const MESSAGES = {
  SSRF_BLOCKED: 'URL is not a public http(s) address',
  TIMEOUT: 'Request timed out',
  TOO_MANY_REDIRECTS: 'Too many redirects',
  FETCH_FAILED: 'Request failed'
};

function codedError(code, message) {
  const err = new Error(message || MESSAGES[code]);
  err.code = code;
  return err;
}

const isTextType = (ct) => TEXT_TYPES.some((t) => String(ct || '').toLowerCase().includes(t));
const isHtmlType = (ct) => /html/i.test(String(ct || ''));

// ---------- linear wildcard matching ----------

const OVER_BUDGET = Symbol('over-budget');

/** Full match of `pattern` (only `*` is special) against `text`, iterative two-pointer, no RegExp. */
function wildFullMatch(pattern, text, work) {
  let pi = 0;
  let ti = 0;
  let star = -1;
  let mark = 0;
  while (ti < text.length) {
    work.left -= 1;
    if (work.left < 0) throw OVER_BUDGET;
    if (pi < pattern.length && pattern.charCodeAt(pi) === 42) {
      star = pi;
      pi += 1;
      mark = ti;
    } else if (pi < pattern.length && pattern.charCodeAt(pi) === text.charCodeAt(ti)) {
      pi += 1;
      ti += 1;
    } else if (star !== -1) {
      pi = star + 1;
      mark += 1;
      ti = mark;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern.charCodeAt(pi) === 42) pi += 1;
  return pi === pattern.length;
}

const countStars = (p) => {
  let n = 0;
  for (let i = 0; i < p.length; i += 1) if (p.charCodeAt(i) === 42) n += 1;
  return n;
};

// ---------- patterns ----------

/** Glob (`*` only) match against path+query and the full URL. Exclude wins; empty include allows all. */
export function matchesPatterns(url, includePatterns = [], excludePatterns = [], budget) {
  // `budget` ({ left, exceeded }) is an optional cumulative step budget shared across calls
  // (one crawl slice). Once spent, further URLs are treated as out of scope.
  if (budget && budget.left <= 0) {
    budget.exceeded = true;
    return false;
  }
  const raw = String(url ?? '');
  if (raw.length > MAX_URL_LENGTH) return false;
  let targets;
  try {
    const u = new URL(raw);
    targets = [(u.pathname + u.search).toLowerCase(), u.toString().toLowerCase()];
  } catch {
    return false;
  }
  const work = { left: MATCH_WORK_LIMIT };
  const settle = () => { if (budget) budget.left -= MATCH_WORK_LIMIT - work.left; };
  const hit = (patterns) => {
    try {
      return (patterns || [])
        .filter((p) => typeof p === 'string' && p && p.length <= MAX_RULE_LENGTH && countStars(p) <= MAX_STARS)
        .slice(0, MAX_PATTERNS)
        .some((p) => targets.some((t) => wildFullMatch(p.toLowerCase(), t, work)));
    } catch (e) {
      if (e === OVER_BUDGET) return true; // over budget: treat as a hit (excluded / included deterministically below)
      throw e;
    }
  };
  if (hit(excludePatterns)) { settle(); return false; }
  const inc = (includePatterns || []).filter(Boolean);
  const result = inc.length === 0 || hit(inc);
  settle();
  return result;
}

// ---------- robots ----------

export function parseRobots(text, userAgent = SEOX_UA) {
  const token = String(userAgent).split(/[\s/]/)[0].toLowerCase();
  const groups = [];
  const sitemaps = [];
  let current = null;
  let lastWasAgent = false;

  for (const raw of String(text || '').split(/\r?\n/)) {
    const hash = raw.indexOf('#');
    const line = (hash === -1 ? raw : raw.slice(0, hash)).trim();
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'sitemap') {
      if (sitemaps.length < 50) {
        try { sitemaps.push(new URL(value).toString()); } catch { /* ignore invalid */ }
      }
      continue;
    }
    if (field === 'user-agent') {
      if (!lastWasAgent || !current) {
        current = { agents: [], disallow: [], allow: [], crawlDelay: null, count: 0 };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase().slice(0, 100));
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === 'disallow' || field === 'allow') {
      if (!value || value.length > MAX_RULE_LENGTH || current.count >= MAX_RULES_PER_GROUP) continue;
      current.count += 1;
      current[field].push(value);
    } else if (field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }

  // Specific group: exact product token, or a token of >= 4 chars that is part of ours (e.g. "seox").
  const matchesUs = (a) => a !== '*' && (a === token || (a.length >= 4 && token.includes(a)));
  const specific = groups.filter((g) => g.agents.some(matchesUs));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'));
  const delays = chosen.map((g) => g.crawlDelay).filter((d) => d != null);
  return {
    disallow: chosen.flatMap((g) => g.disallow),
    allow: chosen.flatMap((g) => g.allow),
    sitemaps: [...new Set(sitemaps)],
    crawlDelayMs: delays.length ? Math.round(Math.max(...delays) * 1000) : null
  };
}

/** Longest matching rule wins; ties go to Allow. `path` should include the query string. Fails closed on over-budget. */
export function isAllowedByRobots(path, rules = {}) {
  const target = String(path ?? '').slice(0, MAX_URL_LENGTH);
  const work = { left: MATCH_WORK_LIMIT };
  const longest = (list) => {
    let best = -1;
    for (const p of (list || []).slice(0, MAX_RULES_PER_GROUP)) {
      if (typeof p !== 'string' || !p || p.length > MAX_RULE_LENGTH || countStars(p) > MAX_STARS) continue;
      const anchored = p.endsWith('$');
      const body = anchored ? p.slice(0, -1) : p;
      if (wildFullMatch(anchored ? body : `${body}*`, target, work)) best = Math.max(best, p.length);
    }
    return best;
  };
  try {
    const d = longest(rules.disallow);
    if (d < 0) return true;
    return longest(rules.allow) >= d;
  } catch (e) {
    if (e === OVER_BUDGET) return false;
    throw e;
  }
}

// ---------- address validation (SSRF) ----------

function isPublicV4(p) {
  const [a, b, c] = p;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function parseV6(addr) {
  let s = addr;
  const dot = s.lastIndexOf('.');
  if (dot !== -1) {
    const colon = s.lastIndexOf(':');
    const v4 = s.slice(colon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !(n >= 0 && n <= 255))) return null;
    s = `${s.slice(0, colon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...new Array(halves.length === 2 ? missing : 0).fill('0'), ...tail].map((h) => parseInt(h, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

const v4From = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255];

/** True only for globally routable unicast addresses (IPv4 or IPv6). Unparseable input is not public. */
export function isPublicAddress(ip) {
  const s = String(ip ?? '').trim().replace(/%.*$/, '');
  const kind = net.isIP(s);
  if (kind === 4) return isPublicV4(s.split('.').map(Number));
  if (kind !== 6) return false;
  const g = parseV6(s);
  if (!g) return false;
  const zero = (from, to) => g.slice(from, to).every((x) => x === 0);
  if (zero(0, 5) && g[5] === 0xffff) return isPublicV4(v4From(g[6], g[7])); // ::ffff:0:0/96 mapped
  if (zero(0, 6)) return isPublicV4(v4From(g[6], g[7])); // ::/96 (also covers :: and ::1)
  if (g[0] === 0x64 && g[1] === 0xff9b) return zero(2, 6) && isPublicV4(v4From(g[6], g[7])); // NAT64
  if ((g[0] & 0xe000) !== 0x2000) return false; // only 2000::/3 global unicast
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return false; // documentation, Teredo
  if (g[0] === 0x2002) return isPublicV4(v4From(g[1], g[2])); // 6to4
  return true;
}

/**
 * Wraps a resolver into a net-compatible `lookup(hostname, options, cb)` that
 * fails closed: lookup error, no answer, or ANY non-public answer rejects.
 * The addresses handed back are exactly the validated ones.
 */
export function makeSafeLookup(resolver = (host, opts) => dns.lookup(host, opts)) {
  return (hostname, options, callback) => {
    let opts = options;
    let cb = callback;
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    Promise.resolve()
      .then(() => resolver(hostname, { all: true, verbatim: true }))
      .then((answers) => {
        const list = (Array.isArray(answers) ? answers : answers ? [answers] : [])
          .map((a) => ({ address: a.address, family: a.family || net.isIP(a.address) }));
        if (!list.length) {
          const e = new Error('lookup failed');
          e.code = 'ENOTFOUND';
          throw e;
        }
        if (list.some((a) => !isPublicAddress(a.address))) {
          const e = new Error('address not allowed');
          e.code = 'SSRF_BLOCKED';
          throw e;
        }
        const wanted = Number(opts?.family) || 0;
        const usable = wanted === 4 || wanted === 6 ? list.filter((a) => a.family === wanted) : list;
        if (!usable.length) {
          const e = new Error('lookup failed');
          e.code = 'ENOTFOUND';
          throw e;
        }
        if (opts?.all) cb(null, usable);
        else cb(null, usable[0].address, usable[0].family);
      })
      .catch((err) => cb(err));
  };
}

// ---------- node http(s) transport ----------

function wrapIncoming(res, req) {
  const destroy = async () => { try { res.destroy(); req.destroy(); } catch { /* ignore */ } };
  return {
    status: res.statusCode,
    headers: {
      get: (name) => {
        const v = res.headers[String(name).toLowerCase()];
        return Array.isArray(v) ? v.join(', ') : v ?? null;
      }
    },
    body: {
      cancel: destroy,
      getReader() {
        const it = res[Symbol.asyncIterator]();
        return {
          async read() {
            const r = await it.next();
            return r.done ? { done: true, value: undefined } : { done: false, value: r.value };
          },
          cancel: destroy
        };
      }
    }
  };
}

function nodeRequest(urlStr, { signal, headers, lookup }) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', headers, lookup, signal, agent: false }, (res) => resolve(wrapIncoming(res, req)));
    req.on('error', reject);
    req.end();
  });
}

// ---------- fetch ----------

function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); }
    );
  });
}

async function readCapped(response, maxBytes, signal) {
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    let truncated = false;
    try {
      for (;;) {
        const { done, value } = await abortable(reader.read(), signal);
        if (done) break;
        total += value.length;
        chunks.push(value);
        if (total > maxBytes) { truncated = true; break; }
      }
    } finally {
      if (truncated || signal.aborted) { try { await reader.cancel(); } catch { /* ignore */ } }
    }
    const buf = Buffer.concat(chunks);
    return { text: buf.subarray(0, maxBytes).toString('utf8'), bytes: Math.min(buf.length, maxBytes), truncated };
  }
  const buf = typeof response.arrayBuffer === 'function'
    ? Buffer.from(await abortable(response.arrayBuffer(), signal))
    : Buffer.from(String(await abortable(response.text(), signal)), 'utf8');
  const truncated = buf.length > maxBytes;
  const cut = buf.subarray(0, maxBytes);
  return { text: cut.toString('utf8'), bytes: cut.length, truncated };
}

export const stripBrackets = (hostname) => String(hostname ?? '').replace(/^\[|\]$/g, '');

/** True when the host is an IP literal (v4, or v6 with or without brackets) that is not publicly routable. */
export function isNonPublicIpLiteral(hostname) {
  const literal = stripBrackets(hostname);
  return net.isIP(literal) !== 0 && !isPublicAddress(literal);
}

function validateHop(target, base) {
  let url;
  try {
    url = base ? resolvePublicRedirect(target, base) : parsePublicHttpUrl(target);
  } catch {
    throw codedError('SSRF_BLOCKED');
  }
  if (!url) throw codedError('SSRF_BLOCKED');
  // IP literals never reach the connect-time lookup, so validate them here.
  if (isNonPublicIpLiteral(url.hostname)) throw codedError('SSRF_BLOCKED');
  if (url.port !== '' && url.port !== '80' && url.port !== '443') throw codedError('SSRF_BLOCKED', 'port not allowed');
  if (url.toString().length > MAX_URL_LENGTH) throw codedError('SSRF_BLOCKED', 'URL too long');
  return url;
}

export async function fetchPage(url, {
  timeoutMs = 15000,
  userAgent = SEOX_UA,
  maxBytes = 2_000_000,
  maxRedirects = 5,
  fetchImpl,
  lookupImpl
} = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const lookup = makeSafeLookup(lookupImpl);
  const send = fetchImpl || ((u, init) => nodeRequest(u, { ...init, lookup }));

  try {
    let current = validateHop(url, null);
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const response = await abortable(send(current.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': userAgent,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
          'accept-encoding': 'identity'
        }
      }), controller.signal);
      const location = response.headers?.get?.('location');
      if (REDIRECT_STATUSES.has(response.status) && location) {
        try { await response.body?.cancel?.(); } catch { /* ignore */ }
        if (hop >= maxRedirects) throw codedError('TOO_MANY_REDIRECTS');
        current = validateHop(location, current);
        continue;
      }

      const contentType = response.headers?.get?.('content-type') || 'unknown';
      let text = '';
      let bytes = 0;
      let truncated = false;
      if (isTextType(contentType)) {
        ({ text, bytes, truncated } = await readCapped(response, maxBytes, controller.signal));
      } else {
        bytes = Number(response.headers?.get?.('content-length')) || 0;
        try { await response.body?.cancel?.(); } catch { /* ignore */ }
      }
      const finalUrl = current.toString();
      // Only HTML goes through the HTML parser; XML/sitemaps/robots are scanned by dedicated linear code.
      const parsed = isHtmlType(contentType)
        ? parseCrawlText(text, contentType, finalUrl)
        : { links: [], resources: [], sitemaps: [], disallow: [] };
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
        parsed
      };
    }
    throw codedError('TOO_MANY_REDIRECTS');
  } catch (error) {
    if (error?.code === 'SSRF_BLOCKED' && error.message !== MESSAGES.SSRF_BLOCKED) throw codedError('SSRF_BLOCKED', ['port not allowed', 'URL too long'].includes(error.message) ? error.message : undefined);
    if (error?.code && MESSAGES[error.code]) throw error;
    if (controller.signal.aborted || error?.name === 'AbortError') throw codedError('TIMEOUT');
    throw codedError('FETCH_FAILED');
  } finally {
    clearTimeout(timer);
  }
}
