import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Download,
  Eye,
  FileDown,
  Globe,
  Link2,
  Loader2,
  MessageCircleQuestion,
  Search,
  Gauge,
  RefreshCw,
  Table2,
  X,
} from "lucide-react";
import {
  AUTOCOMPLETE_REGIONS,
  UBERSUGGEST_CATEGORIES,
  downloadCsv,
  fetchAutocompleteBatch,
  getBrandStem,
  uniqueKeywords,
} from "../../lib/keywordTools.js";
import {
  buildUniqueKeywords,
  effectiveRelevance,
  isOutdatedYear,
  summarizeKeywords,
} from "../../lib/ubersuggestAnalysis.js";
import {
  CORE_INTENTS,
  INTENT_FILTERS,
  INTENT_LABELS,
  RELEVANCE_FILTERS,
  RELEVANCE_LABELS,
  csvRowsFor,
  filterRows,
  groupForVisualization,
  rowCategoryLabels,
  sortRows,
  withOverrides,
} from "../../lib/ubersuggestView.js";
import Pager from "../../components/Pager.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import KeywordDetail from "../../components/keywords/KeywordDetail.jsx";
import { useKeywordKd } from "../../hooks/useKeywordKd.js";
import { KdBadge } from "../../components/content/KeywordCollectionBar.jsx";

const categoryIcons = {
  questions: MessageCircleQuestion,
  prepositions: Link2,
  comparisons: ArrowLeftRight,
};

const RELEVANCE_STYLES = {
  relevant: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600",
  review: "border-amber-500/30 bg-amber-500/10 text-amber-600",
  irrelevant: "border-red-500/30 bg-red-500/10 text-red-600",
};
const FILTER_SELECT = "rounded-lg border border-white/10 bg-ink-900 px-2.5 py-2 text-xs text-white/80 outline-none focus:border-brand-500/60";

// What the page shows for one saved/fetched result set: unique keyword rows plus the raw suggestion count.
function analyse(seed, results, regionCode, brandTerms) {
  const built = buildUniqueKeywords(seed, results, { regionCode, brandTerms });
  return { rows: built.keywords, rawCount: built.rawCount };
}

function rawCountOf(results) {
  return Object.values(results || {}).reduce(
    (sum, group) => sum + Object.values(group || {}).reduce((inner, list) => inner + list.length, 0),
    0
  );
}

