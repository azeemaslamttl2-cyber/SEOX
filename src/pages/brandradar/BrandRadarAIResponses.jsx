import { useState } from "react";
import { ChevronDown, MessageSquare } from "lucide-react";
import BrandRadarDataForSeoStatus, { AiEmptyState } from "../../components/brandradar/BrandRadarDataForSeoStatus.jsx";
import BrandRadarWebSection from "../../components/brandradar/BrandRadarWebSection.jsx";
import { SearchPagesTable, SearchQueriesTable } from "../../components/brandradar/BrandRadarSearchTables.jsx";
import {
  formatCompactNumber,
  useBrandRadarConfig,
  useBrandRadarSearchMentions,
} from "../../lib/brandRadarDataforseo.js";
import Pager from "../../components/Pager.jsx";

export default function BrandRadarAIResponses() {
  const config = useBrandRadarConfig();
  // Server-side paging: each page is its own request (limit/offset), the total comes from DataForSEO's total_count.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const mentionsState = useBrandRadarSearchMentions(config, "google", pageSize, (page - 1) * pageSize);
  const responses = mentionsState.data?.results || [];

  return (
    <section className="space-y-5 pb-16">
      <BrandRadarDataForSeoStatus state={mentionsState} />

      <div className="radar-page-hero">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="radar-page-title flex items-center gap-3">
            <MessageSquare className="h-5 w-5" />
            <div>
              <h1 className="font-display">AI Responses: <span className="radar-brand">{config.brand}</span></h1>
              <p className="radar-page-description">
                Live DataForSEO LLM mentions search results from Google AI Overview.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-white/55">
            {formatCompactNumber(mentionsState.data?.total_count || responses.length)} results
            <ChevronDown className="h-3 w-3 text-white/35" />
          </div>
        </div>
      </div>

      {!responses.length && !mentionsState.loading ? (
        <AiEmptyState state={mentionsState} title="No AI responses returned" hint="Try another brand, platform, location, or competitor set." />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10">
                <th className="px-4 py-3 font-semibold text-white/50">Prompt</th>
                <th className="px-3 py-3 font-semibold text-white/50">AI Volume</th>
                <th className="px-3 py-3 font-semibold text-white/50">Response</th>
                <th className="px-3 py-3 font-semibold text-white/50">Mentions</th>
                <th className="px-3 py-3 font-semibold text-white/50">Cited Domains</th>
                <th className="px-3 py-3 font-semibold text-white/50">Updated</th>
              </tr>
            </thead>
            <tbody>
              {responses.map((response, index) => {
                const domains = (response.sources || []).map((source) => source.domain).filter(Boolean);
                return (
                  <tr key={`${response.question}-${index}`} className="border-b border-white/[0.06] align-top hover:bg-white/[0.02]">
                    <td className="max-w-[260px] px-4 py-3">
                      <span className="text-brand-300">{response.question || config.brand}</span>
                    </td>
                    <td className="px-3 py-3 font-mono text-white/65">{formatCompactNumber(response.ai_search_volume)}</td>
                    <td className="max-w-[420px] px-3 py-3">
                      <p className="line-clamp-4 leading-relaxed text-white/60">{response.answer || "No answer text returned."}</p>
                    </td>
                    <td className="px-3 py-3">
                      {response.mentions?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {response.mentions.map((mention) => (
                            <span key={mention} className="rounded bg-brand-500/15 px-2 py-0.5 text-[10px] font-semibold text-brand-200">
                              {mention}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-white/30">None detected</span>
                      )}
                    </td>
                    <td className="min-w-[160px] px-3 py-3">
                      {domains.length ? (
                        <div className="space-y-0.5">
                          {[...new Set(domains)].slice(0, 5).map((domain) => (
                            <div key={domain} className="truncate text-white/50">{domain}</div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-white/30">No citations</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-white/40">{response.updated || "Live"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Pager
            page={page} pageSize={pageSize} total={Number(mentionsState.data?.total_count) || responses.length}
            onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(1); }}
            disabled={mentionsState.loading} className="border-t border-white/10 px-4 py-3"
          />
        </div>
      )}

      <SearchQueriesTable />

      <BrandRadarWebSection show="mentions" />
    </section>
  );
}
