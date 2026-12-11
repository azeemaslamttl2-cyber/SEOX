import { Clock, MousePointerClick, Search, Eye, Percent, Target } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { useBrandRadarOrganic } from "../../lib/brandRadarOrganic.js";
import { formatCompactNumber } from "../../lib/brandRadarDataforseo.js";

function formatWhen(value) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function Stat({ icon: Icon, label, value, hint }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5">
      <Icon className="h-4 w-4 text-brand-300" />
      <p className="mt-3 text-xs font-medium text-white/50">{label}</p>
      <p className="mt-2 font-display text-2xl font-bold text-white">{value}</p>
      {hint ? <p className="mt-1 text-[11px] text-white/30">{hint}</p> : null}
    </div>
  );
}

// Organic Search Visibility: Google Search Console data for the selected project. Kept apart from AI Visibility on purpose:
// the two are different measurements and are never added together or used to fill in for each other.
export default function BrandRadarOrganicSection() {
  const { project } = useProjectSelection();
  const { loading, error, data } = useBrandRadarOrganic(project?.id);
  const totals = data?.totals;

  return (
    <section className="space-y-4" aria-label="Organic search visibility">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-bold text-white">Organic Search Visibility</h2>
          <p className="text-xs text-white/40">
            Google Search Console, last 28 days{project?.domain ? ` for ${project.domain}` : ""}. Separate from AI Visibility: these figures are not part of any AI score.
          </p>
        </div>
        {data?.lastSyncedAt ? (
          <span className="flex items-center gap-1 text-xs text-white/35"><Clock className="h-3 w-3" />Search Console data saved {formatWhen(data.lastSyncedAt)}</span>
        ) : null}
      </div>

      {!project?.id ? (
        <p className="rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-8 text-center text-sm text-white/40">Select a project to see its organic search data.</p>
      ) : error ? (
        <p className="rounded-2xl border border-amber-300/20 bg-amber-300/[0.04] px-5 py-6 text-sm text-amber-200/90">{error}</p>
      ) : loading && !data ? (
        <p className="rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-8 text-center text-sm text-white/40">Loading organic search data</p>
      ) : !data?.hasData ? (
        <p className="rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-8 text-center text-sm text-white/45">
          No Google Search Console data has been collected for this project yet. Connect Search Console for the project and run a sync; it will appear here without any AI provider.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat icon={MousePointerClick} label="Clicks" value={formatCompactNumber(totals.clicks)} hint="From Google organic results" />
            <Stat icon={Eye} label="Impressions" value={formatCompactNumber(totals.impressions)} hint="Times your pages were shown" />
            <Stat icon={Percent} label="CTR" value={`${Number(totals.ctr || 0).toFixed(2)}%`} hint="Clicks / impressions" />
            <Stat icon={Target} label="Average position" value={totals.position == null ? "-" : Number(totals.position).toFixed(1)} hint="Impression-weighted" />
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
            <div className="flex items-center gap-2 border-b border-white/10 px-5 py-4">
              <Search className="h-4 w-4 text-white/40" />
              <h3 className="text-sm font-bold text-white">Top branded searches</h3>
              <span className="text-xs text-white/35">people who searched for the brand by name</span>
            </div>
            {data.brandedRows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10">
                      {["Search", "Clicks", "Impressions", "CTR", "Position"].map((column) => (
                        <th key={column} className="px-4 py-3 font-semibold text-white/45">{column}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.brandedRows.slice(0, 10).map((row) => (
                      <tr key={row.keywordId || row.keyword} className="border-b border-white/[0.06]">
                        <td className="max-w-[320px] truncate px-4 py-3 text-white/80">{row.keyword}</td>
                        <td className="px-4 py-3 text-white/70">{formatCompactNumber(row.clicks)}</td>
                        <td className="px-4 py-3 text-white/70">{formatCompactNumber(row.impressions)}</td>
                        <td className="px-4 py-3 text-white/70">{Number(row.ctr || 0).toFixed(2)}%</td>
                        <td className="px-4 py-3 text-white/70">{row.position ? Number(row.position).toFixed(1) : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-5 py-8 text-center text-sm text-white/35">No branded searches found in this period.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
