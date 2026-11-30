import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Info, Search } from "lucide-react";
import RelevanceBadge from "./RelevanceBadge.jsx";
import Pager from "../Pager.jsx";
import { fetchKeywords } from "../../lib/keywordIntelApi.js";
import { RANGE_OPTIONS, formatLastSynced, formatMetric, readRangeFromSearch, readCustomDatesFromSearch } from "../../lib/keywordIntelUi.js";
import { selectPanelView } from "../../lib/gscKeywordsPanelModel.js";
import { DEFAULT_PAGE_SIZE } from "../../lib/pagination.js";

const SOURCE_TIP = "Clicks, impressions, CTR and position come from your connected Search Console property. Relevance is SEOX's own rating, not a Google metric.";
const SCOPES = [
  { value: "gsc", label: "All keywords" },
  { value: "gsc-relevant", label: "Relevant only" },
];
const COLUMNS = [
  { sort: "keyword", label: "Keyword" },
  { sort: "clicks", label: "Clicks" },
  { sort: "impressions", label: "Impressions" },
  { sort: "position", label: "Avg position" },
];
const CONTROL = "rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white/80";
const isLargeScreen = () => typeof window === "undefined" || !window.matchMedia || window.matchMedia("(min-width: 768px)").matches;
const naturalDirection = (sort) => (sort === "keyword" || sort === "position" ? "asc" : "desc");

