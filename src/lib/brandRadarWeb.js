import { useEffect, useState } from "react";
import { clearSession, getSessionToken } from "./authSession.js";

// Non-AI Brand Radar data for the selected project: saved-crawl mentions/topics/entities and the source status list.
// Reads saved data on the server; no DataForSEO and no AI provider.
async function webApi(query, signal) {
  const url = new URL("/api/brand-radar/web", window.location.origin);
  Object.entries(query).forEach(([key, value]) => { if (value != null && value !== "") url.searchParams.set(key, String(value)); });
  const token = getSessionToken();
  const response = await fetch(`${url.pathname}${url.search}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) clearSession();
  if (!response.ok) throw new Error(payload.error || `Request failed (HTTP ${response.status})`);
  return payload;
}

function useWebData(enabled, query, deps) {
  const [state, setState] = useState({ loading: false, error: "", data: null });
  useEffect(() => {
    if (!enabled) { setState({ loading: false, error: "", data: null }); return undefined; }
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: "" }));
    webApi(query, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setState({ loading: false, error: "", data }); })
      .catch((error) => { if (!controller.signal.aborted && error?.name !== "AbortError") setState({ loading: false, error: error?.message || "Could not load website data", data: null }); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

export function useBrandRadarWeb(projectId, config) {
  const competitors = (config?.competitors || []).join(",");
  return useWebData(Boolean(projectId && (config?.brand || config?.domain)), { projectId, brand: config?.brand, domain: config?.domain, competitors }, [projectId, config?.brand, config?.domain, competitors]);
}

export function useBrandRadarSourceStatus(projectId, enabled = true) {
  return useWebData(Boolean(projectId && enabled), { projectId, view: "status" }, [projectId, enabled]);
}

export const SOURCE_STATUS_LABELS = {
  completed: "Completed",
  configured: "Key saved",
  not_connected: "Not connected",
  no_data: "No data yet",
  unavailable: "Unavailable",
};
