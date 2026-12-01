import { useCallback, useEffect, useRef, useState } from "react";
import ReportShell, { StatCard, ChartCard } from "../../../components/auditor/ReportShell.jsx";
import DonutChart from "../../../components/auditor/DonutChart.jsx";
import { useAuditData } from "../../../hooks/useAuditData.js";
import { useCrawlProgress, useCrawl } from "../../../context/CrawlContext.jsx";
import { useAuth } from "../../../context/AuthContext.jsx";
import { issueGroupsForCategory, issueRowsForGroups, TrackedIssuesPanel } from "../../../lib/auditor/reports/ReportInsights.jsx";
import { htmlRows } from "../../../lib/auditor/reports/liveReportData.js";
import { summarizeLocalization } from "../../../lib/localizationReport.js";
import { loadLocalizationCrawl, loadLocalizationHistory } from "../../../lib/projectsApi.js";

const DATA_LABEL = { complete: "language data complete", partial: "language data partial", none: "language data not recorded" };

function formatDate(value) {
  const date = new Date(value || "");
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Saved crawls of the selected project, and the one being viewed (null = the current crawl). */
function useCrawlHistory(userId, projectId, currentFinishedAt) {
  const [history, setHistory] = useState({ status: "loading", crawls: [], error: "" });
  const [selectedId, setSelectedId] = useState("");
  const [viewed, setViewed] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  // Saved crawls never change, so each is downloaded once per visit.
  const loadedRef = useRef(new Map());
  const requestRef = useRef(0);
  const projectRef = useRef(projectId);

  const refresh = useCallback(async () => {
    if (!userId || !projectId) return;
    try {
      const crawls = await loadLocalizationHistory(userId, { projectId });
      if (projectRef.current !== projectId) return;
      setHistory({ status: "ready", crawls, error: "" });
      setSelectedId((id) => (crawls.some((crawl) => crawl.id === id) ? id : crawls[0]?.id || ""));
    } catch (error) {
      if (projectRef.current !== projectId) return;
      setHistory({ status: "error", crawls: [], error: error?.message || "Could not load the crawl history." });
    }
  }, [userId, projectId]);

  useEffect(() => {
    projectRef.current = projectId;
    requestRef.current += 1;
    loadedRef.current = new Map();
    setHistory({ status: "loading", crawls: [], error: "" });
    setSelectedId("");
    setViewed(null);
    setLoading(false);
    setLoadError("");
  }, [projectId]);

  // Again when a crawl finishes while the page is open.
  useEffect(() => { refresh(); }, [refresh, currentFinishedAt]);

  const load = async () => {
    if (!selectedId) return;
    const request = requestRef.current + 1;
    requestRef.current = request;
    setLoadError("");
    setLoading(true);
    try {
      const crawl = loadedRef.current.get(selectedId) || (await loadLocalizationCrawl(userId, { projectId, crawlId: selectedId }));
      if (requestRef.current !== request) return;
      loadedRef.current.set(selectedId, crawl);
      setViewed(crawl);
    } catch (error) {
      if (requestRef.current !== request) return;
      setViewed(null);
      setLoadError(error?.message || "Could not load that crawl.");
      refresh();
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  };

  const showCurrent = () => {
    requestRef.current += 1;
    setViewed(null);
    setLoading(false);
    setLoadError("");
  };

  return { ...history, selectedId, setSelectedId, viewed, loading, loadError, load, showCurrent };
}

export default function LocalizationReport() {
  const { issueCategories } = useAuditData();
  const { project, status } = useCrawl();
  const { stats } = useCrawlProgress();
  const { user } = useAuth();
  const finishedAt = stats?.finishedAt ? new Date(stats.finishedAt).toISOString() : "";
  const history = useCrawlHistory(user?.uid || user?.id || "", project?.id || "", status === "complete" ? finishedAt : "");
  const { viewed } = history;

  const pages = viewed ? viewed.pages : htmlRows(stats?.latestUrls || []);
  const summary = summarizeLocalization(pages);
  const { hasHreflangSignal, hasHtmlLangSignal, pagesWithHreflang, pagesMissingHreflang, htmlLangFound, htmlLangMissing } = summary;
  const issueGroups = issueGroupsForCategory(issueCategories.find((category) => category.title === "Localization"));
  const issueRows = issueRowsForGroups(issueGroups);
  // A crawl that did not record language data must not read as "0 pages".
  const hreflangValue = (count) => (hasHreflangSignal ? count : "–");
  const missingData = !hasHreflangSignal || !hasHtmlLangSignal;

  let notice = "";
  if (viewed) {
    if (missingData) notice = "Language data was not collected during this crawl, so it is unavailable.";
    else if (viewed.dataStatus === "partial") notice = "Language data was recorded for only some pages of this crawl.";
  } else if (missingData) {
    notice = pages.length
      ? "This crawl did not record language data. Run a new crawl to collect language data."
      : "No crawled pages yet. Run a new crawl to collect language data.";
  }

  const crawlLabel = viewed
    ? `Saved crawl of ${formatDate(viewed.crawledAt)} · ${viewed.projectUrl} · ${viewed.crawledCount.toLocaleString()} URLs`
    : `Current crawl${status === "complete" && finishedAt ? ` of ${formatDate(finishedAt)}` : pages.length ? " (not finished)" : ""}`;

  return (
    <ReportShell title="Localization" description={viewed ? "Report data for a saved crawl. Switch tabs to review issues." : undefined}>
      {(tab) => (
        <div className="space-y-4">
          <div className="auditor-card p-4">
            <div className="flex flex-wrap items-end gap-3 print:hidden">
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] font-semibold uppercase tracking-wider text-white/45">
                Select crawl
                <select
                  className="w-full min-w-0 rounded-lg border border-white/10 bg-ink-900 px-2.5 py-2 text-xs normal-case tracking-normal text-white/80 outline-none focus:border-brand-500/60"
                  value={history.selectedId}
                  onChange={(event) => history.setSelectedId(event.target.value)}
                  disabled={!history.crawls.length}
                >
                  {!history.crawls.length && (
                    <option value="">{history.status === "loading" ? "Loading crawl history..." : "No saved crawls"}</option>
                  )}
                  {history.crawls.map((crawl) => (
                    <option key={crawl.id} value={crawl.id}>
                      {formatDate(crawl.crawledAt)} · Completed · {crawl.crawledCount.toLocaleString()} URLs · {DATA_LABEL[crawl.dataStatus]} · {crawl.projectUrl}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="ui-button ui-button-primary" onClick={history.load} disabled={!history.selectedId || history.loading}>
                {history.loading ? "Loading..." : "Load Report"}
              </button>
              <button type="button" className="ui-button ui-button-secondary" onClick={history.showCurrent} disabled={!viewed && !history.loading}>
                Current Crawl
              </button>
            </div>
            <p className="mt-3 text-xs font-semibold text-white/80 print:mt-0" role="status">{crawlLabel}</p>
            {history.status === "ready" && !history.crawls.length && (
              <p className="mt-1 text-xs text-white/45 print:hidden">
                No completed crawls are saved for this website yet. Crawls that finish from now on are kept here.
              </p>
            )}
          </div>

          {(history.error || history.loadError) && <div className="app-alert app-alert-error" role="alert">{history.loadError || history.error}</div>}

          {tab === "Issues" ? (
            viewed ? (
              <div className="app-alert" role="status">
                <span>Issue results are not kept for saved crawls. Choose Current Crawl to see the tracked issue list.</span>
              </div>
            ) : (
              <TrackedIssuesPanel rows={issueRows} groups={issueGroups} />
            )
          ) : (
            <div className="space-y-4">
              {notice && (
                <div className="app-alert" role="status">
                  <span>{notice}</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard label="Pages with hreflang" value={hreflangValue(pagesWithHreflang)} accent="brand" />
                <StatCard label="Pages missing hreflang" value={hreflangValue(pagesMissingHreflang)} accent="brand" />
                <StatCard label="Unique hreflangs" value={hreflangValue(summary.uniqueHreflangs)} accent="brand" />
                <StatCard label="Hreflang clusters" value={hreflangValue(pagesWithHreflang)} accent="brand" />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard title="Hreflang tags" hint>
                  {hasHreflangSignal ? (
                    <DonutChart
                      segments={[
                        { label: "Has hreflang", value: pagesWithHreflang, color: "#34d399" },
                        { label: "Missing hreflang", value: pagesMissingHreflang, color: "#fbbf24" },
                      ]}
                      size={170}
                    />
                  ) : (
                    <NoData />
                  )}
                </ChartCard>
                <ChartCard title="HTML lang tags status" hint>
                  {hasHtmlLangSignal ? (
                    <DonutChart
                      segments={[
                        { label: "Found", value: htmlLangFound, color: "#34d399" },
                        { label: "Missing", value: htmlLangMissing, color: "#fbbf24" },
                      ]}
                      size={170}
                    />
                  ) : (
                    <NoData />
                  )}
                </ChartCard>
              </div>
            </div>
          )}
        </div>
      )}
    </ReportShell>
  );
}

function NoData() {
  return (
    <div className="flex h-44 items-center justify-center">
      <span className="rounded-md bg-white/5 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white/40">
        No data
      </span>
    </div>
  );
}
