import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { gtmetrixApi } from "../lib/gtmetrixApi.js";
import { clearGtmetrixCache, readGtmetrixCache, writeGtmetrixCache } from "../lib/gtmetrixCache.js";

const TERMINAL = new Set(["completed", "error", "failed"]);
const POLL_MS = 3000;
const POLL_BACKOFF_MS = 8000;

/**
 * State for the GTmetrix dashboard of one project.
 *
 * Load order (the database is always the source of truth):
 *   1. paint the cached summary immediately, if there is one;
 *   2. fetch the saved dashboard + connection status from the backend and refresh the cache;
 *   3. if a test is still in flight (maybe started in another tab, or before a reload) resume polling it.
 * A new GTmetrix test is only submitted by `runTest`, never by opening the page.
 */
export function useGtmetrix(projectId) {
  const { user } = useAuth();
  const userId = user?.uid || user?.id || "";
  const [settings, setSettings] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [fromCache, setFromCache] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(null); // the in-flight test, if any
  const [starting, setStarting] = useState(false);
  const epoch = useRef(0); // guards against late responses after a project switch / unmount
  const pollTimer = useRef(null);

  const stopPolling = useCallback(() => {
    clearTimeout(pollTimer.current);
    pollTimer.current = null;
  }, []);

  const loadDashboard = useCallback(async (myEpoch) => {
    const data = await gtmetrixApi.dashboard(projectId);
    if (epoch.current !== myEpoch) return null;
    setDashboard(data);
    setSettings(data.settings);
    setFromCache(false);
    writeGtmetrixCache(userId, projectId, data);
    return data;
  }, [projectId, userId]);

  const poll = useCallback((test, myEpoch) => {
    stopPolling();
    const tick = async () => {
      if (epoch.current !== myEpoch) return;
      try {
        const { test: next } = await gtmetrixApi.poll(test.id);
        if (epoch.current !== myEpoch) return;
        if (TERMINAL.has(next.state)) {
          if (next.state === "completed") {
            setRunning({ ...next, state: "saving" }); // progress stays on screen until the saved report is loaded
          } else {
            setRunning(null);
            setError(next.error || "GTmetrix could not complete this test.");
          }
          try { await loadDashboard(myEpoch); } finally { if (epoch.current === myEpoch) setRunning(null); }
          return;
        }
        setRunning(next);
        pollTimer.current = setTimeout(tick, Math.max(POLL_MS, Math.min(next.retryAfterMs || POLL_MS, 15000)));
      } catch (e) {
        if (epoch.current !== myEpoch) return;
        if (e.code === "rate_limited" || e.code === "network" || e.status >= 500) {
          pollTimer.current = setTimeout(tick, POLL_BACKOFF_MS); // transient: keep waiting, do not give up the test
          return;
        }
        setRunning(null);
        setError(e.message);
        loadDashboard(myEpoch).catch(() => {});
      }
    };
    pollTimer.current = setTimeout(tick, POLL_MS);
  }, [loadDashboard, stopPolling]);

  const load = useCallback(async () => {
    const myEpoch = ++epoch.current;
    stopPolling();
    setError("");
    setRunning(null);
    if (!projectId || !userId) { setLoading(false); setDashboard(null); return; }

    const cached = readGtmetrixCache(userId, projectId);
    if (cached) { setDashboard(cached.data); setFromCache(true); setLoading(false); } else { setDashboard(null); setLoading(true); }

    try {
      const data = await loadDashboard(myEpoch);
      if (!data) return;
      if (data.inFlight) {
        setRunning(data.inFlight);
        poll(data.inFlight, myEpoch);
      }
    } catch (e) {
      if (epoch.current !== myEpoch) return;
      setError(e.message);
      // Keep whatever the cache painted; the user can retry.
    } finally {
      if (epoch.current === myEpoch) setLoading(false);
    }
  }, [loadDashboard, poll, projectId, stopPolling, userId]);

  useEffect(() => {
    load();
    return () => { epoch.current += 1; stopPolling(); };
  }, [load, stopPolling]);

  const runTest = useCallback(async (extra = {}) => {
    const myEpoch = epoch.current;
    setStarting(true);
    setError("");
    try {
      const { test } = await gtmetrixApi.start(projectId, extra);
      if (epoch.current !== myEpoch) return;
      setRunning(test);
      poll(test, myEpoch);
    } catch (e) {
      setError(e.message);
    } finally {
      setStarting(false);
    }
  }, [poll, projectId]);

  const saveKey = useCallback(async (apiKey) => {
    const { settings: next } = await gtmetrixApi.saveKey(apiKey);
    setSettings(next);
    return next;
  }, []);

  const testKey = useCallback(async () => {
    try {
      const { settings: next } = await gtmetrixApi.testKey();
      setSettings(next);
      return next;
    } catch (e) {
      const { settings: fresh } = await gtmetrixApi.settings().catch(() => ({ settings: null }));
      if (fresh) setSettings(fresh);
      throw e;
    }
  }, []);

  const disconnect = useCallback(async () => {
    const { settings: next } = await gtmetrixApi.disconnect();
    setSettings(next);
    clearGtmetrixCache(userId); // cached summaries of reports that stay in the database are harmless, but start clean
    return next;
  }, [userId]);

  const clearCache = useCallback(() => { clearGtmetrixCache(userId, projectId); }, [projectId, userId]);

  return { settings, dashboard, fromCache, loading, error, running, starting, runTest, reload: load, saveKey, testKey, disconnect, clearCache, setError };
}
