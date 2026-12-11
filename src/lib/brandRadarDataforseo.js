import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { useProjectSelection } from "../context/CrawlContext.jsx";
import { entryKey, isFresh, readEntry, readProjectConfig, scopeKey, writeEntry, writeProjectConfig } from "./brandRadarCache.js";

import { DEFAULT_BRAND_RADAR_CONFIG, hasBrandRadarTarget, normalizeBrandInput, normalizeConfig, readExplicitBrandRadarConfig } from "./brandRadarConfig.js";

// The demo constant stays exported for compatibility but is never used as an implicit target.
export { DEFAULT_BRAND_RADAR_CONFIG, hasBrandRadarTarget, normalizeBrandInput, normalizeConfig };

export const DATAFORSEO_BRAND_RADAR_PLATFORMS = [
  { key: "all", label: "AI Overview + ChatGPT" },
  { key: "google", label: "Google AI Overview" },
  { key: "chat_gpt", label: "ChatGPT" },
];

const STORAGE_KEY = "seox-brand-radar-config";

export function formatCompactNumber(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return "0";
  if (Math.abs(number) >= 1_000_000_000) return `${(number / 1_000_000_000).toFixed(number >= 10_000_000_000 ? 0 : 1)}B`;
  if (Math.abs(number) >= 1_000_000) return `${(number / 1_000_000).toFixed(number >= 10_000_000 ? 0 : 1)}M`;
  if (Math.abs(number) >= 1_000) return `${(number / 1_000).toFixed(number >= 10_000 ? 0 : 1)}K`;
  return String(Math.round(number));
}

export function formatPercent(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return "0%";
  return `${number.toFixed(number >= 10 ? 1 : 2)}%`;
}

/** The setup explicitly saved in this tab, else an EMPTY setup (no brand, no domain). Never the demo brand. */
export function readStoredBrandRadarConfig() {
  if (typeof window === "undefined") return normalizeConfig({});
  return readExplicitBrandRadarConfig(window.sessionStorage, STORAGE_KEY) || normalizeConfig({});
}

export function saveBrandRadarConfig(config) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeConfig(config)));
}

export function buildBrandRadarSearch(config) {
  const normalized = normalizeConfig(config);
  const params = new URLSearchParams();
  params.set("brand", normalized.brand);
  if (normalized.domain) params.set("domain", normalized.domain);
  if (normalized.competitors.length) params.set("competitors", normalized.competitors.join(","));
  params.set("location", String(normalized.location_code));
  params.set("language", normalized.language_code);
  return params.toString();
}

/** Brand Radar setup for the selected project: its saved setup, else the project's own domain. Never another project's. */
export function projectDefaultConfig(project) {
  const raw = String(project?.domain || project?.url || project?.fullUrl || "").trim();
  if (!raw) return null;
  const parsed = normalizeBrandInput(raw);
  const domain = parsed.domain || raw.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/)[0].toLowerCase();
  if (!domain) return null;
  const brand = String(project?.name || "").trim() || parsed.name || domain;
  return normalizeConfig({ brand, domain, competitors: [] });
}

export function useProjectBrandConfig() {
  const { user } = useAuth();
  const { project } = useProjectSelection();
  const uid = user?.uid || user?.id || "";
  const projectId = project?.id ? String(project.id) : "";
  const projectDomain = project?.domain || project?.url || project?.fullUrl || "";
  const projectName = project?.name || "";
  return useMemo(() => {
    if (!projectId) return { projectId: "", uid, config: null, saved: false };
    const saved = readProjectConfig(uid, projectId);
    if (saved) return { projectId, uid, config: normalizeConfig(saved), saved: true };
    return { projectId, uid, config: projectDefaultConfig({ domain: projectDomain, name: projectName }), saved: false };
  }, [uid, projectId, projectDomain, projectName]);
}

/** Remembers the setup per project (and keeps the older per-tab copy that other code still reads). */
export function saveProjectBrandConfig(uid, projectId, config) {
  const normalized = normalizeConfig(config);
  saveBrandRadarConfig(normalized);
  if (projectId) writeProjectConfig(uid, projectId, normalized);
  return normalized;
}

