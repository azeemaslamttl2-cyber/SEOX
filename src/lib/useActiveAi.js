import { useEffect, useState } from "react";

/**
 * The AI provider the whole application is using, as chosen once in Settings > AI Integrations.
 *
 * Screens use this to NAME the provider ("Generate with Claude") instead of hard-coding one, and to warn when it has no
 * key. It is information only: the server decides which provider handles a request, so nothing here can change it.
 * One shared request is cached for a minute, so many components can call the hook without extra traffic.
 */

const FALLBACK = { provider: "", label: "AI", model: "", configured: true, loaded: false };
const CACHE_MS = 60_000;

let cached = null; // { value, at }
let pending = null;

async function fetchActiveAi() {
  const response = await fetch("/api/settings/ai-active");
  if (!response.ok) throw new Error(`Active AI lookup failed (${response.status})`);
  const payload = await response.json();
  return {
    provider: String(payload.provider || ""),
    label: String(payload.label || "AI"),
    model: String(payload.model || ""),
    configured: Boolean(payload.configured),
    loaded: true,
  };
}

export function loadActiveAi({ force = false } = {}) {
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
  if (!pending) {
    pending = fetchActiveAi()
      .then((value) => {
        cached = { value, at: Date.now() };
        return value;
      })
      .catch(() => FALLBACK) // a failed lookup must never block the screen: it just falls back to the neutral name "AI"
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

export function useActiveAi() {
  const [active, setActive] = useState(cached?.value || FALLBACK);

  useEffect(() => {
    let cancelled = false;
    loadActiveAi().then((value) => {
      if (!cancelled) setActive(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return active;
}
