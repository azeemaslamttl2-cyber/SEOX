import { useState } from "react";
import { ChevronDown, FileText, Search } from "lucide-react";
import BrandRadarDataForSeoStatus, { AiEmptyState } from "../../components/brandradar/BrandRadarDataForSeoStatus.jsx";
import { SearchPagesTable, SearchQueriesTable } from "../../components/brandradar/BrandRadarSearchTables.jsx";
import {
  formatCompactNumber,
  useBrandRadarConfig,
  useBrandRadarTopPages,
} from "../../lib/brandRadarDataforseo.js";
import Pager from "../../components/Pager.jsx";

export default function BrandRadarCitedPages() {
  const config = useBrandRadarConfig();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const pagesState = useBrandRadarTopPages(config, "google", pageSize, (page - 1) * pageSize);
  const [filter, setFilter] = useState("");
  const allPages = pagesState.data?.results || [];
  const pages = filter.trim()
    ? allPages.filter((item) => `${item.title || ""} ${item.url || ""} ${item.domain || ""}`.toLowerCase().includes(filter.trim().toLowerCase()))
    : allPages;

  return (
    <section className="space-y-5 pb-16">
      <BrandRadarDataForSeoStatus state={pagesState} />

      <div className="radar-page-hero">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="radar-page-title flex items-center gap-3">
            <FileText className="h-5 w-5" />
            <div>
              <h1 className="font-display">Cited Pages: <span className="radar-brand">{config.brand}</span></h1>
              <p className="radar-page-description">Live DataForSEO LLM mentions top pages.</p>
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-white/55">
            {formatCompactNumber(pagesState.data?.total_count || pages.length)} results
            <ChevronDown className="h-3 w-3 text-white/35" />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
        <Search className="h-3.5 w-3.5 text-white/30" />
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          aria-label="Filter AI cited pages"
          placeholder="Filter cited pages on this page"
          className="w-full bg-transparent text-xs text-white placeholder:text-white/30 focus:outline-none"
        />
      </div>

      {!allPages.length && !pagesState.loading ? (
        <AiEmptyState state={pagesState} title="No cited pages returned" hint="Try another brand, platform, or location." />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10">
                <th className="px-4 py-3 font-semibold text-white/50">Page</th>
                <th className="px-3 py-3 font-semibold text-white/50">Domain</th>
                <th className="px-3 py-3 text-right font-semibold text-white/50">Mentions</th>
                <th className="px-3 py-3 text-right font-semibold text-white/50">AI Volume</th>
                <th className="px-3 py-3 text-right font-semibold text-white/50">Impressions</th>
                <th className="px-3 py-3 font-semibold text-white/50">Platform</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((page, index) => (
                <tr key={`${page.url}-${index}`} className="border-b border-white/[0.06] align-top hover:bg-white/[0.02]">
                  <td className="max-w-[360px] px-4 py-3">
                    <p className="truncate font-medium text-white">{page.title || page.url || page.domain}</p>
                    <p className="mt-1 truncate text-[10px] text-white/35">{page.url}</p>
                  </td>
                  <td className="px-3 py-3 text-brand-300">{page.domain || "-"}</td>
                  <td className="px-3 py-3 text-right font-mono text-white/70">{formatCompactNumber(page.mentions)}</td>
                  <td className="px-3 py-3 text-right font-mono text-white/60">{formatCompactNumber(page.ai_search_volume)}</td>
                  <td className="px-3 py-3 text-right font-mono text-white/60">{formatCompactNumber(page.impressions)}</td>
                  <td className="px-3 py-3 text-white/50">
                    {page.platform?.length ? page.platform.map((item) => item.key).join(", ") : pagesState.data?.platform || "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager
            page={page} pageSize={pageSize} total={Number(pagesState.data?.total_count) || pages.length}
            onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(1); }}
            disabled={pagesState.loading} className="border-t border-white/10 px-4 py-3"
          />
        </div>
      )}

      <SearchPagesTable />
    </section>
  );
}
