import { useEffect, useState } from "react";
import { fetchDashboard, fetchKeywords, intelApi } from "./keywordIntelApi.js";

// Organic search figures for the selected project, read from what Search Console already saved in the database
// (the same source as Keyword Research). This never calls Google, and never touches DataForSEO or any AI provider.
export function organicState({ dashboard, branded }) {
  const totals = dashboard?.totals || null;
  const hasData = Boolean(totals && (Number(totals.impressions) > 0 || Number(totals.clicks) > 0));
  return {
    totals,
    hasData,
    window: dashboard?.window || null,
    lastSyncedAt: dashboard?.lastSyncedAt || null,
    syncing: Boolean(dashboard?.syncing),
    brandedRows: Array.isArray(branded?.items) ? branded.items : Array.isArray(branded?.rows) ? branded.rows : [],
  };
}

export function useBrandRadarOrganic(projectId, range = "28d") {
  const [state, setState] = useState({ loading: false, error: "", data: null });

  useEffect(() => {
    if (!projectId) { setState({ loading: false, error: "", data: null }); return undefined; }
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: "" }));
    (async () => {
      try {
        const dashboard = await fetchDashboard(projectId, { range, signal: controller.signal });
        // Branded searches are what people type when they already know the brand: the organic side of "brand mentions".
        const branded = await fetchKeywords("all", { projectId, range, brand: "branded", scope: "gsc", limit: 10, sort: "impressions", dir: "desc", signal: controller.signal }).catch(() => null);
        if (!controller.signal.aborted) setState({ loading: false, error: "", data: organicState({ dashboard, branded }) });
      } catch (error) {
        if (!controller.signal.aborted && error?.name !== "AbortError") {
          setState({ loading: false, error: error?.message || "Could not load organic search data", data: null });
        }
      }
    })();
    return () => controller.abort();
  }, [projectId, range]);

  return state;
}

// Real Google searches that showed the project's site, most-seen first. Search Console data already saved in the database.
export function useBrandRadarQueries(projectId, range = "28d", limit = 15) {
  const [state, setState] = useState({ loading: false, error: "", rows: [], lastSyncedAt: null });
  useEffect(() => {
    if (!projectId) { setState({ loading: false, error: "", rows: [], lastSyncedAt: null }); return undefined; }
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: "" }));
    fetchKeywords("all", { projectId, range, scope: "gsc", limit, sort: "impressions", dir: "desc", signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setState({ loading: false, error: "", rows: Array.isArray(data?.rows) ? data.rows : [], lastSyncedAt: data?.lastSyncedAt || null }); })
      .catch((error) => { if (!controller.signal.aborted && error?.name !== "AbortError") setState({ loading: false, error: error?.message || "Could not load search queries", rows: [], lastSyncedAt: null }); });
    return () => controller.abort();
  }, [projectId, range, limit]);
  return state;
}

// The site's pages as Google shows them (last 28 days vs the 28 before), read from Search Console.
export function useBrandRadarSearchPages(projectId) {
  const [state, setState] = useState({ loading: false, error: "", pages: [], window: null });
  useEffect(() => {
    if (!projectId) { setState({ loading: false, error: "", pages: [], window: null }); return undefined; }
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: "" }));
    intelApi("GET", { query: { view: "page-changes", projectId }, signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        const pages = (Array.isArray(data?.pages) ? data.pages : []).filter((p) => p.impressions > 0 || p.clicks > 0).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
        setState({ loading: false, error: "", pages, window: data?.window || null });
      })
      .catch((error) => { if (!controller.signal.aborted && error?.name !== "AbortError") setState({ loading: false, error: error?.message || "Could not load Search Console pages", pages: [], window: null }); });
    return () => controller.abort();
  }, [projectId]);
  return state;
}
