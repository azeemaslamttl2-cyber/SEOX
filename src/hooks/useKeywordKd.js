import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createKdQueue, fetchKeywordKd, lookupCachedKd } from "../lib/keywordKdQueue.js";
import { normalizeKeyword } from "../lib/ubersuggestAnalysis.js";

const CONFIRM_ABOVE = 40; // asking for more new keywords than this at once costs that many Ubersuggest searches

/**
 * Automatic per-keyword KD for a list of SELECTED keywords, through the app's one Ubersuggest integration
 * (the same /api/ubersuggest-mcp lookup, 30-day database cache and request queue the Content Writer uses).
 *
 *   const kd = useKeywordKd({ keywords: includedKeywords, country: "Pakistan", projectId });
 *   kd.entry("some keyword")  -> { status, externalKd, ... } | null     kd.stats -> batch progress
 *   kd.retry(k) / kd.refresh(k) / kd.refreshAll() / kd.resume()
 *
 * Only the keywords passed in are looked up (never the whole suggestion list); a keyword already known for this country
 * is shown from the database without a provider call; the same keyword in several groups is one lookup; changing the
 * country starts a separate set of lookups (results are stored per country).
 */
export function useKeywordKd({ keywords, country, projectId = "", enabled = true }) {
  const [map, setMap] = useState({});
  // Keywords asked for one at a time with the row's KD button (not part of `keywords`); cleared when the country changes.
  const [manual, setManual] = useState([]);
  const queueRef = useRef(null);
  const knownRef = useRef(new Set());
  const countryRef = useRef(country);
  const projectRef = useRef(projectId);
  countryRef.current = country;
  projectRef.current = projectId;

  const keyOf = useCallback((keyword) => normalizeKeyword(keyword), []);

  useEffect(() => {
    queueRef.current = createKdQueue({
      fetcher: (keyword, { fresh } = {}) => fetchKeywordKd({ keyword, country: countryRef.current, projectId: projectRef.current, fresh }),
      onUpdate: (key, entry) => setMap((prev) => {
        if (entry === null) { const { [key]: _gone, ...rest } = prev; return rest; }
        return { ...prev, [key]: { ...entry, country: entry.country || countryRef.current } };
      }),
    });
    knownRef.current = new Set();
    setMap({});
    setManual([]);
  }, [country]);

  const all = useMemo(() => {
    const seen = new Set();
    return [...(keywords || []), ...manual].filter((k) => { const key = keyOf(k); if (!key || seen.has(key)) return false; seen.add(key); return true; });
  }, [keywords, manual, keyOf]);
  const listKey = useMemo(() => all.map(keyOf).sort().join(String.fromCharCode(10)), [all, keyOf]);
  useEffect(() => {
    const queue = queueRef.current;
    if (!enabled || !queue || !country) return undefined;
    const wanted = new Map();
    for (const keyword of all) {
      const key = keyOf(keyword);
      if (key && !wanted.has(key)) wanted.set(key, keyword);
    }
    for (const key of [...knownRef.current]) if (!wanted.has(key)) { knownRef.current.delete(key); queue.cancel(key); }
    const fresh = [...wanted].filter(([key]) => !knownRef.current.has(key));
    if (!fresh.length) return undefined;
    fresh.forEach(([key]) => knownRef.current.add(key));
    let cancelled = false;
    (async () => {
      let saved = {};
      try { saved = await lookupCachedKd({ keywords: fresh.map(([, keyword]) => keyword), country }); } catch { saved = {}; }
      if (cancelled) { fresh.forEach(([key]) => knownRef.current.delete(key)); return; }
      const toAsk = [];
      for (const [key, keyword] of fresh) {
        if (saved[keyword]) queue.seed(key, keyword, saved[keyword]);
        else toAsk.push([key, keyword]);
      }
      if (toAsk.length > CONFIRM_ABOVE && !window.confirm(`Fetching KD for ${toAsk.length} keywords uses ${toAsk.length} Ubersuggest searches from your plan. Continue?`)) {
        toAsk.forEach(([key]) => knownRef.current.delete(key));
        return;
      }
      toAsk.forEach(([key, keyword]) => queue.request(key, keyword));
    })();
    return () => { cancelled = true; };
  }, [listKey, country, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const stats = useMemo(
    () => queueRef.current?.stats(all.map(keyOf)) || { total: 0, done: 0, failed: 0, pending: 0, loading: 0, finished: 0, active: 0 },
    [map, listKey], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return {
    entry: (keyword) => map[keyOf(keyword)] || null,
    stats,
    paused: queueRef.current?.paused || null,
    retry: (keyword) => queueRef.current?.retry(keyOf(keyword)),
    refresh: (keyword) => queueRef.current?.refresh(keyOf(keyword), keyword),
    /** Get KD for one keyword now (its row's KD button), whether or not it is Included. */
    request: (keyword) => setManual((list) => (list.some((k) => keyOf(k) === keyOf(keyword)) ? list : [...list, keyword])),
    refreshAll: () => all.forEach((keyword) => queueRef.current?.refresh(keyOf(keyword), keyword)),
    resume: () => queueRef.current?.resume(),
  };
}
