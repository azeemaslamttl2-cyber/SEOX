import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import {
  loadToolResult,
  loadToolResultIfChanged,
  saveToolResult,
} from "../lib/projectsApi.js";
import { reconcileSaved } from "../lib/duplicateCache.js";
import { fetchIfNeeded } from "../lib/projectDataStore.js";
import { syncModuleResultToDashboardCache } from "../lib/projectToolChecks.js";
import { isFailedToolResult } from "../lib/toolResultGuards.js";

const STORAGE_PREFIX = "seox.techSeoToolResult.";
const STORAGE_VERSION = 1;
const MAX_STORED_STRING_LENGTH = 120000;
// How long a session-cached tool result is trusted without re-reading MySQL.
// Results only change when this tab runs the tool, and that path writes through.
const RESULT_STALE_MS = 10 * 60 * 1000;
// A lookup answered from cache can finish in a few milliseconds, so the loading
// state would flash past unseen on a project switch and the page would look like
// it silently showed nothing. Hold it for at least this long.
const MIN_LOADING_MS = 450;

export function projectIdFor(project, projectUrl) {
  if (project?.id) return project.id;
  try {
    return new URL(projectUrl).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

function storageKey(toolKey, projectId) {
  return projectId ? `${STORAGE_PREFIX}${toolKey}.${projectId}` : "";
}

function defaultResult(defaultResultValue, projectUrl) {
  return { ...defaultResultValue, url: projectUrl || "" };
}

function trimLargeStrings(value) {
  if (typeof value === "string") {
    if (value.length <= MAX_STORED_STRING_LENGTH) return value;
    return `${value.slice(0, MAX_STORED_STRING_LENGTH)}\n\n[Truncated for database storage]`;
  }

  if (Array.isArray(value)) return value.map(trimLargeStrings);

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, trimLargeStrings(item)])
    );
  }

  return value;
}

function readLocalResult(toolKey, projectId, projectUrl) {
  const key = storageKey(toolKey, projectId);
  if (!key) return null;

  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version !== STORAGE_VERSION) return null;
    if (parsed.projectUrl && parsed.projectUrl !== projectUrl) return null;
    if (!parsed.result) return null;
    // `updatedAt` has always been written here but never read back, so every
    // page mount issued a database query even when this copy was seconds old.
    const updatedAt = Date.parse(parsed.updatedAt || "");
    return {
      result: parsed.result,
      fresh: Number.isFinite(updatedAt) && Date.now() - updatedAt < RESULT_STALE_MS,
    };
  } catch {
    return null;
  }
}

function writeLocalResult(toolKey, projectId, projectUrl, result) {
  const key = storageKey(toolKey, projectId);
  if (!key || !result) return;

  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({
        version: STORAGE_VERSION,
        toolKey,
        projectId,
        projectUrl,
        result,
        updatedAt: new Date().toISOString(),
      })
    );
  } catch {
    // MySQL is the durable store; sessionStorage is only for fast project swaps.
  }
}

/**
 * `cache` (optional, { read, write, remove }) switches a tool to stale-while-revalidate: the cached copy is shown at
 * once and checked against the database on every visit. Without it, the session copy is trusted for RESULT_STALE_MS.
 */
