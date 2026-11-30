import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { getSessionToken } from "../lib/authSession.js";
import { createEntityExtractionsStore } from "../lib/entityExtractionsStore.js";
import { useSelectedProjectDomain } from "./useSelectedProjectDomain.js";

const PATH = "/api/schema/entity-extractions";

async function call(method, params, body) {
  const url = new URL(PATH, window.location.origin);
  Object.entries(params || {}).forEach(([key, value]) => url.searchParams.set(key, String(value)));
  const token = getSessionToken();
  const response = await fetch(url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || `The request failed (HTTP ${response.status}).`), { status: response.status });
  return data;
}

const api = {
  list: (projectId, { page, pageSize }) => call("GET", { projectId, page, pageSize }),
  get: async (projectId, id) => (await call("GET", { projectId, id })).extraction,
  extract: async (projectId, body) => (await call("POST", null, { action: "extract", projectId, ...body })).extraction,
  save: async (projectId, id, form) => (await call("POST", null, { action: "save", projectId, id, form })).extraction,
  remove: (projectId, id) => call("DELETE", { projectId, id }),
};

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// One store for the whole app: results stay in global state, and a running extraction survives leaving the page.
const store = createEntityExtractionsStore({ storage: browserStorage(), api });

/** The selected website's entity extractions. Pass enabled=false on pages that do not show them. */
export function useEntityExtractions(enabled = true) {
  const { user, isAdmin } = useAuth();
  const { project, projectDomain } = useSelectedProjectDomain();
  const uid = user?.uid || "";
  const projectId = project?.id || "";
  const ctx = useMemo(() => ({ uid, projectId }), [uid, projectId]);
  const state = useSyncExternalStore(store.subscribe, () => store.getSnapshot(ctx));

  useEffect(() => {
    if (enabled) store.open(ctx);
  }, [ctx, enabled]);

  const actions = useMemo(() => ({
    extract: (body) => store.extract(ctx, body),
    save: (form) => store.save(ctx, form),
    view: (id) => store.view(ctx, id),
    remove: (id) => store.remove(ctx, id),
    setPage: (page) => store.setPage(ctx, page),
    setPageSize: (size) => store.setPageSize(ctx, size),
  }), [ctx]);

  return { ...state, ...actions, projectId, projectDomain, canDelete: Boolean(isAdmin) };
}
