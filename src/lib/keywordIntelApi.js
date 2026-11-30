import { clearSession, getSessionToken } from './authSession.js';
import { rangeToParams } from './keywordIntelUi.js';

// Dependencies are overridable so the module can be tested without a browser.
const deps = {
  fetch: (...args) => fetch(...args),
  getSessionToken,
  clearSession,
  origin: null
};

export function __setDeps(overrides) {
  Object.assign(deps, overrides);
}

export function keywordIntelUrl(query) {
  const origin = deps.origin || window.location.origin;
  const url = new URL('/api/keywords/intel', origin);
  Object.entries(query || {}).forEach(([key, value]) => {
    if (value != null && value !== '') url.searchParams.set(key, String(value));
  });
  return `${url.pathname}${url.search}`;
}

export async function intelApi(method, { body, query, signal } = {}) {
  const token = deps.getSessionToken();
  const headers = new Headers(body ? { 'Content-Type': 'application/json' } : undefined);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await deps.fetch(keywordIntelUrl(query), {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    ...(signal ? { signal } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) deps.clearSession();
  if (!response.ok) {
    const error = new Error(payload.error || `Keyword intelligence API returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

// Same normalisation as the UI helpers: invalid -> default, custom needs valid from and to.
const rangeQuery = ({ range, from, to } = {}) => rangeToParams(range, from, to);

export const LIST_KINDS = ['new', 'low-hanging', 'lost', 'all'];

export function fetchDashboard(projectId, { range, from, to, signal } = {}) {
  return intelApi('GET', { query: { view: 'dashboard', projectId, ...rangeQuery({ range, from, to }) }, signal });
}

export function fetchKeywords(kind, { projectId, range, from, to, limit, offset, sort, dir, relevance, brand, q, scope, signal } = {}) {
  if (!LIST_KINDS.includes(kind)) throw new Error(`kind must be one of: ${LIST_KINDS.join(', ')}`);
  return intelApi('GET', {
    query: { view: kind, projectId, ...rangeQuery({ range, from, to }), limit, offset, sort, dir, relevance, brand, q, scope },
    signal
  });
}

export function fetchCounts(projectId, { range, from, to, relevance, brand, q, signal } = {}) {
  return intelApi('GET', { query: { view: 'counts', projectId, ...rangeQuery({ range, from, to }), relevance, brand, q }, signal });
}

// The endpoint answers { detail: {...} }; callers want the inner object (a bare payload is passed through).
export function unwrapRelevanceDetail(payload) {
  if (payload && typeof payload === 'object' && payload.detail && typeof payload.detail === 'object') return payload.detail;
  return payload ?? null;
}

export async function fetchRelevanceDetail(projectId, keywordId, { signal } = {}) {
  return unwrapRelevanceDetail(await intelApi('GET', { query: { view: 'detail', projectId, keywordId }, signal }));
}

// state: 'relevant' | 'irrelevant' | null (clear the override)
export function setRelevanceOverride(projectId, keywordId, state, { signal } = {}) {
  return intelApi('PUT', { body: { projectId, keywordId, state: state ?? null }, signal });
}

export function fetchKeywordSettings(projectId, { signal } = {}) {
  return intelApi('GET', { query: { view: 'settings', projectId }, signal });
}

export function saveKeywordSettings(projectId, settings, { signal } = {}) {
  return intelApi('PUT', { body: { projectId, settings }, signal });
}
