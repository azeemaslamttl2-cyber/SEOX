import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { useActiveAi } from "../lib/useActiveAi.js";
import { useSelectedProjectDomain } from "./useSelectedProjectDomain.js";
import { projectIdFor } from "./useTechSeoToolResult.js";
import { buildEnvelope, isMeaningful, newer, readDatabase, readLocal, readMemory, saveToDatabase, writeLocal, writeMemory } from "../lib/contentModuleStore.js";

const SAVE_DELAY_MS = 1000;
const RETRY_MS = [3000, 9000, 27000];

const shallowSame = (a, b) => {
  if (a === b) return true;
  if (!a || !b) return false;
  const ak = Object.keys(a);
  return ak.length === Object.keys(b).length && ak.every((k) => a[k] === b[k]);
};

/**
 * Automatic persistence for one content module page.
 *
 *   const persist = useContentModule({
 *     module: "outline",
 *     data: { urls, results },                       // the fields to keep (inputs, results, selections)
 *     restore: (saved) => { setUrls(saved?.urls || [""]); setResults(saved?.results ?? null); },  // saved === null: nothing saved
 *     generating: loading,
 *   });
 *   <ContentSaveStatus status={persist.status} />
 *
 * Hydration: session memory -> localStorage -> database (newest wins; the database is the source of truth).
 * Saving: after the data changes (never while generating), memory at once, then localStorage + database after a short
 * pause; flushed when leaving the page or switching project. "Saved" is shown only after the database confirmed.
 */
export function useContentModule({ module, data, restore, generating = false, keep = ["results"], articleId = "" }) {
  const active = useActiveAi(); // information only: names the provider/model in effect when the result is saved
  const { user } = useAuth();
  const userId = user?.uid || "";
  const { project, projectUrl } = useSelectedProjectDomain();
  const projectId = projectIdFor(project, projectUrl);
  const [status, setStatus] = useState("");
  const [, setTick] = useState(0);

  const dataRef = useRef(data);
  dataRef.current = data;
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  const metaRef = useRef({ provider: null, model: null });
  const keepRef = useRef(keep);
  keepRef.current = keep;
  metaRef.current = { provider: active.loaded ? active.provider || null : null, model: active.loaded ? active.model || null : null };
  const ctxRef = useRef({});
  ctxRef.current = { userId, projectId, projectUrl, articleId };

  const armed = useRef(false);        // false until the render after a restore has been seen
  const prevData = useRef(null);
  const lastSig = useRef("");
  const shownEnvelope = useRef(null); // newest envelope currently on screen
  const pending = useRef(null);       // { timer, scope }
  const seq = useRef(0);
  const dirty = useRef(false);        // the user changed something since the page was restored

  const apply = useCallback((envelope) => {
    shownEnvelope.current = envelope;
    lastSig.current = envelope ? JSON.stringify(envelope.data) : "";
    armed.current = false;
    dirty.current = false;
    restoreRef.current(envelope ? envelope.data : null);
    setTick((t) => t + 1);
  }, []);

  const persist = useCallback(async (scope, attempt = 0) => {
    const mine = ++seq.current;
    const envelope = scope.envelope;
    writeLocal(scope.projectId, scope.articleId, module, envelope);
    if (!scope.userId || !scope.projectId) return;
    if (seq.current === mine) setStatus("Saving...");
    try {
      await saveToDatabase({ userId: scope.userId, projectId: scope.projectId, projectUrl: scope.projectUrl, module, envelope });
      if (seq.current === mine) setStatus("Saved");
    } catch {
      if (seq.current !== mine) return; // a newer save superseded this one
      if (attempt < RETRY_MS.length) {
        setStatus("Save failed. Retrying...");
        setTimeout(() => { if (seq.current === mine) persist(scope, attempt + 1); }, RETRY_MS[attempt]);
      } else setStatus("Save failed. Your results are kept in this browser.");
    }
  }, [module]);

  const flush = useCallback(() => {
    const job = pending.current;
    if (!job) return;
    clearTimeout(job.timer);
    pending.current = null;
    // A run that failed leaves its field empty; the last successful result stays saved instead of being replaced by nothing.
    const before = shownEnvelope.current?.data || {};
    const kept = { ...job.data };
    for (const field of keepRef.current) if (!isMeaningful(kept[field]) && isMeaningful(before[field])) kept[field] = before[field];
    const envelope = buildEnvelope({ module, data: kept, ...job.meta, previous: shownEnvelope.current });
    shownEnvelope.current = envelope;
    lastSig.current = job.sig;
    writeMemory(job.scope.projectId, job.scope.articleId, module, envelope);
    persist({ ...job.scope, envelope });
  }, [module, persist]);

  // Hydrate for the current project: memory, then browser storage, then the database.
  useEffect(() => {
    if (!projectId) { setStatus(""); return undefined; }
    let cancelled = false;
    const mem = readMemory(projectId, articleId, module);
    const local = mem ? null : readLocal(projectId, articleId, module);
    const first = mem || local;
    if (local) writeMemory(projectId, articleId, module, local);
    apply(first || null);
    if (first) setStatus("");
    else if (userId) setStatus("Loading saved data...");
    if (userId) {
      readDatabase(userId, projectId, module)
        .then((db) => {
          if (cancelled) return;
          const shown = shownEnvelope.current;
          if (db && (!shown || newer(db, shown))) {
            if (dirty.current) { setStatus(""); return; } // the user already changed it; their copy will be saved over
            writeMemory(projectId, articleId, module, db);
            writeLocal(projectId, articleId, module, db);
            apply(db);
            setStatus("");
          } else if (shown && (!db || newer(shown, db))) {
            // the browser holds a newer result than the database (an earlier save failed): save it again
            persist({ userId, projectId, projectUrl, articleId, envelope: shown });
          } else setStatus("");
        })
        .catch(() => { if (!cancelled) setStatus(first ? "" : "Could not load saved data"); });
    }
    return () => { cancelled = true; flush(); };
  }, [userId, projectId, projectUrl, articleId, module]); // eslint-disable-line react-hooks/exhaustive-deps

  // Watch the page's data and save it after it changes.
  useEffect(() => {
    if (!armed.current) { armed.current = true; prevData.current = data; return; }
    if (shallowSame(prevData.current, data)) return;
    if (generating) return; // wait for the run to finish; the finished result is compared with the last baseline
    prevData.current = data;
    if (!projectId || !isMeaningful(data)) return;
    const sig = JSON.stringify(data);
    if (sig === lastSig.current) return;
    dirty.current = true;
    const scope = { userId, projectId, projectUrl, articleId };
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { scope, data, sig, meta: { ...metaRef.current }, timer: setTimeout(flush, SAVE_DELAY_MS) };
    // keep the newest data in session memory right away so another module's page sees it without waiting
    writeMemory(projectId, articleId, module, buildEnvelope({ module, data, ...metaRef.current, previous: shownEnvelope.current }));
    setStatus("Saving...");
  });

  useEffect(() => {
    const onHide = () => flush();
    window.addEventListener("pagehide", onHide);
    return () => { window.removeEventListener("pagehide", onHide); flush(); };
  }, [flush]);

  return { status: generating ? "Generating..." : status, projectId, hasProject: Boolean(projectId) };
}
