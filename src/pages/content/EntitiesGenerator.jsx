import { useState } from "react";
import { useContentModule } from "../../hooks/useContentModule.js";
import ContentSaveStatus from "../../components/content/ContentSaveStatus.jsx";
import { Sparkles, Upload, Trash2, Loader2 } from "lucide-react";
import { entitiesGeneratorData } from "../../data/contentData.js";
import { generateEntityGroups } from "../../lib/entitiesGeneratorService.js";
import EntityIntelligencePanel from "../../components/content/EntityIntelligencePanel.jsx";
import { fetchKeywordEntityGroups } from "../../lib/entityIntelligenceClient.js";
import { normalizeKeywordsInput } from "../../lib/entitiesGeneratorService.js";
import { normalizeEntity } from "../../lib/entityIntelligenceKey.js";
import ProcessingStatus from "../../components/content/ProcessingStatus.jsx";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { unavailableMessage } from "../../lib/contentTools.js";
import PagedItems from "../../components/PagedItems.jsx";

const EMPTY_INPUTS = { topic: "", urls: "", content: "", competitors: "", headings: "" };

// AI suggestions for the Content mode: the same AI generator the keywords mode uses, returned as rows labelled "AI".
async function suggestWithAi(topic, existingRows) {
  const result = await generateEntityGroups({ keywords: topic });
  if (!result.ai.applied) throw new Error(result.ai.reason || "AI could not suggest entities.");
  const known = new Set(existingRows.map((row) => row.key));
  const out = [];
  for (const group of result.groups) {
    for (const entity of group.entities) {
      const key = normalizeEntity(entity);
      if (!key || known.has(key)) continue;
      known.add(key);
      out.push({ key, display: entity, category: "Related Semantic", kind: "ai", ai: true, sources: ["AI"], variants: [], frequency: 0, relevance: null, needsReview: true });
    }
  }
  return out;
}

