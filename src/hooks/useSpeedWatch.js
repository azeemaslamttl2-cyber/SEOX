import { useEffect, useRef, useState } from "react";
import { getSessionToken } from "../lib/authSession.js";

const CHECK_EVERY_MS = 60000;

/**
 * Reads a website's automatic-test settings and saved-report stamp now, every minute while the tab is visible,
 * and whenever `refreshKey` changes. `onCheck` sees every answer. A failed check is silent: the next one retries.
 */
export function useSpeedWatch(projectId, onCheck, refreshKey, module = "speed") {
  const [data, setData] = useState(null);
  const onCheckRef = useRef(onCheck);
  onCheckRef.current = onCheck;

  useEffect(() => {
    setData(null);
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    async function check() {
      if (document.hidden) return;
      try {
        const response = await fetch(`/api/sync?view=schedule&module=${module}&projectId=${encodeURIComponent(projectId)}`, {
          headers: { Authorization: `Bearer ${getSessionToken()}` },
        });
        if (!response.ok) return;
        const next = await response.json();
        if (cancelled) return;
        setData(next);
        onCheckRef.current?.(next);
      } catch {
        // offline or restarting
      }
    }
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [projectId, refreshKey, module]);

  return data;
}
