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

export function studioUrl(path, query) {
  const origin = deps.origin || window.location.origin;
  const url = new URL(`/api/studio/${path}`, origin);
  Object.entries(query || {}).forEach(([key, value]) => {
    if (value != null && value !== '') url.searchParams.set(key, String(value));
  });
  return `${url.pathname}${url.search}`;
}

export async function studioRequest(method, path, { body, query, signal } = {}) {
  const token = deps.getSessionToken();
  const headers = new Headers(body ? { 'Content-Type': 'application/json' } : undefined);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await deps.fetch(studioUrl(path, query), {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    ...(signal ? { signal } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) deps.clearSession();
  if (!response.ok) {
    const error = new Error(payload.error || `Studio API returned HTTP ${response.status}`);
    error.status = response.status;
    if (Array.isArray(payload.errors)) error.errors = payload.errors;
    throw error;
  }
  return payload;
}

export const fetchStudioOverview = (projectId, { signal } = {}) =>
  studioRequest('GET', 'overview', { query: { projectId }, signal });

export const fetchStudioRun = (projectId, { signal } = {}) =>
  studioRequest('GET', 'runs', { query: { projectId }, signal });

export const runStudioAction = (projectId, action, extra = {}) =>
  studioRequest('POST', 'runs', { query: { projectId }, body: { action, ...extra } });

export const fetchStudioSettings = (projectId, { signal } = {}) =>
  studioRequest('GET', 'settings', { query: { projectId }, signal });

export const saveStudioSettings = (projectId, settings) =>
  studioRequest('PUT', 'settings', { query: { projectId }, body: { settings } });

export const fetchStudioTopicTree = (projectId, { signal } = {}) =>
  studioRequest('GET', 'topics', { query: { projectId, tree: 1 }, signal });

export const updateStudioTopic = (projectId, id, patch) =>
  studioRequest('PUT', 'topics', { query: { projectId }, body: { id, ...patch } });

export const bulkStudioTopicApproval = (projectId, ids, approval) =>
  studioRequest('POST', 'topics', { query: { projectId }, body: { action: 'bulk', ids, approval } });

export const rediscoverStudioTopics = (projectId) =>
  studioRequest('POST', 'topics', { query: { projectId }, body: { action: 'rediscover' } });

export const fetchCompetitors = (projectId, topicId, { signal } = {}) =>
  studioRequest('GET', 'competitors', { query: { projectId, topicId }, signal });

export const fetchSemantic = (projectId, topicId, { signal } = {}) =>
  studioRequest('GET', 'semantic', { query: { projectId, topicId }, signal });

export const retrySemantic = (projectId, topicId, tools, { signal } = {}) =>
  studioRequest('POST', 'semantic', {
    body: { projectId, topicId, action: 'retry', ...(Array.isArray(tools) && tools.length ? { tools } : {}) },
    signal
  });

export const fetchStudioPrompts = (projectId, { signal } = {}) =>
  studioRequest('GET', 'prompts', { query: { projectId }, signal });

export const fetchStudioPrompt = (projectId, id, { signal } = {}) =>
  studioRequest('GET', 'prompts', { query: { projectId, id }, signal });

export const saveStudioPromptVersion = (projectId, id, promptText) =>
  studioRequest('PUT', 'prompts', { query: { projectId }, body: { id, promptText } });

export const approveStudioPrompt = (projectId, id) =>
  studioRequest('POST', 'prompts', { query: { projectId }, body: { action: 'approve', id } });

export const regenerateStudioPrompt = (projectId, topicId) =>
  studioRequest('POST', 'prompts', { query: { projectId }, body: { action: 'regenerate', topicId } });

export const compareStudioPrompts = (projectId, a, b) =>
  studioRequest('POST', 'prompts', { query: { projectId }, body: { action: 'compare', a, b } });

export const generateStudioArticle = (projectId, id) =>
  studioRequest('POST', 'prompts', { query: { projectId }, body: { action: 'generate-article', id } });