export default function Ubersuggest() {
  const [query, setQuery] = useState("");
  const [regionCode, setRegionCode] = useState("US");
  const [regionSearch, setRegionSearch] = useState("");
  const [showRegion, setShowRegion] = useState(false);
  const [results, setResults] = useState(null);
  const [activeCategory, setActiveCategory] = useState("questions");
  const [viewMode, setViewMode] = useState("data");
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [analysis, setAnalysis] = useState({ rows: [], rawCount: 0, saved: false });
  const [overrides, setOverrides] = useState({});
  const [filters, setFilters] = useState({ relevance: "relevant", intent: "all", year: "all", search: "" });
  const [sort, setSort] = useState({ key: "relevance", direction: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [detail, setDetail] = useState(null);
  const regionRef = useRef(null);
  const { project, projectDomain } = useSelectedProjectDomain();
  const brandStem = projectDomain ? getBrandStem(projectDomain) : "";
  const brandRef = useRef(brandStem);
  brandRef.current = brandStem;
  const projectId = String(project?.id || project?.project_id || "");
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const searchStartedRef = useRef(false);

  // Opening the page, or switching project in the top bar, restores that
  // project's last saved results from the database (or clears the page).
  useEffect(() => {
    let cancelled = false;
    searchStartedRef.current = false;
    setResults(null);
    setQuery("");
    setError("");
    setIsLoading(false);
    setProgress(0);
    setAnalysis({ rows: [], rawCount: 0, saved: false });
    setOverrides({});
    setPage(1);
    setDetail(null);
    (async () => {
      try {
        const brand = brandRef.current ? `&brand_terms=${encodeURIComponent(brandRef.current)}` : "";
        const response = await fetch(`/api/keywords/ubersuggest-search?project_id=${encodeURIComponent(projectId)}${brand}`);
        const data = await response.json().catch(() => ({}));
        if (cancelled || searchStartedRef.current || !response.ok || !data.found) return;
        setQuery(data.keyword || "");
        if (AUTOCOMPLETE_REGIONS.some((item) => item.gl === data.region_code)) setRegionCode(data.region_code);
        setResults(data.data || null);
        setAnalysis(
          Array.isArray(data.keywords)
            ? { rows: data.keywords, rawCount: data.summary?.raw_total ?? rawCountOf(data.data), saved: true }
            : { ...analyse(data.keyword || "", data.data, data.region_code, brandRef.current ? [brandRef.current] : []), saved: false }
        );
      } catch {
        // Nothing saved for this project yet; the page simply starts empty.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const region = AUTOCOMPLETE_REGIONS.find((item) => item.gl === regionCode) || AUTOCOMPLETE_REGIONS[0];
  const filteredRegions = useMemo(() => {
    const needle = regionSearch.trim().toLowerCase();
    return AUTOCOMPLETE_REGIONS.filter((item) => (
      !needle ||
      item.name.toLowerCase().includes(needle) ||
      item.gl.toLowerCase().includes(needle)
    ));
  }, [regionSearch]);
  const rows = useMemo(() => withOverrides(analysis.rows, overrides), [analysis.rows, overrides]);
  const summary = useMemo(() => summarizeKeywords(rows, analysis.rawCount), [rows, analysis.rawCount]);
  const categories = Object.entries(UBERSUGGEST_CATEGORIES).map(([key, category]) => {
    return { key, ...category, count: summary.categories[key] || 0, icon: categoryIcons[key] };
  });
  const seedRow = rows.find((row) => row.is_seed);
  // Category tab counts follow the other active filters, so a tab never promises rows the table will not show.
  const tabCount = (key) => filterRows(rows, { ...filters, category: key }).length;
  const filtered = useMemo(
    () => sortRows(filterRows(rows, { ...filters, category: activeCategory }), sort.key, sort.direction),
    [rows, filters, activeCategory, sort]
  );
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
  // KD is fetched only for keywords the user asks for with the row's gauge icon (never automatically, so no Ubersuggest searches are spent unasked).
  const kd = useKeywordKd({ keywords: [], country: region.name, projectId, enabled: Boolean(results) });
  const visualizationData = useMemo(() => groupForVisualization(filtered, activeCategory), [filtered, activeCategory]);
  const setFilter = (patch) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(1);
  };
  const toggleSort = (key) => {
    setSort((current) => (current.key === key ? { key, direction: current.direction === "asc" ? "desc" : "asc" } : { key, direction: key === "relevance" ? "desc" : "asc" }));
    setPage(1);
  };

  useEffect(() => {
    const close = (event) => {
      if (!regionRef.current?.contains(event.target)) setShowRegion(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  async function handleSearch() {
    const seed = query.trim();
    if (!seed) return;

    const searchProjectId = projectId;
    searchStartedRef.current = true;
    setIsLoading(true);
    setProgress(0);
    setError("");
    setResults(null);
    setOverrides({});
    setPage(1);

    try {
      const tasks = [];
      Object.entries(UBERSUGGEST_CATEGORIES).forEach(([catKey, category]) => {
        category.modifiers.forEach((modifier) => {
          tasks.push({
            key: `${catKey}:${modifier}`,
            query: category.buildQuery(seed, modifier),
            region,
          });
          category.subModifiers?.[modifier]?.forEach((subModifier) => {
            tasks.push({
              key: `${catKey}:${modifier}`,
              query: category.buildQuery(seed, subModifier),
              region,
            });
          });
        });
      });

      const fetched = await fetchAutocompleteBatch(tasks, {
        batchSize: 4,
        onProgress: setProgress,
      });
      const nextResults = {};
      Object.entries(UBERSUGGEST_CATEGORIES).forEach(([catKey, category]) => {
        nextResults[catKey] = Object.fromEntries(
          category.modifiers.map((modifier) => [
            modifier,
            uniqueKeywords(fetched[`${catKey}:${modifier}`] || []),
          ])
        );
      });

      // Save to the database, then show what was saved. If saving fails the
      // fetched ideas are still shown.
      let shown = nextResults;
      let shownAnalysis = { ...analyse(seed, nextResults, region.gl, brandStem ? [brandStem] : []), saved: false };
      try {
        const saveResponse = await fetch("/api/keywords/ubersuggest-search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project_id: searchProjectId, keyword: seed, region_code: region.gl, data: nextResults, brand_terms: brandStem ? [brandStem] : [] }),
        });
        const saved = await saveResponse.json().catch(() => ({}));
        if (saveResponse.ok && saved.saved && saved.data) {
          shown = saved.data;
          if (Array.isArray(saved.keywords)) shownAnalysis = { rows: saved.keywords, rawCount: saved.summary?.raw_total ?? rawCountOf(saved.data), saved: true };
        }
      } catch {
        // Keep the fetched ideas.
      }

      // The project was switched while this ran; it is saved under its own project.
      if (projectIdRef.current !== searchProjectId) return;
      setResults(shown);
      setAnalysis(shownAnalysis);
    } catch (err) {
      if (projectIdRef.current === searchProjectId) setError(err?.message || "Could not fetch Ubersuggest keyword ideas");
    } finally {
      if (projectIdRef.current === searchProjectId) {
        setIsLoading(false);
        setProgress(100);
      }
    }
  }

  async function copyCurrent() {
    await navigator.clipboard.writeText(filtered.map((row) => row.keyword).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  function exportCsv() {
    if (!results) return;
    // Exactly the filtered, unique keywords on screen (all pages), one line per normalized keyword.
    downloadCsv(`${query.trim().replace(/\s+/g, "-") || "ubersuggest"}-keywords.csv`, csvRowsFor(filtered, new Date(), kd.entry));
  }

  async function decide(row, action) {
    const next = row.user_override === action ? "reset" : action;
    setOverrides((current) => ({ ...current, [row.normalized]: next }));
    if (!row.id || !analysis.saved) return;
    try {
      const response = await fetch("/api/keywords/ubersuggest-search", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, id: row.id, action: next }),
      });
      if (!response.ok) throw new Error("Could not save the decision");
    } catch (err) {
      setOverrides((current) => ({ ...current, [row.normalized]: row.user_override || "reset" }));
      setError(err?.message || "Could not save the decision");
    }
  }

  return (
    <div className="ubersuggest-page space-y-5">
      <div className="kw-hero">
        <div className="kw-title-row">
          <span className="edf-tile">
            <Search className="h-5 w-5" />
          </span>
          <div>
            <h1 className="kw-title font-display">Ubersuggest</h1>
            <p className="kw-description">
              Discover live Google autocomplete ideas organized by questions, prepositions, and comparisons.
            </p>
          </div>
        </div>
      </div>

      <div className="ub-controls">
        <div className="ub-field">
          <Search className="h-4 w-4" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !isLoading && handleSearch()}
            className="ub-input flex-1"
            placeholder="Enter keyword, e.g. Pakistan"
          />
        </div>
        <div ref={regionRef} className="relative">
          <button
            type="button"
            onClick={() => setShowRegion((value) => !value)}
            className="ub-region-trigger"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Globe className="ub-region-icon h-4 w-4 flex-shrink-0" />
              <span className="ub-region-name truncate">{region.name}</span>
            </span>
            <ChevronDown className={`h-4 w-4 flex-shrink-0 text-white/30 transition-transform ${showRegion ? "rotate-180" : ""}`} />
          </button>
          {showRegion && (
            <div className="ub-region-menu absolute z-40 mt-2 w-full">
              <div className="border-b border-white/[0.06] p-2">
                <input
                  value={regionSearch}
                  onChange={(event) => setRegionSearch(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  className="ub-menu-search"
                  placeholder="Search country..."
                  autoFocus
                />
              </div>
              <div className="max-h-56 overflow-y-auto">
                {filteredRegions.map((item) => (
                  <button
                    key={item.gl}
                    type="button"
                    onClick={() => {
                      setRegionCode(item.gl);
                      setShowRegion(false);
                      setRegionSearch("");
                    }}
                    className={`ub-region-option ${
                      regionCode === item.gl ? "is-active" : ""
                    }`}
                  >
                    <span>{item.name}</span>
                    <span className="text-[10px] text-white/30">{item.gl}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <button
          onClick={handleSearch}
          disabled={isLoading || !query.trim()}
          className="ui-button ui-button-primary ub-search-button"
        >
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          {isLoading ? `${progress}%` : "Search"}
        </button>
      </div>

      {isLoading && (
        <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
          <div className="kw-progress-fill" style={{ width: `${progress}%` }} />
        </div>
      )}
      {error && <div className="app-alert app-alert-error mt-3">{error}</div>}

      {!results ? (
        <div className="kw-results app-empty-state kw-empty">
          <span className="kw-empty-icon">
            <Search className="h-5 w-5" />
          </span>
          <h3 className="kw-empty-title">Enter a keyword to explore</h3>
          <p className="kw-empty-body">Questions, prepositions, and comparisons will appear here.</p>
        </div>
      ) : (
        <>
          <p className="text-xs text-white/50">
            <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-300">Autocomplete expansions — no volume data; Search Console metrics shown separately</span>
          </p>
          {!analysis.saved && (
            <div className="app-alert app-alert-error">Results could not be saved; counts below are for this session only.</div>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ["Raw Suggestions", summary.raw_total, "All suggestions returned by Google Autocomplete"],
              ["Unique Keywords", summary.unique_total, "Each normalized keyword counted once (seed keyword excluded)"],
              ["Relevant Keywords", summary.relevant, "Shown by default"],
              ["Duplicates Removed", summary.duplicates_removed, "Repeated suggestions and the seed keyword"],
              ["Needs Review", summary.needs_review, `${summary.irrelevant} irrelevant kept for inspection`],
            ].map(([label, value, hint]) => (
              <div key={label} className="ub-cat-card" title={hint}>
                <div className="ub-cat-value">{value}</div>
                <div className="mt-0.5 text-xs text-white/40">{label}</div>
              </div>
            ))}
          </div>
          <div className="ubersuggest-category-stats grid grid-cols-3 gap-3">
            {categories.map((cat) => {
              const Icon = cat.icon;
              return (
                <button
                  key={cat.key}
                  onClick={() => { setActiveCategory(cat.key); setPage(1); }}
                  className={`ub-cat-card ${activeCategory === cat.key ? "is-active" : ""}`}
                >
                  <Icon className="ub-cat-icon mx-auto h-5 w-5" />
                  <div className="ub-cat-value">
                    {cat.count}
                  </div>
                  <div className="mt-0.5 text-xs text-white/40">Unique {cat.label}</div>
                </button>
              );
            })}
          </div>

          <div className="kw-results">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3">
              <div className="flex flex-wrap items-center gap-4">
                {[{ key: "all", label: "All Keywords", icon: Search }, ...categories].map((cat) => {
                  const Icon = cat.icon;
                  return (
                    <button
                      key={cat.key}
                      onClick={() => { setActiveCategory(cat.key); setPage(1); }}
                      className={`ub-cat-tab ${activeCategory === cat.key ? "is-active" : ""}`}
                    >
                      <Icon className="h-4 w-4" /> {cat.label} <span className="text-white/40">({tabCount(cat.key)})</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-3">
                <div className="admin-tabs ub-view-tabs">
                  <button
                    onClick={() => setViewMode("visualization")}
                    className={`admin-tab ${viewMode === "visualization" ? "active" : ""}`}
                  >
                    <Eye className="mr-1 inline h-3 w-3" />
                    Visualization
                  </button>
                  <button
                    onClick={() => setViewMode("data")}
                    className={`admin-tab ${viewMode === "data" ? "active" : ""}`}
                  >
                    <Table2 className="mr-1 inline h-3 w-3" />
                    Data
                  </button>
                </div>
                <button onClick={copyCurrent} className="ui-button ub-mini-button" disabled={!filtered.length}>
                  {copied ? <Check className="h-3 w-3" /> : <CopyIcon />}
                  Copy Category
                </button>
                <button onClick={exportCsv} className="ui-button ub-mini-button" disabled={!filtered.length}>
                  <Download className="h-3 w-3" /> Export CSV
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-5 py-3">
              <input
                value={filters.search}
                onChange={(event) => setFilter({ search: event.target.value })}
                className={`${FILTER_SELECT} w-56`}
                placeholder="Search keywords..."
                aria-label="Search keywords"
              />
              <select className={FILTER_SELECT} value={filters.relevance} onChange={(event) => setFilter({ relevance: event.target.value })} aria-label="Relevance filter">
                {RELEVANCE_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <select className={FILTER_SELECT} value={filters.intent} onChange={(event) => setFilter({ intent: event.target.value })} aria-label="Intent filter">
                {INTENT_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <select className={FILTER_SELECT} value={filters.year} onChange={(event) => setFilter({ year: event.target.value })} aria-label="Year filter">
                <option value="all">Any year</option>
                <option value="outdated">Outdated year ({summary.outdated})</option>
                <option value="current">Not outdated</option>
              </select>
              <span className="text-xs text-white/40">{filtered.length} of {summary.unique_total} unique keywords</span>
            </div>

            {kd.stats.total > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-white/[0.06] px-5 py-2 text-xs text-white/70" role="status" aria-live="polite" data-testid="kd-progress">
                <strong className="text-white/90">KD Analysis: {kd.stats.finished} / {kd.stats.total} completed</strong>
                <span>Selected: {kd.stats.total}</span><span>Completed: {kd.stats.done}</span>
                <span>Processing: {kd.stats.loading}</span><span>Pending: {kd.stats.pending}</span><span>Failed: {kd.stats.failed}</span>
                {kd.stats.active === 0 && <span className="font-semibold text-emerald-600">{kd.stats.failed ? "Finished (some keywords have no KD)." : "KD analysis complete."}</span>}
                <button type="button" className="ui-button ub-mini-button" onClick={kd.refreshAll} disabled={kd.stats.active > 0}><RefreshCw className="h-3 w-3" /> Refresh KD</button>
                {kd.paused && (
                  <span className="flex items-center gap-2 text-amber-600">{kd.paused.message}
                    <button type="button" className="ui-button ub-mini-button" onClick={kd.resume}>Resume KD lookups</button>
                  </span>
                )}
              </div>
            )}

            {viewMode === "data" ? (
              <div className="p-5">
                {filtered.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[12px]">
                      <thead>
                        <tr className="border-b border-white/[0.06] text-white/50">
                          {[["keyword", "Keyword"], ["kd", "KD"], ["category", "Category"], ["intent", "Search Intent"], ["relevance", "Relevance"]].map(([key, label]) => key === "kd" ? (
                            <th key={key} className="px-3 py-2 font-semibold" title="Ubersuggest keyword difficulty: click the gauge icon on a row to fetch it from Ubersuggest">KD</th>
                          ) : (
                            <th key={key} className="px-3 py-2 font-semibold">
                              <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleSort(key)}>
                                {label}
                                {sort.key === key && (sort.direction === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                              </button>
                            </th>
                          ))}
                          <th className="px-3 py-2 font-semibold">Source</th>
                          <th className="px-3 py-2 font-semibold">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pageRows.map((row) => {
                          const status = effectiveRelevance(row);
                          const outdated = isOutdatedYear(row.detected_year);
                          return (
                            <tr key={row.normalized} className="border-b border-white/[0.04] align-top">
                              <td className="px-3 py-2 text-white/70">
                                {row.keyword}
                                {outdated && <span className="ml-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600">Outdated {row.detected_year}</span>}
                              </td>
<td className="px-3 py-2 text-white/70 whitespace-nowrap">
                                {kd.entry(row.keyword) ? (
                                  <span className="inline-flex items-center">
                                    <KdBadge entry={kd.entry(row.keyword)} onRetry={() => kd.retry(row.keyword)} />
                                    {kd.entry(row.keyword)?.status === "done" && (
                                      <button type="button" className="ml-1 text-white/40 hover:text-white" onClick={() => kd.refresh(row.keyword)} title="Refresh KD from Ubersuggest" aria-label={`Refresh KD for ${row.keyword}`}><RefreshCw className="h-3 w-3" /></button>
                                    )}
                                  </span>
                                ) : (
                                  <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/10 text-white/50 hover:bg-white/[0.06] hover:text-white" onClick={() => kd.request(row.keyword)} title="Get this keyword's KD from Ubersuggest" aria-label={`Get KD for ${row.keyword}`}>
                                    <Gauge className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </td>
                              <td className="px-3 py-2 text-white/60" title={row.categories.map((c) => `${UBERSUGGEST_CATEGORIES[c.category]?.label}: ${c.modifier}`).join("\n")}>
                                {rowCategoryLabels(row).join(", ")}
                                <div className="text-[10px] text-white/35">{[...new Set(row.categories.map((c) => c.modifier))].join(", ")}</div>
                              </td>
                              <td className="px-3 py-2 text-white/60">
                                {row.classifications.filter((c) => CORE_INTENTS.includes(c)).map((c) => INTENT_LABELS[c]).join(", ")}
                                <div className="text-[10px] text-white/35">{row.classifications.filter((c) => !CORE_INTENTS.includes(c)).map((c) => INTENT_LABELS[c]).join(", ")}</div>
                              </td>
                              <td className="px-3 py-2">
                                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${RELEVANCE_STYLES[status]}`}>
                                  {RELEVANCE_LABELS[status]}{row.user_override ? " (manual)" : ""}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-white/50">{row.source}</td>
                              <td className="px-3 py-2">
                                <div className="flex gap-1">
                                  <button type="button" className="ui-button ub-mini-button" onClick={() => setDetail(row)}>View</button>
                                  <button type="button" className="ui-button ub-mini-button" onClick={() => decide(row, "include")}>Include</button>
                                  <button type="button" className="ui-button ub-mini-button" onClick={() => decide(row, "exclude")}>Exclude</button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-10 text-center text-sm text-white/30">
                    No keywords match these filters.
                    {filters.relevance === "relevant" && (summary.needs_review + summary.irrelevant) > 0 && " Try “All relevance” to see keywords marked Needs Review or Irrelevant."}
                  </div>
                )}
                <Pager page={page} pageSize={pageSize} total={filtered.length} onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(1); }} className="mt-4" label="Keyword pages" />
              </div>
            ) : (
              <Visualization query={query} data={visualizationData} />
            )}
          </div>

          <p className="text-center text-[11px] text-white/20">
            {summary.raw_total} suggestions fetched from Google Autocomplete, {summary.unique_total} unique keywords
            {seedRow ? " (the seed keyword is not counted as a discovery)" : ""}. KD is fetched from Ubersuggest only when you click a row's KD icon; volume, CPC and rankings: Not Available here.
          </p>

          {detail && <KeywordDetail row={detail} kd={kd.entry(detail.keyword)} country={region.name} onClose={() => setDetail(null)} onFetchKd={() => kd.request(detail.keyword)} onRefreshKd={() => kd.refresh(detail.keyword)} />}
        </>
      )}
    </div>
  );
}

function CopyIcon() {
  return <span className="inline-block h-3 w-3 rounded-sm border border-current" />;
}

function radialLinkPath(parentAngle, parentRadius, childAngle, childRadius) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const px = parentRadius * Math.cos(toRad(parentAngle - 90));
  const py = parentRadius * Math.sin(toRad(parentAngle - 90));
  const cx = childRadius * Math.cos(toRad(childAngle - 90));
  const cy = childRadius * Math.sin(toRad(childAngle - 90));
  const mx = (px + cx) / 2;
  const my = (py + cy) / 2;
  return `M${px},${py}C${mx},${py},${mx},${cy},${cx},${cy}`;
}

function Visualization({ query, data }) {
  const svgRef = useRef(null);
  const containerRef = useRef(null);
  const dragRef = useRef({ dragging: false, startX: 0, startY: 0, startTx: 0, startTy: 0 });
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 0.55, rotation: 0 });
  const canvas = 1400;
  const center = canvas / 2;
  const branchRadius = 290;
  const leafRadius = 560;
  const orange = "#f16434";
  const linkColor = "#bcbcbc";

  const layout = useMemo(() => {
    const activeMods = Object.entries(data).filter(([, keywords]) => keywords.length > 0);
    if (!activeMods.length) return { branches: [], links: [] };
    const anglePerMod = 360 / activeMods.length;
    const links = [];
    const branches = activeMods.map(([modifier, keywords], modifierIndex) => {
      const modifierAngle = modifierIndex * anglePerMod;
      const spread = keywords.length > 1 ? anglePerMod * 0.85 : 0;
      const startAngle = modifierAngle - spread / 2;
      links.push(radialLinkPath(0, 0.0001, modifierAngle, branchRadius));
      const leaves = keywords.map((text, leafIndex) => {
        const leafAngle = keywords.length > 1 ? startAngle + (spread * leafIndex) / (keywords.length - 1) : modifierAngle;
        links.push(radialLinkPath(modifierAngle, branchRadius, leafAngle, leafRadius));
        return { text, angle: leafAngle };
      });
      return { modifier, angle: modifierAngle, leaves };
    });
    return { branches, links };
  }, [branchRadius, data, leafRadius]);

  const onMouseDown = useCallback((event) => {
    dragRef.current = {
      dragging: true,
      startX: event.clientX,
      startY: event.clientY,
      startTx: transform.x,
      startTy: transform.y,
    };
  }, [transform]);

  const onMouseMove = useCallback((event) => {
    if (!dragRef.current.dragging) return;
    setTransform((current) => ({
      ...current,
      x: dragRef.current.startTx + (event.clientX - dragRef.current.startX),
      y: dragRef.current.startTy + (event.clientY - dragRef.current.startY),
    }));
  }, []);

  const stopDrag = useCallback(() => {
    dragRef.current.dragging = false;
  }, []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const handler = (event) => {
      event.preventDefault();
      setTransform((current) => ({
        ...current,
        scale: Math.max(0.2, Math.min(4, current.scale + (event.deltaY > 0 ? -0.08 : 0.08))),
      }));
    };
    element.addEventListener("wheel", handler, { passive: false });
    return () => element.removeEventListener("wheel", handler);
  }, []);

  function exportImage() {
    const svg = svgRef.current;
    if (!svg) return;
    const clone = svg.cloneNode(true);
    const svgData = new XMLSerializer().serializeToString(clone);
    const image = new Image();
    const canvasElement = document.createElement("canvas");
    canvasElement.width = canvas;
    canvasElement.height = canvas;
    const context = canvasElement.getContext("2d");
    image.onload = () => {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas, canvas);
      context.drawImage(image, 0, 0);
      const link = document.createElement("a");
      link.download = `${query.trim().replace(/\s+/g, "-") || "ubersuggest"}-visualization.png`;
      link.href = canvasElement.toDataURL("image/png");
      link.click();
    };
    image.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svgData)))}`;
  }

  const toolButton = "ub-tool-button";
  const getTextProps = (angle) => {
    const normalized = ((angle % 360) + 360) % 360;
    const left = normalized > 90 && normalized < 270;
    return {
      textAnchor: left ? "end" : "start",
      transform: left ? "rotate(180)translate(-8)scale(0.91)" : "translate(8)scale(0.91)",
    };
  };

  if (!layout.branches.length) {
    return (
      <div className="flex min-h-[420px] items-center justify-center p-10 text-sm text-white/25">
        No suggestions to visualize for this category.
      </div>
    );
  }

  return (
    <div className="relative p-5">
      <div className="relative overflow-hidden rounded-sm border border-slate-300 bg-white">
        <div className="absolute left-4 top-4 z-10 flex flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <button className={toolButton} title="Zoom in" onClick={() => setTransform((current) => ({ ...current, scale: Math.min(4, current.scale + 0.15) }))}>+</button>
            <button className={toolButton} title="Zoom out" onClick={() => setTransform((current) => ({ ...current, scale: Math.max(0.2, current.scale - 0.15) }))}>-</button>
          </div>
          <div className="flex flex-col gap-0.5">
            <button className={toolButton} title="Move up" onClick={() => setTransform((current) => ({ ...current, y: current.y + 60 }))}>^</button>
            <button className={toolButton} title="Move down" onClick={() => setTransform((current) => ({ ...current, y: current.y - 60 }))}>v</button>
            <button className={toolButton} title="Move left" onClick={() => setTransform((current) => ({ ...current, x: current.x + 60 }))}>{"<"}</button>
            <button className={toolButton} title="Move right" onClick={() => setTransform((current) => ({ ...current, x: current.x - 60 }))}>{">"}</button>
          </div>
          <div className="flex flex-col gap-0.5">
            <button className={toolButton} title="Rotate left" onClick={() => setTransform((current) => ({ ...current, rotation: current.rotation - 15 }))}>L</button>
            <button className={toolButton} title="Rotate right" onClick={() => setTransform((current) => ({ ...current, rotation: current.rotation + 15 }))}>R</button>
            <button className={toolButton} title="Center view" onClick={() => setTransform({ x: 0, y: 0, scale: 0.55, rotation: 0 })}>C</button>
          </div>
        </div>

        <div className="absolute left-1/2 top-4 z-10 -translate-x-1/2 text-xs font-bold text-slate-800">
          {query}
        </div>
        <button
          onClick={exportImage}
          className="ui-button ub-canvas-button absolute right-4 top-3 z-10"
        >
          <FileDown className="h-3.5 w-3.5" />
          Export IMG
        </button>

        <div
          ref={containerRef}
          className="relative h-[760px] cursor-grab overflow-hidden active:cursor-grabbing"
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onMouseUp={stopDrag}
          onMouseLeave={stopDrag}
        >
          <svg
            ref={svgRef}
            width={canvas}
            height={canvas}
            viewBox={`0 0 ${canvas} ${canvas}`}
            className="absolute left-1/2 top-1/2"
            style={{
              transform: `translate(-50%, -50%) translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
              transformOrigin: "center",
            }}
          >
            <rect width={canvas} height={canvas} fill="#ffffff" />
            <g transform={`translate(${center - 25}, ${center - 25})`}>
              <rect width="50" height="50" fill="none" stroke={orange} strokeWidth="2" rx="2" opacity="0.5" />
              <text x="25" y="32" textAnchor="middle" fontSize="22" fontWeight="700" fill={orange} opacity="0.5">U</text>
            </g>
            <g transform={`translate(${center}, ${center}) rotate(${transform.rotation - 90})`}>
              {layout.links.map((path, index) => (
                <path key={`link-${index}`} d={path} stroke={linkColor} strokeWidth="0.5" fill="none" />
              ))}
              {layout.branches.map((branch) => (
                branch.leaves.map((leaf, index) => {
                  const textProps = getTextProps(leaf.angle + transform.rotation - 90);
                  return (
                    <g key={`${branch.modifier}-${index}`} transform={`rotate(${leaf.angle}) translate(${leafRadius})`}>
                      <circle r="5.5" fill="white" stroke={orange} strokeWidth="2" />
                      <text
                        textAnchor={textProps.textAnchor}
                        transform={textProps.transform}
                        dy=".35em"
                        style={{
                          fontSize: 12,
                          paintOrder: "stroke",
                          stroke: "white",
                          strokeWidth: 3,
                          fontFamily: "Inter, sans-serif",
                          fill: "#202020",
                        }}
                      >
                        {leaf.text}
                      </text>
                    </g>
                  );
                })
              ))}
              {layout.branches.map((branch) => {
                const textProps = getTextProps(branch.angle + transform.rotation - 90);
                return (
                  <g key={branch.modifier} transform={`rotate(${branch.angle}) translate(${branchRadius})`}>
                    <circle r="5.5" fill={orange} stroke={orange} strokeWidth="2" />
                    <text
                      textAnchor={textProps.textAnchor}
                      transform={textProps.transform}
                      dy=".35em"
                      style={{
                        fontSize: 16,
                        fontWeight: 500,
                        paintOrder: "stroke",
                        stroke: "white",
                        strokeWidth: 3,
                        fontFamily: "Inter, sans-serif",
                        fill: "#202020",
                      }}
                    >
                      {branch.modifier}
                    </text>
                  </g>
                );
              })}
              <g transform="rotate(0) translate(0.000001)">
                <circle r="5.5" fill={orange} stroke={orange} strokeWidth="4" />
                <text
                  textAnchor="start"
                  transform="translate(8)scale(0.91)"
                  dy=".35em"
                  style={{
                    fontSize: 16,
                    fontWeight: 600,
                    paintOrder: "stroke",
                    stroke: "white",
                    strokeWidth: 3,
                    fontFamily: "Inter, sans-serif",
                    fill: "#202020",
                  }}
                >
                  {query}
                </text>
              </g>
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}
