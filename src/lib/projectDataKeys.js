import { fetchIfNeeded, getSnapshot, invalidate } from './projectDataStore.js';

/**
 * Lazy access to large `project_data` keys.
 *
 * GET /api/projects returns a size-shaped project_data: keys larger than the
 * server's list limit are left out and named in `project.project_data_omitted`
 * ({ key: bytes }); crawl keys (crawlState/auditor/auditState) are replaced by a
 * LIGHT copy whose row list is cut to the newest rows and flagged
 * `latestUrlsTruncated: true`.
 *
 * Readers that need the full value call ensureProjectDataKey(), which fetches it
 * once (GET /api/projects?action=projectDataKey) and keeps it in the in-memory
 * projectDataStore - never on the project object, so a later save cannot send it
 * back, and never in localStorage.
 */

export const LIGHT_FLAG = 'latestUrlsTruncated';

const hasOwn = (object, key) => Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function projectIdOf(project) {
  return String(project?.id || project?.project_id || '');
}

/** True for a light (list-only) crawl copy. Such a value must never be saved. */
export function isLightValue(value) {
  if (!isObject(value)) return false;
  return value[LIGHT_FLAG] === true || (isObject(value.stats) && value.stats[LIGHT_FLAG] === true);
}

export function isKeyOmitted(project, key) {
  return hasOwn(project?.project_data_omitted, key);
}

/** The project carries the complete value of `key` (present and not light). */
export function hasFullValue(project, key) {
  const data = project?.project_data;
  return hasOwn(data, key) && !isLightValue(data[key]);
}

/** The complete value exists on the server but not on this project object. */
export function needsFullLoad(project, key) {
  if (!project || !key || hasFullValue(project, key)) return false;
  return isKeyOmitted(project, key) || isLightValue(project?.project_data?.[key]);
}

export function storeKeyFor(key) {
  return `project_data:${key}`;
}

/**
 * Resolves the complete value of one project_data key.
 *
 * @param project  project object from the list
 * @param key      project_data key
 * @param loader   (projectId, key) => Promise<value>; injected so tests and
 *                 non-React callers can supply their own transport
 */
export function ensureProjectDataKey(project, key, loader) {
  if (!needsFullLoad(project, key)) {
    return Promise.resolve(project?.project_data?.[key] ?? null);
  }
  const projectId = projectIdOf(project);
  if (!projectId || typeof loader !== 'function') return Promise.resolve(null);
  return fetchIfNeeded(projectId, storeKeyFor(key), () => loader(projectId, key), { staleTime: Infinity });
}

/** Synchronous read: the list value when complete, otherwise whatever was lazy-loaded. */
export function readProjectDataKey(project, key) {
  if (!needsFullLoad(project, key)) return project?.project_data?.[key] ?? null;
  return getSnapshot(projectIdOf(project), storeKeyFor(key)).data ?? null;
}

/** Marks every lazily loaded key of these projects stale (after a forced list refresh). */
export function invalidateOmittedKeys(projects) {
  (projects || []).forEach((project) => {
    const projectId = projectIdOf(project);
    if (!projectId) return;
    const keys = new Set([
      ...Object.keys(project?.project_data_omitted || {}),
      ...Object.keys(project?.project_data || {}).filter((key) => isLightValue(project.project_data[key])),
    ]);
    keys.forEach((key) => invalidate(projectId, storeKeyFor(key)));
  });
}

/**
 * After a successful save of these keys, a lazily loaded copy is stale: mark
 * it so the next reader fetches the saved value instead of the cached one.
 */
export function invalidateProjectDataKeys(projectId, keys) {
  const id = String(projectId || '');
  if (!id) return;
  (keys || []).filter(Boolean).forEach((key) => invalidate(id, storeKeyFor(key)));
}

/**
 * Copy of a project that is safe to send back to the server: the omitted-key
 * map is dropped and light crawl copies are removed from project_data (the
 * server merges per key, so an absent key is left untouched).
 */
export function stripListArtifacts(project) {
  if (!project || typeof project !== 'object') return project;
  const { project_data_omitted: _omitted, project_data_omitted_total: _total, ...rest } = project;
  if (!isObject(rest.project_data)) return rest;
  const projectData = {};
  Object.entries(rest.project_data).forEach(([key, value]) => {
    if (!isLightValue(value)) projectData[key] = value;
  });
  return { ...rest, project_data: projectData };
}
