import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  Copy,
  DollarSign,
  Download,
  Globe,
  Loader2,
  Search,
  TrendingUp,
} from "lucide-react";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import AiKeywordInsights from "../../components/keywords/AiKeywordInsights.jsx";
import GscKeywordsPanel, { InGscBadge } from "../../components/keywords/GscKeywordsPanel.jsx";
import { matchGscKeywords, normalizeKeyword } from "../../lib/gscKeywordMatch.js";
import {
  DATAFORSEO_LOCATIONS,
  downloadCsv,
  formatNumber,
} from "../../lib/keywordTools.js";

const KEYWORD_PAGE_SIZE = 50;

export default function KeywordResearch() {
  const [mode, setMode] = useState("seed");
  const [query, setQuery] = useState("");
  const [countryCode, setCountryCode] = useState("2840");
  const [results, setResults] = useState([]);
  // DataForSEO can return thousands of keywords and the table rendered every
  // one. Rows are revealed in pages of 50, the same incremental pattern
  // PageExplorer, LinkExplorer and InternalLinks already use.
  const [visibleCount, setVisibleCount] = useState(KEYWORD_PAGE_SIZE);
  const [searched, setSearched] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [sortField, setSortField] = useState("search_volume");
  const [sortDirection, setSortDirection] = useState("desc");
  const [copied, setCopied] = useState(false);
  const [apiCost, setApiCost] = useState(0);
  const [estimated, setEstimated] = useState(false);
  const [gscRows, setGscRows] = useState([]);
  const searchStartedRef = useRef(false);
  const projectIdRef = useRef("");
  const { project } = useSelectedProjectDomain();
  const projectId = String(project?.id || project?.project_id || "");
  projectIdRef.current = projectId;

  const location =
    DATAFORSEO_LOCATIONS.find((item) => String(item.code) === countryCode) ||
    DATAFORSEO_LOCATIONS[0];
  const sortedResults = useMemo(() => {
    const direction = sortDirection === "asc" ? 1 : -1;
    return [...results].sort((a, b) => {
      if (sortField === "keyword") {
        return String(a.keyword || "").localeCompare(String(b.keyword || "")) * direction;
      }
      return (Number(a[sortField] || 0) - Number(b[sortField] || 0)) * direction;
    });
  }, [results, sortDirection, sortField]);

  const gscMatches = useMemo(() => matchGscKeywords(results, gscRows), [results, gscRows]);
  const visibleResults = useMemo(
    () => sortedResults.slice(0, visibleCount),
    [sortedResults, visibleCount]
  );

  // Opening the page, or switching project in the top bar, restores that
  // project's last saved search from the database (or clears the page).
  useEffect(() => {
    let cancelled = false;
    searchStartedRef.current = false;
    setResults([]);
    setQuery("");
    setApiCost(0);
    setEstimated(false);
    setSearched(false);
    setError("");
    setIsLoading(false);
    (async () => {
      try {
        const response = await fetch(`/api/keywords/research-search?project_id=${encodeURIComponent(projectId)}`);
        const data = await response.json().catch(() => ({}));
        if (cancelled || searchStartedRef.current || !response.ok || !data.found) return;
        setMode(data.mode === "domain" ? "domain" : "seed");
        setQuery(data.query || "");
        setCountryCode(String(data.location_code));
        setResults(data.results || []);
        setApiCost(Number(data.cost || 0));
        setEstimated(Boolean(data.estimated));
        setSearched(true);
      } catch {
        // No saved search to restore; the page simply starts empty.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // A new search, or a re-sort, starts again from the first page.
  useEffect(() => {
    setVisibleCount(KEYWORD_PAGE_SIZE);
  }, [results, sortDirection, sortField]);

  const maxVolume = Math.max(...results.map((item) => Number(item.search_volume || 0)), 0);
  const maxCpc = Math.max(...results.map((item) => Number(item.cpc || 0)), 0);

  async function handleSearch() {
    const term = query.trim();
    if (!term) return;

    const searchProjectId = projectId;
    searchStartedRef.current = true;
    setIsLoading(true);
    setError("");
    setSearched(true);
    setResults([]);
    setEstimated(false);

    try {
      // Generates keywords with DeepSeek, saves the result to the database, and
      // returns the saved rows.
      const response = await fetch("/api/keywords/research-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          seed_keywords: mode === "seed" ? term : undefined,
          domain: mode === "domain" ? term : undefined,
          project_id: projectId,
          country: String(location.code),
          language: location.language,
        }),
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok || data.error) {
        throw new Error(data.message || data.status_message || data.error || "Keyword research failed");
      }

      // The project was switched while this search ran; it is saved under its own project.
      if (projectIdRef.current !== searchProjectId) return;
      setResults(data.results || []);
      setApiCost(Number(data.cost || 0));
      setEstimated(Boolean(data.estimated));
    } catch (err) {
      if (projectIdRef.current === searchProjectId) setError(err?.message || "Keyword research failed");
    } finally {
      if (projectIdRef.current === searchProjectId) setIsLoading(false);
    }
  }

  function handleSort(field) {
    if (sortField === field) {
      setSortDirection((value) => (value === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDirection(field === "keyword" ? "asc" : "desc");
    }
  }

  async function copyKeywords() {
    await navigator.clipboard.writeText(sortedResults.map((item) => item.keyword).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  function exportCsv() {
    if (!sortedResults.length) return;
    downloadCsv(`${query.trim().replace(/\s+/g, "-") || "keywords"}-research.csv`, [
      ["Keyword", "Volume", "CPC", "Competition", "Competition Index", "Low Bid", "High Bid"],
      ...sortedResults.map((item) => [
        item.keyword,
        item.search_volume || 0,
        item.cpc || 0,
        item.competition || "",
        item.competition_index || "",
        item.low_top_of_page_bid || "",
        item.high_top_of_page_bid || "",
      ]),
    ]);
  }

  return (
    <div className="keyword-research-page space-y-5">
      <div className="kw-hero">
        <div className="kw-title-row">
          <span className="edf-tile">
            <BarChart3 className="h-5 w-5" />
          </span>
          <div>
            <h1 className="kw-title font-display">Keyword Research Tool</h1>
            <p className="kw-description">Discover high-value keyword ideas with AI-estimated volume, CPC and competition.</p>
          </div>
        </div>
        {results.length > 0 && (
          <div className="kw-stats">
            <Stat icon={Search} label="Keywords Found" value={results.length} />
            <Stat icon={TrendingUp} label="Highest Volume" value={formatNumber(maxVolume)} />
            <Stat icon={DollarSign} label="Max CPC" value={`$${maxCpc.toFixed(2)}`} />
            <Stat icon={BarChart3} label="API Cost" value={`$${apiCost.toFixed(4)}`} />
          </div>
        )}
      </div>

      <GscKeywordsPanel
        projectId={projectId}
        title="Your Search Console keywords"
        onRowsLoaded={setGscRows}
        onUseKeyword={(keyword) => { setMode("seed"); setQuery(keyword); }}
      />

      <div className="kw-panel">
        <div className="admin-tabs kw-modes">
          <button
            onClick={() => setMode("seed")}
            className={`admin-tab ${mode === "seed" ? "active" : ""}`}
          >
            <Search className="h-4 w-4" /> Seed Keyword
          </button>
          <button
            onClick={() => setMode("domain")}
            className={`admin-tab ${mode === "domain" ? "active" : ""}`}
          >
            <Globe className="h-4 w-4" /> Domain
          </button>
        </div>

        <div className="kw-fields">
          <div>
            <label className="kw-label">Country</label>
            <select
              value={countryCode}
              onChange={(e) => setCountryCode(e.target.value)}
              className="kw-input mt-1.5"
            >
              {DATAFORSEO_LOCATIONS.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.country}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="kw-label">Language</label>
            <div className="kw-static-field">
              {location.language.toUpperCase()} <span className="ml-1 text-[10px] text-white/20">Auto</span>
            </div>
          </div>
          <div>
            <label className="kw-label">
              {mode === "seed" ? "Seed Keyword" : "Domain"}
            </label>
            <div className="mt-1.5 flex items-center gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !isLoading && handleSearch()}
                className="kw-input flex-1"
                placeholder={mode === "seed" ? "e.g. SEO tools" : "e.g. competitor.com"}
              />
              <button
                onClick={handleSearch}
                disabled={isLoading || !query.trim()}
                className="ui-button ui-button-primary kw-search-button"
              >
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                {isLoading ? "Searching" : "Search"}
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div className="app-alert app-alert-error mt-4">
            <AlertCircle className="h-4 w-4" />
            {error}
          </div>
        )}
        {estimated && !error && (
          <div className="app-alert mt-4">
            <AlertCircle className="h-4 w-4" />
            Keywords and their volume, CPC and competition figures are AI estimates from DeepSeek, not measured search data.
          </div>
        )}
      </div>

      <div className="kw-results">
        {!searched ? (
          <div className="app-empty-state kw-empty">
            <span className="kw-empty-icon">
              <Search className="h-5 w-5" />
            </span>
            <h3 className="kw-empty-title">Start Your Keyword Research</h3>
            <p className="kw-empty-body">
              Enter a seed keyword or domain to fetch keyword data, CPC, competition, and search volume.
            </p>
          </div>
        ) : (
          <div className="p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-white/80">
                Keywords <span className="text-white/30">({sortedResults.length})</span>
                <span className="ml-2 rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">Estimated (AI) — not from Search Console</span>
              </h3>
              <div className="flex items-center gap-2">
                <button
                  onClick={copyKeywords}
                  disabled={!sortedResults.length}
                  className="ui-button kw-export-button"
                >
                  <Copy className="h-3.5 w-3.5" /> {copied ? "Copied" : "Copy Keywords"}
                </button>
                <button
                  onClick={exportCsv}
                  disabled={!sortedResults.length}
                  className="ui-button kw-export-button"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-white/[0.06]">
              <div className="grid grid-cols-[2fr_0.8fr_0.8fr_0.9fr_0.7fr] gap-3 border-b border-white/[0.06] bg-white/[0.02] px-4 py-2.5">
                <TH label="Keyword" onClick={() => handleSort("keyword")} />
                <TH label="Volume" onClick={() => handleSort("search_volume")} />
                <TH label="CPC" onClick={() => handleSort("cpc")} />
                <TH label="Competition" onClick={() => handleSort("competition_index")} />
                <TH label="Trend" />
              </div>
              {isLoading ? (
                <div className="flex items-center justify-center py-16">
                  <Loader2 className="kw-spinner h-6 w-6 animate-spin" />
                </div>
              ) : sortedResults.length ? (
                visibleResults.map((item, index) => (
                  <div
                    key={`${item.keyword}-${index}`}
                    className={`grid grid-cols-[2fr_0.8fr_0.8fr_0.9fr_0.7fr] gap-3 px-4 py-3 transition hover:bg-white/[0.02] ${
                      index < visibleResults.length - 1 ? "border-b border-white/[0.03]" : ""
                    }`}
                  >
                    <div className="flex min-w-0 items-center"><span className="kw-keyword">{item.keyword}</span><InGscBadge row={gscMatches.get(normalizeKeyword(item.keyword))} /></div>
                    <span className="font-mono text-sm text-white/60">{formatNumber(item.search_volume || 0)}</span>
                    <span className="font-mono text-sm text-emerald-400">${Number(item.cpc || 0).toFixed(2)}</span>
                    <span className={`w-fit rounded-full px-2 py-0.5 text-xs font-bold ${competitionClass(item.competition)}`}>
                      {item.competition || "N/A"}
                    </span>
                    <MiniSparkline data={item.monthly_searches} />
                  </div>
                ))
              ) : (
                <div className="py-16 text-center text-sm text-white/25">No keyword data returned for this search.</div>
              )}
              {visibleResults.length < sortedResults.length ? (
                <div className="flex items-center justify-center gap-3 border-t border-white/[0.03] py-4">
                  <span className="text-xs text-white/40">
                    Showing {visibleResults.length} of {sortedResults.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => setVisibleCount((count) => count + KEYWORD_PAGE_SIZE)}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-xs font-semibold text-white/70 transition hover:bg-white/[0.04]"
                  >
                    Show more
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <AiKeywordInsights
        seed={query}
        mode={mode}
        countryName={location.country}
        projectId={projectId}
        projectData={project?.project_data || project?.projectData}
      />
    </div>
  );
}

function Stat({ icon: Icon, label, value }) {
  return (
    <div className="kw-stat">
      <div className="kw-stat-head">
        <Icon className="h-3.5 w-3.5" />
        <span>{label}</span>
      </div>
      <div className="kw-stat-value">{value}</div>
    </div>
  );
}

function TH({ label, onClick }) {
  return (
    <button
      onClick={onClick}
      className="text-left text-[10px] font-bold uppercase tracking-wider text-white/30 hover:text-white/50 disabled:hover:text-white/30"
      disabled={!onClick}
    >
      {label}
    </button>
  );
}

function competitionClass(value) {
  const competition = String(value || "").toLowerCase();
  if (competition === "high") return "bg-rose-500/15 text-rose-300";
  if (competition === "medium") return "bg-amber-500/15 text-amber-300";
  if (competition === "low") return "bg-emerald-500/15 text-emerald-300";
  return "bg-white/[0.05] text-white/35";
}

function MiniSparkline({ data }) {
  if (!Array.isArray(data) || data.length === 0) {
    return <span className="text-sm text-white/20">-</span>;
  }

  const values = data.slice(-12).map((item) => Number(item.search_volume || 0));
  const max = Math.max(...values, 1);
  return (
    <div className="flex h-5 w-16 items-end gap-0.5">
      {values.map((value, index) => (
        <span
          key={index}
          className="kw-bar flex-1 rounded-sm"
          style={{ height: `${Math.max(10, (value / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}
