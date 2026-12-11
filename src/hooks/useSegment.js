import { useCallback, useMemo, useSyncExternalStore } from "react";
import { isSegmentActive, normalizeSegment } from "../lib/segmentFilter.js";

// The applied segment and the saved ones, per project, in localStorage. A tiny external store, so the top bar and the
// pages that filter by it stay in step without a provider.
const listeners = new Set();
const cache = new Map(); // raw string -> parsed value, so the snapshot stays referentially stable

const appliedKey = (projectId) => `seox.segment.applied.${projectId || "none"}`;
const savedKey = (projectId) => `seox.segment.saved.${projectId || "none"}`;

function readRaw(key) {
  try { return window.localStorage.getItem(key) || ""; } catch { return ""; }
}
function parse(raw, fallback) {
  if (!raw) return fallback;
  if (!cache.has(raw)) {
    try { cache.set(raw, JSON.parse(raw)); } catch { cache.set(raw, fallback); }
  }
  return cache.get(raw);
}
function write(key, value) {
  try {
    if (value == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage full or blocked: the segment still works until reload */ }
  listeners.forEach((fn) => fn());
}
const subscribe = (fn) => {
  listeners.add(fn);
  const onStorage = (event) => { if (!event.key || event.key.startsWith("seox.segment.")) fn(); };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(fn); window.removeEventListener("storage", onStorage); };
};

const EMPTY_LIST = [];

// The Segment filter is hidden for now. Set to true to bring back the top-bar button and the filtering.
// Saved segments stay in localStorage, so nothing is lost while it is off.
export const SEGMENT_ENABLED = false;

export function useSegment(projectId) {
  const rawApplied = useSyncExternalStore(subscribe, () => readRaw(appliedKey(projectId)), () => "");
  const rawSaved = useSyncExternalStore(subscribe, () => readRaw(savedKey(projectId)), () => "");

  const applied = useMemo(() => normalizeSegment(parse(rawApplied, null)), [rawApplied]);
  const saved = useMemo(() => {
    const list = parse(rawSaved, EMPTY_LIST);
    return Array.isArray(list)
      ? list.map((item) => ({ id: String(item.id), name: String(item.name || "Untitled"), segment: normalizeSegment(item.segment) })).filter((item) => item.segment)
      : EMPTY_LIST;
  }, [rawSaved]);

  const apply = useCallback((segment) => write(appliedKey(projectId), isSegmentActive(segment) ? segment : null), [projectId]);
  const clear = useCallback(() => write(appliedKey(projectId), null), [projectId]);
  const save = useCallback((name, segment) => {
    const entry = { id: `s${Date.now().toString(36)}`, name: String(name).trim().slice(0, 60) || "Untitled segment", segment };
    write(savedKey(projectId), [...saved, entry]);
    return entry;
  }, [projectId, saved]);
  const remove = useCallback((id) => write(savedKey(projectId), saved.filter((item) => item.id !== id)), [projectId, saved]);

  return { applied: SEGMENT_ENABLED && applied && isSegmentActive(applied) ? applied : null, saved, apply, clear, save, remove };
}
