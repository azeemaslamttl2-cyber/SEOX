import { configureMysqlConnection, queryOne } from '../../_lib/mysql.js';
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { fetchPublicHttpUrl, parsePublicHttpUrl } from '../../_lib/url-security.js';
import { parseCrawlText } from '../../_handlers/crawler-fetch.js';
import { requireUser } from '../../_lib/auth-token.js';

const MAX_TOKEN_LENGTH = 512;
const MAX_COMPETITORS = 5;

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function apiError(error, headers) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  const message = status >= 500 ? 'Competitor research failed.' : error.message;
  if (status >= 500) console.error(error);
  return jsonResponse({ success: false, status: status === 400 ? 'validation_error' : status === 401 ? 'unauthorized' : status === 504 ? 'timeout' : 'error', message, data: null }, status, headers);
}

function normalizeToken(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!token) fail('admin_token is required.', 400);
  if (token.length > MAX_TOKEN_LENGTH) fail('Invalid admin token.', 401);
  return token;
}

function normalizeUrl(value, field) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) fail(`${field} is required.`, 400);
  return parsePublicHttpUrl(raw, field);
}

async function authenticate(token, env) {
  const configured = String(env?.ADMIN_TOKEN || '').trim();
  if (configured && token === configured) return { id: 'configured-admin' };
  if (configured && token.split('.').length !== 3) fail('Invalid admin token.', 401);
  configureMysqlConnection(env);
  const tokenUser = await queryOne('SELECT id FROM users WHERE admin_token = ? AND is_active = 1 AND deleted_at IS NULL LIMIT 1', [token]);
  if (tokenUser) return tokenUser;
  try {
    return await requireUser(new Request('http://competitor-research.internal', { headers: { authorization: `Bearer ${token}` } }), env);
  } catch {
    fail('Invalid admin token.', 401);
  }
}

function domainOf(value) {
  try { return new URL(value).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
}

export const AI_VISIBILITY_UNAVAILABLE = {
  status: 'UNAVAILABLE',
  provenance: 'UNAVAILABLE',
  reason: 'AI visibility of each competitor (mentions and citations in ChatGPT, Gemini, Claude, Perplexity and Grok) is not measured here. No AI platform is queried by this tool.',
  link: '/brand-radar',
};

/** Observed facts about one fetched page. Every field is read from the page; nothing is estimated. */
export function pageFacts(parsed, finalUrl) {
  const audit = parsed?.audit || {};
  const headings = Array.isArray(parsed?.headings) ? parsed.headings : [];
  const links = (Array.isArray(parsed?.links) ? parsed.links : []).map((l) => (typeof l === 'string' ? { url: l } : l)).filter((l) => l && typeof l.url === 'string');
  const domain = domainOf(finalUrl);
  const external = links.filter((l) => { const d = domainOf(l.url); return d && d !== domain; });
  const schemaTypes = Array.isArray(audit.schemaTypes) ? [...new Set(audit.schemaTypes.map(String))] : [];
  return {
    domain,
    finalUrl,
    title: audit.titleText || '',
    metaDescription: audit.metaDescriptionText || '',
    wordCount: Number(audit.wordCount) || 0,
    headingCount: headings.length,
    h1Count: Number(audit.h1Count) || 0,
    linkCount: links.length,
    externalLinkCount: external.length,
    schemaTypes,
    provenance: 'MEASURED',
  };
}

async function analyzeUrl(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetchPublicHttpUrl(url.toString(), { signal: controller.signal, headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5' } });
    if (!response.ok) fail(`Website returned HTTP ${response.status} for ${url}.`, 502);
    const contentType = response.headers.get('content-type') || 'text/html';
    const html = (await response.text()).slice(0, 2000000);
    const finalUrl = response.url || url.toString();
    const parsed = parseCrawlText(html, contentType, finalUrl);
    return { url: url.toString(), finalUrl, parsed };
  } catch (error) {
    if (error?.name === 'AbortError') fail(`Competitor research timed out while scraping ${url}.`, 504);
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function onRequest({ request, env }) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') return apiError(Object.assign(new Error('Method not allowed. Use POST.'), { status: 405 }), headers);
  try {
    const body = await readJson(request);
    const token = normalizeToken(body?.admin_token);
    await authenticate(token, env);
    const projectInput = body?.project_url ?? body?.url;
    const projectUrl = normalizeUrl(projectInput, 'project_url');
    if (!Array.isArray(body?.competitors)) fail('competitors must be an array.', 400);
    if (body.competitors.length > MAX_COMPETITORS) fail(`A maximum of ${MAX_COMPETITORS} competitors is allowed.`, 400);
    const competitorUrls = [...new Set(body.competitors.map((value) => normalizeUrl(value, 'competitor URL').toString()))]
      .filter((value) => value !== projectUrl.toString());
    const analyzed = await Promise.all([projectUrl.toString(), ...competitorUrls].map((value) => analyzeUrl(new URL(value))));
    const checkedAt = new Date().toISOString();
    const results = analyzed.map(({ finalUrl, parsed }) => ({ ...pageFacts(parsed, finalUrl), checkedAt }));
    return jsonResponse({ success: true, status: 'success', message: 'Competitor research completed successfully.', data: { schema_version: 2, method: 'Observed page facts per URL (MEASURED/CALCULATED). No AI platform is queried.', project_url: projectUrl.toString(), competitors: competitorUrls, results, aiVisibility: AI_VISIBILITY_UNAVAILABLE, checkedAt } }, 200, headers);
  } catch (error) {
    return apiError(error, headers);
  }
}

export default onRequest;
