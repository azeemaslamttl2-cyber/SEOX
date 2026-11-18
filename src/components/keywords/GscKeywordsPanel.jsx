import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronUp, Info } from "lucide-react";
import RelevanceBadge from "./RelevanceBadge.jsx";
import { fetchKeywords } from "../../lib/keywordIntelApi.js";
import { formatMetric, readRangeFromSearch, readCustomDatesFromSearch } from "../../lib/keywordIntelUi.js";
import { selectPanelView } from "../../lib/gscKeywordsPanelModel.js";

const SOURCE_TIP = "Actual clicks, impressions and position from your connected Search Console property";
const isLargeScreen = () => typeof window === "undefined" || !window.matchMedia || window.matchMedia("(min-width: 768px)").matches;

// Actual Search Console data only. Estimated/AI figures from the host page are never shown here.
// Failures are non-blocking: they render a small muted notice and never throw into the host page.
export default function GscKeywordsPanel({ projectId, title = "Your Search Console keywords", onUseKeyword, onRowsLoaded, limit = 10, compact = false }) {
  const [open, setOpen] = useState(isLargeScreen);
  const [state, setState] = useState({ loading: false, error: null, data: null });
  const reqRef = useRef(0);
  const cbRef = useRef(onRowsLoaded);
  cbRef.current = onRowsLoaded;
  const id = String(projectId || "");
  const regionId = useId();
  const loadedKeyRef = useRef("");
  const search = typeof window !== "undefined" ? window.location.search : "";
  const range = readRangeFromSearch(search);
  const { from, to } = readCustomDatesFromSearch(search);
  const dataKey = `${id}|${range}|${from || ""}|${to || ""}|${limit}`;

  // Project/range change clears; collapsing/expanding keeps loaded rows (no refetch).
  useEffect(() => {
    reqRef.current += 1;
    loadedKeyRef.current = "";
    setState({ loading: false, error: null, data: null });
    cbRef.current?.([]);
  }, [dataKey]);

  useEffect(() => {
    if (!id || !open || loadedKeyRef.current === dataKey) return undefined;
    const req = ++reqRef.current;
    const controller = new AbortController();
    setState({ loading: true, error: null, data: null });
    fetchKeywords("all", { projectId: id, range, from, to, limit, signal: controller.signal })
      .then((data) => {
        if (reqRef.current !== req) return;
        loadedKeyRef.current = dataKey;
        setState({ loading: false, error: null, data });
        cbRef.current?.(Array.isArray(data?.rows) ? data.rows : []);
      })
      .catch((error) => {
        if (controller.signal.aborted || reqRef.current !== req) return;
        setState({ loading: false, error, data: null });
      });
    return () => controller.abort();
  }, [dataKey, id, open]); // eslint-disable-line react-hooks/exhaustive-deps

  const view = useMemo(() => selectPanelView({ projectId: id, ...state }), [id, state]);
  const pad = compact ? "px-3 py-1.5" : "px-4 py-2.5";

  return (
    <section className="rounded-xl border border-white/[0.06] bg-white/[0.02]" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-white/80">{title}</h3>
          <span
            title={SOURCE_TIP}
            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300"
          >
            From Google Search Console — actual data
            <Info className="h-3 w-3" role="img" aria-label="Info" />
            <span className="sr-only">{SOURCE_TIP}</span>
          </span>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={regionId}
          className="inline-flex items-center gap-1 text-xs text-white/50 hover:text-white/80"
        >
          {open ? "Hide" : "Show"} {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>
      {open && view.kind !== "idle" && (
        <div id={regionId} className="border-t border-white/[0.06]">
          {view.kind === "loading" && <p className="px-4 py-3 text-xs text-white/40">Loading Search Console keywords…</p>}
          {view.kind === "rows" && view.syncing && <p className="px-4 pt-2 text-[11px] text-sky-300">Updating…</p>}
          {view.kind === "rows" ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-white/30">
                    <th className={pad}>Keyword</th>
                    <th className={pad}>Clicks</th>
                    <th className={pad}>Impressions</th>
                    <th className={pad}>Avg position</th>
                    <th className={pad}>Relevance</th>
                    {onUseKeyword && <th className={pad}><span className="sr-only">Action</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((row) => (
                    <tr key={row.keywordId ?? row.keyword} className="border-t border-white/[0.03]">
                      <td className={`${pad} text-white/80`}>{row.keyword}</td>
                      <td className={`${pad} font-mono text-white/60`}>{formatMetric("clicks", row.clicks)}</td>
                      <td className={`${pad} font-mono text-white/60`}>{formatMetric("impressions", row.impressions)}</td>
                      <td className={`${pad} font-mono text-white/60`}>{formatMetric("position", row.position)}</td>
                      <td className={pad}><RelevanceBadge category={row.relevanceCategory} overrideState={row.overrideState} /></td>
                      {onUseKeyword && (
                        <td className={pad}>
                          <button type="button" onClick={() => onUseKeyword(row.keyword)} className="rounded-lg border border-white/10 px-2 py-1 text-[11px] font-semibold text-white/70 hover:bg-white/[0.04]">
                            Use as seed
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : view.kind !== "loading" && (
            <div className="px-4 py-3 text-xs text-white/45">
              <p className="font-medium text-white/60">{view.title}</p>
              {view.body ? <p className="mt-0.5">{view.body}</p> : null}
              {(view.kind === "no_gsc" || view.kind === "no_property") && <Link to="/gsc" className="mt-1 inline-block text-sky-300 hover:underline">{view.kind === "no_property" ? "Open Search Console" : "Connect Search Console"}</Link>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// Small "also in Search Console" marker; shows the GSC impressions only in a tooltip.
export function InGscBadge({ row }) {
  if (!row) return null;
  return (
    <span
      title={`In Search Console: ${formatMetric("impressions", row.impressions)} impressions`}
      className="ml-2 inline-flex items-center rounded-full border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
    >
      In Search Console
    </span>
  );
}
