import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowUp, ArrowUpRight, Calendar, Loader2, RefreshCw, Search, Tag, TrendingDown } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { fetchKeywords } from "../../lib/keywordIntelApi.js";
import {
  RANGE_OPTIONS, describeFilterEmpty, describeSyncState, formatLastSynced, readRangeFromSearch, writeRangeToSearch,
} from "../../lib/keywordIntelUi.js";
import {
  BRAND_OPTIONS, MAX_QUERY_LENGTH, SEARCH_DEBOUNCE_MS, buildListParams, canViewAll, clampQuery, effectiveTopLimit,
  hasActiveFilters, isValidKind, normalizeBrand, pageInfo, relevanceFilterOptions, resolveRangeChange, sortOptionsFor,
} from "../../lib/keywordIntelExplorerModel.js";
import KeywordIntelTable from "./KeywordIntelTable.jsx";
import KeywordRelevanceAdmin from "./KeywordRelevanceAdmin.jsx";

const KIND_CONFIG = {
  new: { title: "New Keywords", subtitle: "Relevant keywords your site started ranking for in the selected period.", Icon: ArrowUpRight, noun: "new keywords" },
  "low-hanging": { title: "Low Hanging Keywords", subtitle: "Relevant keywords close to page one that are worth optimizing.", Icon: ArrowUp, noun: "low-hanging keywords" },
  lost: { title: "Lost Keywords", subtitle: "Relevant keywords your site ranked for previously but lost or is losing.", Icon: TrendingDown, noun: "lost keywords" },
  all: { title: "Keywords", subtitle: "Relevant keywords your site ranks for.", Icon: Tag, noun: "keywords" },
};


