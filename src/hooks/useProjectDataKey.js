import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { getSnapshot, subscribe } from '../lib/projectDataStore.js';
import { loadProjectDataKey } from '../lib/projectsApi.js';
import { ensureProjectDataKey, needsFullLoad, projectIdOf, storeKeyFor } from '../lib/projectDataKeys.js';

/**
 * One `project_data` key of a project, complete.
 *
 * Small keys come straight from the project list. A key the list omitted (or
 * lightened) is fetched once and shared through projectDataStore; until it
 * arrives `loading` is true and `data` is null.
 *
 * Returns { data, loading, error, lazy }.
 */
export function useProjectDataKey(project, key, { enabled = true } = {}) {
  const { user } = useAuth();
  const uid = user?.uid || user?.id || '';
  const projectId = projectIdOf(project);
  const lazy = Boolean(projectId && key && needsFullLoad(project, key));
  const slot = lazy ? storeKeyFor(key) : '';

  const snapshot = useSyncExternalStore(
    useCallback((listener) => subscribe(projectId, slot, listener), [projectId, slot]),
    useCallback(() => getSnapshot(projectId, slot), [projectId, slot]),
    useCallback(() => getSnapshot(projectId, slot), [projectId, slot])
  );

  useEffect(() => {
    if (!enabled || !lazy || !uid) return;
    ensureProjectDataKey(project, key, (id, name) => loadProjectDataKey(uid, { projectId: id, key: name })).catch(() => {});
    // `project` identity changes on every list mutation; projectId/key/lazy decide the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, lazy, uid, projectId, key]);

  if (!lazy) {
    return { data: project?.project_data?.[key] ?? null, loading: false, error: null, lazy: false };
  }
  const pending = snapshot.status === 'loading' || (snapshot.status === 'idle' && enabled && Boolean(uid));
  return { data: snapshot.data ?? null, loading: pending, error: snapshot.error || null, lazy: true };
}
