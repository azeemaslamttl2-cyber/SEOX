// External data for keyword difficulty: DataForSEO (paid) and Open PageRank (free key).
// Every call resolves { ok: true, data } or { ok: false, reason } so an analysis can carry on and say what was missing.
import { getAdminSetting as realGetAdminSetting } from './app-settings.js';
import { serpOrganic } from './studio-serp.js';

const DFS = 'https://api.dataforseo.com/v3';
const OPR_URL = 'https://openpagerank.keywordseverywhere.com/v1/domains/bulk';

const ACCOUNT_TASK_CODES = [40100, 40200, 40201, 40210];

function dataForSeoReason(error) {
  const status = Number(error?.status);
  const code = Number(error?.data?.tasks?.[0]?.status_code);
  const text = String(error?.message || '');
  if (status === 402 || code === 40200 || code === 40210 || /balance|payment required|insufficient/i.test(text)) {
    return { account: true, reason: 'DataForSEO: the account balance is not enough for this request.' };
  }
  if (status === 401 || status === 403 || code === 40100) return { account: true, reason: 'DataForSEO: the saved login or password was refused.' };
  const account = ACCOUNT_TASK_CODES.includes(code);
  if (account) return { account, reason: `DataForSEO: the account cannot be used right now (code ${code}).` };
  if (status === 429) return { account, reason: 'DataForSEO: too many requests, try again shortly.' };
  if (!status || status >= 500) return { account, reason: 'DataForSEO: the service could not be reached.' };
  return { account, reason: `DataForSEO: the request was refused (${status}${code ? `/${code}` : ''}).` };
}

export function createDataForSeo({ env = {}, deps = {} } = {}) {
  const getSetting = deps.getAdminSetting || realGetAdminSetting;
  let blocked = null;
  let auth = null;

  const authHeader = async () => {
    if (auth !== null) return auth;
    const [login, password] = await Promise.all([getSetting('dataforseo_login', env), getSetting('dataforseo_password', env)]);
    const user = String(login || '').trim();
    const pass = String(password || '').trim();
    auth = user && pass ? `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` : '';
    return auth;
  };

  let lastError = null; // serpOrganic wraps errors and drops the task code, so keep the original
  const call = async (url, body, header) => {
    try {
      if (deps.callDataForSEO) return await deps.callDataForSEO(url, body, header);
      try { await (await import('./google-fetch.js')).tuneOutboundNetworking(); } catch { /* best effort */ }
      return await (await import('../_handlers/proxy.js')).callDataForSEO(url, body, header);
    } catch (error) {
      lastError = error;
      throw error;
    }
  };

  async function run(work) {
    if (blocked) return { ok: false, reason: blocked };
    lastError = null;
    try {
      const header = await authHeader();
      if (!header) {
        blocked = 'DataForSEO is not configured (add the login and password in Settings).';
        return { ok: false, reason: blocked };
      }
      return { ok: true, data: await work(header) };
    } catch (error) {
      const { account, reason } = dataForSeoReason(lastError || error);
      if (account) blocked = reason;
      return { ok: false, reason };
    }
  }

  const items = (data) => (Array.isArray(data?.tasks?.[0]?.result?.[0]?.items) ? data.tasks[0].result[0].items : []);
  const byTarget = (data, field) => Object.fromEntries(items(data)
    .filter((item) => item?.target && typeof item[field] === 'number').map((item) => [item.target, item[field]]));
  const market = (keyword, country) => ({ keywords: [keyword], location_name: country, language_code: 'en' });

  return {
    serp: (keyword, country, ownDomain = '') => run(async () => serpOrganic(
      { keyword, location: country, language: 'en', depth: 10, ownDomain },
      { env, deps: { callDataForSEO: call, getAdminSetting: getSetting, blocklist: [] } },
    )),
    domainRanks: (domains) => run(async (header) => byTarget(await call(`${DFS}/backlinks/bulk_ranks/live`, [{ targets: domains, rank_scale: 'one_hundred' }], header), 'rank')),
    referringDomains: (urls) => run(async (header) => byTarget(await call(`${DFS}/backlinks/bulk_referring_domains/live`, [{ targets: urls }], header), 'referring_domains')),
    keywordDifficulty: (keyword, country) => run(async (header) => {
      const found = items(await call(`${DFS}/dataforseo_labs/google/bulk_keyword_difficulty/live`, [market(keyword, country)], header))[0];
      return typeof found?.keyword_difficulty === 'number' ? found.keyword_difficulty : null;
    }),
    searchVolume: (keyword, country) => run(async (header) => {
      const row = (await call(`${DFS}/keywords_data/google_ads/search_volume/live`, [market(keyword, country)], header))?.tasks?.[0]?.result?.[0];
      return { volume: typeof row?.search_volume === 'number' ? row.search_volume : null, cpc: typeof row?.cpc === 'number' ? row.cpc : null };
    }),
  };
}

export async function openPageRank(domains, { env = {}, deps = {} } = {}) {
  const getSetting = deps.getAdminSetting || realGetAdminSetting;
  const failed = (reason) => ({ ok: false, reason: `Open PageRank: ${reason}`, data: {} });
  const key = String((await getSetting('openpagerank_api_key', env)) || '').trim();
  if (!key) return failed('the free API key is not set (Settings).');
  const unique = [...new Set(domains.filter(Boolean))].slice(0, 100);
  if (!unique.length) return { ok: true, data: {} };
  try {
    const response = await (deps.fetchImpl || fetch)(OPR_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ domains: unique, include_history: false }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 403) return failed('refused. A free key works only from the IP address registered for it.');
    if (response.status === 429) return failed('the request limit has been reached.');
    if (response.status === 401) return failed('the API key was refused.');
    if (!response.ok) return failed(`request failed (HTTP ${response.status}).`);
    const body = await response.json();
    const data = {};
    for (const row of body?.results || []) {
      if (!row?.found || typeof row.open_page_rank !== 'number') continue;
      data[row.domain] = {
        rank: Math.round(row.open_page_rank * 10),
        referringDomains: typeof row.referring_domains === 'number' ? row.referring_domains : null,
      };
    }
    return { ok: true, data };
  } catch {
    return failed('the service could not be reached.');
  }
}