export function useBrandRadarConfig() {
  const location = useLocation();
  const { config: projectConfig, projectId } = useProjectBrandConfig();
  return useMemo(() => {
    const params = new URLSearchParams(location.search);
    // A selected project wins over the older per-tab copy, which may hold another project's (or the demo) brand.
    const base = projectConfig || (projectId ? normalizeConfig({}) : readStoredBrandRadarConfig());
    const urlConfig = {
      brand: params.get("brand") || base.brand,
      domain: params.get("domain") || base.domain,
      competitors: params.get("competitors") || base.competitors,
      location_code: params.get("location") || base.location_code,
      language_code: params.get("language") || base.language_code,
    };
    return normalizeConfig(urlConfig);
  }, [location.search, projectConfig, projectId]);
}

export function getBrandRadarTargets(config) {
  const normalized = normalizeConfig(config);
  return [
    { name: normalized.brand, domain: normalized.domain },
    ...normalized.competitors.map((name) => ({ name })),
  ].filter((item) => item.name || item.domain);
}

export function useBrandRadarMetrics(config) {
  return useBrandRadarAction("brand_radar_cross_metrics", config, {
    targets: getBrandRadarTargets(config),
    platform: "all",
  });
}

// `offset` pages through the server's results (DataForSEO limit/offset); omitted, the request is exactly as before.
export function useBrandRadarSearchMentions(config, platform = "google", limit = 25, offset = 0) {
  return useBrandRadarAction("brand_radar_search_mentions", config, {
    targets: getBrandRadarTargets(config).slice(0, 1),
    platform,
    limit,
    ...(offset > 0 ? { offset } : {}),
  });
}

export function useBrandRadarTopPages(config, platform = "google", limit = 25, offset = 0) {
  return useBrandRadarAction("brand_radar_top_pages", config, {
    targets: getBrandRadarTargets(config).slice(0, 1),
    platform,
    limit,
    ...(offset > 0 ? { offset } : {}),
  });
}

export function useBrandRadarTopDomains(config, platform = "google", limit = 15) {
  return useBrandRadarAction("brand_radar_top_domains", config, {
    targets: getBrandRadarTargets(config).slice(0, 1),
    platform,
    limit,
  });
}

export function useBrandRadarKeywordVolume(config) {
  const keywords = getBrandRadarTargets(config).map((target) => target.name).filter(Boolean);
  return useBrandRadarAction("brand_radar_ai_search_volume", config, { keywords });
}

const EMPTY_STATE = { data: null, loading: false, refreshing: false, error: "", hasLoaded: false, providerError: null, stale: false, collectedAt: null, source: "", notice: null, fromCache: false };

function stateFromEntry(entry) {
  if (!entry) return EMPTY_STATE;
  const payload = entry.data;
  return {
    data: payload, loading: false, refreshing: false, error: "", hasLoaded: true,
    providerError: payload.provider_error || null, stale: Boolean(payload.stale),
    collectedAt: entry.collectedAt || payload.collected_at || null, source: payload.source || "", notice: payload.notice || null, fromCache: true,
  };
}

