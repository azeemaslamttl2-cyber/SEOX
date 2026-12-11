// Auto-Suggest step: who / what / where... suggestions, grouped. Ticked ones go into the article prompt with the other
// selected keywords. The results live in the article's saved state.
import { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircleQuestion, RefreshCw } from "lucide-react";
import { fetchQuestionSuggestions, savedSuggestionsFor } from "../../lib/writerQuestionKeywords.js";
import { questionSections } from "../../lib/writerKeywordEngine.js";
import { KeywordRow } from "./KeywordCollectionBar.jsx";

export default function QuestionKeywordsPanel({ keyword, country, projectId, value, onChange, collection, filter, isChecked, onToggle, kdFor, onRetryKd }) {
  const seed = String(keyword || "").trim();
  const current = value?.keyword && value.keyword.toLowerCase() === seed.toLowerCase() ? value : null;
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const aliveRef = useRef(true);
  const triedRef = useRef("");

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const load = async ({ useSaved }) => {
    if (!seed || loading) return;
    setLoading(true);
    setProgress(0);
    setError("");
    try {
      const results = (useSaved && await savedSuggestionsFor(projectId, seed))
        || await fetchQuestionSuggestions(seed, country, { onProgress: (p) => aliveRef.current && setProgress(p) });
      if (!aliveRef.current) return;
      onChange({ keyword: seed, country, results });
    } catch (err) {
      if (aliveRef.current) setError(err?.message || "Could not fetch keyword suggestions.");
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  };

  // Loads by itself the first time this step is opened for a keyword, like the A-Z suggestions.
  useEffect(() => {
    if (!seed || current || loading || triedRef.current === seed) return undefined;
    const timer = setTimeout(() => { triedRef.current = seed; load({ useSaved: true }); }, 400);
    return () => clearTimeout(timer);
  }, [seed, current]); // eslint-disable-line react-hooks/exhaustive-deps

  // The same canonical records every other list uses: one keyword, one place, filtered by the step's filters.
  const sections = current ? questionSections(collection, filter) : [];
  const total = sections.reduce((sum, section) => sum + section.groups.reduce((n, group) => n + group.records.length, 0), 0);

  return (
    <div className="ctool-card">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
        <h3 className="text-lg font-semibold text-white flex items-center gap-2">
          <MessageCircleQuestion className="w-5 h-5 text-brand-500" />
          Question and Related Keywords {total > 0 && <span className="text-sm text-white/50">({total})</span>}
        </h3>
        <button type="button" className="ui-button ui-button-secondary" onClick={() => load({ useSaved: false })} disabled={!seed || loading}>
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          {loading ? `Fetching ${progress}%` : current ? "Fetch again" : "Fetch suggestions"}
        </button>
      </div>
      <p className="text-sm text-white/50 mb-4">
        Google autocomplete for “{seed || "your keyword"}”. Each appears once, in the section it fits. Tick the ones to include; only ticked, relevant keywords reach the article prompt.
      </p>
      {error && <div className="app-alert app-alert-error mb-3" role="alert"><span>{error}</span></div>}
      {!seed && <p className="text-sm text-white/40">Enter the main keyword first.</p>}
      {current && total === 0 && !loading && <p className="text-sm text-white/40">No keywords match the current filters (Google may also have returned nothing for this keyword).</p>}

      {sections.map((section) => (
        <div key={section.label} className="mb-4">
          <div className="text-sm font-semibold text-white mb-2">{section.label}</div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {section.groups.map((group) => (
              <div key={group.name} className="rounded-xl border border-white/10 bg-white/[0.02]">
                <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
                  <span className="text-sm font-semibold text-white/80">{group.name}</span>
                  <span className="text-xs text-brand-500">{group.records.length} {group.records.length === 1 ? "keyword" : "keywords"}</span>
                </div>
                <div className="max-h-64 overflow-y-auto px-3 py-2 space-y-1.5">
                  {group.records.map((record) => (
                    <KeywordRow key={record.id} record={record} isChecked={isChecked(record.keyword)} onToggle={onToggle} className="text-xs text-white/70" kd={kdFor?.(record.keyword)} onRetryKd={() => onRetryKd?.(record.keyword)} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
