import { useMemo, useState } from "react";
import { FileText, Search } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { useBrandRadarQueries, useBrandRadarSearchPages } from "../../lib/brandRadarOrganic.js";
import { formatCompactNumber } from "../../lib/brandRadarDataforseo.js";

function Shell({ icon: Icon, title, hint, children }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-4">
        <Icon className="h-4 w-4 text-white/40" />
        <h3 className="text-sm font-bold text-white">{title}</h3>
        <span className="text-xs text-white/35">{hint}</span>
      </div>
      {children}
    </section>
  );
}

const Note = ({ tone = "muted", children }) => (
  <p className={`px-5 py-8 text-center text-sm ${tone === "warn" ? "text-amber-200/90" : "text-white/40"}`}>{children}</p>
);

const change = (now, before) => {
  if (!before) return now ? "new" : "-";
  const pct = ((now - before) / before) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(0)}%`;
};

// Real Google searches for the project's site. These are what people typed, not AI answers or prompts.
export function SearchQueriesTable() {
  const { project } = useProjectSelection();
  const { loading, error, rows } = useBrandRadarQueries(project?.id);
  return (
    <Shell icon={Search} title="What people search on Google" hint="Search Console, last 28 days. Real searches, not AI prompts.">
      {!project?.id ? <Note>Select a project to see its search queries.</Note>
        : error ? <Note tone="warn">{error}</Note>
        : loading && !rows.length ? <Note>Loading search queries</Note>
        : !rows.length ? <Note>No Search Console queries are saved for this project yet.</Note>
        : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead><tr className="border-b border-white/10">{["Search", "Clicks", "Impressions", "CTR", "Position"].map((c) => <th key={c} className="px-4 py-3 font-semibold text-white/45">{c}</th>)}</tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.keywordId || row.keyword} className="border-b border-white/[0.06]">
                    <td className="max-w-[360px] truncate px-4 py-3 text-white/80">{row.keyword}</td>
                    <td className="px-4 py-3 text-white/70">{formatCompactNumber(row.clicks)}</td>
                    <td className="px-4 py-3 text-white/70">{formatCompactNumber(row.impressions)}</td>
                    <td className="px-4 py-3 text-white/70">{Number(row.ctr || 0).toFixed(2)}%</td>
                    <td className="px-4 py-3 text-white/70">{row.position ? Number(row.position).toFixed(1) : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </Shell>
  );
}

// The site's own pages in Google results. The non-AI counterpart of "Cited Pages".
export function SearchPagesTable() {
  const { project } = useProjectSelection();
  const { loading, error, pages, window } = useBrandRadarSearchPages(project?.id);
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (q ? pages.filter((p) => p.url.toLowerCase().includes(q)) : pages).slice(0, 25);
  }, [pages, filter]);
  return (
    <Shell icon={FileText} title="Your pages in Google" hint={`Search Console${window ? `, ${window.startDate} to ${window.endDate}` : ", last 28 days"}. Not AI citations.`}>
      {!project?.id ? <Note>Select a project to see its pages.</Note>
        : error ? <Note tone="warn">{error}</Note>
        : loading && !pages.length ? <Note>Reading Search Console</Note>
        : !pages.length ? <Note>No Search Console page data is available for this project yet.</Note>
        : (
          <>
            <div className="border-b border-white/10 px-4 py-2">
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter pages" aria-label="Filter pages" className="w-full bg-transparent text-xs text-white placeholder:text-white/30 focus:outline-none" />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead><tr className="border-b border-white/10">{["Page", "Clicks", "vs before", "Impressions", "Position"].map((c) => <th key={c} className="px-4 py-3 font-semibold text-white/45">{c}</th>)}</tr></thead>
                <tbody>
                  {shown.map((p) => (
                    <tr key={p.url} className="border-b border-white/[0.06]">
                      <td className="max-w-[420px] truncate px-4 py-3 text-white/80" title={p.url}>{p.url}</td>
                      <td className="px-4 py-3 text-white/70">{formatCompactNumber(p.clicks)}</td>
                      <td className="px-4 py-3 text-white/50">{change(p.clicks, p.prevClicks)}</td>
                      <td className="px-4 py-3 text-white/70">{formatCompactNumber(p.impressions)}</td>
                      <td className="px-4 py-3 text-white/70">{p.position ? p.position.toFixed(1) : "-"}</td>
                    </tr>
                  ))}
                  {!shown.length ? <tr><td colSpan={5} className="px-4 py-6 text-center text-white/40">No pages match the filter.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </>
        )}
    </Shell>
  );
}
