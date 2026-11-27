import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Home,
  Loader2,
  RefreshCw,
  Search,
  Square,
} from "lucide-react";
import {
  claimPages,
  failPages,
  listPageUrls,
  savePageReport,
  syncAuditPages,
} from "../../lib/pageUrlsApi.js";
import { useCrawlProgress, useFullCrawlState } from "../../context/CrawlContext.jsx";
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS, pageItems, pageRange } from "../../lib/pagination.js";

const BULK_CONCURRENCY = 2; // never hammer the target site
const BULK_START_DELAY_MS = 400;
const BULK_ATTEMPTS = 2;

const TYPE_LABELS = {
  homepage: "Homepage", page: "Page", blog: "Blog post", category: "Category", tag: "Tag",
  product: "Product", custom: "Custom post type", service: "Service", landing: "Landing", other: "Other",
};
const ANALYSIS = [
  ["not_analyzed", "Not Analyzed"],
  ["analyzing", "Analyzing"],
  ["completed", "Completed"],
  ["failed", "Failed"],
];
const INDEXABILITY = [
  ["indexable", "Indexable"],
  ["noindex", "Noindex"],
  ["blocked", "Blocked"],
  ["unknown", "Unknown"],
];
const STATUSES = [
  ["2xx", "2xx OK"],
  ["3xx", "3xx Redirect"],
  ["4xx", "4xx Client error"],
  ["5xx", "5xx Server error"],
  ["0", "No response"],
];

const analysisLabel = (s) => (ANALYSIS.find(([k]) => k === s) || [, "Not Analyzed"])[1];
const analysisTone = {
  completed: "bg-emerald-500/15 text-emerald-300",
  analyzing: "bg-sky-500/15 text-sky-300",
  failed: "bg-rose-500/15 text-rose-300",
  not_analyzed: "bg-white/[0.06] text-white/50",
};
const indexTone = {
  indexable: "text-emerald-300",
  noindex: "text-amber-300",
  blocked: "text-rose-300",
  unknown: "text-white/40",
};

function scoreColor(score) {
  if (score == null) return "text-white/30";
  if (score < 50) return "text-rose-400";
  if (score < 75) return "text-amber-300";
  return "text-emerald-300";
}

function statusColor(code) {
  if (!code) return "text-white/40";
  if (code < 300) return "text-emerald-300";
  if (code < 400) return "text-amber-300";
  return "text-rose-400";
}

function fmtDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

function pathOf(url) {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || "/";
  } catch {
    return url;
  }
}

const selectClass =
  "rounded-lg border border-white/10 bg-ink-900 px-2.5 py-2 text-xs text-white/80 outline-none focus:border-brand-500/60";

/**
 * Website page list for the On-Page Analyzer. Data comes from the registry filled by the
 * Site Audit - no crawling happens here. Bulk analysis runs in this browser with a small
 * concurrency, retries and progress, and claims each page server-side first so the same
 * page is never analysed twice at once.
 */
