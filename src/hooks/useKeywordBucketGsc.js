import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { fetchDashboard, fetchKeywords } from "../lib/keywordIntelApi.js";
import { POLL_MS, cacheKey, isGscTab, rangeFromSearch, searchWithRange, shouldPollDashboard } from "../lib/keywordBucketModel.js";

/**
 * Server-backed data for the Dashboard Keyword Bucket's Search Console tabs.
 * One dashboard request per (project, range); each GSC tab reads its own top-10 list lazily on first open.
 * Results are keyed by project + range, so a stale response (or a previous project's rows) is never surfaced.
 */
export default function useKeywordBucketGsc(projectId, tab) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { range, from, to } = rangeFromSearch(searchParams.toString());
  const rangeReady = range !== "custom" || Boolean(from && to);
  const dashKey = `${projectId}|${range}|${from}|${to}`;

  const [dash, setDash] = useState({ key: "", status: "loading", data: null, error: "" });
  const [lists, setLists] = useState({});
  const listsRef = useRef(lists);
  listsRef.current = lists;
  const [dashNonce, setDashNonce] = useState(0);
  const [listNonce, setListNonce] = useState(0);

  useEffect(() => {
    if (!projectId || !rangeReady) return undefined;
    const controller = new AbortController();
    setDash({ key: dashKey, status: "loading", data: null, error: "" });
    fetchDashboard(projectId, { range, from, to, signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setDash({ key: dashKey, status: "ready", data, error: "" });
      })
      .catch((err) => {
        if (!controller.signal.aborted) setDash({ key: dashKey, status: "error", data: null, error: err?.message || "Could not load keyword data." });
      });
    return () => controller.abort();
  }, [projectId, range, from, to, rangeReady, dashKey, dashNonce]);

  const current = dash.key === dashKey ? dash : { key: dashKey, status: "loading", data: null, error: "" };

  // Silent re-read while the first sync / classification is still running (no skeleton flash, no manual refresh).
  const polling = projectId && rangeReady && current.status === "ready" && shouldPollDashboard(current.data);
  useEffect(() => {
    if (!polling) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchDashboard(projectId, { range, from, to, signal: controller.signal })
        .then((data) => {
          if (!controller.signal.aborted) setDash({ key: dashKey, status: "ready", data, error: "" });
        })
        .catch(() => {});
    }, POLL_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [polling, current.data, projectId, range, from, to, dashKey]);
  const dashboardSettled = current.status === "ready" && current.data?.syncState === "ready";
  const listKey = projectId && rangeReady && isGscTab(tab) && dashboardSettled ? `${cacheKey(projectId, { range, from, to }, tab)}|${current.data?.lastSyncedAt || ""}` : "";

  useEffect(() => {
    if (!listKey || listsRef.current[listKey]?.status === "ready") return undefined;
    const controller = new AbortController();
    fetchKeywords(tab, { projectId, range, from, to, signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setLists((prev) => ({ ...prev, [listKey]: { status: "ready", rows: Array.isArray(res?.rows) ? res.rows : [], total: res?.total ?? null, defaultLimit: res?.defaultLimit ?? null, capped: Boolean(res?.window?.capped), error: "" } }));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLists((prev) => ({ ...prev, [listKey]: { status: "error", rows: [], total: null, error: err?.message || "Could not load keywords." } }));
      });
    return () => controller.abort();
    // tab/range are folded into listKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, listNonce]);

  const setRange = useCallback(
    (next) => setSearchParams(new URLSearchParams(searchWithRange(searchParams.toString(), next)), { replace: true }),
    [searchParams, setSearchParams]
  );
  const retryDashboard = useCallback(() => setDashNonce((n) => n + 1), []);
  const retryList = useCallback(() => {
    setLists((prev) => {
      const next = { ...prev };
      delete next[listKey];
      return next;
    });
    setListNonce((n) => n + 1);
  }, [listKey]);

  return {
    range, from, to, rangeReady, setRange,
    dashboard: current,
    list: listKey ? lists[listKey] || { status: "loading", rows: [], total: null, error: "" } : null,
    retryDashboard, retryList,
  };
}