export function useTechSeoToolResult({ toolKey, project, projectUrl, emptyResult, cache = null }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.uid || "";
  const projectId = projectIdFor(project, projectUrl);
  const loadIdRef = useRef(0);
  const [result, setResultState] = useState(() =>
    defaultResult(emptyResult, projectUrl)
  );
  const [persistenceError, setPersistenceError] = useState("");
  // True while the saved copy for the current project is still being read from
  // MySQL, so pages can show "Loading" instead of a misleading "Not run".
  const [isLoadingSaved, setIsLoadingSaved] = useState(false);
  // Where the saved copy for the current project stands, for pages that want to
  // run themselves when nothing is saved:
  //   idle    - not looked up yet / no signed-in user or project
  //   loading - reading MySQL
  //   saved   - a stored (or fresh session) copy was found
  //   empty   - MySQL answered and nothing is stored (a first run is needed)
  //   error   - the lookup failed, so "nothing saved" is NOT known
  const [savedStatus, setSavedStatus] = useState("idle");
  // Identifies the project currently on screen. A slow load/save that finishes
  // after the user switched projects must not touch the new project's view.
  const activeKeyRef = useRef("");
  activeKeyRef.current = `${projectId}|${projectUrl}`;
  // The result currently on screen, readable from callbacks without re-creating them.
  const resultRef = useRef(null);

  resultRef.current = result;

  // `emptyResult` is deliberately not a dependency. Every current caller passes
  // a module-level constant so it is stable today, but an inline object at any
  // future call site would turn this into a refetch on every render.
  const emptyResultRef = useRef(emptyResult);
  emptyResultRef.current = emptyResult;

  useEffect(() => {
    const loadId = loadIdRef.current + 1;
    loadIdRef.current = loadId;
    setPersistenceError("");

    if (cache) {
      const entry = cache.read(userId, projectId, projectUrl);
      const initial = entry
        ? { ...emptyResultRef.current, ...entry.result }
        : defaultResult(emptyResultRef.current, projectUrl);
      setResultState(initial);
      setSavedStatus(entry ? "saved" : "idle");
      setIsLoadingSaved(false);
      if (!userId || !projectId) return;
      // A loading notice only when there is nothing to show yet.
      if (!entry) {
        setIsLoadingSaved(true);
        setSavedStatus("loading");
      }

      const knownVersion = entry?.version || "";
      const request = () => loadToolResultIfChanged(userId, { projectId, toolKey, knownVersion });
      // Concurrent mounts share one request; one retry covers a transient hiccup.
      fetchIfNeeded(projectId, `toolRequest:${toolKey}:${userId}:${knownVersion}`, () => request().catch(request))
        .then((response) => {
          if (loadIdRef.current !== loadId) return;
          setIsLoadingSaved(false);
          const shown = resultRef.current;
          const action = reconcileSaved({ shown, startSyncedAt: initial.syncedAt, response });
          if (action === "remove") {
            cache.remove(userId, projectId);
            setResultState(defaultResult(emptyResultRef.current, projectUrl));
            setSavedStatus("empty");
            return;
          }
          setSavedStatus("saved");
          if (action === "keep") {
            cache.write(userId, projectId, projectUrl, shown, response.version || knownVersion);
          } else if (action === "replace") {
            const next = { ...emptyResultRef.current, ...response.result };
            setResultState(next);
            cache.write(userId, projectId, projectUrl, next, response.version);
          }
        })
        .catch((error) => {
          if (loadIdRef.current !== loadId) return;
          setIsLoadingSaved(false);
          setSavedStatus(entry ? "saved" : "error");
          const message = error?.message || "Could not load saved tool result.";
          setPersistenceError(entry ? `Showing the last saved results. Could not refresh them: ${message}` : message);
        });
      return;
    }

    const cached = readLocalResult(toolKey, projectId, projectUrl);
    setResultState(
      cached?.result
        ? { ...emptyResultRef.current, ...cached.result }
        : defaultResult(emptyResultRef.current, projectUrl)
    );

    setIsLoadingSaved(false);
    setSavedStatus(cached?.result ? "saved" : "idle");
    if (!userId || !projectId) return;
    // A fresh session copy is authoritative - skip the database round-trip.
    if (cached?.fresh) return;

    setIsLoadingSaved(true);
    if (!cached?.result) setSavedStatus("loading");
    const startedAt = Date.now();
    // One retry: a transient network/DB hiccup must not leave a project with
    // saved data looking like it was never analysed.
    const attempt = () => loadToolResult(userId, { projectId, toolKey });
    attempt()
      .catch(() => attempt())
      .then(
        (storedResult) =>
          new Promise((resolve) =>
            setTimeout(() => resolve(storedResult), Math.max(0, MIN_LOADING_MS - (Date.now() - startedAt)))
          )
      )
      .then((storedResult) => {
        if (loadIdRef.current !== loadId) return;
        setIsLoadingSaved(false);
        setSavedStatus(storedResult || cached?.result ? "saved" : "empty");
        if (storedResult) {
          // Older releases and the crawler wrote differently shaped objects
          // under the same key; merging onto the empty shape keeps every
          // array/object field the page reads defined.
          storedResult = { ...emptyResultRef.current, ...storedResult };
          setResultState(storedResult);
          writeLocalResult(toolKey, projectId, projectUrl, storedResult);
        }
      })
      .catch((error) => {
        if (loadIdRef.current !== loadId) return;
        setIsLoadingSaved(false);
        setSavedStatus(cached?.result ? "saved" : "error");
        setPersistenceError(error?.message || "Could not load saved tool result.");
      });
  }, [cache, projectId, projectUrl, toolKey, userId]);

  // Re-reads the stored result, for pages whose result can change on the server (scheduled runs).
  const reload = useCallback(async () => {
    if (!userId || !projectId) return;
    const key = `${projectId}|${projectUrl}`;
    const stored = await loadToolResult(userId, { projectId, toolKey }).catch(() => null);
    if (!stored || activeKeyRef.current !== key) return;
    const next = { ...emptyResultRef.current, ...stored };
    setResultState(next);
    setSavedStatus("saved");
    writeLocalResult(toolKey, projectId, projectUrl, next);
  }, [projectId, projectUrl, toolKey, userId]);

  const saveResult = useCallback(
    async (incomingResult) => {
      const saveKey = `${projectId}|${projectUrl}`;
      const syncedAt = new Date().toISOString();
      let nextResult = incomingResult;
      const failedRun = isFailedToolResult(toolKey, incomingResult);
      if (failedRun) {
        // Keep the last successful result; record this failure beside it. With nothing valid to protect, the failed
        // state is stored as before so the page can show what went wrong.
        const prior = activeKeyRef.current === saveKey ? resultRef.current : null;
        if (prior && !isFailedToolResult(toolKey, prior)) {
          nextResult = { ...prior, lastFailure: { at: syncedAt, error: String(incomingResult?.error || incomingResult?.message || "The run did not complete.").slice(0, 300) } };
        } else if (activeKeyRef.current !== saveKey) {
          return trimLargeStrings(incomingResult); // switched project mid-run: cannot see what is stored, so do not risk overwriting it
        }
      } else if (nextResult && typeof nextResult === "object") {
        const { lastFailure: _cleared, ...clean } = nextResult;
        nextResult = clean;
      }
      // Monotonic stamp so an older save that arrives late can never replace a newer one (also enforced server-side).
      if (nextResult && typeof nextResult === "object" && !failedRun) nextResult = { ...nextResult, syncedAt };
      const storableResult = trimLargeStrings(nextResult);
      // The run may finish after the user switched to another project. The
      // result still belongs to (and is saved for) the project that started it,
      // but it must not replace what the current project is showing.
      const stillActive = () => activeKeyRef.current === saveKey;
      if (stillActive()) {
        setResultState(storableResult);
        setSavedStatus("saved");
        setPersistenceError("");
      }
      if (cache) cache.write(userId, projectId, projectUrl, storableResult);
      else writeLocalResult(toolKey, projectId, projectUrl, storableResult);

      if (!userId || !projectId) return storableResult;

      try {
        const payload = { projectId, projectUrl, toolKey, result: storableResult };
        try {
          await saveToolResult(userId, payload);
        } catch {
          await saveToolResult(userId, payload); // one retry before reporting failure
        }
        // Saved in the database: refresh the matching dashboard card (this tab's cache + a nudge to a mounted dashboard).
        if (!failedRun) syncModuleResultToDashboardCache(project, toolKey, storableResult, syncedAt);
      } catch (error) {
        const message = error?.message || "Could not save tool result.";
        if (stillActive()) {
          setPersistenceError(`Not saved to the database: ${message}. Re-run the audit to retry.`);
        }
        // Drop the session copy so a failed save is not mistaken for saved data
        // after the tab's cache is trusted on the next visit.
        try { sessionStorage.removeItem(storageKey(toolKey, projectId)); } catch { /* ignore */ }
        cache?.remove(userId, projectId);
        // The local session copy is already updated, so a database outage
        // should not interrupt the tool workflow or create an unhandled
        // rejection from fire-and-forget persistence calls.
        return storableResult;
      }

      return storableResult;
    },
    [cache, project, projectId, projectUrl, toolKey, userId]
  );

  // A saved copy is on its way: auth still resolving, the database read in
  // flight, or the single render before that read starts. Pages use it to show a
  // loading notice instead of an empty-looking "not run" screen.
  const isPending =
    isLoadingSaved ||
    savedStatus === "loading" ||
    (savedStatus === "idle" && (authLoading || Boolean(userId && projectId)));

  return {
    result,
    saveResult,
    reload,
    persistenceError,
    isLoadingSaved,
    isPending,
    savedStatus,
  };
}
