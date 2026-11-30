// GTmetrix REST API 2.0 client (https://gtmetrix.com/api/docs/2.0/). The only file that talks to GTmetrix.
//
// Contract (from the official docs, nothing assumed):
//  - Base https://gtmetrix.com/api/2.0/, HTTP Basic auth with the API key as the username and a blank password.
//  - JSON:API bodies (application/vnd.api+json). Errors: { errors: [{ status, code, title, detail }] }.
//  - POST /tests -> 202 (Location header, meta.credits_left / credits_used). GET /tests/{id} -> 200 while queued/started
//    (Retry-After: 3), 303 to /reports/{id} when completed, 200 with state "error" when it failed.
//  - 429 E42900 = too many concurrent tests, E42901 = global rate limit (X-RateLimit-* headers), 402 E40201 = no credits.
//
// Every function takes `fetchImpl` so tests run without the network. The API key is only ever used to build the
// Authorization header; it is redacted from every error message.

export const GTMETRIX_ORIGIN = 'https://gtmetrix.com';
const BASE = `${GTMETRIX_ORIGIN}/api/2.0`;
const JSON_API = 'application/vnd.api+json';
const MAX_RESPONSE_BYTES = 40 * 1024 * 1024; // HAR / Lighthouse JSON can be large; never read more than this

export class GtmetrixError extends Error {
  constructor(kind, message, { status, code, retryable = false, retryAfterMs } = {}) {
    super(message);
    this.name = 'GtmetrixError';
    this.kind = kind; // invalid_key | no_credits | forbidden | not_found | concurrent_limit | rate_limited | bad_request | upstream | timeout | too_large
    if (status !== undefined) this.status = status;
    if (code) this.code = code;
    this.retryable = retryable;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

const redact = (text, key) => {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('[redacted]');
  return out.slice(0, 400);
};

const basicAuth = (apiKey) => `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`;

/** Resolves a path or a link from a GTmetrix response to an absolute URL on gtmetrix.com, or throws. */
export function resolveGtmetrixUrl(pathOrUrl) {
  const raw = String(pathOrUrl || '').trim();
  if (!raw) throw new GtmetrixError('bad_request', 'Missing GTmetrix URL.');
  let url;
  try {
    url = raw.startsWith('http') ? new URL(raw) : new URL(raw.startsWith('/api/') ? raw : `/api/2.0/${raw.replace(/^\//, '')}`, GTMETRIX_ORIGIN);
  } catch {
    throw new GtmetrixError('bad_request', 'Invalid GTmetrix URL.');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'gtmetrix.com') {
    throw new GtmetrixError('bad_request', 'Refusing to call a non-GTmetrix host.');
  }
  return url.toString();
}

function headerNumber(headers, name) {
  const value = Number(headers.get(name));
  return Number.isFinite(value) ? value : null;
}

function mapError(response, payload, apiKey) {
  const first = Array.isArray(payload?.errors) ? payload.errors[0] : null;
  const code = first?.code ? String(first.code) : undefined;
  const detail = redact(first?.detail || first?.title || `GTmetrix returned HTTP ${response.status}`, apiKey);
  const status = response.status;
  if (status === 401) return new GtmetrixError('invalid_key', 'GTmetrix rejected the API key.', { status, code });
  if (status === 402) return new GtmetrixError('no_credits', 'Your GTmetrix account has no API credits left.', { status, code });
  if (status === 403) return new GtmetrixError('forbidden', detail, { status, code });
  if (status === 404) return new GtmetrixError('not_found', detail, { status, code });
  if (status === 429) {
    const reset = headerNumber(response.headers, 'x-ratelimit-reset');
    let retryAfterMs = 60000;
    if (reset !== null) retryAfterMs = Math.max(1000, (reset > 1e9 ? reset * 1000 - Date.now() : reset * 1000));
    if (code === 'E42900') {
      return new GtmetrixError('concurrent_limit', 'GTmetrix is already running the maximum number of tests for this account. Try again in a minute.', { status, code, retryable: true, retryAfterMs: 15000 });
    }
    return new GtmetrixError('rate_limited', 'GTmetrix rate limit reached. Try again shortly.', { status, code, retryable: true, retryAfterMs });
  }
  if (status >= 500) return new GtmetrixError('upstream', `GTmetrix is unavailable (HTTP ${status}).`, { status, code, retryable: true });
  return new GtmetrixError('bad_request', detail, { status, code });
}

/**
 * One request. Returns { status, headers, json, text, rate }. `raw: true` returns text (no JSON parse) for resource
 * downloads. `redirect: 'manual'` is used for GET /tests/{id}, where the 303 Location is the signal.
 */
export async function gtmetrixRequest({ apiKey, method = 'GET', path, body, fetchImpl = fetch, timeoutMs = 30000, redirect = 'follow', raw = false } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new GtmetrixError('invalid_key', 'GTmetrix API key is not configured.');
  const url = resolveGtmetrixUrl(path);
  const headers = { Authorization: basicAuth(key), Accept: raw ? '*/*' : JSON_API };
  if (body !== undefined) headers['Content-Type'] = JSON_API;

  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new GtmetrixError('timeout', `GTmetrix request timed out after ${timeoutMs}ms.`, { retryable: true });
    }
    throw new GtmetrixError('upstream', `GTmetrix network error: ${redact(error?.message, key)}`, { retryable: true });
  }

