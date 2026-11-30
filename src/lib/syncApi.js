import { clearSession, getSessionToken } from './authSession.js';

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

export function syncApiUrl(query) {
  const origin = deps.origin || window.location.origin;
  const url = new URL('/api/sync', origin);
  Object.entries(query || {}).forEach(([key, value]) => {
    if (value != null && value !== '') url.searchParams.set(key, String(value));
  });
  return `${url.pathname}${url.search}`;
}

async function syncApi(method, body, query) {
  const token = deps.getSessionToken();
  const headers = new Headers(body ? { 'Content-Type': 'application/json' } : undefined);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await deps.fetch(syncApiUrl(query), { method, headers, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) deps.clearSession();
  if (!response.ok) {
    const error = new Error(payload.error || `Sync API returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

export function fetchOverview({ limit, offset, status, automation, mode, failed } = {}) {
  return syncApi('GET', null, { view: 'overview', limit, offset, status, automation, mode, failed: failed ? 1 : undefined });
}

export function fetchProjectSync(projectId) {
  return syncApi('GET', null, { projectId });
}

export function saveProjectSync(projectId, settings) {
  return syncApi('PUT', { projectId, settings });
}

export function setProjectPaused(projectId, paused) {
  return syncApi('PUT', { projectId, pause: Boolean(paused) });
}

export function runProjectSync(projectId, { scope = 'all', mode } = {}) {
  return syncApi('POST', { projectId, action: 'run', scope, ...(mode ? { mode } : {}) });
}

export function fetchCrawlPages(projectId, { state, limit, offset } = {}) {
  return syncApi('GET', null, { projectId, view: 'pages', state, limit, offset });
}
