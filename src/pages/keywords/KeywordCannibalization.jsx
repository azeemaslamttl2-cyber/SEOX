import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  Calendar,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import RelevanceBadge from "../../components/keywords/RelevanceBadge.jsx";
import { fetchCannibalization } from "../../lib/keywordCannibalizationApi.js";
import {
  RANGE_OPTIONS, describeFilterEmpty, describeSyncState, formatLastSynced, formatMetric, readRangeFromSearch, safeHttpUrl, writeRangeToSearch,
} from "../../lib/keywordIntelUi.js";
import {
  MAX_QUERY_LENGTH, SEARCH_DEBOUNCE_MS, SORT_OPTIONS, STATUS_OPTIONS, TOP_LIMIT, buildCannibalizationParams, canViewAll, clampQuery,
  clampPage, csvRows, displayUrl, statusChips, formatPct, hasActiveFilters, pageInfo, previousSummary, relevanceFilterOptions, resolveRangeChange,
  shareWidth, statusLabel, statusTone,
} from "../../lib/keywordCannibalizationModel.js";
import { downloadCsv } from "../../lib/keywordTools.js";

const TONE_STYLE = {
  error: "bg-red-500/10 text-red-300 border-red-500/20",
  warning: "bg-amber-500/10 text-amber-300 border-amber-500/20",
  muted: "bg-slate-500/10 text-slate-300 border-slate-500/20",
};
const BAR_STYLE = { error: "bg-red-400/70", warning: "bg-amber-400/70", muted: "bg-slate-400/50" };
const GRID = "grid grid-cols-[1.6rem_2.2fr_0.9fr_0.6fr_0.9fr_0.7fr_0.7fr_0.9fr] gap-2";
const today = () => new Date().toISOString().slice(0, 10);

