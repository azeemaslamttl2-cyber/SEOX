import { useEffect, useMemo, useRef } from "react";
import {
  EMPTY_GSC_PERFORMANCE_METRICS,
  fetchProjectGscPerformance,
} from "../lib/gscPerformance.js";
import { saveToolResult } from "../lib/projectsApi.js";
import { useProjectData } from "./useProjectData.js";
import {
  isGscDashboardCacheFresh,
  readGscDashboardCache,
  writeGscDashboardCache,
} from "../lib/gscDashboardCache.js";

function userIdFor(user) {
  return user?.uid || user?.id || "";
}

function projectKeyFor(project) {
  return project?.id || project?.fullUrl || project?.url || project?.domain || "";
}

const INITIAL_STATE = {
  status: "idle",
  summary: "Waiting for website",
  detail: "",
  metrics: EMPTY_GSC_PERFORMANCE_METRICS,
  previousMetrics: EMPTY_GSC_PERFORMANCE_METRICS,
  deltas: EMPTY_GSC_PERFORMANCE_METRICS,
  dailyData: [],
  topQueries: [],
  topPages: [],
  quickWins: [],
  siteUrl: "",
  fetchedAt: "",
};

/**
 * Search Console performance for the dashboard.
 *
 * Three layers keep this fast (see gscDashboardCache.js):
 *   memory store -> localStorage snapshot -> MySQL, with Google only asked when
 *   the snapshot is older than its TTL. A stored snapshot is shown on the very
 *   first paint (no loading state), and an old one is refreshed in the
 *   background while it stays on screen.
 *
 * The returned shape is unchanged, so `Dashboard.jsx` needs no edit.
 */
export function useDashboardGscMetrics(project, user) {
  const projectKey = projectKeyFor(project);
  const userId = userIdFor(user);

  // Read synchronously so the first render after a reload or project switch
  // already has numbers; the effect below decides whether to refresh them.
  const seeded = useMemo(
    () => readGscDashboardCache(userId, project?.id || ""),
    [userId, project?.id]
  );
  const forceLiveRef = useRef(false);
  const needsRefreshRef = useRef(false);

  const { data: storeData, status, error, refresh } = useProjectData(
    "gsc:performance",
    async () => {
      // Read again here (not the memo): this also runs when the in-memory entry
      // expires, and the snapshot may have been rewritten since first render.
      const stored = readGscDashboardCache(userId, project?.id || "");
      if (stored && !forceLiveRef.current) {
        if (!isGscDashboardCacheFresh(stored)) needsRefreshRef.current = true;
        return stored.data; // no network: fresh, or shown now and refreshed below
      }

      const live = forceLiveRef.current;
      const next = await fetchProjectGscPerformance(project, { userId, skipSaved: live });
      forceLiveRef.current = false;

      writeGscDashboardCache(userId, project?.id || "", next);

      // Persisting the snapshot is a side effect of a successful fetch, not
      // something the cache should repeat on a cache hit.
      if (userId && project?.id && next.status === "complete") {
        await saveToolResult(userId, {
          projectId: project.id,
          projectUrl: project.fullUrl || project.url || project.domain || "",
          toolKey: "gsc",
          result: next,
        }).catch(() => {
          // A failed write must not invalidate metrics we already have.
        });
      }

      return next;
    },
    { staleTime: 15 * 60 * 1000, enabled: Boolean(project && projectKey) }
  );

  // A stored snapshot older than its TTL was served instantly; ask Google in the
  // background and let the numbers update in place.
  useEffect(() => {
    if (!storeData || !needsRefreshRef.current) return;
    needsRefreshRef.current = false;
    forceLiveRef.current = true;
    refresh().catch(() => {
      forceLiveRef.current = false; // keep showing the stored numbers
    });
  }, [storeData, refresh]);

  const data = storeData || seeded?.data;

  return useMemo(() => {
    if (!project) return INITIAL_STATE;

    if (status === "error" && !data) {
      return {
        ...INITIAL_STATE,
        status: "error",
        summary: "GSC error",
        detail: error?.message || "Could not load Search Console metrics.",
      };
    }

    if (!data) {
      return {
        ...INITIAL_STATE,
        status: "loading",
        summary: "Fetching GSC",
        detail: "Loading Search Console performance for the selected website.",
      };
    }

    return {
      ...INITIAL_STATE,
      ...data,
      status: data.status || "complete",
      metrics: data.metrics || EMPTY_GSC_PERFORMANCE_METRICS,
      previousMetrics: data.previousMetrics || EMPTY_GSC_PERFORMANCE_METRICS,
      deltas: data.deltas || EMPTY_GSC_PERFORMANCE_METRICS,
    };
  }, [data, error, project, status]);
}
