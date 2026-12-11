import DonutChart from "../../../components/auditor/DonutChart.jsx";
import ReportShell, { ChartCard } from "../../../components/auditor/ReportShell.jsx";
import { useAuditData } from "../../../hooks/useAuditData.js";
import { useCrawlProgress, useProjectSelection } from "../../../context/CrawlContext.jsx";
import CruxRealUserVitals from "../../../components/techseo/CruxRealUserVitals.jsx";
import { issueGroupsForCategory, issueRowsForGroups, TrackedIssuesPanel } from "../../../lib/auditor/reports/ReportInsights.jsx";
import { fileSizeSegments, loadTimeSegments, safeSegments } from "../../../lib/auditor/reports/liveReportData.js";

export default function PerformanceReport() {
  const { issueCategories } = useAuditData();
  const { stats } = useCrawlProgress();
  const { project } = useProjectSelection();
  const latestUrls = stats?.latestUrls || [];
  const encodingCounts = latestUrls.reduce((acc, row) => {
    const encoding = row.contentEncoding || row.audit?.contentEncoding || "Unknown";
    acc[encoding] = (acc[encoding] || 0) + 1;
    return acc;
  }, {});
  const encodingSegments = Object.entries(encodingCounts).map(([label, value], index) => ({
    label,
    value,
    color: ["#6abf4b", "#df3c27", "#ffc600", "#4197cb"][index % 4],
  }));
  const issueGroups = issueGroupsForCategory(
    issueCategories.find((category) => category.title === "Usability and performance")
  );
  const issueRows = issueRowsForGroups(issueGroups);

  return (
    <ReportShell title="Performance">
      {(tab) =>
        tab === "Issues" ? (
          <TrackedIssuesPanel rows={issueRows} groups={issueGroups} />
        ) : (
          <div className="space-y-4">
            <div>
              <p className="mb-3 text-[11px] font-bold uppercase tracking-wider text-white/40">
                Core Web Vitals
              </p>
              {project?.id ? (<CruxRealUserVitals projectId={project.id} compact title="Real-user Core Web Vitals (Chrome UX Report)" />) : (<p className="text-sm text-white/55">Select a project to see its real-user Core Web Vitals.</p>)}
            </div>

            <div>
              <p className="mb-3 text-[11px] font-bold uppercase tracking-wider text-white/40">
                Crawlus metrics
              </p>
              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard title="Time to first byte distribution" hint>
                  <DonutChart
                    segments={safeSegments(loadTimeSegments(latestUrls), "No timing data")}
                    size={170}
                  />
                </ChartCard>
                <ChartCard title="Load time distribution" hint>
                  <DonutChart
                    segments={safeSegments(loadTimeSegments(latestUrls), "No timing data")}
                    size={170}
                  />
                </ChartCard>
              </div>

              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <ChartCard title="File size distribution" hint>
                  <DonutChart
                    segments={safeSegments(fileSizeSegments(latestUrls), "No size data")}
                    size={170}
                  />
                </ChartCard>
                <ChartCard title="Content encoding distribution" hint>
                  <DonutChart segments={safeSegments(encodingSegments)} size={170} />
                </ChartCard>
              </div>
            </div>
          </div>
        )
      }
    </ReportShell>
  );
}