export default function KeywordCannibalization() {
  const { isAdmin } = useAuth();
  const [forbidden, setForbidden] = useState(false);
  const admin = isAdmin === true && !forbidden;
  const { project } = useSelectedProjectDomain();
  const projectId = project?.id || project?.project_id || "";

  const [searchParams, setSearchParams] = useSearchParams();
  const urlRange = readRangeFromSearch(searchParams);
  const urlFrom = searchParams.get("from") || "";
  const urlTo = searchParams.get("to") || "";
  // Custom mode is local: the URL only changes once both dates are valid, so half-typed dates never revert to 28d.
  const [customMode, setCustomMode] = useState(urlRange === "custom");
  const [draft, setDraft] = useState({ from: urlFrom, to: urlTo });
  const [rangeHint, setRangeHint] = useState("");
  const selectedRange = customMode ? "custom" : urlRange;
  const range = urlRange;
  const customReady = range !== "custom" || (Boolean(urlFrom) && Boolean(urlTo));

  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("severity");
  const [relevance, setRelevance] = useState("default");
  const [viewAll, setViewAll] = useState(false);
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);
  const [expanded, setExpanded] = useState(() => new Set());
  const [showInfo, setShowInfo] = useState(true);
  const [state, setState] = useState({ key: "", status: "idle", data: null, error: "" });

  useEffect(() => {
    setQInput(""); setQ(""); setStatus("all"); setSort("severity"); setRelevance("default");
    setViewAll(false); setPage(1); setExpanded(new Set()); setForbidden(false);
  }, [projectId]);

  useEffect(() => {
    const clean = clampQuery(qInput);
    if (clean === q) return undefined;
    const timer = setTimeout(() => { setQ(clean); setPage(1); }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [qInput, q]);

  const params = useMemo(
    () => buildCannibalizationParams({ projectId, range, from: urlFrom, to: urlTo, q, status, sort, relevance, isAdmin: admin, viewAll, page }),
    [projectId, range, urlFrom, urlTo, q, status, sort, relevance, admin, viewAll, page],
  );
  const requestKey = `${JSON.stringify(params)}|${tick}`;
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!projectId || !customReady) {
      setState({ key: "", status: "idle", data: null, error: "" });
      return undefined;
    }
    const controller = new AbortController();
    const seq = ++requestSeq.current;
    setState((prev) => ({ key: requestKey, status: "loading", data: prev.data && prev.data.projectId === projectId ? prev.data : null, error: "" }));
    fetchCannibalization(projectId, { ...params, signal: controller.signal })
      .then((data) => {
        if (seq !== requestSeq.current || controller.signal.aborted) return;
        setState({ key: requestKey, status: "ready", data: { ...data, projectId }, error: "" });
      })
      .catch((error) => {
        if (seq !== requestSeq.current || controller.signal.aborted || error?.name === "AbortError") return;
        // A 403 on a non-default relevance filter means the account is not an admin: drop the filter quietly.
        if (error?.status === 403 && relevance !== "default") { setForbidden(true); setRelevance("default"); return; }
        setState({ key: requestKey, status: "error", data: null, error: error.message || "Could not load keyword cannibalization." });
      });
    return () => controller.abort();
    // requestKey encodes the params and tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, projectId, customReady]);

  const data = state.data && state.data.projectId === projectId ? state.data : null;
  const loading = state.status === "loading";
  const rows = data?.rows || [];
  const total = Number(data?.total) || 0;
  const paging = pageInfo({ total, page, viewAll });
  const filtersActive = hasActiveFilters({ q, status, relevance, isAdmin: admin });
  // The list can shrink (new range/filter): never stay on a page past the last one.
  useEffect(() => {
    if (data && viewAll) {
      const next = clampPage(page, total, true);
      if (next !== page) setPage(next);
    }
  }, [data, viewAll, page, total]);
  const refetch = useCallback(() => setTick((t) => t + 1), []);

  const onRangeSelect = (selected) => {
    const change = resolveRangeChange({ selected, draft, today: today(), urlFrom, urlTo });
    setCustomMode(change.customMode);
    setDraft(change.draft);
    setRangeHint(change.hint);
    if (change.write) {
      setSearchParams(writeRangeToSearch(searchParams, change.write.range, change.write.from, change.write.to), { replace: true });
      setPage(1);
    }
  };
  const onDraftChange = (next) => {
    setDraft(next);
    const change = resolveRangeChange({ selected: "custom", draft: next, today: today(), urlFrom, urlTo });
    setRangeHint(change.hint);
    if (change.write) {
      setSearchParams(writeRangeToSearch(searchParams, "custom", change.write.from, change.write.to), { replace: true });
      setPage(1);
    }
  };
  const changeFilter = (setter) => (value) => { setter(value); setPage(1); };
  const toggleRow = (key) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  if (!projectId) {
    return (
      <div className="keyword-cannibalization-page kw-page space-y-5">
        <Hero />
        <div className="py-16 text-center text-sm text-white/40">Select a website in the nav to see keyword cannibalization.</div>
      </div>
    );
  }

  const syncInfo = data ? describeSyncState(data.syncState, { syncing: data.syncing, lastSyncedAt: data.lastSyncedAt }) : null;
  const win = data?.window;

  let empty = null;
  if (data && !rows.length && !loading) {
    if (filtersActive) empty = describeFilterEmpty();
    else if (data.syncState && data.syncState !== "ready") empty = syncInfo;
    else empty = { title: "No keyword cannibalization found for this period", body: "No relevant keyword has several pages competing for it. Try a longer date range." };
  }

  return (
    <div className="keyword-cannibalization-page kw-page space-y-5">
      <div className="kw-hero">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Header />
          <button onClick={() => downloadCsv("keyword-cannibalization.csv", csvRows(rows))} disabled={!rows.length} className="ui-button gke-secondary">
            <Download className="h-3.5 w-3.5" /> Export
          </button>
        </div>
      </div>

      {showInfo && (
        <div className="app-alert app-alert-info kc-info">
          <Info className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <p className="flex-1">
            <span className="kc-info-lead">About Keyword Cannibalization.</span>{" "}
            Several pages ranking for the same query is not always a problem. A case is flagged as Likely or Possible only when
            two pages share the impressions and compete closely; one clearly leading page is Normal.
          </p>
          <button onClick={() => setShowInfo(false)} className="gke-alert-close" aria-label="Dismiss"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      <div className="keyword-cannibalization-filters gke-filters">
        <div className="flex flex-wrap items-center gap-3">
          <label className="gke-field">
            <Calendar className="h-3.5 w-3.5 text-white/30" aria-hidden="true" />
            <span className="sr-only">Date range</span>
            <select value={selectedRange} onChange={(e) => onRangeSelect(e.target.value)} className="gke-site-select" aria-label="Date range">
              {RANGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          {selectedRange === "custom" ? (
            <>
              <DateInput label="Start" value={draft.from} onChange={(v) => onDraftChange({ ...draft, from: v })} />
              <DateInput label="End" value={draft.to} onChange={(v) => onDraftChange({ ...draft, to: v })} />
            </>
          ) : null}
          {win?.start ? (
            <span className="text-xs text-white/40" data-testid="window-dates">
              {win.start} - {win.end}
              {win.prevStart ? <span className="text-white/25"> vs {win.prevStart} - {win.prevEnd}</span> : null}
            </span>
          ) : null}
          {data ? <span className="ml-auto text-xs text-white/35">Last synced: {data.lastSyncedAt ? formatLastSynced(data.lastSyncedAt) : "never"}</span> : null}
        </div>
        {rangeHint ? <p className="mt-2 text-xs text-amber-300" role="status">{rangeHint}</p> : null}
      </div>

      <div className="gke-filters">
        <div className="flex flex-wrap items-center gap-3">
          <div className="kw-search">
            <Search className="h-3.5 w-3.5 text-white/25" aria-hidden="true" />
            <input
              value={qInput}
              maxLength={MAX_QUERY_LENGTH}
              onChange={(e) => setQInput(e.target.value)}
              className="kw-search-input w-44"
              placeholder="Search keywords..."
              aria-label="Search keywords"
            />
          </div>
          <label className="gke-field">
            <span className="text-[10px] font-bold uppercase tracking-wide text-white/25">Status</span>
            <select value={status} onChange={(e) => changeFilter(setStatus)(e.target.value)} className="gke-site-select" aria-label="Status filter">
              {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="gke-field">
            <span className="text-[10px] font-bold uppercase tracking-wide text-white/25">Sort</span>
            <select value={sort} onChange={(e) => changeFilter(setSort)(e.target.value)} className="gke-site-select" aria-label="Sort by">
              {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          {admin ? (
            <label className="gke-field">
              <span className="text-[10px] font-bold uppercase tracking-wide text-white/25">Relevance</span>
              <select value={relevance} onChange={(e) => changeFilter(setRelevance)(e.target.value)} className="gke-site-select" aria-label="Relevance filter">
                {relevanceFilterOptions(true).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          ) : null}
        </div>
      </div>

      {data && data.syncing && syncInfo && rows.length ? (
        <div className="app-alert" role="status"><Loader2 className="h-4 w-4 animate-spin" /><span>{syncInfo.title} {syncInfo.body}</span></div>
      ) : null}
      {win?.capped ? (
        <p className="text-xs text-white/35">Showing the top 500 queries for this custom range; narrow the date range or search to see more.</p>
      ) : null}

      <div className="keyword-cannibalization-results kw-results" aria-busy={loading}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3">
          <h3 className="text-sm font-bold text-white/70">
            {viewAll ? "Multi-URL queries" : `Top ${TOP_LIMIT} multi-URL queries`}{" "}
            <span className="text-white/30">({data ? total : "..."})</span>
          </h3>
          {data && (viewAll || canViewAll(total)) ? (
            <button
              type="button"
              className={`ui-button ${viewAll ? "gke-secondary" : "ui-button-primary"}`}
              onClick={() => { setViewAll((v) => !v); setPage(1); }}
              aria-pressed={viewAll}
            >
              {viewAll ? `Show top ${TOP_LIMIT}` : `View all (${total.toLocaleString("en-US")})`}
            </button>
          ) : null}
        </div>

        {data ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-5 py-2" aria-label="Status counts">
            {statusChips(data.statusCounts).map((c) => (
              <button
                key={c.value}
                type="button"
                onClick={() => changeFilter(setStatus)(c.value)}
                aria-pressed={status === c.value}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${status === c.value ? "border-white/30 text-white/80" : "border-white/10 text-white/45"}`}
              >
                {c.label} ({c.count.toLocaleString("en-US")})
              </button>
            ))}
          </div>
        ) : null}

        <div className="sr-only" role="status" aria-live="polite">{loading ? "Loading cannibalization" : data ? `${total} cases` : ""}</div>

        {!customReady ? (
          <Message title="Choose a start and end date" body="Pick both dates to load a custom range." />
        ) : state.status === "error" ? (
          <div className="py-16 text-center" role="alert">
            <AlertCircle className="mx-auto h-8 w-8 text-rose-400/60" aria-hidden="true" />
            <p className="mt-3 text-sm text-white/50">{state.error}</p>
            <button className="ui-button gke-secondary mt-4" onClick={refetch}><RefreshCw className="h-3.5 w-3.5" /> Retry</button>
          </div>
        ) : !data ? (
          <Skeleton />
        ) : empty ? (
          <Message title={empty.title} body={empty.body}>
            {data.syncState === "no_gsc" && !filtersActive ? <Link to="/gsc" className="ui-button ui-button-primary mt-4 inline-flex">Connect Search Console</Link> : null}
          </Message>
        ) : (
          <div className={loading ? "opacity-60 transition" : "transition"}>
            <div className={`keyword-cannibalization-table-header ${GRID} border-b border-white/[0.06] bg-white/[0.01] px-5 py-2.5`}>
              <span />
              <span className="gke-th">Keyword</span>
              <span className="gke-th">Status</span>
              <span className="gke-th">Pages</span>
              <span className="gke-th">Impressions</span>
              <span className="gke-th">Clicks</span>
              <span className="gke-th">Pos.</span>
              <span className="gke-th">Relevance</span>
            </div>
            {rows.map((row) => {
              const key = row.keywordId ?? row.keyword;
              const open = expanded.has(key);
              return (
                <Fragment key={key}>
                  <div className={`keyword-cannibalization-row ${GRID} items-center border-b border-white/[0.03] px-5 py-3 transition hover:bg-white/[0.02]`}>
                    <button type="button" className="text-white/40 hover:text-white/80" onClick={() => toggleRow(key)} aria-expanded={open} aria-controls={`kc-detail-${key}`} aria-label={`${open ? "Hide" : "Show"} competing URLs for ${row.keyword}`}>
                      {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                    <span className="kc-keyword block truncate" title={row.keyword}>{row.keyword}</span>
                    <StatusBadge status={row.status} />
                    <span className="kc-pages">{row.pageCount}</span>
                    <span className="kc-num">{formatMetric("impressions", row.totalImpressions)}</span>
                    <span className="kc-num">{formatMetric("clicks", row.totalClicks)}</span>
                    <span className="kc-num">{formatMetric("position", row.position)}</span>
                    <RelevanceBadge category={row.relevanceCategory} score={row.relevanceScore} overrideState={admin ? row.overrideState ?? null : null} />
                  </div>
                  {open ? <Detail row={row} id={`kc-detail-${key}`} /> : null}
                </Fragment>
              );
            })}
            {viewAll ? (
              <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-3 text-xs text-white/45">
                <span>{paging.first}-{paging.last} of {total.toLocaleString("en-US")}</span>
                <nav className="flex items-center gap-2" aria-label="Pagination">
                  <button className="ui-button gke-secondary" disabled={!paging.hasPrev || loading} onClick={() => setPage(paging.page - 1)}>Previous</button>
                  <span>Page {paging.page} of {paging.totalPages}</span>
                  <button className="ui-button gke-secondary" disabled={!paging.hasNext || loading} onClick={() => setPage(paging.page + 1)}>Next</button>
                </nav>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function Detail({ row, id }) {
  const prev = previousSummary(row);
  const tone = statusTone(row.status);
  return (
    <div className="keyword-cannibalization-detail border-b border-white/[0.03] bg-white/[0.015] px-5 py-4" id={id} data-testid="cannibalization-detail">
      <p className="text-xs text-white/60"><span className="font-bold text-white/70">{statusLabel(row.status)}:</span> {row.reason}</p>
      <div className="mt-3 space-y-2">
        <div className="grid grid-cols-[2fr_1.4fr_0.8fr_0.7fr_0.7fr_0.7fr] gap-2 text-[10px] font-bold uppercase tracking-wide text-white/25">
          <span>Competing URL</span><span>Impression share</span><span>Impressions</span><span>Clicks</span><span>CTR</span><span>Pos.</span>
        </div>
        {row.pages.map((p) => (
          <div key={p.url} className="grid grid-cols-[2fr_1.4fr_0.8fr_0.7fr_0.7fr_0.7fr] items-center gap-2 text-xs text-white/60">
            {safeHttpUrl(p.url) ? (
              <a href={safeHttpUrl(p.url)} target="_blank" rel="noopener noreferrer" title={p.url} className="kc-page-link flex min-w-0 items-center gap-1 truncate">
                <span className="truncate">{displayUrl(p.url)}</span>
                <ExternalLink className="h-2.5 w-2.5 flex-shrink-0" aria-hidden="true" />
              </a>
            ) : (
              <span className="flex min-w-0 items-center truncate" title={p.url}><span className="truncate">{displayUrl(p.url)}</span></span>
            )}
            <span className="flex items-center gap-2">
              <span className="h-1.5 flex-1 overflow-hidden rounded bg-white/[0.06]" role="img" aria-label={`${p.impressionShare}% of impressions`}>
                <span className={`block h-full ${BAR_STYLE[tone]}`} style={{ width: shareWidth(p.impressionShare) }} />
              </span>
              <span className="w-12 text-right font-mono">{formatMetric("ctr", p.impressionShare)}</span>
            </span>
            <span className="font-mono">{formatMetric("impressions", p.impressions)}</span>
            <span className="font-mono">{formatMetric("clicks", p.clicks)}</span>
            <span className="font-mono">{formatMetric("ctr", p.ctr)}</span>
            <span className="font-mono">{formatMetric("position", p.position)}</span>
          </div>
        ))}
        {row.pageCount > row.pages.length ? <p className="text-[11px] text-white/30">+{row.pageCount - row.pages.length} more URLs with fewer impressions</p> : null}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-white/45">
        <span>Previous period: {formatMetric("impressions", row.previous?.totalImpressions)} impressions ({formatPct(prev.impressionsPct)}), {formatMetric("clicks", row.previous?.totalClicks)} clicks ({formatPct(prev.clicksPct)})</span>
        <span>
          Position change:{" "}
          <span className={prev.position.direction === "worse" ? "text-rose-300" : prev.position.direction === "better" ? "text-emerald-300" : ""}>{prev.position.text}</span>
        </span>
        {row.previous?.leaderReplaced ? <span className="text-white/45">The previous leading URL no longer competes (URL replaced)</span> : null}
        {prev.leaderChanged ? <span className="text-amber-300">The leading URL changed since the previous period{prev.leaderUrl ? ` (was ${displayUrl(prev.leaderUrl)})` : ""}</span> : null}
      </div>
    </div>
  );
}

function StatusBadge({ status }) {
  return (
    <span className={`inline-flex w-fit items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONE_STYLE[statusTone(status)]}`}>
      {statusLabel(status)}
    </span>
  );
}

function Header() {
  return (
    <div className="kw-title-row">
      <span className="gke-icon"><Copy className="h-5 w-5" /></span>
      <div>
        <h1 className="kw-title font-display">Keyword Cannibalization</h1>
        <p className="kw-description">Find queries where multiple URLs compete for the same ranking opportunity.</p>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <div className="kw-hero">
      <div className="flex flex-wrap items-center justify-between gap-4"><Header /></div>
    </div>
  );
}

function DateInput({ label, onChange, value }) {
  return (
    <label className="gke-field gke-datefield">
      <span className="text-[10px] font-bold uppercase tracking-wide text-white/25">{label}</span>
      <input type="date" value={value} onChange={(e) => onChange(e.target.value)} className="gke-date-input" aria-label={`${label} date`} />
    </label>
  );
}

function Message({ title, body, children }) {
  return (
    <div className="py-16 text-center">
      <AlertCircle className="mx-auto h-8 w-8 text-white/[0.08]" aria-hidden="true" />
      <p className="mt-3 text-sm font-semibold text-white/50">{title}</p>
      {body ? <p className="mt-1 text-xs text-white/30">{body}</p> : null}
      {children}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="space-y-2 px-5 py-4" aria-hidden="true">
      {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-8 animate-pulse rounded bg-white/[0.04]" />)}
    </div>
  );
}
