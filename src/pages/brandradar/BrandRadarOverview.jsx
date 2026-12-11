import { useState } from "react";
import { BarChart3, ChevronDown, Globe, Radar, TrendingUp } from "lucide-react";
import BrandRadarDataForSeoStatus from "../../components/brandradar/BrandRadarDataForSeoStatus.jsx";
import BrandRadarWebSection from "../../components/brandradar/BrandRadarWebSection.jsx";
import BrandRadarOrganicSection from "../../components/brandradar/BrandRadarOrganicSection.jsx";
import {
  formatCompactNumber,
  formatPercent,
  useBrandRadarConfig,
  useBrandRadarKeywordVolume,
  useBrandRadarMetrics,
  useBrandRadarTopDomains,
  useBrandRadarTopPages,
} from "../../lib/brandRadarDataforseo.js";

const metricTabs = ["Mentions", "Cited sources", "Impressions", "AI search volume", "Share of voice"];
const METRIC_TAB_HINTS = {
  Mentions: "Number of AI answers (from DataForSEO LLM Mentions) that mention the brand.",
  "Cited sources": "Sum of mentions of the source domains cited inside this brand's results. It is not a count of citations of the brand's own website.",
  Impressions: "Impressions as reported by the provider for these mentions. Shown as 0 when the provider reports none; it never falls back to AI search volume.",
  "AI search volume": "The provider's estimated AI search volume. A separate figure from impressions.",
  "Share of voice": "Share of voice among the names you entered (the brand and the competitors you typed), not among the whole market.",
};

function SetupState() {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-6 py-12 text-center">
      <Radar className="mx-auto h-8 w-8 text-white/25" />
      <h3 className="mt-3 text-sm font-semibold text-white/70">Select a project or enter a brand to begin</h3>
      <p className="mt-1 text-xs text-white/35">No request has been made. Brand Radar only contacts the data provider once it has a brand or domain to look up.</p>
    </div>
  );
}

function EmptyState({ title = "No live DataForSEO data returned" }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-6 py-12 text-center">
      <Radar className="mx-auto h-8 w-8 text-white/25" />
      <h3 className="mt-3 text-sm font-semibold text-white/70">{title}</h3>
      <p className="mt-1 text-xs text-white/35">Try another brand, domain, competitor set, or location.</p>
    </div>
  );
}

function StatCard({ icon: Icon, label, value, hint }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5">
      <Icon className="h-4 w-4 text-brand-300" />
      <p className="mt-3 text-xs font-medium text-white/50">{label}</p>
      <p className="mt-2 font-display text-2xl font-bold text-white">{value}</p>
      {hint ? <p className="mt-1 text-[11px] text-white/30">{hint}</p> : null}
    </div>
  );
}

function TabPills({ tabs, active, onChange }) {
  return (
    <div className="admin-tabs radar-tabs">
      {tabs.map((tab) => (
        <button
          key={tab}
          type="button"
          onClick={() => onChange(tab)}
          aria-pressed={active === tab}
          className={`admin-tab ${active === tab ? "active" : ""}`}
        >
          {tab}
        </button>
      ))}
    </div>
  );
}

function metricValue(brand, platformKey, metricTab) {
  const platform = platformKey === "all" ? brand : brand.platforms?.[platformKey] || {};
  if (metricTab === "Share of voice") return platformKey === "all" ? formatPercent(brand.share_of_voice) : "-";
  if (metricTab === "Impressions") return formatCompactNumber(platform.impressions || 0);
  if (metricTab === "AI search volume") return formatCompactNumber(platform.ai_search_volume || 0);
  if (metricTab === "Cited sources") {
    const platforms = platformKey === "all" ? Object.values(brand.platforms || {}) : [platform];
    const citations = platforms
      .flatMap((item) => item?.sources_domain || [])
      .reduce((sum, item) => sum + Number(item.mentions || 0), 0);
    return formatCompactNumber(citations);
  }
  return formatCompactNumber(platform.mentions || 0);
}