  const rate = {
    limit: headerNumber(response.headers, 'x-ratelimit-limit'),
    remaining: headerNumber(response.headers, 'x-ratelimit-remaining'),
    reset: headerNumber(response.headers, 'x-ratelimit-reset'),
  };

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new GtmetrixError('too_large', 'GTmetrix returned a file larger than the allowed size.');
  }

  const isRedirect = response.status >= 300 && response.status < 400;
  const text = isRedirect ? '' : await response.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new GtmetrixError('too_large', 'GTmetrix returned a file larger than the allowed size.');

  let json = null;
  if (!raw && text) {
    try { json = JSON.parse(text); } catch { json = null; }
  }

  if (!response.ok && !isRedirect) throw mapError(response, json, key);
  return { status: response.status, headers: response.headers, json, text, rate };
}

/** GET /status: the account (credits, plan). Used to verify a key. */
export async function getAccountStatus(apiKey, opts = {}) {
  const { json } = await gtmetrixRequest({ apiKey, path: 'status', ...opts });
  const a = json?.data?.attributes || {};
  return {
    apiCredits: a.api_credits ?? null,
    apiRefill: a.api_refill ?? null,
    apiRefillAmount: a.api_refill_amount ?? null,
    accountType: a.account_type ?? null,
    proAnalysisOptions: a.account_pro_analysis_options_access ?? null,
    proLocations: a.account_pro_locations_access ?? null,
  };
}

/** POST /tests. Only documented attributes are sent. Returns { testId, state, creditsLeft, creditsUsed }. */
export async function startTest(apiKey, { url, location, browser, report = 'lighthouse', retention } = {}, opts = {}) {
  const attributes = { url, report };
  if (location) attributes.location = String(location);
  if (browser) attributes.browser = String(browser);
  if (retention) attributes.retention = retention;
  const { status, json, headers } = await gtmetrixRequest({ apiKey, method: 'POST', path: 'tests', body: { data: { type: 'test', attributes } }, ...opts });
  const testId = json?.data?.id || String(headers.get('location') || '').split('/').filter(Boolean).pop() || null;
  if (!testId) throw new GtmetrixError('upstream', 'GTmetrix accepted the test but returned no test id.', { status });
  return {
    testId: String(testId),
    state: json?.data?.attributes?.state || 'queued',
    creditsLeft: json?.meta?.credits_left ?? null,
    creditsUsed: json?.meta?.credits_used ?? null,
  };
}

/**
 * GET /tests/{id}. Completed tests answer 303 with Location: /api/2.0/reports/{report_id}; the body's links.report is the
 * same id. Returns { state, reportId, error, retryAfterMs }.
 */
export async function getTest(apiKey, testId, opts = {}) {
  const res = await gtmetrixRequest({ apiKey, path: `tests/${encodeURIComponent(testId)}`, redirect: 'manual', ...opts });
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location') || '';
    const reportId = location.split('/').filter(Boolean).pop() || null;
    return { state: 'completed', reportId, error: null, retryAfterMs: 0 };
  }
  const attrs = res.json?.data?.attributes || {};
  const link = res.json?.data?.links?.report;
  const retry = Number(res.headers.get('retry-after'));
  return {
    state: attrs.state || 'queued',
    reportId: attrs.state === 'completed' && link ? String(link).split('/').filter(Boolean).pop() : null,
    error: attrs.error ? redact(attrs.error, apiKey) : null,
    retryAfterMs: Number.isFinite(retry) && retry > 0 ? retry * 1000 : 3000,
  };
}

/** GET /reports/{id} -> { id, attributes, links }. */
export async function getReport(apiKey, reportId, opts = {}) {
  const { json } = await gtmetrixRequest({ apiKey, path: `reports/${encodeURIComponent(reportId)}`, ...opts });
  const data = json?.data;
  if (!data || data.type !== 'report') throw new GtmetrixError('upstream', 'GTmetrix returned an unexpected report response.');
  return { id: String(data.id), attributes: data.attributes || {}, links: data.links || {} };
}

/** Downloads a JSON report resource (lighthouse, har, resource summary) by the link GTmetrix gave us. */
export async function getJsonResource(apiKey, link, opts = {}) {
  const { text } = await gtmetrixRequest({ apiKey, path: link, raw: true, ...opts, timeoutMs: opts.timeoutMs || 60000 });
  try {
    return JSON.parse(text);
  } catch {
    throw new GtmetrixError('upstream', 'GTmetrix returned a resource that is not valid JSON.');
  }
}

/** Test locations and browsers, for the run-test form. */
export async function listLocations(apiKey, opts = {}) {
  const { json } = await gtmetrixRequest({ apiKey, path: 'locations', ...opts });
  return (json?.data || []).map((l) => ({
    id: String(l.id), name: l.attributes?.name || String(l.id), region: l.attributes?.region || null,
    isDefault: !!l.attributes?.default, accessible: l.attributes?.account_has_access !== false,
    browsers: (l.attributes?.browsers || []).map(String),
  }));
}

export async function listBrowsers(apiKey, opts = {}) {
  const { json } = await gtmetrixRequest({ apiKey, path: 'browsers', ...opts });
  return (json?.data || []).map((b) => ({
    id: String(b.id), name: b.attributes?.name || String(b.id), platform: b.attributes?.platform || null,
    device: b.attributes?.device || null, lighthouse: b.attributes?.lighthouse !== false,
  }));
}
