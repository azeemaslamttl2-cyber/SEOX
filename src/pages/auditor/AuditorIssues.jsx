import { useState, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronDown, Code2, Download, Filter, Loader2, RefreshCw } from "lucide-react";
import IssueTable from "../../components/auditor/IssueTable.jsx";
import { downloadAllIssues, issueExportRows } from "../../lib/auditorExport.js";
import { useAuditData } from "../../hooks/useAuditData.js";
import { useCrawl, formatDuration } from "../../context/CrawlContext.jsx";

export default function AuditorIssues() {
  const [tab, setTab] = useState("actual");
  const [searchParams, setSearchParams] = useSearchParams();
  const { issueCategories } = useAuditData();
  const { project, status: crawlStatus, stats, startCrawl } = useCrawl();
  const isCrawling = crawlStatus === "crawling";

  // Total grows as links are discovered, so the share crawled can dip; keep the
  // bar monotonic within a run and reset it when a new crawl starts.
  const crawled = stats?.crawledCount || 0;
  const scheduled = stats?.scheduled || 0;
  const limit = project?.urlLimit > 0 ? project.urlLimit : Infinity;
  const total = Math.min(limit, crawled + scheduled);
  const rawPct = total > 0 ? Math.min(99, Math.round((crawled / total) * 100)) : 0;
  const runKey = stats?.startedAt ? String(new Date(stats.startedAt).getTime()) : "";
  const peak = useRef({ key: "", pct: 0 });
  if (peak.current.key !== runKey) peak.current = { key: runKey, pct: 0 };
  peak.current.pct = Math.max(peak.current.pct, rawPct);
  const pct = peak.current.pct;
  const searchQuery = searchParams.get("q")?.trim() || "";
  const hasIssues = useMemo(() => issueExportRows(issueCategories).length > 0, [issueCategories]);

  const tabs = useMemo(() => {
    const rows = issueCategories.flatMap((cat) =>
      cat.subgroups ? cat.subgroups.flatMap((group) => group.items) : cat.items
    );
    return [
      {
        key: "actual",
        label: "Actual",
        count: rows.filter((item) => (item.crawled || 0) > 0).length,
      },
      { key: "new", label: "New", count: rows.filter((item) => item.isNew).length },
      { key: "all", label: "All tracked", count: rows.length },
      { key: "off", label: "Turned off", count: 0 },
    ];
  }, [issueCategories]);

  // Filter rows per tab
  const filtered = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return issueCategories.map((cat) => {
      const filterItems = (items) =>
        items.filter((it) => {
          if (
            query &&
            !`${it.title || ""} ${it.slug || ""} ${(it.urls || []).map((url) => url.url).join(" ")}`
              .toLowerCase()
              .includes(query)
          ) {
            return false;
          }
          if (tab === "actual") return (it.crawled || 0) > 0;
          if (tab === "new") return it.isNew;
          if (tab === "off") return false;
          return true;
        });
      if (cat.subgroups) {
        return {
          ...cat,
          subgroups: cat.subgroups
            .map((g) => ({ ...g, items: filterItems(g.items) }))
            .filter((g) => g.items.length > 0),
        };
      }
      return { ...cat, items: filterItems(cat.items) };
    });
  }, [issueCategories, searchQuery, tab]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="auditor-hero flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h1 className="font-display text-xl font-bold tracking-tight">
            <AlertTriangle className="h-5 w-5" />All issues</h1>
          <span className="rounded-full bg-rose-500/20 px-2 py-0.5 text-[11px] font-bold text-rose-300">
            {tabs.find((item) => item.key === "actual")?.count || 0}
          </span>
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchParams({})}
              className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-white/60 hover:bg-white/[0.08] hover:text-white"
            >
              Search: {searchQuery} x
            </button>
          )}
        </div>
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-ink-800/60 px-3 py-2.5 backdrop-blur">
        <div className="flex flex-wrap items-center gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                tab === t.key
                  ? "bg-white/[0.08] text-white"
                  : "text-white/55 hover:bg-white/[0.04] hover:text-white"
              }`}
            >
              {t.label}
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] ${
                  tab === t.key
                    ? "bg-brand-500/20 text-brand-200"
                    : "bg-white/5 text-white/50"
                }`}
              >
                {t.count}
              </span>
            </button>
          ))}
          <button className="ml-2 flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-white/70 hover:bg-white/[0.04]">
            <Filter className="h-3.5 w-3.5" /> Importance <ChevronDown className="h-3 w-3" />
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => startCrawl(project)}
            disabled={isCrawling || !project}
            title={isCrawling ? "A crawl is already running" : "Restart the crawl from scratch and refresh all issues"}
            className="flex items-center gap-1.5 rounded-lg border border-brand-500/40 bg-brand-500/10 px-2.5 py-1.5 text-xs font-semibold text-brand-200 hover:bg-brand-500/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isCrawling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {isCrawling ? "Crawling…" : "Resync"}
          </button>
          <button className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white/70 hover:bg-white/[0.08]">
            <Code2 className="h-3.5 w-3.5" /> AI · API
          </button>
          <button
            type="button"
            onClick={() => downloadAllIssues(issueCategories, project?.domain || project?.name)}
            disabled={!hasIssues}
            title={hasIssues ? "Download every issue and its affected URLs as CSV" : "No issues to export yet"}
            className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white/70 hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" /> Export all issues
          </button>
        </div>
      </div>

      {/* Crawl progress - only while a crawl is running */}
      {isCrawling && (
        <div
          className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3"
          role="status"
          aria-live="polite"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Loader2 className="h-4 w-4 animate-spin text-brand-400" />
              Crawling {project?.domain || project?.name || "site"}
            </div>
            <span className="font-display text-sm font-bold tabular-nums text-white">
              {total > 0 ? `${pct}%` : "Starting…"}
            </span>
          </div>
          <div
            className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label="Crawl progress"
          >
            <div
              className="h-full rounded-full bg-gradient-to-r from-brand-500 to-amber-400 transition-[width] duration-500 ease-out"
              style={{ width: `${Math.max(pct, total > 0 ? 2 : 0)}%` }}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/50">
            <span><strong className="font-semibold tabular-nums text-white/80">{crawled.toLocaleString()}</strong> crawled</span>
            <span><strong className="font-semibold tabular-nums text-white/80">{scheduled.toLocaleString()}</strong> queued</span>
            <span>Elapsed <strong className="font-semibold tabular-nums text-white/80">{formatDuration(stats?.duration || 0)}</strong></span>
          </div>
        </div>
      )}

      {/* Categories */}
      <div className="space-y-6">
        {filtered.map((cat) => {
          const hasContent = cat.subgroups
            ? cat.subgroups.length > 0
            : cat.items.length > 0;
          if (!hasContent) return null;
          return (
            <section
              key={cat.title}
              className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/60 backdrop-blur"
            >
              <header className="border-b border-white/10 px-4 py-3">
                <h2 className="font-display text-sm font-bold tracking-wide text-white">
                  {cat.title}
                </h2>
              </header>
              {cat.subgroups ? (
                cat.subgroups.map((group) => (
                  <div key={group.label}>
                    <div className="border-b border-white/[0.05] bg-white/[0.015] px-4 py-2 text-[10px] font-bold uppercase tracking-wider text-white/40">
                      {group.label}
                    </div>
                    <IssueTable rows={group.items} />
                  </div>
                ))
              ) : (
                <IssueTable rows={cat.items} />
              )}
            </section>
          );
        })}

        {!filtered.some((cat) => (cat.subgroups ? cat.subgroups.length > 0 : cat.items.length > 0)) && (
          <div className="rounded-2xl border border-white/10 bg-ink-800/60 p-8 text-center backdrop-blur">
            <p className="text-sm font-semibold text-white">No issues found in this view</p>
            <p className="mt-1 text-xs text-white/50">
              {searchQuery ? `No issues matching "${searchQuery}".` : "No audit issues found for this project filter."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
