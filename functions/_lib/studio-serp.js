/**
 * SERP provider for the AI Content Studio: Google organic results through DataForSEO
 * (v3/serp/google/organic/live/advanced), using the same admin_settings credentials and the same call
 * helper as the proxy handler. Results are normalised to [{ rank, url, domain, title, description }].
 *
 * - Not configured -> NotConfiguredError (code 'not_configured'); callers surface `awaiting`, never fake data.
 * - DataForSEO "no results" codes (40501 / 40102) are handled inside callDataForSEO -> empty list, not an error.
 * - Other failures are SerpError with `retryable` true (network, 429, 5xx, 5xxxx task codes) or false.
 * - Own domain and aggregator/social/marketplace hosts are removed; one result per domain.
 */
import { getAdminSetting } from './app-settings.js';

export const SERP_ENDPOINT = 'https://api.dataforseo.com/v3/serp/google/organic/live/advanced';
export const DEFAULT_LOCATION_CODE = 2840; // United States

/** Hosts that are never useful as article competitors (matched on the host or any parent domain). */
export const SERP_BLOCKLIST = Object.freeze([
  // social / community / video
  'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'pinterest.com', 'tiktok.com',
  'youtube.com', 'youtu.be', 'reddit.com', 'quora.com', 'tumblr.com', 'threads.net', 'snapchat.com', 'medium.com',
  // reference / aggregators
  'wikipedia.org', 'wikihow.com', 'britannica.com', 'yelp.com', 'tripadvisor.com', 'trustpilot.com',
  'glassdoor.com', 'indeed.com', 'yellowpages.com', 'bbb.org', 'crunchbase.com', 'g2.com', 'capterra.com',
  // marketplaces / app stores
  'amazon.com', 'ebay.com', 'etsy.com', 'walmart.com', 'aliexpress.com', 'alibaba.com', 'target.com',
  'play.google.com', 'apps.apple.com', 'github.com'
]);

export class NotConfiguredError extends Error {
  constructor(message = 'DataForSEO credentials are not configured. Add them in Settings > General, then retry.') {
    super(message);
    this.name = 'NotConfiguredError';
    this.code = 'not_configured';
    this.retryable = false;
  }
}

export class SerpError extends Error {
  constructor(message, { retryable = false, status } = {}) {
    super(message);
    this.name = 'SerpError';
    this.code = retryable ? 'serp_retryable' : 'serp_permanent';
    this.retryable = retryable;
    if (status !== undefined) this.status = status;
  }
}

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const secretFree = (msg) => String(msg || 'SERP request failed').replace(/Basic\s+\S+/gi, '[redacted]').slice(0, 300);

export const normalizeDomain = (value) => {
  let host = String(value ?? '').trim().toLowerCase();
  if (!host) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) {
    try { host = new URL(host).hostname; } catch { return ''; }
  }
  return host.split(/[/?#:]/)[0].replace(/^www\./, '').replace(/\.$/, '');
};

export const hostMatches = (host, list) => {
  const h = normalizeDomain(host);
  return Boolean(h) && list.some((entry) => {
    const e = normalizeDomain(entry);
    return h === e || h.endsWith(`.${e}`);
  });
};

async function loadCredentials(env, deps) {
  const get = deps.getAdminSetting || getAdminSetting;
  const [login, password] = await Promise.all([get('dataforseo_login', env), get('dataforseo_password', env)]);
  return { login: String(login || '').trim(), password: String(password || '').trim() };
}

/** { configured, status, detail } - configuration only, never credentials. */
export async function getSerpStatus(env, { deps = {} } = {}) {
  try {
    const { login, password } = await loadCredentials(env, deps);
    return login && password
      ? { configured: true, status: 'connected', detail: 'DataForSEO credentials present' }
      : { configured: false, status: 'not_configured', detail: 'DataForSEO credentials are not configured' };
  } catch {
    return { configured: false, status: 'error', detail: 'Could not read SERP provider status' };
  }
}

/** Pure: DataForSEO task result -> normalised, filtered, domain-deduped rows. */
export function normalizeOrganic(taskResult, { ownDomain = '', excludeDomains = [], blocklist = SERP_BLOCKLIST, limit = 100 } = {}) {
  const items = Array.isArray(taskResult?.[0]?.items) ? taskResult[0].items : [];
  const excluded = [ownDomain, ...excludeDomains].map(normalizeDomain).filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (item?.type !== 'organic') continue;
    let url = String(item.url || '').trim();
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) continue;
      url = parsed.toString();
    } catch { continue; }
    const domain = normalizeDomain(item.domain) || normalizeDomain(url);
    if (!domain || seen.has(domain)) continue;
    if (hostMatches(domain, excluded) || hostMatches(domain, blocklist)) continue;
    seen.add(domain);
    out.push({
      rank: Number(item.rank_group) || Number(item.rank_absolute) || out.length + 1,
      url: url.slice(0, 1900),
      domain,
      title: clean(item.title, 500),
      description: clean(item.description || item.snippet, 1000)
    });
    if (out.length >= limit) break;
  }
  return out;
}

const classify = (error) => {
  const code = Number(error?.data?.tasks?.[0]?.status_code);
  const status = Number(error?.status);
  if (code >= 50000) return true;
  if (status === 429 || status >= 500) return true;
  if (!status) return true; // network / DNS / timeout
  return false; // 400/401/402/403 and task-level 4xxxx: credentials, balance or request problems
};

/**
 * @param {{keyword:string, location?:string|number, language?:string, depth?:number, ownDomain?:string, excludeDomains?:string[]}} params
 * @param {{env?:object, deps?:{callDataForSEO?:Function, getAdminSetting?:Function, blocklist?:string[]}}} options
 */
export async function serpOrganic({ keyword, location, language, depth = 10, ownDomain = '', excludeDomains = [] } = {}, { env = {}, deps = {} } = {}) {
  const kw = clean(keyword, 700);
  if (!kw) throw new SerpError('keyword is required for a SERP lookup.', { retryable: false });

  const { login, password } = await loadCredentials(env, deps);
  if (!login || !password) throw new NotConfiguredError();

  if (!deps.callDataForSEO) { try { await (await import('./google-fetch.js')).tuneOutboundNetworking(); } catch { /* best-effort */ } }
  const call = deps.callDataForSEO || (await import('../_handlers/proxy.js')).callDataForSEO;
  const loc = typeof location === 'number' || /^\d+$/.test(String(location ?? '').trim()) ? { location_code: Number(location) } : null;
  const locName = !loc && clean(location, 120) ? { location_name: clean(location, 120) } : null;
  const body = [{
    keyword: kw,
    ...(loc || locName || { location_code: DEFAULT_LOCATION_CODE }),
    language_code: clean(language, 10) || 'en',
    device: 'desktop',
    depth: Math.min(Math.max(Number(depth) || 10, 1), 100)
  }];
  const auth = `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;

  let data;
  try {
    data = await call(SERP_ENDPOINT, body, auth);
  } catch (error) {
    throw new SerpError(`SERP lookup failed: ${secretFree(error?.message)}`, { retryable: classify(error), status: error?.status });
  }
  return normalizeOrganic(data?.tasks?.[0]?.result, { ownDomain, excludeDomains, blocklist: deps.blocklist || SERP_BLOCKLIST });
}
