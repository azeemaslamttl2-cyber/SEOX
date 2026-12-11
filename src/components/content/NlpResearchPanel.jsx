import { useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, Download, Loader2, RefreshCw, Search } from "lucide-react";
import { NLP_STATUS, filterRows, toCsv } from "../../lib/writerNlp.js";
import { KdBadge } from "./KeywordCollectionBar.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../Pager.jsx";

/**
 * The real NLP results behind one Content Writer step (Entities, N-Grams, NLP Keywords, Skip-Grams, Auto-Suggest).
 *
 * Every number here is a count or a calculation over the competitor text returned by the server (spaCy, NLTK,
 * Hugging Face). The panel says where it came from, which models ran, and when; it never shows a figure it does not have
 * (search volume and keyword difficulty are shown as "-" because NLP cannot produce them).
 *
 * Ticking a row includes it in the article requirements and the Mega Prompt; unticking excludes it, using the same
 * exclusion sets the step's chips already use, so both views always agree.
 */

const KINDS = {
  entities: {
    title: "Competitor entities (NLP)", noun: "entities", textKey: "entity", typeKey: "type", typeLabel: "All types", category: "competitorEntities",
    columns: [
      { key: "entity", label: "Entity" }, { key: "type", label: "Type" }, { key: "frequency", label: "Frequency", num: true },
      { key: "pages", label: "Pages", num: true, value: (r, t) => `${r.pages}/${t}` }, { key: "confidence", label: "Confidence", num: true, value: (r) => (r.confidence === null || r.confidence === undefined ? "-" : `${Math.round(r.confidence * 100)}%`) },
      { key: "method", label: "Method" }, { key: "relevance", label: "Relevance", num: true },
    ],
  },
  ngrams: {
    title: "Competitor n-grams (NLTK)", noun: "n-grams", textKey: "phrase", typeKey: "type", typeLabel: "All sizes", category: "competitorNgrams",
    selectable: (r) => r.n >= 2,
    columns: [
      { key: "phrase", label: "N-gram" }, { key: "type", label: "Type" }, { key: "frequency", label: "Frequency", num: true },
      { key: "coverage", label: "Competitor coverage", num: true, value: (r) => `${r.coverage}%` }, { key: "relevance", label: "Relevance", num: true },
    ],
  },
  keywords: {
    title: "NLP keywords (spaCy + NLTK)", noun: "keywords", textKey: "keyword", typeKey: "pos", typeLabel: "All categories", category: "nlpKeywords",
    columns: [
      { key: "keyword", label: "Keyword" }, { key: "pos", label: "Category (POS)" }, { key: "frequency", label: "Frequency", num: true },
      { key: "pages", label: "Pages", num: true, value: (r, t) => `${r.pages}/${t}` }, { key: "relevance", label: "Relevance", num: true }, { key: "source", label: "Source" },
    ],
  },
  skipGrams: {
    title: "Skip-gram words (NLTK)", noun: "skip-grams", textKey: "phrase", typeKey: null, category: "skipGrams",
    columns: [
      { key: "phrase", label: "Skip-gram" }, { key: "frequency", label: "Frequency", num: true },
      { key: "pages", label: "Pages", num: true, value: (r, t) => `${r.pages}/${t}` }, { key: "skipDistance", label: "Max gap", num: true }, { key: "relevance", label: "Relevance", num: true },
    ],
  },
  suggestions: {
    title: "Suggested keywords from the competitors (NLP)", noun: "suggestions", textKey: "keyword", typeKey: "source", typeLabel: "All sources", category: null,
    columns: [
      { key: "keyword", label: "Keyword" }, { key: "source", label: "Source" }, { key: "type", label: "Type" },
      { key: "frequency", label: "Frequency", num: true, value: (r) => (r.frequency ?? "-") }, { key: "coverage", label: "Competitor coverage", num: true, value: (r) => (r.coverage === null || r.coverage === undefined ? "-" : `${r.coverage}%`) },
      { key: "relevance", label: "Relevance", num: true },
      { key: "searchVolume", label: "Search volume", num: true, value: (r) => (r.searchVolume ?? "-") }, { key: "keywordDifficulty", label: "Difficulty", num: true, value: (r) => (r.keywordDifficulty ?? "-") },
    ],
  },
};

const PILL = {
  neutral: "border-white/15 bg-white/5 text-white/60",
  info: "border-sky-400/30 bg-sky-500/10 text-sky-300",
  success: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300",
  warning: "border-amber-400/30 bg-amber-500/10 text-amber-300",
  error: "border-red-400/30 bg-red-500/10 text-red-300",
};

function formatWhen(value) {
  if (!value) return null;
  const d = new Date(`${String(value).replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(String(value)) ? '' : 'Z'}`);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString();
}