// Actual Search Console data only. Estimated/AI figures from the host page are never shown here.
// Failures are non-blocking: they render a small notice and never throw into the host page.
export default function GscKeywordsPanel({ projectId, title = "Your website's Search Console keywords", onUseKeyword, onRowsLoaded, compact = false }) {
  const id = String(projectId || "");
  const urlSearch = typeof window !== "undefined" ? window.location.search : "";
  const urlRange = readRangeFromSearch(urlSearch);
  const urlDates = readCustomDatesFromSearch(urlSearch);

  const [open, setOpen] = useState(isLargeScreen);
  const [range, setRange] = useState(urlRange);
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [scope, setScope] = useState("gsc");
  const [sort, setSort] = useState("impressions");
  const [dir, setDir] = useState("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState({ key: "", loading: false, error: null, data: null });
  const regionId = useId();
  // Pages already fetched for this project are reused, so paging back and forth costs no request.
  const cacheRef = useRef({ project: "", pages: new Map() });
  const seenRef = useRef({ scope: "", rows: new Map() });
  const cbRef = useRef(onRowsLoaded);
  cbRef.current = onRowsLoaded;

  const from = range === "custom" ? urlDates.from || "" : "";
  const to = range === "custom" ? urlDates.to || "" : "";
  const requestKey = JSON.stringify([id, range, from, to, q, scope, sort, dir, page, pageSize]);

  useEffect(() => {
    setQInput(""); setQ(""); setPage(1);
    setState({ key: "", loading: false, error: null, data: null });
  }, [id]);

  useEffect(() => {
    const clean = qInput.trim().slice(0, 80);
    if (clean === q) return undefined;
    const timer = setTimeout(() => { setQ(clean); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [qInput, q]);

  // Hosts mark which of their own keywords are also in Search Console: give them every row seen so far.
  const report = (data) => {
    const scopeKey = `${id}|${range}|${from}|${to}`;
    if (seenRef.current.scope !== scopeKey) seenRef.current = { scope: scopeKey, rows: new Map() };
    for (const row of data?.rows || []) seenRef.current.rows.set(row.keywordId ?? row.keyword, row);
    cbRef.current?.([...seenRef.current.rows.values()]);
  };

  useEffect(() => {
    seenRef.current = { scope: "", rows: new Map() };
    cbRef.current?.([]);
  }, [id, range]);

  useEffect(() => {
    if (!id || !open) return undefined;
    if (cacheRef.current.project !== id) cacheRef.current = { project: id, pages: new Map() };
    const cached = cacheRef.current.pages.get(requestKey);
    if (cached) {
      setState({ key: requestKey, loading: false, error: null, data: cached });
      report(cached);
      return undefined;
    }
    const controller = new AbortController();
    setState((prev) => ({ key: requestKey, loading: true, error: null, data: prev.data?.projectId === id ? prev.data : null }));
    fetchKeywords("all", {
      projectId: id, range, from, to, q, scope, sort, dir,
      limit: pageSize, offset: (page - 1) * pageSize, signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        const result = { ...data, projectId: id };
        // A dataset still being built changes under us: do not cache it.
        if (!result.syncing && result.syncState === "ready") cacheRef.current.pages.set(requestKey, result);
        setState({ key: requestKey, loading: false, error: null, data: result });
        report(result);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setState({ key: requestKey, loading: false, error, data: null });
      });
    return () => controller.abort();
    // requestKey carries every request parameter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, id, open, retry]);

  const data = state.data?.projectId === id ? state.data : null;
  const view = useMemo(() => selectPanelView({ projectId: id, loading: state.loading, error: state.error, data }), [id, state, data]);
  const total = Number(data?.total) || 0;
  const filtered = Boolean(q) || scope !== "gsc";
  const pad = compact ? "px-3 py-1.5" : "px-4 py-2.5";
  const change = (setter) => (value) => { setter(value); setPage(1); };
  const onSort = (key) => {
    if (key === sort) setDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSort(key); setDir(naturalDirection(key)); }
    setPage(1);
  };
  // Keep the controls whenever the user's own filter emptied the list, so it can be undone.
  const showControls = view.kind === "rows" || filtered || view.kind === "filter_empty" || (state.loading && Boolean(data));

  return (
    <section className="rounded-xl border border-white/[0.06] bg-white/[0.02]" aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-white/80">
              {title}
              {data && view.kind === "rows" ? <span className="ml-1.5 font-normal text-white/40">({total.toLocaleString("en-US")})</span> : null}
            </h3>
            <span
              title={SOURCE_TIP}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300"
            >
              Source: Google Search Console
              <Info className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">{SOURCE_TIP}</span>
            </span>
          </div>
          <p className="mt-1 text-[11px] text-white/40">
            Searches your website appeared for on Google
            {data?.window?.start ? `, ${data.window.start} to ${data.window.end}` : ""}
            {data?.lastSyncedAt ? ` · last synced ${formatLastSynced(data.lastSyncedAt)}` : ""}
            . Relevance is SEOX's own rating, not a Google metric.
          </p>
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
          {showControls && (
            <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
              <label className={`${CONTROL} flex items-center gap-2`}>
                <Search className="h-3.5 w-3.5 text-white/40" aria-hidden="true" />
                <input value={qInput} onChange={(e) => setQInput(e.target.value)} maxLength={80} placeholder="Search keywords..." aria-label="Search Search Console keywords" className="w-44 bg-transparent focus:outline-none" />
              </label>
              <select value={range} onChange={(e) => change(setRange)(e.target.value)} aria-label="Date range" className={CONTROL}>
                {RANGE_OPTIONS.filter((o) => o.value !== "custom" || urlRange === "custom").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <select value={scope} onChange={(e) => change(setScope)(e.target.value)} aria-label="Relevance filter" className={CONTROL}>
                {SCOPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              {state.loading && <span className="text-[11px] text-white/40" role="status">Loading…</span>}
              {view.kind === "rows" && view.syncing && <span className="text-[11px] text-sky-300">Updating…</span>}
            </div>
          )}
          {view.kind === "loading" && <p className="px-4 py-3 text-xs text-white/40">Loading Search Console keywords…</p>}
          {view.kind === "rows" ? (
            <div className={`overflow-x-auto border-t border-white/[0.06] ${state.loading ? "opacity-60" : ""}`} aria-busy={state.loading}>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-white/30">
                    {COLUMNS.map((col) => (
                      <th key={col.sort} className={pad} aria-sort={sort === col.sort ? (dir === "asc" ? "ascending" : "descending") : undefined}>
                        <button type="button" onClick={() => onSort(col.sort)} className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-white/60">
                          {col.label}
                          {sort === col.sort ? (dir === "asc" ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />) : null}
                        </button>
                      </th>
                    ))}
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
              {view.kind === "error" && <button type="button" onClick={() => setRetry((n) => n + 1)} className="mt-1 text-sky-300 hover:underline">Retry</button>}
              {(view.kind === "no_gsc" || view.kind === "no_property") && <Link to="/gsc" className="mt-1 inline-block text-sky-300 hover:underline">{view.kind === "no_property" ? "Open Search Console" : "Connect Search Console"}</Link>}
            </div>
          )}
          {data && !state.error && (
            <Pager
              className="border-t border-white/[0.06] px-4 py-3"
              page={page}
              pageSize={pageSize}
              total={total}
              onPage={setPage}
              onPageSize={change(setPageSize)}
              disabled={state.loading}
              label="Search Console keywords pagination"
            />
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
