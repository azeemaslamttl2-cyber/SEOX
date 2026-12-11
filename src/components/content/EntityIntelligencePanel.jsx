// Entities Generator, "Content (NLP)" mode: entities from the app's NLP service (spaCy + NLTK + Hugging Face NER),
// merged, categorised and ranked, with optional competitor comparison. All numbers come from the service result.
import { useMemo, useState } from "react";
import { Loader2, Download, RefreshCw, Sparkles, ScanSearch } from "lucide-react";
import Pager from "../Pager.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import { fetchEntityIntelligence, splitLines } from "../../lib/entityIntelligenceClient.js";
import { CATEGORIES } from "../../lib/entityCategories.js";
import { DECISION_FILTERS, SOURCE_FILTERS, allRows, entitiesCsv, filterEntities, relevanceText, sortEntities } from "../../lib/entityIntelligenceView.js";
import { downloadTextFile } from "../../lib/auditorExport.js";

const SELECT = "rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700";
const LIB_LABEL = { spacy: "spaCy", nltk: "NLTK", huggingface: "Hugging Face NER" };

function Stat({ label, value }) {
  return <div><div className="text-xl font-bold text-slate-800">{value}</div><div className="text-[11px] text-slate-500">{label}</div></div>;
}

export default function EntityIntelligencePanel({ inputs, setInputs, intel, setIntel, decisions, setDecisions, aiRows, setAiRows, onAiSuggest, onBusy }) {
  const [loading, setLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState("");
  const [filter, setFilter] = useState({ query: "", category: "all", source: "all", decision: "all", comparison: "all" });
  const [sort, setSort] = useState("relevance");
  const [selected, setSelected] = useState({});
  const set = (patch) => setInputs({ ...inputs, ...patch });

  const rows = useMemo(() => allRows(intel, aiRows), [intel, aiRows]);
  const shown = useMemo(() => sortEntities(filterEntities(rows, filter, decisions, intel), sort), [rows, filter, decisions, intel, sort]);
  const { rows: pageRows, pagerProps } = usePagedList(shown, { resetKey: JSON.stringify(filter) + sort });

  async function run() {
    if (loading) return;
    setLoading(true); onBusy?.(true); setError("");
    try {
      const data = await fetchEntityIntelligence({
        content: inputs.content, urls: splitLines(inputs.urls), competitors: splitLines(inputs.competitors), topic: inputs.topic, headings: splitLines(inputs.headings),
      });
      setIntel(data);
    } catch (err) { setError(err.message); }
    finally { setLoading(false); onBusy?.(false); }
  }

  async function suggest() {
    if (aiLoading || !inputs.topic.trim()) return;
    setAiLoading(true); setAiError("");
    try { setAiRows(await onAiSuggest(inputs.topic, rows)); }
    catch (err) { setAiError(err.message || "AI could not suggest entities."); }
    finally { setAiLoading(false); }
  }

  const decide = (keys, value) => setDecisions((current) => {
    const next = { ...current };
    for (const key of keys) { if (value) next[key] = value; else delete next[key]; }
    return next;
  });
  const chosen = Object.keys(selected).filter((k) => selected[k]);
  const canRun = !loading && (inputs.content.trim() || splitLines(inputs.urls).length);

  return (
    <div className="space-y-4">
      <div className="ctool-card space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs font-semibold text-slate-600">Main topic or keyword
            <input value={inputs.topic} onChange={(e) => set({ topic: e.target.value })} className="ctool-textarea mt-1 w-full" placeholder="e.g. solar panels price in pakistan" />
          </label>
          <label className="text-xs font-semibold text-slate-600">Your page URL(s) (optional)
            <input value={inputs.urls} onChange={(e) => set({ urls: e.target.value })} className="ctool-textarea mt-1 w-full" placeholder="https://example.com/page" />
          </label>
        </div>
        <label className="block text-xs font-semibold text-slate-600">Your content (paste text, outline or article)
          <textarea value={inputs.content} onChange={(e) => set({ content: e.target.value })} rows={6} className="ctool-textarea mt-1" placeholder="Paste the article or text to analyse..." />
        </label>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs font-semibold text-slate-600">Competitor URLs (optional, one per line, up to 5)
            <textarea value={inputs.competitors} onChange={(e) => set({ competitors: e.target.value })} rows={3} className="ctool-textarea mt-1" placeholder="https://competitor.com/page" />
          </label>
          <label className="text-xs font-semibold text-slate-600">Headings / outline (optional, one per line)
            <textarea value={inputs.headings} onChange={(e) => set({ headings: e.target.value })} rows={3} className="ctool-textarea mt-1" placeholder="Used as a relevance signal" />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={run} disabled={!canRun} className="ui-button ui-button-primary">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />} {loading ? "Analysing..." : intel ? "Refresh extraction" : "Extract entities"}
          </button>
          <button type="button" onClick={suggest} disabled={aiLoading || !inputs.topic.trim()} className="ui-button" title="Ask the active AI provider for related entities missing from the results. Shown as AI, never as verified NER.">
            {aiLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Add AI suggestions
          </button>
        </div>
        {error && <p className="app-alert app-alert-warning">{error}</p>}
        {aiError && <p className="app-alert app-alert-warning">{aiError}</p>}
      </div>

      {intel && (
        <>
          {intel.error && <p className="app-alert app-alert-warning">{intel.error}</p>}
          {intel.partial && (
            <p className="app-alert app-alert-warning">
              Partial extraction: {intel.status.pagesAnalysed} of {intel.status.pagesRequested} pages analysed
              {Object.entries(intel.status.libraries).filter(([, l]) => l.status !== "ok").map(([k, l]) => `; ${LIB_LABEL[k]} unavailable${l.reason ? ` (${l.reason})` : ""}`).join("")}.
            </p>
          )}
          {intel.fetchFailures?.length > 0 && <p className="app-alert app-alert-warning">Could not read: {intel.fetchFailures.map((f) => `${f.ref} (${f.error})`).join("; ")}</p>}
          {intel.overview && (
            <div className="ctool-card">
              <div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-3 lg:grid-cols-6">
                <Stat label="Entities found" value={intel.overview.total} />
                <Stat label="Unique entities" value={intel.overview.unique} />
                <Stat label="Named entities" value={intel.overview.named} />
                <Stat label="Semantic concepts" value={intel.overview.concepts} />
                <Stat label="Duplicates removed" value={intel.overview.duplicatesRemoved} />
                <Stat label="Need review" value={intel.overview.needsReview} />
              </div>
              <p className="mt-3 text-[11px] text-slate-500">
                Libraries: {Object.entries(intel.status.libraries).map(([k, l]) => `${LIB_LABEL[k]} ${l.status === "ok" ? `✓${l.version ? ` ${l.version}` : ""}${l.model ? ` (${l.model})` : ""}` : "unavailable"}`).join(" · ")}.
                {" "}Relevance is calculated from topic overlap, page coverage, frequency{inputs.headings.trim() ? " and headings" : ""}. Extracted {new Date(intel.extractedAt).toLocaleString()}.
              </p>
            </div>
          )}
          {intel.comparison && (
            <div className="ctool-card text-xs text-slate-600">
              <strong className="text-slate-800">Competitor comparison ({intel.comparison.competitorPages} page{intel.comparison.competitorPages === 1 ? "" : "s"}):</strong>{" "}
              {intel.comparison.common.length} shared with your content · {intel.comparison.missing.length} only in competitors · {intel.comparison.recommended.length} recommended (missing, relevant and covered by competitors) · {intel.comparison.currentOnly.length} only in your content.
              {" "}<button type="button" className="font-semibold text-brand-600 underline" onClick={() => setFilter({ ...filter, comparison: "recommended" })}>Show recommended</button>
              {filter.comparison !== "all" && <> · <button type="button" className="font-semibold text-brand-600 underline" onClick={() => setFilter({ ...filter, comparison: "all" })}>Show all</button></>}
            </div>
          )}
        </>
      )}

      {rows.length > 0 && (
        <div className="ctool-card space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input value={filter.query} onChange={(e) => setFilter({ ...filter, query: e.target.value })} placeholder="Search entities" aria-label="Search entities" className={`${SELECT} w-48`} />
            <select className={SELECT} value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })} aria-label="Category">
              <option value="all">All categories</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className={SELECT} value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value })} aria-label="Source">
              {SOURCE_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className={SELECT} value={filter.decision} onChange={(e) => setFilter({ ...filter, decision: e.target.value })} aria-label="Decision">
              {DECISION_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className={SELECT} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
              <option value="relevance">Sort: relevance</option><option value="frequency">Sort: frequency</option><option value="entity">Sort: name</option><option value="category">Sort: category</option>
            </select>
            <span className="text-xs text-slate-500">{shown.length} of {rows.length}</span>
            <button type="button" className="ui-button ctool-tool-btn ml-auto" onClick={() => downloadTextFile("entities.csv", entitiesCsv(shown, decisions))}><Download className="h-3 w-3" /> Export CSV</button>
          </div>
          {chosen.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              {chosen.length} selected
              <button type="button" className="ui-button ub-mini-button" onClick={() => decide(chosen, "include")}>Include</button>
              <button type="button" className="ui-button ub-mini-button" onClick={() => decide(chosen, "exclude")}>Exclude</button>
              <button type="button" className="ui-button ub-mini-button" onClick={() => setSelected({})}>Clear</button>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="px-2 py-2"><input type="checkbox" aria-label="Select page" checked={pageRows.length > 0 && pageRows.every((r) => selected[r.key])} onChange={(e) => setSelected((cur) => ({ ...cur, ...Object.fromEntries(pageRows.map((r) => [r.key, e.target.checked])) }))} /></th>
                  <th className="px-2 py-2">Entity</th><th className="px-2 py-2">Category</th><th className="px-2 py-2">Frequency</th><th className="px-2 py-2">Relevance</th><th className="px-2 py-2">Extraction source</th><th className="px-2 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.key} className={`border-b border-slate-100 align-top ${decisions[row.key] === "exclude" ? "opacity-50" : ""}`} title={row.context ? `Context: ${row.context}` : undefined}>
                    <td className="px-2 py-2"><input type="checkbox" aria-label={`Select ${row.display}`} checked={Boolean(selected[row.key])} onChange={(e) => setSelected((cur) => ({ ...cur, [row.key]: e.target.checked }))} /></td>
                    <td className="px-2 py-2 font-semibold text-slate-800">
                      {row.display}
                      {row.needsReview && <span className="ml-1.5 rounded bg-amber-500/15 px-1 text-[9px] font-semibold text-amber-600">Review</span>}
                      {row.coverage && !row.coverage.current && row.coverage.competitors > 0 && <span className="ml-1.5 rounded bg-sky-500/15 px-1 text-[9px] font-semibold text-sky-600">Missing from your content</span>}
                      {row.context && <div className="mt-0.5 max-w-md truncate text-[10px] font-normal text-slate-400">{row.context}</div>}
                    </td>
                    <td className="px-2 py-2 text-slate-600">{row.category}{row.nerType && row.nerType !== row.category ? <div className="text-[10px] text-slate-400">{row.nerType}</div> : null}</td>
                    <td className="px-2 py-2 text-slate-600">{row.ai ? "-" : row.frequency}</td>
                    <td className="px-2 py-2 text-slate-600" title={row.relevanceSignals ? Object.entries(row.relevanceSignals).map(([k, v]) => `${k}: ${v}`).join(", ") : "Not measured"}>{relevanceText(row)}</td>
                    <td className="px-2 py-2 text-slate-600">{row.sources.join(" + ")}{row.ai && <div className="text-[10px] text-amber-600">AI suggestion, not verified</div>}{row.confidence != null && <div className="text-[10px] text-slate-400">model confidence {row.confidence}</div>}</td>
                    <td className="px-2 py-2">
                      <div className="flex gap-1">
                        <button type="button" className={`ui-button ub-mini-button ${decisions[row.key] === "include" ? "ui-button-primary" : ""}`} onClick={() => decide([row.key], decisions[row.key] === "include" ? null : "include")}>Include</button>
                        <button type="button" className={`ui-button ub-mini-button ${decisions[row.key] === "exclude" ? "ui-button-primary" : ""}`} onClick={() => decide([row.key], decisions[row.key] === "exclude" ? null : "exclude")}>Exclude</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager {...pagerProps} />
        </div>
      )}
    </div>
  );
}
