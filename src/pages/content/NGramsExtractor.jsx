import { useState } from "react";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../../components/Pager.jsx";
import { useContentModule } from "../../hooks/useContentModule.js";
import ContentSaveStatus from "../../components/content/ContentSaveStatus.jsx";
import EngineNote from "../../components/content/EngineNote.jsx";
import { fetchNlpTool } from "../../lib/entityIntelligenceClient.js";
import { Hash, Globe, Type, Layers, Sparkles, Loader2 } from "lucide-react";
import { ngramsData } from "../../data/contentData.js";
import { unavailableMessage } from "../../lib/contentTools.js";
import { generateUniqueNgramsDeepSeek } from "../../lib/deepseekContent.js";
import { buildUniqueSeed, extractContentNgrams } from "../../lib/ngramsService.js";
import ProcessingStatus from "../../components/content/ProcessingStatus.jsx";

export default function NGramsExtractor() {
  const d = ngramsData;
  const [mode, setMode] = useState("url");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("unigrams");
  const [uniqueResults, setUniqueResults] = useState([]);
  const [uniqueLoading, setUniqueLoading] = useState(false);
  const [uniqueError, setUniqueError] = useState("");
  const [engineNote, setEngineNote] = useState("");
  const persist = useContentModule({ module: "ngrams", data: { mode, url, text, results, activeTab, uniqueResults, engineNote }, restore: (saved) => { setEngineNote(saved?.engineNote ?? ""); setMode(saved?.mode ?? "url"); setUrl(saved?.url ?? ""); setText(saved?.text ?? ""); setResults(saved?.results ?? null); setActiveTab(saved?.activeTab ?? "unigrams"); setUniqueResults(saved?.uniqueResults ?? []); setUniqueError(""); }, generating: loading || uniqueLoading, keep: ["results", "uniqueResults"] });

  async function handleExtract() {
    if (loading) return;
    setLoading(true);
    try {
      const nlp = await fetchNlpTool("ngrams", { mode, text, url });
      if (nlp) { setResults(nlp.data); setEngineNote(`Extracted with ${[nlp.libraries.spacy && "spaCy", nlp.libraries.nltk && "NLTK", nlp.libraries.huggingface && "Hugging Face NER"].filter(Boolean).join(" + ")} on the NLP service${nlp.corpus ? ` over ${nlp.corpus.suggestions} Google Autocomplete suggestions` : ""}`); return; }
      const result = await extractContentNgrams({ mode, text, url });
      setResults(result.ngrams);
      setEngineNote("Counted in the browser (the NLP service was unavailable)");
    } catch {
      setResults({ unigrams: [], bigrams: [], trigrams: [] });
    } finally {
      setLoading(false);
    }
  }

  async function handleGenerateUnique() {
    if (results?.unique?.length) { setUniqueResults(results.unique); setUniqueError(""); return; } // NLTK phrases that occur once in this text
    const seed = buildUniqueSeed({ text, url, ngrams: results });
    if (uniqueLoading || !seed.trim()) return;

    setUniqueLoading(true);
    setUniqueError("");
    try {
      setUniqueResults(await generateUniqueNgramsDeepSeek(seed));
    } catch (err) {
      setUniqueResults([]);
      setUniqueError(unavailableMessage(err.message || "the AI provider could not generate unique n-grams"));
    } finally {
      setUniqueLoading(false);
    }
  }

  const tabs = [
    { key: "unigrams", label: "1-gram" },
    { key: "bigrams", label: "2-gram" },
    { key: "trigrams", label: "3-gram" },
  ];

  const { rows: gramRows, pagerProps: gramPager } = usePagedList(results?.[activeTab] || [], { resetKey: `${activeTab}|${results?.[activeTab]?.length ?? 0}` });
  const { rows: uniqueRows, pagerProps: uniquePager } = usePagedList(uniqueResults || [], { resetKey: String(uniqueResults?.length ?? 0) });

  return (
    <div className="ctool-page space-y-6">
      <ContentSaveStatus persist={persist} />
      <EngineNote text={engineNote} />
      <div className="ctool-hero">
        <div className="ctool-hero-row">
          <div className="ctool-hero-icon">
            <Hash className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="ctool-title font-display">
              N-Grams Extractor
            </h1>
            <p className="ctool-subtitle">
              Extract, analyze, and optimize n-grams for semantic SEO and content relevance.
            </p>
          </div>
        </div>
      </div>

      <div className="ctool-card">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Globe className="ctool-card-icon h-4 w-4" />
            <span className="ctool-card-title">Source Content</span>
          </div>
          <div className="ctool-seg">
            <button
              onClick={() => setMode("url")}
              className={`ui-button transition ${
                mode === "url" ? "ctool-seg-btn active" : "ctool-seg-btn"
              }`}
            >
              <Globe className="h-3.5 w-3.5" /> URL Mode
            </button>
            <button
              onClick={() => setMode("text")}
              className={`ui-button transition ${
                mode === "text" ? "ctool-seg-btn active" : "ctool-seg-btn"
              }`}
            >
              <Type className="h-3.5 w-3.5" /> Text Mode
            </button>
          </div>
        </div>

        {mode === "url" ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="ctool-field flex-1">
              <Globe className="h-4 w-4 text-white/25" />
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="flex-1 bg-transparent text-sm text-white/80 placeholder:text-white/25 focus:outline-none"
                placeholder="https://example.com/article"
              />
            </div>
            <button
              onClick={handleExtract}
              disabled={loading}
              className="ui-button ui-button-primary"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Hash className="h-4 w-4" />} {loading ? "..." : "Extract"}
            </button>
          </div>
        ) : (
          <>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={6}
              className="ctool-textarea"
              placeholder="Paste your content here..."
            />
            <button
              onClick={handleExtract}
              disabled={loading}
              className="ui-button ui-button-primary mt-3"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Hash className="h-4 w-4" />} {loading ? "Extracting..." : "Extract"}
            </button>
          </>
        )}
      </div>

      {loading && (
        <ProcessingStatus
          title="Extracting n-grams..."
          detail={mode === "url" ? "Fetching the page and counting its word sequences." : "Counting the word sequences in your text."}
        />
      )}

      <div className="ctool-note">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <Sparkles className="ctool-card-icon h-5 w-5" />
            <div>
              <p className="text-sm font-bold text-slate-800">Generate Unique N-Grams</p>
              <p className="text-xs text-slate-600">Generate original, niche n-grams to make your content stand out and rank for specific queries.</p>
            </div>
          </div>
          <button
            onClick={handleGenerateUnique}
            disabled={uniqueLoading || !(text.trim() || url.trim() || results)}
            className="ui-button ctool-tool-btn"
          >
            {uniqueLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} {uniqueLoading ? "Generating..." : "Generate Unique"}
          </button>
        </div>
      </div>

      {uniqueLoading && (
        <ProcessingStatus
          title="Generating unique n-grams..."
          detail="Asking AI for uncommon phrases based on your content."
        />
      )}

      {(uniqueResults.length > 0 || uniqueError) && (
        <div className="ctool-card">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-800">
            <Sparkles className="ctool-card-icon h-4 w-4" /> AI Unique N-Grams
          </h3>
          {uniqueError && (
            <p className="app-alert app-alert-warning mb-3">
              {uniqueError}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {uniqueRows.map((item) => (
              <span key={item} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700">
                {item}
              </span>
            ))}
          </div>
          <Pager {...uniquePager} className="mt-3 border-t border-slate-100 pt-3" />
        </div>
      )}

      {results && (
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_6px_24px_-12px_rgba(17,24,39,0.18)]">
          <div className="flex flex-wrap items-center gap-4 border-b border-slate-200 px-5 py-3">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`transition ${
                  activeTab === tab.key ? "ctool-tab active" : "ctool-tab"
                }`}
              >
                {tab.label} <span className="text-[10px] text-slate-400">({results[tab.key].length})</span>
              </button>
            ))}
          </div>

          <div className="p-4">
            <div className="overflow-hidden rounded-xl border border-slate-200">
              <div className="grid grid-cols-[2fr_0.8fr_0.8fr] gap-3 bg-slate-50 px-4 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <span>N-Gram</span>
                <span>Count</span>
                <span>Density</span>
              </div>

              {gramRows.map((item, i) => (
                <div
                  key={i}
                  className={`grid grid-cols-[2fr_0.8fr_0.8fr] gap-3 px-4 py-2.5 text-sm ${
                    i < gramRows.length - 1 ? "border-b border-slate-100" : ""
                  }`}
                >
                  <span className="font-mono text-slate-700">{item.ngram}</span>
                  <span className="font-mono text-slate-600">{item.count}</span>
                  <span className="text-slate-600">{item.density}</span>
                </div>
              ))}
            </div>
            <Pager {...gramPager} className="mt-3" />
          </div>
        </div>
      )}
    </div>
  );
}