export default function PageListPanel({ project, onOpenPage, analyzePage, refreshKey = 0, onSummary }) {
  const projectId = project?.id || "";
  const [filters, setFilters] = useState({ q: "", type: "", analysis: "", indexability: "", status: "" });
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "type", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [data, setData] = useState({ items: [], total: 0, summary: null });
  const [home, setHome] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(() => new Map());
  const [bulk, setBulk] = useState(null);
  const cancelRef = useRef(false);
  const reqRef = useRef(0);
  const [syncing, setSyncing] = useState(false);

  const crawlStatus = useFullCrawlState();
  const { stats } = useCrawlProgress();
  const crawlRows = Array.isArray(stats?.latestUrls) ? stats.latestUrls.length : 0;

  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((f) => (f.q === search ? f : { ...f, q: search }));
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    if (!projectId) return;
    const id = ++reqRef.current;
    setLoading(true);
    setError("");
    try {
      const res = await listPageUrls(projectId, { ...filters, sort: sort.key, dir: sort.dir, page, pageSize });
      if (id !== reqRef.current) return;
      setData(res);
      onSummary?.(res.summary);
      const h = await listPageUrls(projectId, { type: "homepage", pageSize: 1 });
      if (id === reqRef.current) setHome(h.items?.[0] || null);
    } catch (e) {
      if (id === reqRef.current) setError(e.message || "Could not load pages");
    } finally {
      if (id === reqRef.current) setLoading(false);
    }
  }, [projectId, filters, sort, page, pageSize, onSummary]);

  useEffect(() => {
    setSelected(new Map());
    setPage(1);
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const summary = data.summary;
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / pageSize));
  const [firstRow, lastRow] = pageRange(Math.min(page, totalPages), pageSize, data.total || 0);

  // The list can shrink under us (re-sync, analysis filter): never sit on a page past the end.
  useEffect(() => {
    if (!loading && data.total > 0 && page > totalPages) setPage(totalPages);
  }, [loading, data.total, page, totalPages]);

  const setFilter = (key) => (e) => {
    setFilters((f) => ({ ...f, [key]: e.target.value }));
    setPage(1);
  };

  const toggleSort = (key) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
    setPage(1);
  };

  async function syncFromAudit() {
    setSyncing(true);
    setError("");
    try {
      await syncAuditPages(projectId, stats);
      await load();
    } catch (e) {
      setError(e.message || "Could not sync pages from the latest audit");
    } finally {
      setSyncing(false);
    }
  }

  // ----- selection -----
  const allOnPage = data.items.length > 0 && data.items.every((i) => selected.has(i.id));
  const toggleOne = (item) =>
    setSelected((m) => {
      const n = new Map(m);
      n.has(item.id) ? n.delete(item.id) : n.set(item.id, item);
      return n;
    });
  const toggleAll = () =>
    setSelected((m) => {
      const n = new Map(m);
      if (allOnPage) data.items.forEach((i) => n.delete(i.id));
      else data.items.forEach((i) => n.set(i.id, i));
      return n;
    });

  // ----- bulk analysis -----
  async function collect(extra) {
    const out = [];
    for (let p = 1; p < 500; p += 1) {
      const res = await listPageUrls(projectId, { ...extra, sort: "url", dir: "asc", page: p, pageSize: 200 });
      out.push(...res.items);
      if (out.length >= res.total || !res.items.length) break;
    }
    return out;
  }

  async function runBulk(items) {
    if (!items.length || bulk?.running) return;
    cancelRef.current = false;
    const state = { total: items.length, done: 0, failed: 0, skipped: 0, running: true };
    setBulk({ ...state });
    const queue = [...items];
    const bump = (patch) => {
      Object.assign(state, patch);
      setBulk({ ...state });
    };

    async function worker() {
      while (queue.length && !cancelRef.current) {
        const item = queue.shift();
        let claimed = [];
        try {
          claimed = (await claimPages(projectId, [item.id])).claimed || [];
        } catch {
          bump({ failed: state.failed + 1 });
          continue;
        }
        if (!claimed.length) {
          bump({ skipped: state.skipped + 1 });
          continue;
        }
        let ok = false;
        for (let attempt = 1; attempt <= BULK_ATTEMPTS && !ok; attempt += 1) {
          try {
            const result = await analyzePage(item.url, "");
            await savePageReport(projectId, { pageUrlId: item.id, result, keyword: "" });
            ok = true;
          } catch {
            if (attempt < BULK_ATTEMPTS) await new Promise((r) => setTimeout(r, 1500 * attempt));
          }
        }
        if (!ok) await failPages(projectId, [item.id]).catch(() => {});
        bump(ok ? { done: state.done + 1 } : { failed: state.failed + 1 });
        await new Promise((r) => setTimeout(r, BULK_START_DELAY_MS));
      }
    }

    await Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, items.length) }, worker));
    // Anything left in the queue after a cancel was never claimed, so nothing is stuck "analyzing".
    bump({ running: false, cancelled: cancelRef.current, skipped: state.skipped + queue.length });
    load();
  }

  const bulkAll = async () => runBulk(await collect({}));
  const bulkUnanalyzed = async () => runBulk(await collect({ analysis: "not_analyzed" }));
  const bulkSelected = () => runBulk([...selected.values()]);
  const bulkReanalyze = () => runBulk([...selected.values()]);

  const hasPages = (summary?.total || 0) > 0;
  const canBackfill = crawlRows > 0 && !stats?.latestUrlsTruncated && crawlStatus !== "loading";

  // First visit after an audit that ran before this feature existed: import its pages once.
  const autoSyncedRef = useRef("");
  useEffect(() => {
    if (!projectId || !summary || summary.total > 0 || !canBackfill) return;
    if (autoSyncedRef.current === projectId) return;
    autoSyncedRef.current = projectId;
    syncFromAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, summary, canBackfill]);

  const sortHeader = (label, key) => (
    <button type="button" onClick={() => toggleSort(key)} className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-white/70">
      {label}
      {sort.key === key && (sort.dir === "asc" ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
    </button>
  );

  const progressPct = bulk ? Math.round(((bulk.done + bulk.failed + bulk.skipped) / Math.max(bulk.total, 1)) * 100) : 0;

  const cards = useMemo(
    () => [
      ["Discovered pages", summary?.total ?? 0, "text-white"],
      ["Analyzed", summary?.analyzed ?? 0, "text-emerald-300"],
      ["Not analyzed", summary?.unanalyzed ?? 0, "text-amber-300"],
      ["Failed", summary?.failed ?? 0, "text-rose-300"],
    ],
    [summary]
  );

  return (
    <div className="mt-6 space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, value, tone]) => (
          <div key={label} className="rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
            <div className="text-[11px] uppercase tracking-wider text-white/40">{label}</div>
            <div className={`font-display text-2xl font-bold ${tone}`}>{Number(value).toLocaleString()}</div>
          </div>
        ))}
      </div>

      {home && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-500/30 bg-brand-500/[0.06] px-4 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-500/20 text-brand-200">
              <Home className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[11px] font-bold uppercase tracking-wider text-brand-200">Homepage</div>
              <button type="button" onClick={() => onOpenPage(home)} className="block max-w-full truncate text-left text-sm font-semibold text-white hover:underline">
                {home.title || home.url}
              </button>
              <div className="truncate text-xs text-white/45">{home.url}</div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className={`font-display text-xl font-bold ${scoreColor(home.score)}`}>{home.score ?? "—"}</span>
            <button type="button" className="ui-button ui-button-primary" onClick={() => onOpenPage(home)}>
              {home.latestReportId ? "View Report" : "Analyze"}
            </button>
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-white/10 bg-ink-900 px-3 py-2">
            <Search className="h-3.5 w-3.5 text-white/40" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by page title or URL"
              className="w-full bg-transparent text-sm text-white outline-none placeholder:text-white/30"
            />
          </div>
          <select className={selectClass} value={filters.type} onChange={setFilter("type")} aria-label="Page type">
            <option value="">All types</option>
            {Object.entries(TYPE_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <select className={selectClass} value={filters.analysis} onChange={setFilter("analysis")} aria-label="Analysis status">
            <option value="">All statuses</option>
            {ANALYSIS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select className={selectClass} value={filters.indexability} onChange={setFilter("indexability")} aria-label="Indexability">
            <option value="">All indexability</option>
            {INDEXABILITY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select className={selectClass} value={filters.status} onChange={setFilter("status")} aria-label="HTTP status">
            <option value="">All HTTP</option>
            {STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <button type="button" className="ui-button" onClick={load} disabled={loading} title="Reload the saved page list">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
          {canBackfill && (
            <button type="button" className="ui-button" onClick={syncFromAudit} disabled={syncing} title="Re-import the pages from the latest Site Audit in this project">
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Sync from latest audit
            </button>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="ui-button ui-button-primary" disabled={!hasPages || bulk?.running} onClick={bulkAll}>Analyze All Pages</button>
          <button type="button" className="ui-button" disabled={!hasPages || bulk?.running} onClick={bulkUnanalyzed}>Analyze Unanalyzed</button>
          <button type="button" className="ui-button" disabled={!selected.size || bulk?.running} onClick={bulkSelected}>Analyze Selected ({selected.size})</button>
          <button type="button" className="ui-button" disabled={!selected.size || bulk?.running} onClick={bulkReanalyze}>Reanalyze Selected</button>
          {bulk?.running && (
            <button type="button" className="ui-button" onClick={() => { cancelRef.current = true; }}>
              <Square className="h-3.5 w-3.5" /> Stop
            </button>
          )}
        </div>

        {bulk && (
          <div className="mt-3 rounded-xl border border-white/[0.06] bg-ink-900/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-white/60">
              <span>
                {bulk.running ? "Analyzing…" : bulk.cancelled ? "Stopped" : "Finished"} · {bulk.done} completed · {bulk.failed} failed · {bulk.skipped} skipped · {Math.max(0, bulk.total - bulk.done - bulk.failed - bulk.skipped)} pending
              </span>
              <span>{progressPct}%</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
              <div className="h-full bg-brand-500 transition-all" style={{ width: `${progressPct}%` }} />
            </div>
            <p className="mt-2 text-[11px] text-white/35">
              Runs in this browser tab, {BULK_CONCURRENCY} pages at a time. You can keep using other pages in the app; closing the tab stops it.
            </p>
          </div>
        )}
      </div>

      {error && <div className="app-alert app-alert-error">{error}</div>}

      <div className="overflow-x-auto rounded-2xl border border-white/[0.06] bg-white/[0.02]">
        <table className="w-full min-w-[1000px] text-sm">
          <thead>
            <tr className="border-b border-white/10 text-left text-xs text-white/40">
              <th className="w-10 px-3 py-3"><input type="checkbox" checked={allOnPage} onChange={toggleAll} aria-label="Select all on this page" /></th>
              <th className="px-3 py-3">{sortHeader("Page Title", "title")}</th>
              <th className="px-3 py-3">{sortHeader("Page URL", "url")}</th>
              <th className="px-3 py-3">{sortHeader("Type", "type")}</th>
              <th className="px-3 py-3">{sortHeader("HTTP", "status")}</th>
              <th className="px-3 py-3 uppercase tracking-wider">Indexability</th>
              <th className="px-3 py-3">{sortHeader("SEO Score", "score")}</th>
              <th className="px-3 py-3 uppercase tracking-wider">Analysis</th>
              <th className="px-3 py-3">{sortHeader("Last Analyzed", "analyzed")}</th>
              <th className="px-3 py-3 uppercase tracking-wider">Action</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.id} className="border-b border-white/[0.04] hover:bg-white/[0.02]">
                <td className="px-3 py-3"><input type="checkbox" checked={selected.has(item.id)} onChange={() => toggleOne(item)} aria-label={`Select ${item.url}`} /></td>
                <td className="max-w-[240px] truncate px-3 py-3 text-white/80" title={item.title}>
                  {item.title || <span className="text-white/30">(no title)</span>}
                  {item.lastCrawlStatus === "not_seen" && (
                    <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300" title="Not found in the latest audit">not seen</span>
                  )}
                </td>
                <td className="max-w-[300px] px-3 py-3">
                  <button type="button" onClick={() => onOpenPage(item)} className="block max-w-full truncate text-left text-brand-300 hover:underline" title={item.url}>
                    {pathOf(item.url)}
                  </button>
                </td>
                <td className="px-3 py-3 text-white/60">{TYPE_LABELS[item.pageType] || item.pageType}</td>
                <td className={`px-3 py-3 font-mono ${statusColor(item.statusCode)}`}>{item.statusCode || "—"}</td>
                <td className={`px-3 py-3 capitalize ${indexTone[item.indexability] || ""}`}>{item.indexability}</td>
                <td className={`px-3 py-3 font-display font-bold ${scoreColor(item.score)}`}>{item.score ?? "—"}</td>
                <td className="px-3 py-3">
                  <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${analysisTone[item.analysisStatus] || analysisTone.not_analyzed}`}>
                    {analysisLabel(item.analysisStatus)}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-xs text-white/45">{fmtDate(item.lastAnalyzedAt)}</td>
                <td className="px-3 py-3">
                  <button type="button" className="ui-button" onClick={() => onOpenPage(item)}>
                    {item.latestReportId ? "View Report" : "Analyze"}
                  </button>
                </td>
              </tr>
            ))}
            {!data.items.length && (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-sm text-white/45">
                  {loading
                    ? "Loading pages…"
                    : hasPages
                      ? "No pages match these filters."
                      : "No pages saved yet. Run a Site Audit for this website and its pages will appear here automatically."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-white/50">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            Rows per page
            <select
              className={selectClass}
              value={pageSize}
              onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
            >
              {PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <span>
            Showing {firstRow.toLocaleString()}–{lastRow.toLocaleString()} of {data.total.toLocaleString()} page{data.total === 1 ? "" : "s"}
            {summary?.lastDiscoveredAt ? ` · last discovered ${fmtDate(summary.lastDiscoveredAt)}` : ""}
          </span>
        </div>
        <nav className="flex flex-wrap items-center gap-1" aria-label="Pagination">
          <button type="button" className="ui-button ui-button-secondary" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            <ChevronLeft className="h-4 w-4" /> Previous
          </button>
          {pageItems(Math.min(page, totalPages), totalPages).map((item) =>
            typeof item === "number" ? (
              <button
                key={item}
                type="button"
                className={`ui-button ${item === page ? "ui-button-primary" : "ui-button-secondary"}`}
                aria-current={item === page ? "page" : undefined}
                onClick={() => setPage(item)}
              >
                {item}
              </button>
            ) : (
              <span key={item} className="px-1">…</span>
            )
          )}
          <button type="button" className="ui-button ui-button-secondary" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
            Next <ChevronRight className="h-4 w-4" />
          </button>
        </nav>
      </div>
    </div>
  );
}
