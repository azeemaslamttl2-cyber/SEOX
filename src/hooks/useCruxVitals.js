import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";

// Real-user vitals for the selected project. Shows what is saved at once (memory, then localStorage) and refreshes from the
// server in the background; every key includes the user and the project, and a late answer for a previous project or address
// can never replace the current one.
const memory = new Map();
const STORE = "seox.crux.v1";

function readStored(key) {
  if (memory.has(key)) return memory.get(key);
  try {
    const raw = window.localStorage.getItem(key);
    const entry = raw ? JSON.parse(raw) : null;
    if (entry?.data) { memory.set(key, entry); return entry; }
  } catch { /* unreadable cache is ignored */ }
  return null;
}
function writeStored(key, data) {
  const entry = { data, savedAt: Date.now() };
  memory.set(key, entry);
  try { window.localStorage.setItem(key, JSON.stringify(entry)); } catch { /* quota */ }
}
const keyFor = (uid, projectId, url) => `${STORE}:${uid || "anon"}:${projectId || "none"}:${url || "home"}`;

export function useCruxVitals({ projectId, url = "", enabled = true } = {}) {
  const { user } = useAuth() || {};
  const uid = user?.uid || user?.id || "";
  const key = keyFor(uid, projectId, url);
  const [state, setState] = useState(() => {
    const hit = projectId && typeof window !== "undefined" ? readStored(key) : null;
    return { data: hit?.data || null, loading: false, refreshing: false, error: "" };
  });
  const seq = useRef(0);

  const load = useCallback(async (refresh) => {
    if (!projectId || !enabled) return;
    const mine = ++seq.current;
    setState((s) => ({ ...s, loading: !s.data, refreshing: Boolean(s.data), error: "" }));
    try {
      const query = new URLSearchParams({ projectId });
      if (url) query.set("url", url);
      if (refresh) query.set("refresh", "1");
      const response = await fetch(`/api/crux?${query}`);
      const payload = await response.json().catch(() => ({}));
      if (mine !== seq.current) return; // a newer request (another project / address) owns the screen now
      if (!response.ok) throw new Error(payload?.error || `Real-user data request failed (HTTP ${response.status})`);
      writeStored(key, payload);
      setState({ data: payload, loading: false, refreshing: false, error: "" });
    } catch (error) {
      if (mine !== seq.current) return;
      // Keep whatever is already on screen; only say why the refresh did not work.
      setState((s) => ({ ...s, loading: false, refreshing: false, error: error?.message || "Real-user data could not be loaded." }));
    }
  }, [projectId, url, enabled, key]);

  useEffect(() => {
    const hit = projectId ? readStored(key) : null;
    setState({ data: hit?.data || null, loading: false, refreshing: false, error: "" });
    load(false);
    return () => { seq.current += 1; };
  }, [key, projectId, load]);

  return { ...state, refresh: () => load(true) };
}
