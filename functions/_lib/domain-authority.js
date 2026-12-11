// Honest domain-authority lookups. Every number here comes from a provider response; when a source is not
// configured or fails, that metric is UNAVAILABLE with a reason. Nothing is estimated, hashed or defaulted.
// Moz DA/PA is never produced here; it comes from the Moz integration (moz-*.js).
import { createDataForSeo, openPageRank } from './kd-sources.js';

export const MAX_DOMAINS = 100;
export const OPR_ENDPOINT = 'https://openpagerank.com/api/v1.0/getPageRank';
export const DFS_RANK_ENDPOINT = 'https://api.dataforseo.com/v3/backlinks/bulk_ranks/live';

export const METHODS_NOTE = 'Open PageRank score (0-10) is returned by the Open PageRank API (free key). DataForSEO Rank (0-1000) is a paid '
  + 'backlink-index rank, requested only on demand. These are not Moz DA/PA; Moz scores come from the separate Moz integration. '
  + 'A column shows Unavailable when its source is not configured or fails.';

export function normalizeDomain(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  let host;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`).hostname;
  } catch {
    host = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0];
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (host.length > 253 || !host.includes('.')) return '';
  if (!host.split('.').every((p) => p && p.length <= 63 && /^[a-z0-9-]+$/.test(p) && !p.startsWith('-') && !p.endsWith('-'))) return '';
  return host;
}

/** Accepts `domains` (array or newline/comma text) or `text`. Returns de-duplicated valid domains, capped. */
export function prepareDomains(input) {
  let raw = [];
  if (Array.isArray(input?.domains)) raw = input.domains.map(String);
  else if (typeof input?.domains === 'string') raw = input.domains.split(/[\n,\s]+/);
  else if (typeof input?.text === 'string') raw = input.text.split(/[\n,\s]+/);
  else {
    const error = new Error('domains (array) or text (string) is required.');
    error.status = 400;
    throw error;
  }
  const seen = new Set();
  const domains = [];
  const rejected = [];
  for (const item of raw) {
    if (!String(item).trim()) continue;
    const domain = normalizeDomain(item);
    if (!domain) { rejected.push(String(item).trim().slice(0, 100)); continue; }
    if (!seen.has(domain)) { seen.add(domain); domains.push(domain); }
  }
  return { domains: domains.slice(0, MAX_DOMAINS), rejected, truncated: domains.length > MAX_DOMAINS };
}

const unavailable = (source, endpoint, reason, retrievedAt) => ({
  value: null, status: 'UNAVAILABLE', source, endpoint, retrieved_at: retrievedAt, error: reason,
});

async function defaultCallDataForSEO(url, body, header) {
  try { await (await import('./google-fetch.js')).tuneOutboundNetworking(); } catch { /* best effort */ }
  const { callDataForSEO } = await import('../_handlers/proxy.js');
  return callDataForSEO(url, body, header);
}

async function defaultProviderHold() {
  const store = await import('./brand-radar-store.js');
  const state = await store.getState(store.defaultDb);
  return store.shouldHold(state) ? (state.errorMessage || 'DataForSEO is suspended or backing off (check credit/credentials).') : null;
}

export async function checkDomainAuthority(input, { env = {}, deps = {}, now = () => new Date() } = {}) {
  const { domains, rejected, truncated } = prepareDomains(input);
  const wantDfs = input?.include_dataforseo === true;
  const retrievedAt = now().toISOString();

  const opr = domains.length ? await openPageRank(domains, { env, deps }) : { ok: true, data: {} };

  let dfs = null;
  let dfsReason = null;
  if (wantDfs && domains.length) {
    try {
      const hold = await (deps.providerHold || defaultProviderHold)();
      if (hold) dfsReason = String(hold);
    } catch {
      dfsReason = 'DataForSEO provider state could not be read, so the paid request was not sent.';
    }
    if (!dfsReason) {
      const real = deps.callDataForSEO || defaultCallDataForSEO;
      const client = createDataForSeo({
        env,
        deps: {
          getAdminSetting: deps.getAdminSetting,
          // The shared client asks for a 0-100 scale; this module reports the native 0-1000 Rank.
          callDataForSEO: (url, body, header) => real(url, body.map((b) => ({ ...b, rank_scale: 'one_thousand' })), header),
        },
      });
      dfs = await client.domainRanks(domains);
      if (!dfs.ok) dfsReason = dfs.reason;
    }
  }

  const results = domains.map((domain) => {
    const o = opr.data?.[domain];
    const open_page_rank = o && typeof o.rank === 'number'
      ? { value: o.rank / 10, scale: '0-10', status: 'VERIFIED_API', source: 'Open PageRank', endpoint: OPR_ENDPOINT, retrieved_at: retrievedAt, error: null, paid: false }
      : { ...unavailable('Open PageRank', OPR_ENDPOINT, opr.ok ? 'Domain not found in the Open PageRank index.' : opr.reason, retrievedAt), scale: '0-10', paid: false };

    let dataforseo_rank;
    if (!wantDfs) {
      dataforseo_rank = { ...unavailable('DataForSEO', DFS_RANK_ENDPOINT, 'Not requested (paid; send include_dataforseo: true).', retrievedAt), scale: '0-1000', paid: true, requested: false };
    } else if (dfsReason || !dfs?.ok) {
      dataforseo_rank = { ...unavailable('DataForSEO', DFS_RANK_ENDPOINT, dfsReason || 'DataForSEO returned no data.', retrievedAt), scale: '0-1000', paid: true, requested: true };
    } else if (typeof dfs.data?.[domain] === 'number') {
      dataforseo_rank = { value: dfs.data[domain], scale: '0-1000', status: 'VERIFIED_API', source: 'DataForSEO Backlinks', endpoint: DFS_RANK_ENDPOINT, retrieved_at: retrievedAt, error: null, paid: true, requested: true };
    } else {
      dataforseo_rank = { ...unavailable('DataForSEO', DFS_RANK_ENDPOINT, 'DataForSEO returned no rank for this domain.', retrievedAt), scale: '0-1000', paid: true, requested: true };
    }
    return { domain, open_page_rank, dataforseo_rank };
  });

  return { results, count: results.length, rejected, truncated, max_domains: MAX_DOMAINS, retrieved_at: retrievedAt, methods: METHODS_NOTE };
}
