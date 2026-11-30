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

/** The finalized keyword list (with every source) of one topic; loaded when its row is expanded on the overview. */
export const fetchKeywordSources = (projectId, topicId, { signal } = {}) =>
  studioRequest('GET', 'overview', { query: { projectId, keywordTopic: topicId }, signal });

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

export const fetchStudioArticles = (query, { signal } = {}) =>
  studioRequest('GET', 'articles', { query, signal });

export const fetchStudioArticle = (projectId, id, { compareA, compareB, signal } = {}) =>
  studioRequest('GET', 'articles', { query: { projectId, id, compareA, compareB }, signal });

export const runStudioArticleAction = (projectId, id, action, extra = {}) =>
  studioRequest('POST', 'articles', { query: { projectId }, body: { id, action, ...extra } });

// Provided by Phase 7/8 backends; the UI handles 404/405/501 as "not available yet".
export const openArticleInEditor = (projectId, articleId, { review = false } = {}) =>
  studioRequest('POST', 'editor', { body: { projectId, articleId, action: 'open', ...(review ? { review: true } : {}) } });

// Stores edits made in the Semantic Writer editor as a new Studio version (no-op when nothing changed).
export const pullFromEditor = (projectId, articleId) =>
  studioRequest('POST', 'editor', { body: { projectId, articleId, action: 'pull' } });

// mode 'draft' (default) saves a WordPress draft; 'publish' is the owner's explicit publish action.
export const publishArticle = (projectId, articleId, mode = 'draft') =>
  studioRequest('POST', 'publish', { body: { projectId, articleId, mode } });

// WordPress connection (Task 8.1). Credentials are write-only: no call ever returns them.
export const fetchCmsConnection = (projectId, { signal } = {}) =>
  studioRequest('GET', 'cms', { query: { projectId }, signal });

export const saveCmsConnection = (projectId, { siteUrl, username, applicationPassword }) =>
  studioRequest('PUT', 'cms', { query: { projectId }, body: { siteUrl, username, applicationPassword } });

export const testCmsConnection = (projectId) =>
  studioRequest('POST', 'cms', { query: { projectId }, body: { action: 'test' } });

export const disconnectCms = (projectId) =>
  studioRequest('DELETE', 'cms', { query: { projectId } });

// Content Calendar (Task 7.2)
export const fetchCalendar = (projectId, from, to, { signal } = {}) =>
  studioRequest('GET', 'calendar', { query: { projectId, from, to }, signal });

export const rescheduleTopic = (projectId, topicId, plannedDate, extra = {}) =>
  studioRequest('PUT', 'calendar', { body: { projectId, topicId, plannedDate, ...extra } });

export const autoSchedule = (projectId, { startDate, perWeek }) =>
  studioRequest('POST', 'calendar', { body: { action: 'auto-schedule', projectId, startDate, perWeek } });

// Published Articles + GSC performance feedback (Tasks 8.2 / 8.3)
export const fetchPublishedArticles = (projectId, { signal } = {}) =>
  studioRequest('GET', 'performance', { query: { projectId, list: 'published' }, signal });

export const fetchArticlePerformance = (projectId, articleId, { signal } = {}) =>
  studioRequest('GET', 'performance', { query: { projectId, articleId }, signal });

export const syncArticlePerformance = (projectId, articleId) =>
  studioRequest('POST', 'performance', { query: { projectId }, body: { action: 'sync', articleId } });

export const requestArticleRefresh = (projectId, articleId) =>
  studioRequest('POST', 'articles', { query: { projectId }, body: { id: articleId, action: 'request-refresh' } });
