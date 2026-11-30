import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, Loader2 } from "lucide-react";
import ReportShell from "../../../components/auditor/ReportShell.jsx";
import Pager from "../../../components/Pager.jsx";
import { useClientPagination } from "../../../hooks/useClientPagination.js";
import { useCrawlProgress, useProjectSelection } from "../../../context/CrawlContext.jsx";
import { intelApi } from "../../../lib/keywordIntelApi.js";
import { buildOtherReport } from "../../../lib/auditorOtherReport.js";

const number = (value) => Number(value || 0).toLocaleString("en-US");
const position = (value) => (value > 0 ? value.toFixed(1) : "—");
const CLICKS = [["Status", (r) => r.status], ["Clicks (28 days)", (r) => number(r.clicks)]];

const CHECKS = [
  { key: "trafficDropped", label: "Organic traffic dropped", columns: [["Clicks before", (r) => number(r.prevClicks)], ["Clicks now", (r) => number(r.clicks)]] },
  { key: "droppedTop10", label: "Pages dropped from Top 10", columns: [["Position before", (r) => position(r.prevPosition)], ["Position now", (r) => position(r.position)]] },
  { key: "errorsWithTraffic", label: "4XX pages receiving traffic", columns: CLICKS },
  { key: "redirectsWithTraffic", label: "3XX pages receiving traffic", columns: CLICKS },
  { key: "noindexWithTraffic", label: "Noindex pages receiving traffic", columns: CLICKS },
  { key: "doubleSlash", label: "Double slash in URL", columns: [["Status", (r) => r.status]] },
];

export default function OtherReport() {
  const { stats } = useCrawlProgress();
  const { project } = useProjectSelection();
  const projectId = String(project?.id || "");
  const [gsc, setGsc] = useState({ status: "loading", data: null, error: "" });
  const [selected, setSelected] = useState(CHECKS[0].key);

  useEffect(() => {
    if (!projectId) return undefined;
    const controller = new AbortController();
    setGsc({ status: "loading", data: null, error: "" });
    intelApi("GET", { query: { view: "page-changes", projectId }, signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setGsc({ status: "ready", data, error: "" }); })
      .catch((error) => { if (!controller.signal.aborted) setGsc({ status: "error", data: null, error: error.message || "Could not load Search Console data." }); });
    return () => controller.abort();
  }, [projectId]);

  const report = useMemo(() => buildOtherReport(stats?.latestUrls, gsc.data?.pages || null), [stats?.latestUrls, gsc.data]);
  const check = CHECKS.find((item) => item.key === selected) || CHECKS[0];
  const rows = report[check.key];
  const { pageRows, pagerProps } = useClientPagination(rows || [], selected);

  return (
    <ReportShell title="Other">
      <div className="space-y-4">
        {gsc.status === "loading" && (
          <div className="app-alert" role="status"><Loader2 className="h-4 w-4 animate-spin" /><span>Reading Search Console…</span></div>
        )}
        {gsc.status === "error" && (
          <div className="app-alert app-alert-error" role="alert">
            <span>{gsc.error} <Link to="/gsc" className="font-semibold underline">Open Search Console</Link></span>
          </div>
        )}
        {gsc.data?.window && (
          <p className="text-xs text-white/50">
            Search Console: {gsc.data.window.startDate} to {gsc.data.window.endDate}, compared with {gsc.data.previousWindow.startDate} to {gsc.data.previousWindow.endDate}. Page problems come from the latest crawl.
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {CHECKS.map((item) => (
            <button
              type="button"
              key={item.key}
              onClick={() => setSelected(item.key)}
              aria-pressed={selected === item.key}
              className={`auditor-card bg-white/[0.02] p-4 text-left ${selected === item.key ? "ring-1 ring-brand-500" : ""}`}
            >
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-white/45">{item.label}</span>
              <span className="mt-2 block font-display text-3xl font-bold tabular-nums text-brand-300">{report[item.key] ? number(report[item.key].length) : "–"}</span>
            </button>
          ))}
        </div>

        <div className="auditor-card overflow-hidden">
          <h2 className="border-b border-white/10 px-4 py-3 text-sm font-bold">{check.label}</h2>
          {!rows ? (
            <p className="px-4 py-12 text-center text-sm text-white/45">
              {check.key === "doubleSlash" ? "Run a crawl to check page addresses." : "Not available: this needs Search Console data" + (check.key.endsWith("Traffic") ? " and a crawl." : ".")}
            </p>
          ) : !rows.length ? (
            <p className="px-4 py-12 text-center text-sm text-white/45">Nothing found for this check.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-white/10 text-xs uppercase tracking-wider text-white/40">
                    <th className="px-4 py-3 font-medium">Page</th>
                    {check.columns.map(([header]) => <th key={header} className="px-4 py-3 text-right font-medium">{header}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((row) => (
                    <tr key={row.url} className="border-b border-white/[0.04]">
                      <td className="px-4 py-3">
                        <a href={row.url} target="_blank" rel="noreferrer" className="inline-flex items-start gap-1 break-all text-brand-300 hover:underline">
                          {row.url} <ExternalLink className="mt-1 h-3 w-3 flex-shrink-0" />
                        </a>
                      </td>
                      {check.columns.map(([header, value]) => <td key={header} className="px-4 py-3 text-right tabular-nums text-white/70">{value(row)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows?.length ? <Pager {...pagerProps} className="border-t border-white/10 px-4 py-3" /> : null}
        </div>

        <p className="text-xs text-white/40">
          Structured data and rich results errors are not shown: the crawler does not validate structured data. Use Google's Rich Results Test for those.
        </p>
      </div>
    </ReportShell>
  );
}
