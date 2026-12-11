import { useState } from "react";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../../components/Pager.jsx";
import { useContentModule } from "../../hooks/useContentModule.js";
import ContentSaveStatus from "../../components/content/ContentSaveStatus.jsx";
import EngineNote from "../../components/content/EngineNote.jsx";
import { fetchNlpTool } from "../../lib/entityIntelligenceClient.js";
import { Sparkles, Lightbulb, Loader2 } from "lucide-react";
import { uniqueNgramsData } from "../../data/contentData.js";
import { generateUniqueNgramPhrases } from "../../lib/uniqueNgramsService.js";
import ProcessingStatus from "../../components/content/ProcessingStatus.jsx";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { unavailableMessage } from "../../lib/contentTools.js";

export default function UniqueNGrams() {
  const d = uniqueNgramsData;
  const [topic, setTopic] = useState("");
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [engineNote, setEngineNote] = useState("");
  const [source, setSource] = useState(null); // "nlp" (measured on the NLP service) | "ai" | null
  const [updatedAt, setUpdatedAt] = useState(null);
  const persist = useContentModule({ module: "unique-ngrams", data: { topic, results, engineNote }, restore: (saved) => { setEngineNote(saved?.engineNote ?? ""); setTopic(saved?.topic ?? ""); setResults(saved?.results ?? null); setError(""); }, generating: loading });

  async function handleGenerate() {
    if (loading || !topic.trim()) return;
    setLoading(true);
    setError("");
    try {
      const nlp = await fetchNlpTool("unique-ngrams", { topic });
      if (nlp) { setSource("nlp"); setUpdatedAt(new Date()); setResults(nlp.data); setEngineNote(`Extracted with ${[nlp.libraries.spacy && "spaCy", nlp.libraries.nltk && "NLTK", nlp.libraries.huggingface && "Hugging Face NER"].filter(Boolean).join(" + ")} on the NLP service${nlp.corpus ? ` over ${nlp.corpus.suggestions} Google Autocomplete suggestions` : ""}`); return; }
      const result = await generateUniqueNgramPhrases({ topic });
      if (!result.available) {
        setResults(null);
        setSource(null);
        setEngineNote("");
        setError(unavailableMessage(result.reason));
        return;
      }
      setResults(result.ngrams);
      setSource("ai");
      setUpdatedAt(new Date());
      setEngineNote("Engine: active AI provider (the NLP service had no result)");
    } catch (err) {
      setResults(null);
      setError(unavailableMessage(err.message || "the AI provider could not generate n-grams"));
    } finally {
      setLoading(false);
    }
  }

  const { rows: pageRows, pagerProps } = usePagedList(results || [], { resetKey: String(results?.length ?? 0) });

  return (
    <div className="ctool-page space-y-6">
      <ContentSaveStatus persist={persist} />
      <EngineNote text={engineNote} />
      <div className="ctool-hero">
        <div className="ctool-hero-row">
          <div className="ctool-hero-icon">
            <Sparkles className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="ctool-title font-display">
              Unique N-Grams
            </h1>
            <p className="ctool-subtitle">
              Find multi-word phrases that appear only once in the text or suggestions analysed in this run, or ask the AI for uncommon phrase ideas. Uniqueness is not measured against any wider corpus.
            </p>
          </div>
        </div>
      </div>

      <div className="ctool-card">
        <div className="mb-3 flex items-center gap-2">
          <Sparkles className="ctool-card-icon h-4 w-4" />
          <span className="ctool-card-title">Topic</span>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleGenerate()}
            className="ctool-input flex-1"
            placeholder="Enter a topic (e.g., hot water benefits, laptop maintenance)"
          />
          <button
            onClick={handleGenerate}
            disabled={loading}
            className="ui-button ui-button-primary"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {loading ? "Generating..." : "Generate"}
          </button>
        </div>

        {error && (
          <p className="app-alert app-alert-warning mt-3">
            {error}
          </p>
        )}
      </div>

      {loading && (
        <ProcessingStatus
          title="Generating unique n-grams..."
          detail="Looking for uncommon word sequences for your topic."
        />
      )}

      {loading && !results ? null : !results ? (
        <div className="ctool-empty">
          <div className="ctool-empty-icon">
            <Sparkles className="h-6 w-6" />
          </div>
          <h3 className="ctool-empty-title">Generate Unique N-Grams</h3>
          <p className="ctool-empty-text">
            Enter a topic. With the NLP service, "unique" means a phrase seen only once in the analysed suggestions of this run. Without it, the AI proposes uncommon phrases (not verified as rare). If neither works, nothing is shown.
          </p>

          <div className="ctool-note mt-4 mx-auto max-w-lg text-left">
            <p className="text-[11px] text-slate-700">
              <span className="ctool-note-lead mr-1">Example</span>
              Phrases are candidates for sub-headings or examples. No ranking or competition claim is made.
            </p>
          </div>

          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {d.exampleTopics.map((t) => (
              <button
                key={t}
                onClick={() => setTopic(t)}
                className="ctool-chip"
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-[0_6px_24px_-12px_rgba(17,24,39,0.18)]">
          <div className="mb-4 flex items-center gap-3">
            <div className="ctool-empty-icon h-9 w-9">
              <Lightbulb className="ctool-card-icon h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-800">Single-occurrence phrases</h3>
              <p className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">{results.length} items
                {source === "nlp" ? <ProvenanceBadge status="CALCULATED" title="Counted on the NLP service: phrases that occur once in the analysed suggestions of this run." /> : <ProvenanceBadge status="AI_GENERATED" />}
                {updatedAt && <span>Updated {updatedAt.toLocaleString()}</span>}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {pageRows.map((ngram, i) => (
              <button
                key={i}
                className="ctool-chip ctool-chip-btn"
                title={ngram}
              >
                <span>{ngram}</span>
              </button>
            ))}
          </div>
          <Pager {...pagerProps} className="mt-3 border-t border-slate-100 pt-3" />
        </div>
      )}
    </div>
  );
}
