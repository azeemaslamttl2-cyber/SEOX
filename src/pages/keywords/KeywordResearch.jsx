import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  BarChart3,
  Copy,
  Download,
  Eye,
  Globe,
  Loader2,
  MousePointerClick,
  Search,
  X,
} from "lucide-react";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import AiKeywordInsights from "../../components/keywords/AiKeywordInsights.jsx";
import GscKeywordsPanel from "../../components/keywords/GscKeywordsPanel.jsx";
import {
  DATAFORSEO_LOCATIONS,
  downloadCsv,
  formatNumber,
} from "../../lib/keywordTools.js";
import { formatMetric } from "../../lib/keywordIntelUi.js";
import Pager from "../../components/Pager.jsx";
import { useClientPagination } from "../../hooks/useClientPagination.js";
import { DEFAULT_COUNTRY_CODE, pickCountry, readCountryChoice, writeCountryChoice } from "../../lib/keywordResearchPrefs.js";


const MATCH_LABELS = { exact: "Exact", phrase: "Contains phrase", "all-words": "All words", partial: "Most words" };
const NO_PROPERTY_CODES = ["GSC_NOT_CONNECTED", "GSC_SITE_NOT_FOUND", "GSC_REAUTH"];
const GRID = "grid grid-cols-[2fr_0.9fr_0.7fr_0.9fr_0.7fr_0.8fr] gap-3";

