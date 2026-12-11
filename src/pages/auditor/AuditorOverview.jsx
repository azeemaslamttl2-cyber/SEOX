import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Gauge, HelpCircle, Sparkles, Eye, BarChart3, Play, Loader2, Plus, AlertCircle } from "lucide-react";
import Card from "../../components/auditor/Card.jsx";
import DonutChart from "../../components/auditor/DonutChart.jsx";
import HealthGauge from "../../components/auditor/HealthGauge.jsx";
import HorizontalBars from "../../components/auditor/HorizontalBars.jsx";
import MiniBars from "../../components/auditor/MiniBars.jsx";
import IssueTable from "../../components/auditor/IssueTable.jsx";
import { useAuditData } from "../../hooks/useAuditData.js";
import { formatDuration, useCrawlProgress, useProjectSelection } from "../../context/CrawlContext.jsx";
import RenderPanel from "../../components/render/RenderPanel.jsx";
import { crawlPagesForRender } from "../../lib/renderApi.js";
import { downloadAllIssues, downloadTextFile, issueExportRows, rowsToCsv, slugForFilename } from "../../lib/auditorExport.js";

/* Stacked bar chart for HTTP status by depth */
function DepthChart({ data }) {
  const maxVal = Math.max(...data.map((d) => d.success + d.redirect), 1);
  const barCount = data.length;
  return (
    <div className="mt-2">
      <div className="flex items-end gap-2" style={{ height: 160 }}>
        {data.map((d, i) => {
          const total = d.success + d.redirect;
          const successH = total ? (d.success / maxVal) * 140 : 0;
          const redirectH = total ? (d.redirect / maxVal) * 140 : 0;
          return (
            <div key={i} className="flex flex-1 flex-col items-center gap-0.5">
              <div className="flex w-full flex-col items-center justify-end" style={{ height: 140 }}>
                <div
                  className="w-full rounded-t-sm bg-[#facc15] transition-all duration-500"
                  style={{ height: redirectH, minHeight: redirectH ? 2 : 0 }}
                />
                <div
                  className="w-full bg-[#34d399] transition-all duration-500"
                  style={{ height: successH, minHeight: successH ? 2 : 0 }}
                />
              </div>
              <span className="mt-1 text-[10px] text-white/40">{d.depth}</span>
            </div>
          );
        })}
      </div>
      {/* Y-axis labels */}
      <div className="mt-2 flex items-center gap-4 text-[10px] text-white/50">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-[#34d399]" /> Success (2xx)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-[#facc15]" /> Redirect (3xx)
        </span>
      </div>
    </div>
  );
}

export default function AuditorOverview() {
  const [tab, setTab] = useState("whatsnew");
  const navigate = useNavigate();
  const { stats, status, startCrawl, stopCrawl } = useCrawlProgress();
  const renderProjectId = String(useProjectSelection().project?.id || "");
  const {
    crawledUrls,
    crawlStatus,
    errorDistribution,
    issuesDistribution,
    healthScore,
    whatsNew,
    topIssues,
    project,
    httpStatusCodes,
    aiContentLevel,
    httpStatusByDepth,
    bulkExportSummary,
    issueCategories,
  } = useAuditData();

  const isCrawling = status === "crawling";
  const hasAuditData = crawledUrls.total > 0;
  const displayName = project?.name || project?.domain || "this website";

  const segValue = (segs, re) => (segs || []).find((s) => re.test(String(s.label)))?.value || 0;
  const pct = (part, whole) => (whole > 0 ? Math.min(100, Math.round((part / whole) * 1000) / 10) : 0);
  const crawledN = segValue(crawlStatus.segments, /^crawled/i);
  const uncrawledN = segValue(crawlStatus.segments, /uncrawled/i);
  const crawlStatusSummary = (() => {
    const all = crawledN + uncrawledN;
    if (!all) return { center: "–", message: null };
    const p = pct(crawledN, all);
    return {
      center: `${p}%`,
      message: uncrawledN
        ? { tone: "warn", text: `${crawledN.toLocaleString()} of ${all.toLocaleString()} links found were crawled; ${uncrawledN.toLocaleString()} still waiting. Run a new crawl to finish them.` }
        : { tone: "ok", text: `All ${all.toLocaleString()} links found were crawled. Nothing is waiting.` },
    };
  })();
  const okN = segValue(errorDistribution.segments, /without/i);
  const errN = segValue(errorDistribution.segments, /with errors/i);
  const errorSummary = (() => {
    const all = okN + errN;
    if (!all) return { center: "–", message: null };
    return {
      center: `${pct(okN, all)}%`,
      message: errN
        ? { tone: "warn", text: `${errN.toLocaleString()} of ${all.toLocaleString()} URLs have errors (404, 4XX or similar). Check "Top issues" below to fix them.` }
        : { tone: "ok", text: `No errors found. All ${all.toLocaleString()} URLs are healthy.` },
    };
  })();

  const rows = tab === "whatsnew" ? whatsNew : topIssues;
  const exportSummaryRow = (row) => {
    const latestUrls = stats?.latestUrls || [];
    const csv = rowsToCsv(
      ["url", "status", "contentType", "title"],
      latestUrls.map((item) => ({
        url: item.url,
        status: item.status,
        contentType: item.contentType,
        title: item.title,
      }))
    );
    downloadTextFile(`${slugForFilename(row.name)}.csv`, csv);
  };
  const viewSummaryRow = (row) => {
    if (row.name.toLowerCase().includes("alt")) {
      navigate("/auditor/issues/missing-alt-text");
      return;
    }
    navigate("/auditor/export");
  };

  return (
    <div className="space-y-5">
      {/* Page header */}
      <div className="auditor-hero">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="auditor-title flex items-center gap-3">
            <Gauge className="h-5 w-5" />
            <div>
              <h1 className="font-display">Overview</h1>
              <p className="auditor-description">
                Crawl health, current issue counts and error patterns for the active project.
              </p>
            </div>
          </div>
          <div className="flex flex-shrink-0 items-center gap-2">
            {!hasAuditData && !isCrawling && (
              <button
                type="button"
                onClick={() => startCrawl(project)}
                className="ui-button flex items-center gap-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 px-4 py-2 text-xs font-bold text-white shadow-brand-glow transition hover:scale-[1.02]"
              >
                <Play className="h-3.5 w-3.5 fill-current" /> Start Site Audit
              </button>
            )}
            <button
              type="button"
              title="Use Overview to spot crawl health, current issue counts, error patterns, and export the active project data."
              className="auditor-help-button"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              How to use
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="ui-button auditor-print-button"
            >
              <Download className="h-4 w-4" /> Print to PDF
            </button>
          </div>
        </div>
      </div>

      {/* Crawling in progress banner */}
      {isCrawling && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-brand-500/30 bg-brand-500/10 p-4 text-white backdrop-blur">
          <div className="flex items-center gap-3">
            <span className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500/20 text-brand-300">
              <Loader2 className="h-5 w-5 animate-spin" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-sm font-bold text-white">Crawling in progress...</span>
                <span className="rounded-full bg-brand-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-200">
                  Live
                </span>
              </div>
              <p className="text-xs text-white/60">
                Crawled: <strong className="text-white">{stats?.crawledCount || 0}</strong> pages · Scheduled: <strong className="text-white">{stats?.scheduled || 0}</strong> · Elapsed: <strong className="text-white">{formatDuration(stats?.duration || 0)}</strong>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={stopCrawl}
              className="rounded-xl border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30"
            >
              Stop Crawl
            </button>
          </div>
        </div>
      )}

      {/* Empty audit state banner if no data exists yet */}
      {!hasAuditData && !isCrawling && (
        <div className="rounded-2xl border border-white/10 bg-ink-800/60 p-8 text-center backdrop-blur">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-500/15 text-brand-300">
            <Gauge className="h-7 w-7" />
          </div>
          <h2 className="mt-4 font-display text-lg font-bold text-white">
            No audit data available for this project yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-white/50">
            Run a site audit to discover crawl health, HTTP status codes, SEO issues, indexability, and page structure for {displayName}.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <button
              type="button"
              onClick={() => startCrawl(project)}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 px-5 py-2.5 text-sm font-bold text-white shadow-brand-glow transition hover:shadow-[0_12px_36px_-8px_rgba(249,115,22,0.6)]"
            >
              <Play className="h-4 w-4 fill-current" /> Start Site Audit
            </button>
          </div>
        </div>
      )}

      {/* Top row: 3 columns (Crawled URLs · Health Score · Issues distribution) */}
      <div className="grid gap-4 xl:grid-cols-[1fr_1.1fr_1fr]">
        <Card title="Crawled URLs distribution" hint total={crawledUrls.total}>
          <DonutChart
            segments={crawledUrls.segments}
            center={crawledUrls.total}
            message={crawledUrls.hiddenShortLinks > 0
              ? { tone: "neutral", text: `${crawledUrls.hiddenShortLinks.toLocaleString()} WordPress short-link redirects (?p=) are not counted here. They were crawled: ${crawledUrls.crawledTotal.toLocaleString()} URLs in total.` }
              : undefined}
          />
        </Card>

        <Card title="Health Score" hint>
          <div className="flex flex-col items-center">
            <HealthGauge score={healthScore.score} grade={healthScore.grade} />
            <p className="mt-3 text-center text-xs leading-relaxed text-white/55">
              Health Score reflects the proportion of internal URLs on your site that
              don't have errors.
            </p>
            <div className="mt-4 w-full">
              {(healthScore.trend || []).length >= 2 ? (
                <MiniBars values={healthScore.trend} labels={healthScore.dates?.length ? healthScore.dates : undefined} />
              ) : (
                <p className="text-center text-[11px] text-white/45">
                  {(healthScore.trend || []).length === 1 ? `Current crawl: ${healthScore.trend[0]}. ` : ""}History starts with your next crawls.
                </p>
              )}
            </div>
          </div>
        </Card>

        <Card title="Issues distribution" hint total={issuesDistribution.total}>
          <HorizontalBars rows={issuesDistribution.rows} />
        </Card>
      </div>

      {/* Second row: 2 donuts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Crawl status of links found" hint total={crawlStatus.total}>
          <DonutChart segments={crawlStatus.segments} center={crawlStatusSummary.center} centerLabel="crawled" message={crawlStatusSummary.message} />
        </Card>

        <Card title="Error distribution" hint total={errorDistribution.total}>
          <DonutChart segments={errorDistribution.segments} center={errorSummary.center} centerLabel="error-free" message={errorSummary.message} />
        </Card>
      </div>

      {/* What's new table */}
      <div className="auditor-card auditor-card-flush">
        <div className="auditor-toolbar">
          <div className="admin-tabs auditor-tabs">
            <TabButton active={tab === "whatsnew"} onClick={() => setTab("whatsnew")}>
              What's new
            </TabButton>
            <TabButton active={tab === "top"} onClick={() => setTab("top")}>
              Top issues
            </TabButton>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="ui-button auditor-toolbar-button"
              onClick={() => downloadAllIssues(issueCategories, project?.domain || project?.name)}
              disabled={!issueExportRows(issueCategories).length}
            >
              <Download className="h-3.5 w-3.5" /> Export all issues
            </button>
          </div>
        </div>
        <IssueTable rows={rows} />
      </div>

      {/* ── Image 1: HTTP status codes distribution + AI content + Depth chart ── */}
      <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
        <Card title="HTTP status codes distribution" hint>
          <DonutChart segments={httpStatusCodes.segments} center={httpStatusCodes.total} />
        </Card>

        <Card title="AI content level distribution" hint>
          <div className="flex h-[120px] flex-col items-center justify-center">
            {aiContentLevel.enabled ? (
              <DonutChart segments={[]} />
            ) : (
              <>
                <span className="mb-2 rounded bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white/50">
                  Disabled
                </span>
                <span className="text-sm font-semibold text-white/30">NOT MEASURED</span>
                <span className="mt-1 text-[10px] text-white/30">No AI-content detection is run on crawled pages.</span>
              </>
            )}
          </div>
        </Card>
      </div>

      <Card title="HTTP status codes by depth level" hint action={
        <button className="rounded p-1 text-white/40 hover:bg-white/5 hover:text-white">
          <BarChart3 className="h-4 w-4" />
        </button>
      }>
        <DepthChart data={httpStatusByDepth} />
      </Card>

      {/* ── Image 2: Bulk export summary ── */}
      <div className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/60 backdrop-blur">
        <header className="border-b border-white/10 px-4 py-3">
          <h2 className="text-sm font-bold text-white">Bulk export</h2>
        </header>
        <ul>
          {bulkExportSummary.map((row) => (
            <li
              key={row.name}
              className="group flex flex-col gap-2 border-b border-white/[0.05] px-4 py-3 transition-colors last:border-0 hover:bg-white/[0.02] sm:flex-row sm:items-center"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-brand-300">{row.name}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-white/55">{row.desc}</p>
              </div>
              <div className="flex items-center gap-4 sm:flex-shrink-0">
                <span
                  className={`min-w-[60px] text-right text-sm tabular-nums ${
                    row.count > 0 ? "text-white font-semibold" : "text-white/30"
                  }`}
                >
                  {row.count.toLocaleString()}
                </span>
                <button
                  type="button"
                  onClick={() => exportSummaryRow(row)}
                  className="flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-white/80 transition hover:border-brand-500/40 hover:bg-brand-500/10 hover:text-brand-200"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
                <button
                  type="button"
                  onClick={() => viewSummaryRow(row)}
                  className="flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-white/80 transition hover:bg-white/[0.08]"
                >
                  <Eye className="h-3.5 w-3.5" /> View
                </button>
              </div>
            </li>
          ))}
          <li className="px-4 py-2.5">
            <button
              type="button"
              onClick={() => navigate("/auditor/export")}
              className="text-xs font-medium text-brand-400 hover:text-brand-300 hover:underline"
            >
              View all export options
            </button>
          </li>
        </ul>
      </div>

      <RenderPanel projectId={renderProjectId} pages={crawlPagesForRender(stats)} />

      {/* Footer hint */}
      <div className="flex items-center gap-2 px-1 text-xs text-white/40">
        <Sparkles className="h-3.5 w-3.5 text-brand-400" />
        <span>
          Powered by PGC semantic crawler · last scan completed in 3 m 14 s ·{" "}
          {project.totalUrls.toLocaleString()} URLs
        </span>
      </div>
    </div>
  );
}

function TabButton({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      className={`admin-tab ${active ? "active" : ""}`}
    >
      {children}
    </button>
  );
}
