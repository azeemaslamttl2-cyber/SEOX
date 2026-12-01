import { clearSession, getSessionToken } from './authSession.js';
import { invalidateProjectDataKeys, stripListArtifacts } from './projectDataKeys.js';

function projectApiUrl(query) {
  const url = new URL('/api/projects', window.location.origin);
  Object.entries(query || {}).forEach(([key, value]) => { if (value != null && value !== '') url.searchParams.set(key, String(value)); });
  return `${url.pathname}${url.search}`;
}
function projectInfoApiUrl(query) {
  const url = new URL('/api/project-info', window.location.origin);
  Object.entries(query || {}).forEach(([key, value]) => { if (value != null && value !== '') url.searchParams.set(key, String(value)); });
  return `${url.pathname}${url.search}`;
}
async function projectApi(method, body, query, { preserveSession = false } = {}) {
  const token = getSessionToken();
  const headers = new Headers(body ? { 'Content-Type': 'application/json' } : undefined);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(projectApiUrl(query), { method, headers, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401 && !preserveSession) clearSession();
  if (!response.ok) throw new Error(payload.error || `Project API returned HTTP ${response.status}`);
  return payload;
}
async function projectInfoApi(method, body, query, { preserveSession = false } = {}) {
  const token = getSessionToken();
  const headers = new Headers(body ? { 'Content-Type': 'application/json' } : undefined);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(projectInfoApiUrl(query), { method, headers, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401 && !preserveSession) clearSession();
  if (!response.ok) throw new Error(payload.error || `Project Info API returned HTTP ${response.status}`);
  return payload;
}
export async function loadProjects(uid) {
  if (!uid) return { projects: [], selectedProjectId: null, deletedProjectIds: [] };
  const payload = await projectApi('GET');
  return { projects: Array.isArray(payload.projects) ? payload.projects : [], selectedProjectId: payload.selectedProjectId || null, deletedProjectIds: Array.isArray(payload.deletedProjectIds) ? payload.deletedProjectIds : [] };
}
// The list carries a size-shaped project_data (omitted keys, light crawl copies);
// stripListArtifacts keeps those list-only artefacts out of the save.
export function saveProjectWithMeta(uid, project, meta) { return !uid || !project?.id ? null : projectApi('POST', { action: 'saveProjectWithMeta', project: stripListArtifacts(project), selectedProjectId: meta.selectedProjectId || project.id, deletedProjectIds: meta.deletedProjectIds }); }
export function deleteProject(uid, projectId) { return !uid || !projectId ? undefined : projectApi('DELETE', { projectId }); }
export function saveProjectMeta(uid, meta) { return !uid ? undefined : projectApi('POST', { action: 'saveMeta', ...meta }); }
/** Full value of one project_data key the list omitted or lightened. */
export async function loadProjectDataKey(uid, { projectId, key }) {
  if (!uid || !projectId || !key) return null;
  const payload = await projectApi('GET', null, { action: 'projectDataKey', projectId, key }, { preserveSession: true });
  return payload.value ?? null;
}
/** Completed crawls with saved Localization data, newest first. */
export async function loadLocalizationHistory(uid, { projectId }) {
  if (!uid || !projectId) return [];
  const payload = await projectApi('GET', null, { action: 'localizationHistory', projectId }, { preserveSession: true });
  return payload.crawls || [];
}
export async function loadLocalizationCrawl(uid, { projectId, crawlId }) {
  const payload = await projectApi('GET', null, { action: 'localizationCrawl', projectId, crawlId }, { preserveSession: true });
  return payload.crawl;
}
export async function loadToolResult(uid, params) { return !uid ? null : (await projectApi('GET', null, { action: 'toolResult', ...params }, { preserveSession: true })).result || null; }
/** Like loadToolResult, but returns { result, version, notModified } so an unchanged copy is not downloaded again. */
export async function loadToolResultIfChanged(uid, params) {
  if (!uid) return { result: null, version: '' };
  const query = { action: 'toolResult', projectId: params.projectId, toolKey: params.toolKey };
  if (params.knownVersion) query.knownVersion = params.knownVersion;
  const payload = await projectApi('GET', null, query, { preserveSession: true });
  return { result: payload.result || null, version: payload.version || '', notModified: Boolean(payload.notModified) };
}
/** Several tool results for one project in one request: { [toolKey]: { result, updatedAt } }. */
export async function loadToolResults(uid, { projectId, keys }) {
  if (!uid || !projectId || !Array.isArray(keys) || !keys.length) return {};
  const payload = await projectApi('GET', null, { action: 'toolResults', projectId, keys: keys.join(',') }, { preserveSession: true });
  return payload.results || {};
}
// A successful save makes any lazily loaded copy of the saved key(s) stale.
export function saveToolResult(uid, body) {
  return !uid
    ? undefined
    : projectApi('POST', { action: 'saveToolResult', ...body }, undefined, { preserveSession: true }).then((payload) => {
      invalidateProjectDataKeys(body?.projectId, [body?.toolKey]);
      return payload;
    });
}
export function saveProjectData(uid, body) {
  return !uid
    ? undefined
    : projectApi('POST', { action: 'saveProjectData', ...body }, undefined, { preserveSession: true }).then((payload) => {
      invalidateProjectDataKeys(body?.projectId, body?.key ? [body.key] : Object.keys(body?.projectData || {}));
      return payload;
    });
}

export async function saveProjectDataObject(uid, { projectId, projectData }) {
  if (!uid || !projectId || !projectData || typeof projectData !== 'object') return null;
  const payload = await projectApi('POST', {
    action: 'saveProjectData',
    projectId,
    key: 'branded-keywords',
    value: projectData['branded-keywords'] || [],
  }, undefined, { preserveSession: true });
  invalidateProjectDataKeys(projectId, ['branded-keywords']);
  return payload;
}
export async function loadProjectInfo(uid, params) {
  if (!uid) return null;
  const payload = await projectInfoApi('GET', null, params);
  return payload;
}