export default function BrandRadarOverview({ embedded = false }) {
  const [metricTab, setMetricTab] = useState("Mentions");
  const config = useBrandRadarConfig();
  const metricsState = useBrandRadarMetrics(config);
  const domainsState = useBrandRadarTopDomains(config);
  const pagesState = useBrandRadarTopPages(config);
  const volumeState = useBrandRadarKeywordVolume(config);

  const brands = metricsState.data?.brands || [];
  const platforms = ["all", ...(metricsState.data?.platforms || [])];
  const primaryBrand =
    brands.find((brand) => brand.name.toLowerCase() === config.brand.toLowerCase()) || brands[0];
  const primaryVolume =
    volumeState.data?.results?.find((item) => item.keyword?.toLowerCase() === config.brand.toLowerCase()) ||
    volumeState.data?.results?.[0];
  const topDomains = domainsState.data?.results?.length
    ? domainsState.data.results
    : metricsState.data?.top_source_domains || [];
  const topPages = pagesState.data?.results || [];

  return (
    <section className={embedded ? "mt-8 space-y-5" : "space-y-5 pb-16"}>
      <BrandRadarDataForSeoStatus state={metricsState} />

      {!embedded && (
      <div className="radar-page-hero">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="radar-page-title flex items-center gap-3">
            <Radar className="h-5 w-5" />
            <div>
              <h1 className="font-display">
                Overview: <span className="radar-brand">{config.brand}</span>
              </h1>
              <p className="radar-page-description">
                {config.brand}{config.competitors.length ? ` vs. ${config.competitors.join(", ")}` : ""}
              </p>
            </div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-white/55">
            DataForSEO LLM Mentions (provider-stored data)
          </div>
        </div>
      </div>
      )}

      {metricsState.needsSetup ? (
        <SetupState />
      ) : !brands.length && !metricsState.loading ? (
        <EmptyState />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              icon={Radar}
              label="Share of voice among the names you entered"
              value={primaryBrand ? formatPercent(primaryBrand.share_of_voice) : "-"}
              hint={primaryBrand?.name}
            />
            <StatCard
              icon={BarChart3}
              label="Mentions"
              value={formatCompactNumber(primaryBrand?.mentions || 0)}
              hint="Across returned platforms"
            />
            <StatCard
              icon={TrendingUp}
              label="AI Search Volume"
              value={formatCompactNumber(primaryVolume?.ai_search_volume || primaryBrand?.ai_search_volume || 0)}
              hint={primaryVolume?.keyword || config.brand}
            />
            <StatCard
              icon={Globe}
              label="Impressions"
              value={formatCompactNumber(primaryBrand?.impressions || 0)}
              hint="Provider-reported; 0 when none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <TabPills tabs={metricTabs} active={metricTab} onChange={setMetricTab} />
              <p className="mt-1.5 max-w-xl text-[11px] text-white/35">{METRIC_TAB_HINTS[metricTab]}</p>
            </div>
            <span className="text-xs text-white/35">{formatCompactNumber(metricsState.data?.total_count || brands.length)} brand rows</span>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10">
                  <th className="px-4 py-3 font-semibold text-white/50">Brand</th>
                  {platforms.map((platform) => (
                    <th key={platform} className="px-3 py-3 font-semibold text-white/50">
                      {platform === "all" ? "All platforms" : platform.replace("_", " ")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {brands.map((brand) => (
                  <tr key={brand.name} className="border-b border-white/[0.06] hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-medium text-white">{brand.name}</td>
                    {platforms.map((platform) => (
                      <td key={platform} className="px-3 py-3">
                        <span className="rounded-md bg-white/[0.04] px-2 py-1 font-mono text-white/80">
                          {metricValue(brand, platform, metricTab)}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="grid gap-5 xl:grid-cols-2">
        <DataTable
          title="Top Cited Domains"
          empty="No cited domains returned."
          columns={["Domain (cited source)", "Mentions", "AI search volume", "Impressions"]}
          rows={topDomains.map((domain) => [
            domain.domain,
            formatCompactNumber(domain.mentions),
            formatCompactNumber(domain.ai_search_volume),
            formatCompactNumber(domain.impressions),
          ])}
        />
        <DataTable
          title="Top Cited Pages"
          empty="No cited pages returned."
          columns={["Page", "Domain", "Mentions", "AI Volume"]}
          rows={topPages.map((page) => [
            page.title || page.url,
            page.domain,
            formatCompactNumber(page.mentions),
            formatCompactNumber(page.ai_search_volume),
          ])}
        />
      </div>

      <BrandRadarOrganicSection />

      <BrandRadarWebSection show="mentions" />
    </section>
  );
}

function DataTable({ title, columns, rows, empty }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
      <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
        <h3 className="text-sm font-bold text-white">{title}</h3>
        <ChevronDown className="h-4 w-4 text-white/25" />
      </div>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10">
                {columns.map((column) => (
                  <th key={column} className="px-4 py-3 font-semibold text-white/45">{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 10).map((row, index) => (
                <tr key={index} className="border-b border-white/[0.06]">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="max-w-[260px] truncate px-4 py-3 text-white/70">
                      {cell || "-"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-5 py-8 text-center text-sm text-white/35">{empty}</p>
      )}
    </div>
  );
}