export default function EntitiesGenerator() {
  const d = entitiesGeneratorData;
  const [keywords, setKeywords] = useState("");
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // "keywords" = the original AI generator; "content" = NLP extraction (spaCy + NLTK + Hugging Face) from text or URLs
  const [engineNote, setEngineNote] = useState("");
  const [mode, setMode] = useState("keywords");
  const [inputs, setInputs] = useState(EMPTY_INPUTS);
  const [intel, setIntel] = useState(null);
  const [decisions, setDecisions] = useState({});
  const [aiRows, setAiRows] = useState([]);
  const [intelBusy, setIntelBusy] = useState(false);
  const persist = useContentModule({ module: "entities-generator", data: { keywords, results, engineNote, mode, inputs, intel, decisions, aiRows }, restore: (saved) => { setKeywords(saved?.keywords ?? ""); setResults(saved?.results ?? null); setError(""); setMode(saved?.mode ?? "keywords"); setEngineNote(saved?.engineNote ?? ""); setInputs(saved?.inputs ?? EMPTY_INPUTS); setIntel(saved?.intel ?? null); setDecisions(saved?.decisions ?? {}); setAiRows(saved?.aiRows ?? []); }, generating: loading || intelBusy, keep: ["results", "intel"] });

  async function handleGenerate() {
    if (loading || !keywords.trim()) return;
    setLoading(true);
    setError("");
    try {
      // NLP first (spaCy + NLTK + Hugging Face over Google Autocomplete suggestions): no AI provider, no credits.
      // The AI generator below is only the fallback when the NLP route has nothing to offer.
      let nlp = null;
      try { nlp = await fetchKeywordEntityGroups(normalizeKeywordsInput(keywords).keywords); } catch { nlp = null; }
      if (nlp) {
        setResults(nlp.groups);
        setEngineNote(nlp.basis);
        return;
      }
      const result = await generateEntityGroups({ keywords });
      if (!result.available) {
        setResults([]);
        setEngineNote("");
        setError(unavailableMessage(result.reason));
        return;
      }
      setResults(result.groups);
      setEngineNote("Engine: active AI provider (AI-generated; the NLP service had no result)");
    } catch (err) {
      setResults([]);
      setError(unavailableMessage(err.message || "the AI provider could not generate entities"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="ctool-page space-y-6">
      <ContentSaveStatus persist={persist} />
      <div className="ctool-hero">
        <div className="ctool-hero-row">
          <div className="ctool-hero-icon">
            <Sparkles className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="ctool-title font-display">
              Entities Generator
            </h1>
            <p className="ctool-subtitle">
              Generate SEO entities for your keywords using AI-driven topic clustering and entity discovery.
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Entities Generator mode">
        {[["keywords", "Keywords (AI)"], ["content", "Content (NLP: spaCy + NLTK + Hugging Face)"]].map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={mode === key} onClick={() => setMode(key)} className={`ui-button ctool-tool-btn ${mode === key ? "ui-button-primary" : ""}`}>{label}</button>
        ))}
      </div>

      {mode === "content" ? (
        <EntityIntelligencePanel
          inputs={inputs} setInputs={setInputs} intel={intel} setIntel={setIntel} decisions={decisions} setDecisions={setDecisions}
          aiRows={aiRows} setAiRows={setAiRows} onAiSuggest={suggestWithAi} onBusy={setIntelBusy}
        />
      ) : (
        <>
      <div className="ctool-card">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="ctool-card-icon h-4 w-4" />
            <span className="ctool-card-title">Keywords</span>
          </div>
          <div className="flex items-center gap-2">
            <button className="ui-button ctool-tool-btn">
              <Upload className="h-3 w-3" /> Upload
            </button>
            <button
              onClick={() => setKeywords("")}
              className="ui-button ctool-tool-btn"
            >
              <Trash2 className="h-3 w-3" /> Clear
            </button>
          </div>
        </div>

        <textarea
          value={keywords}
          onChange={(e) => setKeywords(e.target.value)}
          rows={6}
          className="ctool-textarea"
          placeholder={"Enter keywords separated by comma or newline...\n\nexample:\nseo tools\nkeyword research\ncontent optimization"}
        />

        <button
          onClick={handleGenerate}
          disabled={loading || !keywords.trim()}
          className="ui-button ui-button-primary mt-4 w-full"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {loading ? "Generating..." : "Generate Entities"}
        </button>

        {error && (
          <p className="app-alert app-alert-warning mt-3">
            {error}
          </p>
        )}
      </div>

      {loading && (
        <ProcessingStatus
          title="Generating entities..."
          detail="Analysing each keyword with spaCy, NLTK and Hugging Face (AI only if that has no result)."
        />
      )}

      <div className="ctool-note">
        <p className="text-xs leading-relaxed text-slate-600">
          <span className="ctool-note-lead">Entities Generator:</span> Enter keywords separated by comma or newline, or upload a text file. AI will generate related entities for each keyword that you should mention in your content for better SEO.
        </p>
      </div>

      {!results && !loading && (
        <div className="ctool-empty">
          <div className="ctool-empty-icon">
            <Sparkles className="h-6 w-6" />
          </div>
          <h3 className="ctool-empty-title">Generate related entities</h3>
          <p className="ctool-empty-text">
            Add a few keywords to uncover the entities worth targeting in your SEO content.
          </p>
        </div>
      )}

      {results && (
        <div className="space-y-4">
          <PagedItems items={results} className="mt-1">{(pageGroups) => pageGroups.map((group, i) => (
            <div key={i} className="ctool-card">
              <h4 className="mb-3 ctool-card-title">
                <span className="ctool-group-keyword">"{group.keyword}"</span> — Related Entities
              </h4>
              {i === 0 && engineNote && <p className="mb-2 text-[11px] text-slate-500">{engineNote}</p>}
              <div className="flex flex-wrap gap-2">
                {group.entities.map((entity, j) => (
                  <span
                    key={j}
                    className="ctool-chip"
                  >
                    {entity}
                  </span>
                ))}
              </div>
            </div>
          ))}</PagedItems>
        </div>
      )}
        </>
      )}
    </div>
  );
}
