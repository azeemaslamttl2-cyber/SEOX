import { configureMysqlConnection, queryOne } from '../../_lib/mysql.js';
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { fetchPublicHttpUrl, parsePublicHttpUrl } from '../../_lib/url-security.js';
import { parseCrawlText } from '../../_handlers/crawler-fetch.js';
import { requireUser } from '../../_lib/auth-token.js';

const MAX_TOKEN_LENGTH = 512;

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function apiError(error, headers) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  const message = status >= 500 ? 'Citation Flow analysis failed.' : error.message;
  if (status >= 500) console.error(error);
  return jsonResponse({ success: false, status: status === 400 ? 'validation_error' : status === 401 ? 'unauthorized' : status === 504 ? 'timeout' : 'error', message, data: null }, status, headers);
}

function normalizeToken(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!token) fail('admin_token is required.', 400);
  if (token.length > MAX_TOKEN_LENGTH) fail('Invalid admin token.', 401);
  return token;
}

function normalizeUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) fail('url is required.', 400);
  return parsePublicHttpUrl(raw, 'url');
}

async function authenticate(token, env) {
  const configured = String(env?.ADMIN_TOKEN || '').trim();
  if (configured && token === configured) return { id: 'configured-admin' };
  if (configured && token.split('.').length !== 3) fail('Invalid admin token.', 401);
  configureMysqlConnection(env);
  const tokenUser = await queryOne('SELECT id FROM users WHERE admin_token = ? AND is_active = 1 AND deleted_at IS NULL LIMIT 1', [token]);
  if (tokenUser) return tokenUser;
  try {
    return await requireUser(new Request('http://citation-flow.internal', { headers: { authorization: `Bearer ${token}` } }), env);
  } catch {
    fail('Invalid admin token.', 401);
  }
}

async function scrape(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetchPublicHttpUrl(url.toString(), { signal: controller.signal, headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5' } });
    if (!response.ok) fail(`Website returned HTTP ${response.status}.`, 502);
    const contentType = response.headers.get('content-type') || 'text/html';
    const html = (await response.text()).slice(0, 2000000);
    const finalUrl = response.url || url.toString();
    return { finalUrl, parsed: parseCrawlText(html, contentType, finalUrl) };
  } catch (error) {
    if (error?.name === 'AbortError') fail('Citation Flow request timed out while scraping.', 504);
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

function domainOf(value) {
  try { return new URL(value).hostname.replace(/^www\./i, ''); } catch { return value; }
}

export const CITATIONS_UNAVAILABLE = {
  status: 'UNAVAILABLE',
  provenance: 'UNAVAILABLE',
  reason: 'Which pages ChatGPT, Gemini, Claude, Perplexity and Grok cite is not measured here. No AI platform is queried by this tool.',
  link: '/brand-radar/cited-pages',
};

/**
 * Observed facts about the fetched page's own outbound links (MEASURED). Nothing here describes AI citations.
 */
export function buildCitationFlow(url, finalUrl, parsed, now = new Date()) {
  const home = domainOf(finalUrl);
  const raw = Array.isArray(parsed?.links) ? parsed.links : [];
  const links = raw
    .map((link) => (typeof link === 'string' ? { url: link, anchor: '', nofollow: false } : link))
    .filter((link) => link && typeof link.url === 'string' && /^https?:/i.test(link.url));
  const seen = new Set();
  const unique = links.filter((link) => (seen.has(link.url) ? false : seen.add(link.url)));
  const external = unique.filter((link) => domainOf(link.url) !== home);
  const internal = unique.length - external.length;
  const byDomain = new Map();
  for (const link of external) {
    const d = domainOf(link.url);
    byDomain.set(d, (byDomain.get(d) || 0) + 1);
  }
  const domains = [...byDomain.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 50).map(([domain, count]) => ({ domain, count }));
  const nofollow = external.filter((link) => link.nofollow).length;
  return {
    schema_version: 2,
    method: 'Outbound links read from the fetched page HTML (MEASURED). No AI platform is queried.',
    keyword: url.toString(), url: url.toString(), finalUrl, analyzedAt: now.toISOString(),
    provenance: 'MEASURED',
    metrics: [
      { label: 'Outbound Links', value: String(external.length), sub: 'External, unique URLs' },
      { label: 'Linked Domains', value: String(byDomain.size), sub: 'Unique external domains' },
      { label: 'Internal Links', value: String(internal), sub: 'Same-domain, unique URLs' },
      { label: 'Nofollow Outbound', value: String(nofollow), sub: 'External links marked nofollow' },
    ],
    linksByType: { internal, external: external.length, nofollow, followed: external.length - nofollow },
    domains,
    outboundLinks: external.slice(0, 100).map((link) => ({ url: link.url, domain: domainOf(link.url), anchor: String(link.anchor || '').slice(0, 120), nofollow: !!link.nofollow })),
    aiCitations: CITATIONS_UNAVAILABLE,
    source: { title: parsed?.audit?.titleText || '', wordCount: parsed?.audit?.wordCount || 0 },
  };
}

export async function onRequest({ request, env }) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') return apiError(Object.assign(new Error('Method not allowed. Use POST.'), { status: 405 }), headers);
  try {
    const body = await readJson(request);
    const token = normalizeToken(body?.admin_token);
    await authenticate(token, env);
    const url = normalizeUrl(body?.url);
    const { finalUrl, parsed } = await scrape(url);
    const citationFlow = buildCitationFlow(url, finalUrl, parsed);
    return jsonResponse({ success: true, status: 'success', message: 'Citation Flow analysis completed successfully.', data: { url: url.toString(), citation_flow: citationFlow } }, 200, headers);
  } catch (error) {
    return apiError(error, headers);
  }
}

export default onRequest;