export function useBrandRadarAction(action, config, extraBody) {
  const normalized = normalizeConfig(config);
  // Without a brand or domain there is nothing to look up: make no request (the provider is paid per call).
  const ready = hasBrandRadarTarget(normalized);
  const { user } = useAuth();
  const { project } = useProjectSelection();
  const uid = user?.uid || user?.id || "";
  const projectId = project?.id ? String(project.id) : "";
  const body = useMemo(() => ({
    service: "dataforseo",
    action,
    brand: normalized.brand,
    domain: normalized.domain,
    competitors: normalized.competitors,
    location_code: normalized.location_code,
    language_code: normalized.language_code,
    ...extraBody,
  }), [action, normalized.brand, normalized.domain, normalized.competitors.join("|"), normalized.location_code, normalized.language_code, JSON.stringify(extraBody)]);

  // Cache entries are scoped to user + project + request, so a project never sees another project's answer.
  const cacheKey = useMemo(() => entryKey(uid, projectId, body), [uid, projectId, body]);
  const scope = useMemo(() => scopeKey(uid, projectId), [uid, projectId]);

  const [state, setState] = useState(() => stateFromEntry(readEntry(cacheKey)));
  const [retryTick, setRetryTick] = useState(0);
  const shownKeyRef = useRef(cacheKey);
  const manualRef = useRef(false); // set by retry()/refresh(); consumed by the next run so only that run forces

  useEffect(() => {
    if (!ready) return undefined; // "Select a project or enter a brand to begin": no request, no cached demo data
    let cancelled = false; // a newer project/request or an unmount makes this run's answer irrelevant
    const manual = manualRef.current;
    manualRef.current = false;
    const cached = readEntry(cacheKey);
    const sameKey = shownKeyRef.current === cacheKey;
    shownKeyRef.current = cacheKey;

    // 1) Paint what we already hold for THIS project/request at once; a different key never keeps the old key's data.
    if (cached && !sameKey) setState(stateFromEntry(cached));
    if (!cached && !sameKey) setState({ ...EMPTY_STATE });

    // 2) A recent cached answer needs no request (a manual refresh always asks).
    if (cached && isFresh(cached) && !manual) return () => { cancelled = true; };

    async function run() {
      // Spinner only when there is nothing to show; with data on screen it is a quiet background refresh.
      setState((current) => (current.data ? { ...current, refreshing: true, error: "" } : { ...current, loading: true, refreshing: false, error: "" }));
      try {
        const response = await fetch("/api/proxy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, ...(projectId ? { project_id: projectId } : {}), ...(manual ? { retry: true } : {}) }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.error) {
          const providerError = payload.provider_error || null;
          throw Object.assign(new Error(providerError?.message || payload.message || payload.status_message || payload.error || "DataForSEO request failed"), { providerError });
        }
        if (cancelled) return;
        const entry = writeEntry(cacheKey, scope, payload);
        if (entry) {
          setState({ ...stateFromEntry(entry), fromCache: false });
        } else {
          // Nothing usable came back. Keep what is already shown rather than blanking it.
          const keep = readEntry(cacheKey);
          if (keep) setState({ ...stateFromEntry(keep), notice: payload.notice || keep.data.notice || null, providerError: payload.provider_error || null, stale: true });
          else setState({ ...EMPTY_STATE, data: payload, hasLoaded: true, providerError: payload.provider_error || null, stale: Boolean(payload.stale), collectedAt: payload.collected_at || null, source: payload.source || "", notice: payload.notice || null });
        }
      } catch (error) {
        if (cancelled) return;
        const keep = readEntry(cacheKey);
        if (keep) {
          // The request failed but we hold saved data: show it, with the reason.
          setState({ ...stateFromEntry(keep), stale: true, providerError: error?.providerError || null, error: error?.message || "DataForSEO request failed" });
        } else {
          setState({ ...EMPTY_STATE, hasLoaded: true, error: error?.message || "DataForSEO request failed", providerError: error?.providerError || null });
        }
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [cacheKey, retryTick, ready]);

  const retry = useCallback(() => { manualRef.current = true; setRetryTick((tick) => tick + 1); }, []);
  if (!ready) return { ...EMPTY_STATE, needsSetup: true, retry, refresh: retry };
  return { ...state, needsSetup: false, retry, refresh: retry };
}

/** Provider status for the Brand Radar status panel: integration state, credit state, last success, the collection log. */
export function useBrandRadarProviderStatus(open) {
  const [state, setState] = useState({ loading: false, data: null, error: "" });
  const [tick, setTick] = useState(0);
  const [checkCredits, setCheckCredits] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: "" }));
    fetch("/api/proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "dataforseo", action: "brand_radar_provider_status", check_credits: checkCredits }),
    })
      .then((response) => response.json().then((payload) => ({ ok: response.ok, payload })))
      .then(({ ok, payload }) => {
        if (cancelled) return;
        if (!ok || payload.error) setState({ loading: false, data: null, error: payload.message || payload.error || "Could not read the provider status" });
        else setState({ loading: false, data: payload, error: "" });
      })
      .catch((error) => { if (!cancelled) setState({ loading: false, data: null, error: error?.message || "Could not read the provider status" }); });
    return () => { cancelled = true; };
  }, [open, tick, checkCredits]);

  return {
    ...state,
    refresh: useCallback(() => { setCheckCredits(false); setTick((n) => n + 1); }, []),
    checkCredits: useCallback(() => { setCheckCredits(true); setTick((n) => n + 1); }, []),
  };
}
