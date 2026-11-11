import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { fetchRelevanceDetail, setRelevanceOverride } from "../../lib/keywordIntelApi.js";
import { formatLastSynced, relevanceLabel } from "../../lib/keywordIntelUi.js";
import { badgeProps } from "../../lib/keywordIntelExplorerModel.js";
import RelevanceBadge from "./RelevanceBadge.jsx";

const ACTIONS = {
  relevant: { label: "Mark relevant", confirm: "Mark this keyword as relevant? It will be shown in the default list for this project." },
  irrelevant: { label: "Mark irrelevant", confirm: "Mark this keyword as irrelevant? It will be hidden from the default list for this project." },
  reset: { label: "Reset to automatic", confirm: "Remove the manual override? The automatic classification will apply again." },
};

// Admin-only side drawer. Rendered only by the explorer when useAuth().isAdmin is true; the API enforces it too.
export default function KeywordRelevanceAdmin({ projectId, row, onClose, onChanged }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(null);
  const [saving, setSaving] = useState(false);
  const closeRef = useRef(null);

  const load = useCallback((signal) => {
    setLoading(true);
    setError("");
    return fetchRelevanceDetail(projectId, row.keywordId, { signal })
      .then((d) => { if (!signal?.aborted) setDetail(d); })
      .catch((e) => { if (!signal?.aborted) setError(e.message || "Could not load relevance details."); })
      .finally(() => { if (!signal?.aborted) setLoading(false); });
  }, [projectId, row.keywordId]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Move focus into the drawer on open; restore it to the opener on close.
  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    return () => { if (opener && typeof opener.focus === "function") opener.focus(); };
  }, []);
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const apply = async () => {
    if (!pending) return;
    setSaving(true);
    setError("");
    try {
      await setRelevanceOverride(projectId, row.keywordId, pending === "reset" ? null : pending);
      setPending(null);
      await load();
      onChanged?.();
    } catch (e) {
      setError(e.message || "Could not save the override.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Relevance details for ${row.keyword}`}
        className="h-full w-full max-w-md overflow-y-auto border-l border-white/[0.08] bg-[#0f1117] p-5 text-sm text-white/70"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wide text-white/30">Relevance</p>
            <h2 className="break-words text-base font-bold text-white/80">{row.keyword}</h2>
          </div>
          <button ref={closeRef} onClick={onClose} className="ui-button gke-secondary" aria-label="Close relevance panel">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {loading && !detail ? (
          <p className="flex items-center gap-2 text-white/40" role="status"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</p>
        ) : null}
        {error ? <p className="app-alert app-alert-error mb-3" role="alert">{error}</p> : null}

        {detail ? (
          <div className="space-y-4">
            <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-xs">
              <dt className="text-white/35">Category</dt>
              <dd><RelevanceBadge {...badgeProps({ relevanceCategory: detail.category, relevanceScore: detail.score, overrideState: detail.override?.state }, true)} /></dd>
              <dt className="text-white/35">Score</dt>
              <dd>{detail.score == null ? "-" : `${Math.round(detail.score)}/100`}</dd>
              <dt className="text-white/35">Reason</dt>
              <dd className="break-words">{detail.reason || "-"}</dd>
              <dt className="text-white/35">Method</dt>
              <dd>{detail.method || "-"}</dd>
              <dt className="text-white/35">Version</dt>
              <dd>{detail.version ?? "-"}</dd>
              <dt className="text-white/35">Classified</dt>
              <dd>{detail.classifiedAt ? formatLastSynced(detail.classifiedAt) : "-"}</dd>
              <dt className="text-white/35">Override</dt>
              <dd>
                {detail.override
                  ? `Manually ${detail.override.state}${detail.override.at ? ` (${formatLastSynced(detail.override.at)})` : ""}`
                  : "None (automatic)"}
              </dd>
              <dt className="text-white/35">Shown by default</dt>
              <dd>{detail.visible ? "Yes" : "No"}</dd>
            </dl>

            <div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(ACTIONS).map(([key, action]) => (
                  <button
                    key={key}
                    className="ui-button gke-secondary"
                    disabled={saving || (key === "reset" && !detail.override)}
                    onClick={() => setPending(key)}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
              {pending ? (
                <div role="alertdialog" aria-label="Confirm relevance change" className="mt-3 rounded-lg border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-100">
                  <p>{ACTIONS[pending].confirm}</p>
                  <div className="mt-2 flex gap-2">
                    <button className="ui-button ui-button-primary" onClick={apply} disabled={saving} autoFocus>
                      {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Confirm
                    </button>
                    <button className="ui-button gke-secondary" onClick={() => setPending(null)} disabled={saving}>Cancel</button>
                  </div>
                </div>
              ) : null}
            </div>

            <div>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-white/35">Recent changes</h3>
              {detail.log?.length ? (
                <ul className="space-y-1.5 text-xs">
                  {detail.log.slice(0, 10).map((entry, index) => (
                    <li key={`${entry.at}-${index}`} className="rounded border border-white/[0.06] px-2 py-1.5">
                      <span className="text-white/40">{entry.at ? formatLastSynced(entry.at) : "-"}</span>{" "}
                      {entry.newState !== entry.oldState
                        ? `override ${entry.oldState || "none"} -> ${entry.newState || "none"}`
                        : `${relevanceLabel(entry.oldCategory)} -> ${relevanceLabel(entry.newCategory)}`}
                      {entry.method ? <span className="text-white/35"> ({entry.method})</span> : null}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-xs text-white/35">No changes recorded.</p>}
            </div>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
