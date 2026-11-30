import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { createCompetitorSchemaStore } from "../lib/competitorSchemaStore.js";
import { loadToolResult, saveToolResult } from "../lib/projectsApi.js";
import { useSelectedProjectDomain } from "./useSelectedProjectDomain.js";

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// One store for the whole app, so the data stays in global state when the page is left and opened again.
const store = createCompetitorSchemaStore({ storage: browserStorage(), load: loadToolResult, save: saveToolResult });

/** The selected website's Competitor Schema data and its setters. */
export function useCompetitorSchema() {
  const { user } = useAuth();
  const { project, projectUrl } = useSelectedProjectDomain();
  const uid = user?.uid || "";
  const projectId = project?.id || "";
  const ctx = useMemo(() => ({ uid, projectId, projectUrl }), [uid, projectId, projectUrl]);
  const { data, error } = useSyncExternalStore(store.subscribe, () => store.getSnapshot(ctx));

  useEffect(() => {
    store.open(ctx);
  }, [ctx]);

  const setUrls = useCallback((value) => store.update(ctx, "urls", value), [ctx]);
  const setResults = useCallback((value) => store.update(ctx, "results", value), [ctx]);
  const setAiRecommendations = useCallback((value) => store.update(ctx, "aiRecommendations", value), [ctx]);
  const setGeneratedTemplate = useCallback((value) => store.update(ctx, "generatedTemplate", value), [ctx]);

  return { ...data, projectId, saveError: error, setUrls, setResults, setAiRecommendations, setGeneratedTemplate };
}