export default function KeywordIntelExplorer({ kind: kindProp, brandMode = "all", title, subtitle }) {
  const kind = isValidKind(kindProp) ? kindProp : "new";
  const defaultBrand = normalizeBrand(brandMode);
  const base = KIND_CONFIG[kind];
  const config = useMemo(() => ({ ...base, title: title || base.title, subtitle: subtitle || base.subtitle }), [base, title, subtitle]);
  const { isAdmin } = useAuth();
  const [forbidden, setForbidden] = useState(false);
  const admin = isAdmin === true && !forbidden;
  const { project } = useSelectedProjectDomain();
  const projectId = project?.id || project?.project_id || "";

  const [searchParams, setSearchParams] = useSearchParams();
  const range = readRangeFromSearch(searchParams);
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  const [customMode, setCustomMode] = useState(range === "custom");
  const [draft, setDraft] = useState({ from, to });
  const [rangeHint, setRangeHint] = useState("");
  const todayIso = new Date().toISOString().slice(0, 10);
  // Arriving with ?range=custom (link, refresh, back) shows the custom inputs.
  useEffect(() => {
    if (range === "custom") { setCustomMode(true); setDraft({ from, to }); setRangeHint(""); }
  }, [range, from, to]);

  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [brand, setBrand] = useState(defaultBrand);
  const [sort, setSort] = useState("rank");
  const [dir, setDir] = useState(null);
  const [relevance, setRelevance] = useState("default");
  const [viewAll, setViewAll] = useState(false);
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);
  const [adminRow, setAdminRow] = useState(null);

  const [state, setState] = useState({ key: "", status: "idle", data: null, error: "" });

  // Reset view state when the page kind or the selected project changes.
  useEffect(() => {
    setQInput(""); setQ(""); setBrand(defaultBrand); setSort("rank"); setDir(null); setRelevance("default");
    setViewAll(false); setPage(1); setAdminRow(null); setForbidden(false);
  }, [kind, projectId, defaultBrand]);

  // Debounced search.
  useEffect(() => {
    const clean = clampQuery(qInput);
    if (clean === q) return undefined;
    const timer = setTimeout(() => { setQ(clean); setPage(1); }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [qInput, q]);

  const params = useMemo(
    () => buildListParams({ kind, projectId, range, from, to, q, brand, sort, dir, relevance, isAdmin: admin, viewAll, page, serverTop: true }),
    [kind, projectId, range, from, to, q, brand, sort, dir, relevance, admin, viewAll, page],
  );
  const requestKey = `${kind}|${JSON.stringify(params)}|${tick}`;
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!projectId) {
      setState({ key: "", status: "idle", data: null, error: "" });
      return undefined;
    }
    const controller = new AbortController();
    const seq = ++requestSeq.current;
    setState((prev) => ({ key: requestKey, status: "loading", data: prev.data && prev.data.projectId === projectId ? prev.data : null, error: "" }));
    fetchKeywords(kind, { ...params, signal: controller.signal })
      .then((data) => {
        if (seq !== requestSeq.current || controller.signal.aborted) return;
        setState({ key: requestKey, status: "ready", data: { ...data, projectId }, error: "" });
      })
      .catch((error) => {
        if (seq !== requestSeq.current || controller.signal.aborted || error?.name === "AbortError") return;
        // A 403 means the account is not an admin: drop the admin-only filter and retry quietly.
        if (error?.status === 403 && relevance !== "default") { setForbidden(true); setRelevance("default"); return; }
        setState({ key: requestKey, status: "error", data: null, error: error.message || "Could not load keywords." });
      });
    return () => controller.abort();
    // relevance only matters here for the 403 handling above
    // requestKey encodes kind, params and tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, projectId]);

  const data = state.data && state.data.projectId === projectId ? state.data : null;
  const loading = state.status === "loading";
  const rows = data?.rows || [];
  const total = Number(data?.total) || 0;
  const topLimit = effectiveTopLimit(data?.defaultLimit);
  const paging = pageInfo({ total, page, viewAll, topLimit });
  const filtersActive = hasActiveFilters({ q, brand, relevance, isAdmin: admin, defaultBrand });

  // Clamp the page when the data shows it is out of range (e.g. total shrank after a filter/override).
  useEffect(() => {
    if (!data || !viewAll) return;
    const info = pageInfo({ total: data.total, page, viewAll });
    if (!data.rows?.length && Number(data.total) > 0 && page > 1) setPage(1);
    else if (info.page !== page) setPage(info.page);
  }, [data, viewAll, page]);

  const applyRange = (selected, nextDraft) => {
    const r = resolveRangeChange({ selected, draft: nextDraft, today: todayIso, urlFrom: from, urlTo: to });
    setCustomMode(r.customMode);
    setDraft(r.draft);
    setRangeHint(r.hint);
    if (r.write) {
      setSearchParams(writeRangeToSearch(searchParams, r.write.range, r.write.from, r.write.to), { replace: true });
      setPage(1);
    }
  };
  const changeFilter = (setter) => (value) => { setter(value); setPage(1); };
  const onSort = (key) => {
    if (key === sort) setDir((d) => ((d || (key === "keyword" || key === "position" ? "asc" : "desc")) === "asc" ? "desc" : "asc"));
    else { setSort(key); setDir(null); }
    setPage(1);
  };
  const refetch = useCallback(() => setTick((t) => t + 1), []);

  if (!projectId) {
    return (
      <div className="kw-page space-y-5">
        <Hero config={config} />
        <div className="py-16 text-center text-sm text-white/40">Select a website in the nav to see {config.noun}.</div>
      </div>
    );
  }

  const syncInfo = data ? describeSyncState(data.syncState, { syncing: data.syncing, lastSyncedAt: data.lastSyncedAt }) : null;
  const window = data?.window;

  let empty = null;
  if (data && !rows.length && !loading) {
    if (data.syncState !== "ready") empty = syncInfo;
    else if (filtersActive) empty = describeFilterEmpty();
    else empty = { title: `No ${config.noun} for this period`, body: "Try a longer date range." };
  }

  return (
    <div className={`gsc-keyword-explorer gsc-keyword-explorer-${kind} kw-page space-y-5`}>
      <Hero config={config} />

      <div className="gke-filters">
        <div className="flex flex-wrap items-center gap-3">
          <label className="gke-field">
            <Calendar className="h-3.5 w-3.5 text-white/30" aria-hidden="true" />
            <span className="sr-only">Date range</span>
            <select value={customMode ? "custom" : range} onChange={(e) => applyRange(e.target.value, e.target.value === "custom" ? { from, to } : {})} className="gke-site-select" aria-label="Date range">
              {RANGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          {customMode ? (
            <>
              <DateInput label="Start" value={draft.from} onChange={(v) => applyRange("custom", { ...draft, from: v })} />
              <DateInput label="End" value={draft.to} onChange={(v) => applyRange("custom", { ...draft, to: v })} />
              {rangeHint ? <span className="text-xs text-amber-300" role="status">{rangeHint}</span> : null}
            </>
          ) : null}
          {window?.start ? (
            <span className="text-xs text-white/40" data-testid="window-dates">
              {window.start} - {window.end}
              {window.prevStart ? <span className="text-white/25"> vs {window.prevStart} - {window.prevEnd}</span> : null}
            </span>
          ) : null}
          {data ? <span className="ml-auto text-xs text-white/35">Last synced: {data.lastSyncedAt ? formatLastSynced(data.lastSyncedAt) : "never"}</span> : null}
        </div>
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
            <span className="text-[10px] font-bold uppercase tracking-wide text-white/25">Brand</span>
            <select value={brand} onChange={(e) => changeFilter(setBrand)(e.target.value)} className="gke-site-select" aria-label="Brand filter">
              {BRAND_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="gke-field">
            <span className="text-[10px] font-bold uppercase tracking-wide text-white/25">Sort</span>
            <select value={sort} onChange={(e) => { setSort(e.target.value); setDir(null); setPage(1); }} className="gke-site-select" aria-label="Sort by">
              {sortOptionsFor(kind).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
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

      {data?.window?.capped ? (
        <p className="text-xs text-white/35">Showing the top 500 queries for this custom range; narrow the date range or search to see more.</p>
      ) : null}

      <div className="gsc-keyword-results kw-results" aria-busy={loading}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3">
          <h3 className="text-sm font-bold text-white/70">
            {viewAll ? config.title : `Top ${topLimit} ${config.title}`}{" "}
            <span className="text-white/30">({data ? total : "..."})</span>
          </h3>
          {data && (viewAll || canViewAll(total, topLimit)) ? (
            <button
              type="button"
              className={`ui-button ${viewAll ? "gke-secondary" : "ui-button-primary"}`}
              onClick={() => { setViewAll((v) => !v); setPage(1); }}
              aria-pressed={viewAll}
            >
              {viewAll ? `Show top ${topLimit}` : `View all (${total.toLocaleString("en-US")})`}
            </button>
          ) : null}
        </div>

        <div className="sr-only" role="status" aria-live="polite">{loading ? "Loading keywords" : data ? `${total} keywords` : ""}</div>

        {state.status === "error" ? (
          <div className="py-16 text-center" role="alert">
            <AlertCircle className="mx-auto h-8 w-8 text-rose-400/60" aria-hidden="true" />
            <p className="mt-3 text-sm text-white/50">{state.error}</p>
            <button className="ui-button gke-secondary mt-4" onClick={refetch}><RefreshCw className="h-3.5 w-3.5" /> Retry</button>
          </div>
        ) : !data ? (
          <Skeleton />
        ) : empty ? (
          <Message title={empty.title} body={empty.body} link={empty.kind === "no_gsc" || empty.kind === "no_property" ? { to: "/gsc", label: empty.kind === "no_property" ? "Open Search Console" : "Connect Search Console" } : null} />
        ) : (
          <div className={loading ? "opacity-60 transition" : "transition"}>
            <KeywordIntelTable
              kind={kind}
              rows={rows}
              isAdmin={admin}
              sort={sort}
              dir={dir || (sort === "keyword" || sort === "position" ? "asc" : "desc")}
              onSort={onSort}
              onOpenAdmin={setAdminRow}
              caption={`${config.title}, ${paging.first}-${paging.last} of ${total}`}
            />
            {viewAll ? (
              <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-3 text-xs text-white/45">
                <span>{paging.first}-{paging.last} of {total.toLocaleString("en-US")}{paging.capped ? <span className="ml-2 text-amber-300">Showing the first 10,000 results - refine your filters</span> : null}</span>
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

      {admin && adminRow ? (
        <KeywordRelevanceAdmin projectId={projectId} row={adminRow} onClose={() => setAdminRow(null)} onChanged={refetch} />
      ) : null}
    </div>
  );
}

function Hero({ config }) {
  return (
    <div className="kw-hero">
      <div className="kw-title-row">
        <span className="gke-icon"><config.Icon className="h-5 w-5" /></span>
        <div>
          <h1 className="kw-title font-display">{config.title}</h1>
          <p className="kw-description">{config.subtitle}</p>
        </div>
      </div>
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

function Message({ title, body, link }) {
  return (
    <div className="py-16 text-center">
      <AlertCircle className="mx-auto h-8 w-8 text-white/[0.08]" aria-hidden="true" />
      <p className="mt-3 text-sm font-semibold text-white/50">{title}</p>
      {body ? <p className="mt-1 text-xs text-white/30">{body}</p> : null}
      {link ? <Link to={link.to} className="ui-button gke-secondary mt-4 inline-flex">{link.label}</Link> : null}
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
