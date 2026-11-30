import { useMemo } from "react";
import { useProjectSelection } from "../context/CrawlContext.jsx";
import { isKeyOmitted } from "../lib/projectDataKeys.js";
import { useProjectDataKey } from "./useProjectDataKey.js";

const KEY_ALIASES = {
  new: ["new-keywords", "newKeywords"],
  "low-hanging": ["low-hanging-keywords", "lowHangingKeywords"],
  lost: ["lost-keywords", "lostKeywords"],
  branded: ["branded-keywords", "brandedKeywords"],
  cannibalization: ["cannibalization", "keyword-cannibalization"],
};

/**
 * The first alias the project holds - either in the list's project_data or as
 * a key the list omitted for size (fetched on demand by useProjectDataKey).
 */
function savedKeyFor(project, kind) {
  const projectData = project?.project_data || project?.projectData;
  for (const key of KEY_ALIASES[kind] || []) {
    if (projectData && typeof projectData === "object" && projectData[key] != null) return key;
    if (isKeyOmitted(project, key)) return key;
  }
  return null;
}

export function useSavedKeywordAnalysis(kind) {
  const { project, storageReady } = useProjectSelection();
  const key = useMemo(() => savedKeyFor(project, kind), [kind, project]);
  const { data, loading } = useProjectDataKey(project, key, { enabled: Boolean(key) });
  const saved = key ? data ?? null : null;

  return useMemo(() => ({
    project,
    saved,
    hasSavedData: saved != null,
    isLoading: !storageReady || (Boolean(key) && loading),
  }), [key, loading, project, saved, storageReady]);
}
