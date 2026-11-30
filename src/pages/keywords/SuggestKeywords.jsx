import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Globe,
  Loader2,
  Search,
} from "lucide-react";
import {
  ALPHABET,
  AUTOCOMPLETE_REGIONS,
  NUMBERS,
  downloadCsv,
  fetchAutocomplete,
  fetchAutocompleteBatch,
  uniqueKeywords,
} from "../../lib/keywordTools.js";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { InGscBadge } from "../../components/keywords/GscKeywordsPanel.jsx";
import { matchGscKeywords, normalizeKeyword } from "../../lib/gscKeywordMatch.js";
import { fetchKeywords } from "../../lib/keywordIntelApi.js";

export default function SuggestKeywords() {
  const [keyword, setKeyword] = useState("");
  const [regionCode, setRegionCode] = useState("US");
  const [results, setResults] = useState(null);
  const [showSuggestions, setShowSuggestions] = useState(true);
  const [showLetters, setShowLetters] = useState(true);
  const [showNumbers, setShowNumbers] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [gscRows, setGscRows] = useState([]);
  const { project } = useSelectedProjectDomain();
  const projectId = String(project?.id || project?.project_id || "");
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const generateStartedRef = useRef(false);

  // Search Console rows only mark which suggestions the site already appears for; a failure just hides the marks.
  useEffect(() => {
    setGscRows([]);
    if (!projectId) return undefined;
    const controller = new AbortController();
    fetchKeywords("all", { projectId, scope: "gsc", sort: "impressions", limit: 100, signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setGscRows(Array.isArray(data?.rows) ? data.rows : []); })
      .catch(() => {});
    return () => controller.abort();
  }, [projectId]);

  // Opening the page, or switching project in the top bar, restores that
  // project's last saved suggestions from the database (or clears the page).
  useEffect(() => {
    let cancelled = false;
    generateStartedRef.current = false;
    setResults(null);
    setKeyword("");
    setError("");
    setIsLoading(false);
    setProgress(0);
    (async () => {
      try {
        const response = await fetch(`/api/keywords/suggest-search?project_id=${encodeURIComponent(projectId)}`);
        const data = await response.json().catch(() => ({}));
        if (cancelled || generateStartedRef.current || !response.ok || !data.found) return;
        setKeyword(data.keyword || "");
        if (AUTOCOMPLETE_REGIONS.some((item) => item.gl === data.region_code)) setRegionCode(data.region_code);
        setResults({ suggestions: data.suggestions || [], letters: data.letters || {}, numbers: data.numbers || {} });
      } catch {
        // Nothing saved for this project yet; the page simply starts empty.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const region = AUTOCOMPLETE_REGIONS.find((item) => item.gl === regionCode) || AUTOCOMPLETE_REGIONS[0];
  const baseGscMatches = useMemo(() => matchGscKeywords(results?.suggestions, gscRows), [results, gscRows]);
  const allKeywords = useMemo(() => {
    if (!results) return [];
    return uniqueKeywords([
      ...results.suggestions,
      ...Object.values(results.letters).flat(),
      ...Object.values(results.numbers).flat(),
    ]);
  }, [results]);

  async function handleGenerate() {
    const seed = keyword.trim();
    if (!seed) return;

    const searchProjectId = projectId;
    generateStartedRef.current = true;
    setIsLoading(true);
    setProgress(0);
    setError("");
    setResults(null);

    try {
      const base = await fetchAutocomplete(seed, region);
      const letterTasks = ALPHABET.map((letter) => ({
        key: letter.toUpperCase(),
        query: `${seed} ${letter}`,
        region,
      }));
      const numberTasks = NUMBERS.map((number) => ({
        key: number,
        query: `${seed} ${number}`,
        region,
      }));
      const fetched = await fetchAutocompleteBatch([...letterTasks, ...numberTasks], {
        batchSize: 4,
        onProgress: setProgress,
      });

      const generated = {
        suggestions: base,
        letters: Object.fromEntries(ALPHABET.map((letter) => [letter.toUpperCase(), fetched[letter.toUpperCase()] || []])),
        numbers: Object.fromEntries(NUMBERS.map((number) => [number, fetched[number] || []])),
      };

      // Save to the database, then show what was saved. If saving fails the
      // generated suggestions are still shown.
      let shown = generated;
      try {
        const saveResponse = await fetch("/api/keywords/suggest-search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project_id: searchProjectId, keyword: seed, region_code: region.gl, ...generated }),
        });
        const saved = await saveResponse.json().catch(() => ({}));
        if (saveResponse.ok && saved.saved) {
          shown = { suggestions: saved.suggestions, letters: saved.letters, numbers: saved.numbers };
        }
      } catch {
        // Keep the generated suggestions.
      }

      // The project was switched while this ran; it is saved under its own project.
      if (projectIdRef.current !== searchProjectId) return;
      setResults(shown);
    } catch (err) {
      if (projectIdRef.current === searchProjectId) setError(err?.message || "Could not fetch keyword suggestions");
    } finally {
      if (projectIdRef.current === searchProjectId) {
        setIsLoading(false);
        setProgress(100);
      }
    }
  }

  async function copyKeywords(key, keywords) {
    await navigator.clipboard.writeText(keywords.join("\n"));
    setCopied(key);
    setTimeout(() => setCopied(""), 1600);
  }

  function exportCsv() {
    if (!allKeywords.length) return;
    downloadCsv(`${keyword.trim().replace(/\s+/g, "-") || "keyword"}-suggestions.csv`, [
      ["Keyword"],
      ...allKeywords.map((item) => [item]),
    ]);
  }

  return (
    <div className="keyword-suggest-page space-y-5">
      <div className="kw-hero">
        <div className="kw-title-row">
          <span className="edf-tile">
            <Search className="h-5 w-5" />
          </span>
          <div>
            <h1 className="kw-title font-display">Suggest Keywords</h1>
            <p className="kw-description">Generate live A-Z and 0-9 keyword variations from Google autocomplete.</p>
          </div>
        </div>
      </div>

      <div className="kw-panel">
        <div className="kw-fields kw-fields-2">
          <div>
            <label className="kw-label">Base Keyword</label>
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !isLoading && handleGenerate()}
              className="kw-input mt-1.5"
              placeholder="Enter your seed keyword, e.g. pakistan"
            />
          </div>
          <div>
            <label className="kw-label">Country</label>
            <div className="kw-select-shell">
              <Globe className="h-4 w-4" />
              <select
                value={regionCode}
                onChange={(e) => setRegionCode(e.target.value)}
                className="kw-bare-select"
              >
                {AUTOCOMPLETE_REGIONS.map((item) => (
                  <option key={item.gl} value={item.gl}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="kw-actions">
          <div className="kw-actions-left">
            <button
              onClick={() => copyKeywords("all", allKeywords)}
              disabled={!allKeywords.length}
              className="ui-button kw-export-button"
            >
              {copied === "all" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              Copy All
            </button>
            <button
              onClick={exportCsv}
              disabled={!allKeywords.length}
              className="ui-button kw-export-button"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          </div>
          <button
            onClick={handleGenerate}
            disabled={isLoading || !keyword.trim()}
            className="ui-button ui-button-primary kw-search-button"
          >
            {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {isLoading ? `Fetching ${progress}%` : "Generate Suggestions"}
          </button>
        </div>

        {isLoading && (
          <div className="kw-progress">
            <div className="kw-progress-fill" style={{ width: `${progress}%` }} />
          </div>
        )}
        {error && <div className="app-alert app-alert-error mt-3">{error}</div>}
      </div>

      {!results ? (
        <div className="kw-results app-empty-state kw-empty">
          <span className="kw-empty-icon">
            <Search className="h-5 w-5" />
          </span>
          <h3 className="kw-empty-title">How It Works</h3>
          <p className="kw-empty-body">
            Enter a seed keyword and PGC will fetch Google autocomplete suggestions for the base term, A-Z variations, and 0-9 variations.
          </p>
        </div>
      ) : (
        <>
          <p className="text-xs text-white/50">
            <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-300">Suggestions (Google Autocomplete) — not Search Console data</span>
          </p>
          <KeywordGroup
            gscMatches={baseGscMatches}
            accent="emerald"
            copied={copied}
            isOpen={showSuggestions}
            keywords={results.suggestions}
            label={`Suggested Keywords (${results.suggestions.length})`}
            onCopy={() => copyKeywords("base", results.suggestions)}
            onToggle={() => setShowSuggestions((value) => !value)}
          />

          <VariationGrid
            accent="emerald"
            copied={copied}
            groups={results.letters}
            isOpen={showLetters}
            onCopy={copyKeywords}
            onToggle={() => setShowLetters((value) => !value)}
            title="A-Z Letter Variations"
          />

          <VariationGrid
            accent="amber"
            copied={copied}
            groups={results.numbers}
            isOpen={showNumbers}
            onCopy={copyKeywords}
            onToggle={() => setShowNumbers((value) => !value)}
            title="0-9 Number Variations"
          />
        </>
      )}
    </div>
  );
}

function KeywordGroup({ gscMatches, accent, copied, isOpen, keywords, label, onCopy, onToggle }) {
  const accentClass = accent === "emerald" ? "is-success" : "is-warning";
  return (
    <div className={`kw-group ${accentClass}`}>
      <div className="flex items-center justify-between p-4">
        <button onClick={onToggle} className="kw-group-toggle">
          <Search className="kw-group-icon h-4 w-4" />
          <span className="kw-group-title">{label}</span>
        </button>
        <div className="flex items-center gap-2">
          <button onClick={onCopy} className="kw-icon-button">
            {copied === "base" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
          <button onClick={onToggle} className="kw-chevron-button" aria-label={isOpen ? "Collapse" : "Expand"}>
            {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>
      {isOpen && (
        <div className="kw-group-body">
          {keywords.map((item) => (
            <div key={item} className="kw-group-item">
              {item}<InGscBadge row={gscMatches?.get(normalizeKeyword(item))} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function VariationGrid({ accent, copied, groups, isOpen, onCopy, onToggle, title }) {
  const headerClass = accent === "emerald" ? "is-success" : "is-warning";
  return (
    <div className="kw-variation">
      <button onClick={onToggle} className="kw-variation-toggle">
        <h3 className="kw-group-title">{title}</h3>
        {isOpen ? <ChevronUp className="kw-chevron h-4 w-4" /> : <ChevronDown className="kw-chevron h-4 w-4" />}
      </button>
      {isOpen && (
        <div className="kw-variation-grid">
          {Object.entries(groups).map(([key, keywords]) => (
            <div key={key} className="kw-var-card">
              <div className={`kw-var-head ${headerClass}`}>
                <span className="text-xs font-bold">+{key}</span>
                <button onClick={() => onCopy(key, keywords)} className="kw-icon-button kw-icon-button-sm">
                  {copied === key ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
              <div className="max-h-[200px] space-y-1 overflow-y-auto px-3 py-2">
                {keywords.length ? (
                  keywords.map((item) => (
                    <div key={item} className="kw-var-item" title={item}>
                      {item}
                    </div>
                  ))
                ) : (
                  <div className="text-[11px] text-white/20">No suggestions</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