import MozKeywordPanel from "../../components/moz/MozKeywordPanel.jsx";
export default function KeywordResearch() {
  const [mode, setMode] = useState("seed");
  // Seed keyword and domain keep their own text, so switching modes never mixes them up.
  const [queries, setQueries] = useState({ seed: "", domain: "" });
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [results, setResults] = useState([]);
  const [searched, setSearched] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState({ message: "", code: "" });
  const [sortField, setSortField] = useState("match"); // the server's order: best match, then impressions
  const [sortDirection, setSortDirection] = useState("desc");
  const [copied, setCopied] = useState(false);
  const [meta, setMeta] = useState(null); // { window, country, truncated } of the shown results
  const searchStartedRef = useRef(false);
  const projectIdRef = useRef("");
  const { project } = useSelectedProjectDomain();
  const projectId = String(project?.id || project?.project_id || "");
  projectIdRef.current = projectId;
  const query = queries[mode];
  const setQuery = (value) => setQueries((prev) => ({ ...prev, [mode]: value }));
  const chooseCountry = (code) => {
    setCountryCode(code);
    writeCountryChoice(projectId, code);
  };

  const location =
    DATAFORSEO_LOCATIONS.find((item) => String(item.code) === countryCode) ||
    DATAFORSEO_LOCATIONS[0];
  const sortedResults = useMemo(() => {
    if (sortField === "match") return results;
    const direction = sortDirection === "asc" ? 1 : -1;
    return [...results].sort((a, b) => {
      if (sortField === "keyword") return String(a.keyword).localeCompare(String(b.keyword)) * direction;
      return (Number(a[sortField] || 0) - Number(b[sortField] || 0)) * direction;
    });
  }, [results, sortDirection, sortField]);

  // A new search, or a re-sort, produces a new list and starts again from the first page.
  const { pageRows: visibleResults, pagerProps } = useClientPagination(sortedResults, sortedResults);

  // Opening the page, or switching project in the top bar, restores that
  // project's last saved search from the database (or clears the page).
  useEffect(() => {
    let cancelled = false;
    searchStartedRef.current = false;
    setResults([]);
    setMode("seed");
    setQueries({ seed: "", domain: "" });
    setCountryCode(pickCountry({ choice: readCountryChoice(projectId) }));
    setMeta(null);
    setSearched(false);
    setError({ message: "", code: "" });
    setIsLoading(false);
    (async () => {
      try {
        const response = await fetch(`/api/keywords/research-search?project_id=${encodeURIComponent(projectId)}`);
        const data = await response.json().catch(() => ({}));
        if (cancelled || searchStartedRef.current || !response.ok || !data.found) return;
        setMode(data.mode === "domain" ? "domain" : "seed");
        // The last search of each mode comes back; anything typed meanwhile is kept.
        const last = data.last_queries || { [data.mode === "domain" ? "domain" : "seed"]: data.query };
        setQueries((prev) => ({ seed: prev.seed || last.seed || "", domain: prev.domain || last.domain || "" }));
        setCountryCode(pickCountry({ choice: readCountryChoice(projectId), saved: data.location_code }));
        if (data.gsc_error) {
          setError({ message: data.gsc_error, code: data.code || "" });
        } else if (data.searched) {
          setResults(data.results || []);
          setMeta({ window: data.window, country: data.country, truncated: data.truncated });
          setSearched(true);
        }
      } catch {
        // No saved search to restore; the page simply starts empty.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const totalClicks = results.reduce((sum, item) => sum + item.clicks, 0);
  const totalImpressions = results.reduce((sum, item) => sum + item.impressions, 0);

  async function handleSearch() {
    const term = query.trim();
    if (!term) return;

    const searchProjectId = projectId;
    searchStartedRef.current = true;
    setIsLoading(true);
    setError({ message: "", code: "" });
    setSearched(true);
    setResults([]);
    setMeta(null);

    try {
      // Reads this website's own Search Console data. No AI provider is involved.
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
        throw Object.assign(new Error(data.error || "Keyword search failed. Please try again."), { code: data.code });
      }

      // The project was switched while this search ran; it is saved under its own project.
      if (projectIdRef.current !== searchProjectId) return;
      setResults(data.results || []);
      setMeta({ window: data.window, country: data.country, truncated: data.truncated });
    } catch (err) {
      if (projectIdRef.current !== searchProjectId) return;
      setSearched(false);
      setError({ message: err?.message || "Keyword search failed. Please try again.", code: err?.code || "" });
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
    downloadCsv(`${query.trim().replace(/[^a-z0-9]+/gi, "-") || "keywords"}-search-console.csv`, [
      ["Keyword", "Match", "Clicks", "Impressions", "CTR %", "Avg position", "Country", "From", "To"],
      ...sortedResults.map((item) => [
        item.keyword,
        MATCH_LABELS[item.match] || "",
        item.clicks,
        item.impressions,
        item.ctr,
        item.position,
        meta?.country || "",
        meta?.window?.startDate || "",
        meta?.window?.endDate || "",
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
            <p className="kw-description">Find the Google searches your website already appears for, with real Search Console figures.</p>
          </div>
        </div>
        {results.length > 0 && (
          <div className="kw-stats">
            <Stat icon={Search} label="Keywords Found" value={results.length.toLocaleString("en-US")} />
            <Stat icon={MousePointerClick} label="Total Clicks" value={formatNumber(totalClicks)} />
            <Stat icon={Eye} label="Total Impressions" value={formatNumber(totalImpressions)} />
          </div>
        )}
      </div>

      <GscKeywordsPanel
        projectId={projectId}
        onUseKeyword={(keyword) => { setMode("seed"); setQueries((prev) => ({ ...prev, seed: keyword })); }}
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
              onChange={(e) => chooseCountry(e.target.value)}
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
              <div className="relative flex-1">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !isLoading && handleSearch()}
                  className="kw-input w-full pr-9"
                  placeholder={mode === "seed" ? "e.g. solar panels" : project?.domain || "your website or one of its pages"}
                  aria-label={mode === "seed" ? "Seed keyword" : "Domain"}
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-white/40 hover:text-white/70"
                    aria-label={mode === "seed" ? "Clear seed keyword" : "Clear domain"}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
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

        <p className="mt-3 text-[11px] text-white/40">
          Results are your website's own Search Console queries from people in the selected country, over the last 90 days.
          Search Console has no search volume, CPC or competition figures, and no language filter.
        </p>

        {error.message && (
          <div className="app-alert app-alert-error mt-4" role="alert">
            <AlertCircle className="h-4 w-4" />
            <span>
              {error.message}{" "}
              {NO_PROPERTY_CODES.includes(error.code) && <Link to="/gsc" className="font-semibold underline">Open Search Console</Link>}
            </span>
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
              Enter a seed keyword to find matching searches in your Search Console data, or switch to Domain to list them all.
            </p>
          </div>
        ) : (
          <div className="p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white/80">
                  Keywords <span className="text-white/30">({sortedResults.length.toLocaleString("en-US")})</span>
                  {meta && (
                    <span className="ml-2 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      Google Search Console — Actual Data
                    </span>
                  )}
                </h3>
                {meta?.window && (
                  <p className="mt-1 text-[11px] text-white/40">
                    {meta.country} · {meta.window.startDate} to {meta.window.endDate}
                    {meta.truncated ? " · only the first 100,000 rows from Google are included" : ""}
                  </p>
                )}
              </div>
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

            <div className="overflow-x-auto rounded-xl border border-white/[0.06]">
              <div className={`${GRID} min-w-[720px] border-b border-white/[0.06] bg-white/[0.02] px-4 py-2.5`}>
                <TH label="Keyword" onClick={() => handleSort("keyword")} />
                <TH label="Match" onClick={() => setSortField("match")} />
                <TH label="Clicks" onClick={() => handleSort("clicks")} />
                <TH label="Impressions" onClick={() => handleSort("impressions")} />
                <TH label="CTR" onClick={() => handleSort("ctr")} />
                <TH label="Avg position" onClick={() => handleSort("position")} />
              </div>
              {isLoading ? (
                <div className="flex items-center justify-center py-16" role="status" aria-label="Searching Search Console">
                  <Loader2 className="kw-spinner h-6 w-6 animate-spin" />
                </div>
              ) : sortedResults.length ? (
                visibleResults.map((item, index) => (
                  <div
                    key={item.keyword}
                    className={`${GRID} min-w-[720px] px-4 py-3 transition hover:bg-white/[0.02] ${
                      index < visibleResults.length - 1 ? "border-b border-white/[0.03]" : ""
                    }`}
                  >
                    <div className="flex min-w-0 items-center"><span className="kw-keyword">{item.keyword}</span></div>
                    <span className="text-xs text-white/50">{MATCH_LABELS[item.match] || "—"}</span>
                    <span className="font-mono text-sm text-white/60">{formatMetric("clicks", item.clicks)}</span>
                    <span className="font-mono text-sm text-white/60">{formatMetric("impressions", item.impressions)}</span>
                    <span className="font-mono text-sm text-white/60">{formatMetric("ctr", item.ctr)}</span>
                    <span className="font-mono text-sm text-white/60">{formatMetric("position", item.position)}</span>
                  </div>
                ))
              ) : (
                <div className="px-4 py-16 text-center">
                  <p className="text-sm font-semibold text-white/60">No matching Search Console data was found</p>
                  <p className="mt-1 text-xs text-white/40">
                    Your website had no impressions for a matching search in {meta?.country || "this country"} during this period. Try a shorter keyword or another country.
                  </p>
                </div>
              )}
              {!isLoading && <Pager {...pagerProps} className="border-t border-white/[0.03] px-4 py-3" />}
            </div>
          </div>
        )}
      </div>

      <MozKeywordPanel projectId={projectId} seed={mode === "seed" ? query : ""} />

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