export default function NlpResearchPanel({ kind, nlp, canRun, onRun, isExcluded, onToggleExclude, checked, onToggleChecked, onBulk, blockedReason, notice, rowFilter, hiddenNote, kdFor, onRetryKd }) {
  const config = KINDS[kind];
  const [query, setQuery] = useState("");
  const [type, setType] = useState("all");
  const [sort, setSort] = useState("relevance");
  const [open, setOpen] = useState(true);

  const status = nlp.status || "idle";
  const meta = NLP_STATUS[status] || NLP_STATUS.idle;
  const results = nlp.results;
  const rows = (results?.[kind] || []).filter((row) => (rowFilter ? rowFilter(row) : true));
  const hiddenCount = (results?.[kind] || []).length - rows.length;
  const total = results?.meta?.pagesAnalysed || 0;
  const types = useMemo(() => (config.typeKey ? [...new Set(rows.map((r) => r[config.typeKey]).filter(Boolean))] : []), [rows, config.typeKey]);
  const shown = useMemo(() => filterRows(rows, { query, type, sort, textKey: config.textKey, typeKey: config.typeKey }), [rows, query, type, sort, config.textKey, config.typeKey]);
  // Only the table page is cut: "select all" and the CSV keep working on every filtered row (`shown`).
  const { rows: pageRows, pagerProps } = usePagedList(shown, { resetKey: `${kind}|${query}|${type}|${sort}|${rows.length}` });
  const busy = status === "processing";
  const libs = results?.meta?.libraries;
  const updated = formatWhen(nlp.completedAt);

  function exportCsv() {
    const columns = config.columns.map((c) => ({ label: c.label, value: (r) => (c.value ? c.value(r, total) : r[c.key]) }));
    columns.push({ label: "Source pages", value: (r) => r.sources }, { label: "Context", value: (r) => r.context });
    const blob = new Blob([toCsv(shown, columns)], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `nlp-${kind}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const included = (row) => {
    const key = row[config.textKey];
    if (kind === "suggestions") return checked?.has(key);
    if (config.selectable && !config.selectable(row)) return null; // not part of the prompt lists (single words)
    return !isExcluded(config.category, key);
  };
  const toggle = (row) => (kind === "suggestions" ? onToggleChecked(row[config.textKey]) : onToggleExclude(config.category, row[config.textKey]));

  // Bulk actions apply to the rows currently SHOWN (after search and filter), skipping reference-only rows.
  const selectable = shown.filter((row) => included(row) !== null);
  const includedCount = selectable.filter((row) => included(row)).length;
  const allOn = selectable.length > 0 && includedCount === selectable.length;
  const bulk = (on) => onBulk?.(kind, selectable.map((row) => row[config.textKey]), on);
  const useMode = kind === "suggestions";

  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.03]" aria-label={config.title}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button type="button" onClick={() => setOpen((v) => !v)} className="nlp-panel-toggle text-left" aria-expanded={open}>
          <span className="text-sm font-bold text-white">{config.title}</span>
        </button>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${PILL[meta.tone]}`}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : status === "completed" ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : status === "failed" || status === "needs_refresh" ? <AlertCircle className="h-3 w-3" aria-hidden="true" /> : null}
          {meta.label}
          {busy && nlp.progress ? ` - page ${Math.min(nlp.progress.done + 1, nlp.progress.total)} of ${nlp.progress.total}` : ""}
        </span>
        {nlp.stale && status === "completed" && (
          <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${PILL.warning}`}>Competitor content changed - refresh</span>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {results && <button type="button" onClick={exportCsv} disabled={!shown.length} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/5 disabled:opacity-40"><Download className="h-3.5 w-3.5" aria-hidden="true" />Export CSV</button>}
          <button type="button" onClick={() => onRun(true)} disabled={!canRun || busy} title={blockedReason || undefined} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/5 disabled:opacity-40">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            {results ? "Re-run NLP" : "Run NLP analysis"}
          </button>
        </span>
      </div>

      {open && (
        <div className="space-y-3 border-t border-white/10 px-4 py-3">
          {notice && <p className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">{notice}</p>}
          {status === "failed" && <p className="flex items-start gap-2 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>{nlp.error || "The NLP analysis failed."} Nothing was generated in its place.</span></p>}
          {status === "needs_refresh" && <p className="text-xs text-amber-300">{nlp.error || "This analysis is out of date."} Press "Re-run NLP".</p>}
          {!results && !busy && status !== "failed" && (
            <p className="text-xs text-white/55">{blockedReason || "Run the NLP analysis to extract these from the competitor content with spaCy, NLTK and Hugging Face."}</p>
          )}
          {!results && busy && <p className="text-xs text-white/55">Analysing the competitor pages. This can take up to a minute or two for long pages; results appear here when it finishes.</p>}

          {results && (
            <>
              <p className="text-[11px] leading-relaxed text-white/50">
                From {total} competitor page{total === 1 ? "" : "s"}
                {libs?.spacy ? ` - spaCy ${libs.spacy}${libs.spacyModel ? ` (${libs.spacyModel})` : ""}` : ""}
                {libs?.nltk ? `, NLTK ${libs.nltk}` : ""}
                {libs?.transformersModel && results.meta.entityEngine === "hybrid" ? `, Hugging Face ${libs.transformersModel}` : ""}
                {nlp.version ? ` - version ${nlp.version}` : ""}
                {updated ? ` - ${updated}` : ""}.
                {kind === "suggestions" ? " Search volume and difficulty need a keyword-data provider and are not produced by NLP." : " Relevance is calculated from page coverage and frequency."}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5">
                  <Search className="h-3.5 w-3.5 text-white/40" aria-hidden="true" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${config.noun}`} aria-label={`Search ${config.noun}`} className="w-40 bg-transparent text-xs text-white/80 outline-none placeholder:text-white/30" />
                </label>
                {config.typeKey && types.length > 1 && (
                  <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter" className="rounded-lg border border-white/10 bg-transparent px-2 py-1.5 text-xs text-white/70">
                    <option value="all">{config.typeLabel}</option>
                    {types.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                )}
                <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort" className="rounded-lg border border-white/10 bg-transparent px-2 py-1.5 text-xs text-white/70">
                  <option value="relevance">Sort: relevance</option>
                  <option value="frequency">Sort: frequency</option>
                  <option value="coverage">Sort: coverage</option>
                  <option value="alpha">Sort: A-Z</option>
                </select>
                {onBulk && selectable.length > 0 && (
                  <span className="flex items-center gap-1.5">
                    <button type="button" onClick={() => bulk(true)} disabled={allOn} className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/5 disabled:opacity-40">
                      {useMode ? "Select all" : "Include all"} ({selectable.length})
                    </button>
                    <button type="button" onClick={() => bulk(false)} disabled={includedCount === 0} className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/5 disabled:opacity-40">
                      {useMode ? "Clear selection" : "Exclude all"}
                    </button>
                  </span>
                )}
                <span className="ml-auto text-[11px] text-white/45">{shown.length} of {rows.length} {config.noun}{selectable.length ? ` - ${includedCount} ${useMode ? "selected" : "included"}` : ""}</span>
              </div>

              {rows.length === 0 ? (
                <p className="text-xs text-white/55">The competitor text did not contain enough repeated {config.noun} to report.</p>
              ) : (
                <div className="max-h-80 overflow-auto rounded-lg border border-white/10">
                  <table className="w-full min-w-[34rem] text-left text-xs">
                    <thead className="sticky top-0 bg-ink-900/90 text-white/50 backdrop-blur">
                      <tr>
                        <th scope="col" className="w-10 px-3 py-2 font-semibold">
                          {onBulk && selectable.length > 0 ? (
                            <input
                              type="checkbox"
                              checked={allOn}
                              ref={(el) => { if (el) el.indeterminate = includedCount > 0 && !allOn; }}
                              onChange={() => bulk(!allOn)}
                              aria-label={allOn ? "Clear all shown" : "Select all shown"}
                            />
                          ) : (kind === "suggestions" ? "Use" : "In")}
                        </th>
                        {config.columns.map((c) => <th key={c.key} scope="col" className={`px-3 py-2 font-semibold ${c.num ? "text-right" : ""}`}>{c.label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((row) => {
                        const on = included(row);
                        return (
                          <tr key={`${row[config.textKey]}|${row.type || row.pos || ""}`} className={`border-t border-white/5 ${on === false && kind !== "suggestions" ? "opacity-50" : ""}`} title={row.context || undefined}>
                            <td className="px-3 py-1.5">
                              {on === null ? <span className="text-white/25" title="Single words are shown for reference and are not added to the prompt">-</span> : (
                                <input type="checkbox" checked={Boolean(on)} onChange={() => toggle(row)} aria-label={`Include ${row[config.textKey]}`} />
                              )}
                            </td>
                            {config.columns.map((c) => (
                              <td key={c.key} className={`px-3 py-1.5 ${c.num ? "text-right tabular-nums" : ""} ${c.key === config.textKey ? "font-medium text-white/90" : "text-white/65"}`}>
                                {c.value ? c.value(row, total) : (row[c.key] ?? "-")}
                                {kind === "suggestions" && c.key === config.textKey && on && kdFor && <KdBadge entry={kdFor(row[config.textKey])} onRetry={() => onRetryKd?.(row[config.textKey])} />}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <Pager {...pagerProps} />
              {hiddenNote && hiddenCount > 0 && <p className="text-[11px] text-white/50">{hiddenNote(hiddenCount)}</p>}
              {kind === "suggestions" && results.questions?.length > 0 && (
                <p className="text-[11px] text-white/50">Questions found in the competitor content: {results.questions.slice(0, 5).map((q) => q.question).join(" | ")}</p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
