import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyModuleCards,
  createEmptyProjectToolChecks,
  loadModuleCards,
  loadProjectToolChecks,
  runProjectToolChecks,
  saveProjectToolChecks,
  shouldRunProjectToolChecks,
  syncModuleResultToDashboardCache,
} from "../lib/projectToolChecks.js";
import { useSpeedWatch } from "./useSpeedWatch.js";
import { loadToolResult, saveToolResult } from "../lib/projectsApi.js";

const DASHBOARD_CHECKS_KEY = "dashboardChecks";

function userIdFor(user) {
  return user?.uid || user?.id || "";
}

export function useProjectToolChecks(project, user) {
  const userId = userIdFor(user);
  const projectKey = project?.id || project?.fullUrl || project?.domain || "";
  const runIdRef = useRef(0);
  const autoStartedRef = useRef("");
  const [hydratedKey, setHydratedKey] = useState("");
  const [checks, setChecks] = useState(() => {
    return project ? loadProjectToolChecks(project) || createEmptyProjectToolChecks(project) : null;
  });

  useEffect(() => {
    if (!project) {
      setChecks(null);
      setHydratedKey("");
      return;
    }
    const nextHydratedKey = `${userId}:${projectKey}`;
    const cachedChecks = loadProjectToolChecks(project) || createEmptyProjectToolChecks(project);
    setChecks(cachedChecks);

    if (!userId || !project.id) {
      setHydratedKey(nextHydratedKey);
      return undefined;
    }

    let cancelled = false;
    Promise.all([
      loadToolResult(userId, { projectId: project.id, toolKey: DASHBOARD_CHECKS_KEY }),
      // The audit modules' own saved results always win over the dashboard's record, so a retest on any module page
      // shows here on the next load (and immediately via the "seox:audit-synced" event below).
      loadModuleCards(userId, project).catch(() => ({})),
    ])
      .then(([storedChecks, moduleCards]) => {
        if (cancelled) return;
        const base = storedChecks || cachedChecks;
        const merged = applyModuleCards(base, moduleCards);
        if (!storedChecks && merged === base) return;
        saveProjectToolChecks(project, merged);
        setChecks(merged);
      })
      .catch(() => {
        // The session cache remains available if the database is temporarily unavailable.
      })
      .finally(() => {
        if (!cancelled) setHydratedKey(nextHydratedKey);
      });

    return () => {
      cancelled = true;
    };
  }, [project, projectKey, userId]);

  // A module page just saved a new result for this project: pick up its refreshed card without a reload.
  useEffect(() => {
    if (!project) return undefined;
    const onSynced = (event) => {
      if (event?.detail?.projectId && event.detail.projectId !== (project.id || projectKey)) return;
      const next = loadProjectToolChecks(project);
      if (next) setChecks(next);
    };
    window.addEventListener("seox:audit-synced", onSynced);
    return () => window.removeEventListener("seox:audit-synced", onSynced);
  }, [project, projectKey]);

  // A scheduled speed test saves on the server: refresh the Speed card when the stored report changes.
  const speedSeenRef = useRef("");
  useSpeedWatch(userId ? project?.id : "", async ({ stamp: speed }) => {
    const key = `${project.id}|${speed?.analyzedAt || ""}`;
    const previous = speedSeenRef.current;
    speedSeenRef.current = key;
    // The first answer for a website only sets the baseline; its cards were just loaded from the database.
    if (!speed?.analyzedAt || previous === key || !previous.startsWith(`${project.id}|`)) return;
    const result = await loadToolResult(userId, { projectId: project.id, toolKey: "speed" }).catch(() => null);
    if (result) syncModuleResultToDashboardCache(project, "speed", result, speed.analyzedAt);
  });

  const persistChecks = useCallback(
    (nextChecks) => {
      saveProjectToolChecks(project, nextChecks);
      if (!userId || !project?.id) return;

      saveToolResult(userId, {
        projectId: project.id,
        projectUrl: nextChecks.projectUrl || project.fullUrl || project.url || "",
        toolKey: DASHBOARD_CHECKS_KEY,
        result: nextChecks,
      }).catch(() => {
        // Keep the cache as a short-lived fallback; the next run can retry the write.
      });
    },
    [project, userId]
  );

  const runChecks = useCallback(
    async ({ force = false } = {}) => {
      if (!project) return null;
      const loaded = loadProjectToolChecks(project);
      if (!force && loaded && !shouldRunProjectToolChecks(project, loaded)) {
        setChecks(loaded);
        return loaded;
      }

      const runId = runIdRef.current + 1;
      runIdRef.current = runId;
      const initial = createEmptyProjectToolChecks(project);
      initial.status = "running";
      setChecks(initial);
      persistChecks(initial);

      return runProjectToolChecks(project, {
        userId,
        onUpdate: (next) => {
          if (runIdRef.current !== runId) return;
          setChecks(next);
          persistChecks(next);
        },
      });
    },
    [persistChecks, project, userId]
  );

  useEffect(() => {
    if (!project || hydratedKey !== `${userId}:${projectKey}`) return;
    const loaded = loadProjectToolChecks(project);
    const autoKey = `${projectKey}:${loaded?.completedAt || "empty"}`;
    if (autoStartedRef.current === autoKey) return;
    if (!loaded || shouldRunProjectToolChecks(project, loaded)) {
      autoStartedRef.current = autoKey;
      runChecks();
    }
  }, [hydratedKey, project, projectKey, runChecks, userId]);

  return {
    checks,
    isRunning: checks?.status === "running",
    rerun: () => runChecks({ force: true }),
  };
}
