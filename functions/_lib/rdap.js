// Real domain registration checks over RDAP (RFC 9082/9083). Nothing here guesses: a domain is only reported as
// not registered when the registry's RDAP server answered HTTP 404; anything uncertain is `unknown` with a reason.
export const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
export const MAX_DOMAINS = 50;
export const CONCURRENCY = 4;
export const TIMEOUT_MS = 8000;
const BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1000;

let bootstrapCache = { at: 0, map: null };
export function resetRdapCache() { bootstrapCache = { at: 0, map: null }; }

export function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.includes(':')) return h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:');
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return false;
}

/** Returns a safe https base URL (with trailing slash) or null. */
export function safeBase(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || isPrivateHost(u.hostname) || u.username || u.password) return null;
    return u.href.endsWith('/') ? u.href : `${u.href}/`;
  } catch { return null; }
}

async function timedFetch(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { headers: { Accept: 'application/rdap+json, application/json' }, redirect: 'manual', signal: controller.signal });
  } finally { clearTimeout(timer); }
}

export async function loadBootstrap({ fetchImpl = fetch, now = Date.now(), timeoutMs = TIMEOUT_MS } = {}) {
  if (bootstrapCache.map && now - bootstrapCache.at < BOOTSTRAP_TTL_MS) return { map: bootstrapCache.map, error: null };
  try {
    const response = await timedFetch(fetchImpl, BOOTSTRAP_URL, timeoutMs);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    const map = new Map();
    for (const [tlds, urls] of body?.services || []) {
      const base = (urls || []).map(safeBase).filter(Boolean).sort((a, b) => a.localeCompare(b)).sort((a, b) => Number(b.startsWith('https')) - Number(a.startsWith('https')))[0];
      if (base) for (const tld of tlds) map.set(String(tld).toLowerCase(), base);
    }
    if (!map.size) throw new Error('empty bootstrap');
    bootstrapCache = { at: now, map };
    return { map, error: null };
  } catch (error) {
    // Tolerate a failed refresh by serving the stale copy; otherwise report why there is no server list.
    if (bootstrapCache.map) return { map: bootstrapCache.map, error: null };
    return { map: null, error: `IANA RDAP bootstrap unavailable (${error?.name === 'AbortError' ? 'timeout' : error?.message || 'error'}).` };
  }
}

const eventDate = (events, action) => events.find((e) => e?.eventAction === action)?.eventDate || null;

export function interpretRdap(domain, httpStatus, body) {
  if (httpStatus === 404) {
    return { status: 'not_registered', available_hint: true, reason: 'RDAP returned 404: no registration found. Likely available, but registries may still reserve or block names; confirm with a registrar.' };
  }
  if (httpStatus === 200 && body && typeof body === 'object') {
    const events = Array.isArray(body.events) ? body.events : [];
    const rdapStatus = (Array.isArray(body.status) ? body.status : []).map(String);
    const flat = rdapStatus.map((s) => s.toLowerCase().replace(/[\s_-]/g, ''));
    let status = 'registered';
    if (flat.includes('redemptionperiod')) status = 'redemption';
    else if (flat.includes('pendingdelete')) status = 'expiring_soon';
    const registrarEntity = (Array.isArray(body.entities) ? body.entities : []).find((e) => (e.roles || []).includes('registrar'));
    let registrar = null;
    const vcard = registrarEntity?.vcardArray?.[1];
    if (Array.isArray(vcard)) registrar = vcard.find((v) => v[0] === 'fn')?.[3] || null;
    return {
      status,
      available_hint: false,
      expires_at: eventDate(events, 'expiration'),
      registered_at: eventDate(events, 'registration'),
      last_changed_at: eventDate(events, 'last changed'),
      registrar,
      rdap_status: rdapStatus,
      reason: null,
    };
  }
  if (httpStatus === 429) return { status: 'unknown', reason: 'RDAP server rate-limited the request (HTTP 429). Retry later.' };
  return { status: 'unknown', reason: `RDAP server answered HTTP ${httpStatus}; no conclusion drawn.` };
}

export async function checkDomain(domain, { map, fetchImpl = fetch, timeoutMs = TIMEOUT_MS, now = () => new Date() } = {}) {
  const base = { domain, source: 'RDAP', checked_at: now().toISOString(), rdap_url: null };
  const tld = domain.split('.').pop().toLowerCase();
  const root = map?.get(tld);
  if (!root) return { ...base, status: 'unknown', reason: `No RDAP server is published for .${tld} in the IANA bootstrap.` };
  const url = `${root}domain/${encodeURIComponent(domain)}`;
  base.rdap_url = url;
  try {
    const response = await timedFetch(fetchImpl, url, timeoutMs);
    let body = null;
    if (response.status === 200) body = await response.json().catch(() => null);
    if (response.status >= 300 && response.status < 400) return { ...base, status: 'unknown', reason: `RDAP server redirected (HTTP ${response.status}); not followed.` };
    return { ...base, ...interpretRdap(domain, response.status, body) };
  } catch (error) {
    return { ...base, status: 'unknown', reason: error?.name === 'AbortError' ? `RDAP request timed out after ${Math.round(timeoutMs / 1000)}s.` : 'RDAP server could not be reached.' };
  }
}

export async function mapLimit(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await worker(items[i], i); }
  });
  await Promise.all(lanes);
  return out;
}

export async function checkDomains(domains, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS, now = () => new Date() } = {}) {
  const list = domains.slice(0, MAX_DOMAINS);
  const { map, error } = await loadBootstrap({ fetchImpl, timeoutMs });
  if (!map) {
    return list.map((domain) => ({ domain, source: 'RDAP', checked_at: now().toISOString(), rdap_url: null, status: 'unknown', reason: error }));
  }
  return mapLimit(list, CONCURRENCY, (domain) => checkDomain(domain, { map, fetchImpl, timeoutMs, now }));
}
