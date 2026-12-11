import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Calendar,
  Check,
  ChevronDown,
  Globe2,
  Layers,
  Settings,
  Printer,
  Search,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { useCrawl } from "../../context/CrawlContext.jsx";
import Avatar from "../Avatar.jsx";
import SegmentModal from "./SegmentModal.jsx";
import { useSegment, SEGMENT_ENABLED } from "../../hooks/useSegment.js";
import { countMatching, describeSegment } from "../../lib/segmentFilter.js";

export default function TopBar() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const {
    project,
    projects,
    selectedProjectId,
    projectStates,
    status,
    selectProject,
    deleteProject,
    stopCrawl,
  } = useCrawl();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [issueQuery, setIssueQuery] = useState("");
  const [segmentOpen, setSegmentOpen] = useState(false);
  const segment = useSegment(selectedProjectId);
  const crawlRows = projectStates[selectedProjectId]?.stats?.latestUrls || [];

  const displayName = project?.name || "Add website";
  const isCrawling = status === "crawling";
  const [crawlMenuOpen, setCrawlMenuOpen] = useState(false);
  const crawlMenuRef = useRef(null);
  const activeStats = projectStates[selectedProjectId]?.stats;
  // The real date of the latest crawl (never a placeholder): when it finished, else when it started.
  const lastCrawl = activeStats?.finishedAt || activeStats?.startedAt || null;
  const lastCrawlDate = lastCrawl ? new Date(lastCrawl) : null;
  const crawledUrls = activeStats?.crawledCount || 0;
  const crawlErrors = (activeStats?.byStatus?.["4xx"] || 0) + (activeStats?.byStatus?.["5xx"] || 0);
  const crawlHealth = crawledUrls ? Math.max(0, Math.round(((crawledUrls - crawlErrors) / crawledUrls) * 100)) : 0;

  useEffect(() => {
    if (!crawlMenuOpen) return undefined;
    const onDown = (event) => { if (!crawlMenuRef.current?.contains(event.target)) setCrawlMenuOpen(false); };
    const onKey = (event) => { if (event.key === "Escape") setCrawlMenuOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [crawlMenuOpen]);

  const submitIssueSearch = (event) => {
    event.preventDefault();
    const query = issueQuery.trim();
    navigate(query ? `/auditor/issues?q=${encodeURIComponent(query)}` : "/auditor/issues");
  };

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-white/10 bg-ink-900/85 px-4 backdrop-blur-xl">
      {/* Project selector */}
      <div className="flex items-center gap-2 text-sm">
        <div className="relative">
          <button
            onClick={() => setSwitcherOpen((open) => !open)}
            className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 transition hover:bg-white/[0.08]"
            aria-expanded={switcherOpen}
          >
            <span className="h-5 w-5 flex items-center justify-center rounded bg-gradient-to-br from-brand-500 to-amber-400 text-[9px] font-bold text-white">
              {(displayName || "S")[0].toUpperCase()}
            </span>
            <span className="font-semibold text-white">Site Audit</span>
            <span className="text-white/40">/</span>
            <span className="max-w-[140px] truncate text-white/80">{displayName}</span>
            <ChevronDown className="h-3.5 w-3.5 text-white/40" />
          </button>

          {switcherOpen && (
            <div role="menu" className="site-menu animate-scale-in absolute left-0 top-10 z-30 w-80 overflow-hidden rounded-xl border border-white/10 bg-ink-800 shadow-2xl shadow-black/40">
              <div className="site-menu-label border-b border-white/10 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-white/40">
                Websites
              </div>
              <div className="max-h-80 overflow-y-auto p-1.5">
                {projects.map((site) => {
                  const siteState = projectStates[site.id];
                  const active = site.id === selectedProjectId;
                  const siteStatus = siteState?.status || "idle";
                  const crawledCount = siteState?.stats?.crawledCount || site.totalUrls || 0;
                  return (
                    <div
                      key={site.id}
                      className={`site-menu-row group flex w-full items-center gap-2 rounded-lg px-2 py-2 transition ${
                        active ? "is-active" : ""
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          selectProject(site.id);
                          setSwitcherOpen(false);
                        }}
                        className="site-menu-select flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                      <span className="site-menu-icon flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg">
                        <Globe2 className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">
                          {site.name}
                        </span>
                        <span className="site-menu-url block truncate text-xs">
                          {site.fullUrl || site.domain}
                        </span>
                      </span>
                      <span className="flex flex-col items-end gap-1">
                        {active && <Check className="h-4 w-4 text-brand-300" />}
                        <span className="site-menu-count text-[10px] uppercase tracking-wide">
                          {siteStatus === "crawling"
                            ? "Live"
                            : `${crawledCount.toLocaleString()} URLs`}
                        </span>
                      </span>
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          const remainingCount = deleteProject(site.id);
                          setSwitcherOpen(false);
                          if (remainingCount === 0) {
                            navigate("/auditor/new", { replace: true });
                          }
                        }}
                        title={`Delete ${site.name}`}
                        className="site-menu-delete flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md transition"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
                {projects.length === 0 && (
                  <div className="px-3 py-5 text-center text-xs text-white/45">
                    No websites yet.
                  </div>
                )}
              </div>
              <button
                onClick={() => navigate("/projects/add")}
                className="site-menu-add flex w-full items-center gap-2 border-t px-3 py-2 text-xs font-semibold transition"
              >
                <Plus className="h-3.5 w-3.5" />
                Add website
              </button>
            </div>
          )}
        </div>

        <div className="relative" ref={crawlMenuRef}>
          <button
            type="button"
            onClick={() => setCrawlMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={crawlMenuOpen}
            title="Crawl snapshot: the crawl these reports show"
            className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-sm transition hover:bg-white/[0.08]"
          >
            <Calendar className="h-3.5 w-3.5 text-white/50" />
            <span className="text-white/85">
              {isCrawling
                ? "Now"
                : lastCrawlDate
                ? lastCrawlDate.toLocaleDateString(undefined, { day: "numeric", month: "short" })
                : crawledUrls
                ? "Last crawl"
                : "No crawl yet"}
            </span>
            {isCrawling && (
              <span className="ml-1 flex items-center gap-1 rounded-full bg-brand-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-200">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inset-0 animate-ping rounded-full bg-brand-400" />
                  <span className="relative h-1.5 w-1.5 rounded-full bg-brand-400" />
                </span>
                Crawling
              </span>
            )}
            <ChevronDown className="h-3.5 w-3.5 text-white/40" />
          </button>

          {crawlMenuOpen && (
            <div role="menu" className="site-menu animate-scale-in absolute left-0 top-10 z-30 w-80 overflow-hidden rounded-xl border border-white/10 bg-ink-800 shadow-2xl shadow-black/40">
              <div className="site-menu-label border-b border-white/10 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-white/40">
                Crawl snapshot
              </div>
              {lastCrawlDate || isCrawling || crawledUrls ? (
                <div className="site-menu-row is-active m-1.5 flex items-start gap-3 rounded-lg px-2 py-2">
                  <span className="site-menu-icon flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg">
                    <Calendar className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">
                      {lastCrawlDate ? lastCrawlDate.toLocaleString() : isCrawling ? "Starting…" : "Date not recorded"}
                    </span>
                    <span className="site-menu-url block text-xs">
                      {crawledUrls.toLocaleString()} URLs crawled
                      {!isCrawling && crawledUrls ? ` · health ${crawlHealth}%` : ""}
                    </span>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    <Check className="h-4 w-4 text-brand-300" />
                    <span className="site-menu-count text-[10px] uppercase tracking-wide">
                      {isCrawling ? "Live" : "Latest"}
                    </span>
                  </span>
                </div>
              ) : (
                <div className="px-3 py-5 text-center text-xs text-white/45">
                  This project has not been crawled yet.
                </div>
              )}
              <p className="px-3 pb-2 text-[11px] leading-snug text-white/40">
                Reports show the latest crawl. Each new crawl replaces it, so there is only one snapshot at a time.
              </p>
              <div className="flex border-t border-white/10">
                <Link to="/auditor/log" onClick={() => setCrawlMenuOpen(false)} className="site-menu-add flex flex-1 items-center justify-center gap-2 px-3 py-2 text-xs font-semibold transition">
                  Crawl log
                </Link>
                <Link to="/auditor/history" onClick={() => setCrawlMenuOpen(false)} className="site-menu-add flex flex-1 items-center justify-center gap-2 border-l border-white/10 px-3 py-2 text-xs font-semibold transition">
                  Project history
                </Link>
              </div>
            </div>
          )}
        </div>

      </div>

      {/* Right actions */}
      <div className="flex items-center gap-2">
        {/* Search */}
        <form
          onSubmit={submitIssueSearch}
          className="hidden h-8 items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs lg:flex"
        >
          <Search className="h-3.5 w-3.5 text-white/40" />
          <input
            type="text"
            value={issueQuery}
            onChange={(event) => setIssueQuery(event.target.value)}
            placeholder="Search issues, URLs…"
            className="w-44 bg-transparent text-white placeholder:text-white/30 focus:outline-none"
          />
          <kbd className="rounded border border-white/10 bg-white/5 px-1 py-0.5 text-[10px] text-white/40">
            /
          </kbd>
        </form>

        {SEGMENT_ENABLED && (
        <div className={`segment-trigger${segment.applied ? " is-active" : ""}`}>
          <button
            type="button"
            onClick={() => setSegmentOpen(true)}
            title={segment.applied ? describeSegment(segment.applied) : "Filter every crawl view by rules"}
            aria-haspopup="dialog"
            className={`segment-trigger-main hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition xl:flex ${
              segment.applied ? "is-on" : "border-white/10 bg-white/[0.04] text-white/80 hover:bg-white/[0.08]"
            }`}
          >
            <Layers className="h-3.5 w-3.5" /> Segment
            {segment.applied ? (
              <span className="segment-trigger-count">{countMatching(crawlRows, segment.applied).toLocaleString()}</span>
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
          {segment.applied && (
            <button type="button" className="segment-trigger-clear" aria-label="Clear segment" title="Clear segment" onClick={segment.clear}>
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        )}

        {isCrawling ? (
          <button
            onClick={stopCrawl}
            className="group inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20"
          >
            <Square className="h-3.5 w-3.5 fill-current" /> Stop crawl
          </button>
        ) : (
          <button
            onClick={() => navigate("/projects/add")}
            className="group inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-brand-500 to-brand-600 px-3.5 py-2 text-xs font-semibold text-white shadow-brand-glow transition hover:scale-[1.02]"
          >
            <Plus className="h-3.5 w-3.5" /> New crawl
          </button>
        )}

        <button className="flex h-8 w-8 items-center justify-center rounded-lg text-white/50 transition hover:bg-white/[0.04] hover:text-white">
          <Settings className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => window.print()}
          title="Print to PDF"
          className="hidden h-8 w-8 items-center justify-center rounded-lg text-white/50 transition hover:bg-white/[0.04] hover:text-white sm:flex"
        >
          <Printer className="h-4 w-4" />
        </button>

        {user && <Avatar user={user} size={32} className="ml-1" />}
      </div>
      {segmentOpen && (
        <SegmentModal
          rows={crawlRows}
          applied={segment.applied}
          saved={segment.saved}
          onApply={segment.apply}
          onClear={segment.clear}
          onSave={segment.save}
          onDeleteSaved={segment.remove}
          onClose={() => setSegmentOpen(false)}
        />
      )}
    </header>
  );
}
