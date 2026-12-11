// The Auto-Suggest step's keyword summary and filters, plus the one row every keyword list uses.
// Every number comes from the canonical collection (src/lib/writerKeywordEngine.js); nothing is typed in.
import { useState } from "react";
import { Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { kdLabel } from "../../lib/keywordKdQueue.js";
import { SOURCE } from "../../lib/writerKeywordEngine.js";

const SOURCE_TAG = { [SOURCE.google]: ["G", "Google Autocomplete"], [SOURCE.competitor]: ["C", "Competitor"], [SOURCE.ai]: ["AI", "AI Generated"] };
const STATUS_LABEL = { relevant: "Relevant", review: "Needs review", irrelevant: "Irrelevant" };
const SELECT = "rounded-lg border border-white/10 bg-transparent px-2 py-1.5 text-xs text-white/70";

export function recordTitle(record) {
  const lines = [
    `${STATUS_LABEL[record.relevance.status]} (${record.relevance.by === "ai" ? "AI" : "rule-based"} score ${record.relevance.score})`,
    record.relevance.reason,
    `Sources: ${record.sources.join(", ")}`,
    `Categories: ${record.categories.join(", ") || "other"}`,
    `Intent: ${record.intents.join(", ") || "-"}`,
    record.attributes.length ? `Attributes: ${record.attributes.join(", ")}` : "",
    record.reclassified ? `Moved: ${record.reclassified}` : "",
    record.outdated ? `Outdated year ${record.year}` : "",
  ];
  return lines.filter(Boolean).join("\n");
}

const when = (iso) => (iso ? new Date(iso).toLocaleString() : "-");

/** "(KD: 42)" beside a selected keyword: a spinner while it is fetched, a Retry when it failed, details on click. */
export function KdBadge({ entry, onRetry }) {
  const [open, setOpen] = useState(false);
  if (!entry) return null;
  const label = kdLabel(entry);
  if (entry.status === "loading") return <span className="ml-1.5 inline-flex items-center gap-1 text-[10px] text-white/50" role="status"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />(Fetching KD...)</span>;
  if (entry.status === "pending") return <span className="ml-1.5 text-[10px] text-white/40" title="Waiting for a free request slot">({label})</span>;
  const canRetry = ["failed", "unavailable", "quota"].includes(entry.status) && entry.externalKd == null;
  return (
    <span className="relative ml-1.5 inline-block align-middle text-[10px]">
      <button type="button" className={`kd-badge-link font-semibold ${entry.status === "done" ? "text-brand-500" : "text-amber-600"} underline decoration-dotted`} onClick={(e) => { e.preventDefault(); setOpen((v) => !v); }} aria-expanded={open}>
        ({label})
      </button>
      {canRetry && (
        <button type="button" className="kd-badge-retry ml-1 inline-flex items-center gap-0.5 text-white/60 hover:text-white" onClick={(e) => { e.preventDefault(); onRetry?.(); }} title={entry.message || "Retry"}>
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
      {open && (
        <span className="absolute left-0 top-5 z-20 block w-60 rounded-lg border border-white/15 bg-white p-2 text-[11px] leading-relaxed text-slate-700 shadow-lg">
          <strong>{entry.keyword}</strong>
          <span className="block">Provider: {entry.provider || "Ubersuggest"} (official MCP)</span>
          <span className="block">Country: {entry.country || "-"}</span>
          <span className="block">External KD: {entry.externalKd ?? "Not available"}</span>
          <span className="block">Search volume: {entry.searchVolume ?? "Not available"} · CPC: {entry.cpc ?? "Not available"}</span>
          <span className="block">Retrieved: {when(entry.retrievedAt)}{entry.cached ? " (saved result)" : ""}</span>
          {entry.message && <span className="block text-amber-700">{entry.message}</span>}
        </span>
      )}
    </span>
  );
}

export function KeywordRow({ record, isChecked, onToggle, className = "", kd = null, onRetryKd }) {
  return (
    <label className={`flex items-start gap-2 cursor-pointer ${className}`} title={recordTitle(record)}>
      <input type="checkbox" className="mt-0.5 flex-shrink-0" checked={isChecked} onChange={() => onToggle(record.keyword)} />
      <span className="min-w-0 flex-1">
        <span className="break-words">{record.keyword}</span>
        <span className="ml-1.5 inline-flex flex-wrap items-center gap-1 align-middle">
          {record.sources.map((source) => (
            <span key={source} title={SOURCE_TAG[source]?.[1] || source} className="rounded border border-white/15 px-1 text-[9px] font-semibold text-white/45">{SOURCE_TAG[source]?.[0] || source}</span>
          ))}
          {record.relevance.status !== "relevant" && (
            <span className={`rounded px-1 text-[9px] font-semibold ${record.relevance.status === "review" ? "bg-amber-500/15 text-amber-500" : "bg-red-500/15 text-red-500"}`}>{STATUS_LABEL[record.relevance.status]}</span>
          )}
          {record.outdated && <span className="rounded bg-amber-500/15 px-1 text-[9px] font-semibold text-amber-500">{record.year}</span>}
        </span>
        {isChecked && kd && <KdBadge entry={kd} onRetry={onRetryKd} />}
      </span>
    </label>
  );
}

export default function KeywordCollectionBar({ collection, filter, onFilter, selected, onValidate, validating, reviewCount, validateBlocked, kd }) {
  const { summary } = collection;
  const cards = [
    ["Raw keywords", summary.raw], ["Unique keywords", summary.unique], ["Relevant", summary.relevant], ["Needs review", summary.review],
    ["Irrelevant", summary.irrelevant], ["Duplicates removed", summary.duplicatesRemoved], ["Selected", selected],
  ];
  const set = (patch) => onFilter({ ...filter, ...patch });
  return (
    <div className="ctool-card space-y-3" aria-label="Keyword summary">
      <div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-4 lg:grid-cols-7">
        {cards.map(([label, value]) => (
          <div key={label}>
            <div className="text-xl font-bold text-white/90">{value}</div>
            <div className="text-[11px] text-white/50">{label}</div>
          </div>
        ))}
      </div>
      {kd?.stats?.total > 0 && (
        <div className="border-t border-white/10 pt-3 text-xs text-white/70" role="status" aria-live="polite" data-testid="kd-progress">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <strong className="text-white/90">KD Analysis: {kd.stats.finished} / {kd.stats.total} completed</strong>
            <span>Selected: {kd.stats.total}</span><span>Completed: {kd.stats.done}</span>
            <span>Pending: {kd.stats.pending + kd.stats.loading}</span><span>Failed: {kd.stats.failed}</span>
            {kd.stats.active === 0 && <span className="font-semibold text-emerald-600">{kd.stats.failed ? "KD analysis finished (some keywords have no KD)." : "KD analysis complete."}</span>}
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full bg-brand-500 transition-all" style={{ width: `${Math.round((100 * kd.stats.finished) / kd.stats.total)}%` }} /></div>
          {kd.paused && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-amber-600">
              <span>{kd.paused.message}</span>
              <button type="button" className="rounded border border-white/15 px-2 py-0.5 font-semibold text-white/70 hover:bg-white/5" onClick={kd.onResume}>Resume KD lookups</button>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
        <input value={filter.query} onChange={(e) => set({ query: e.target.value })} placeholder="Search all keywords" aria-label="Search all keywords" className={`${SELECT} w-52`} />
        <select className={SELECT} value={filter.relevance} onChange={(e) => set({ relevance: e.target.value })} aria-label="Relevance filter">
          <option value="usable">Relevant + needs review</option>
          <option value="relevant">Relevant only</option>
          <option value="review">Needs review</option>
          <option value="irrelevant">Irrelevant</option>
          <option value="all">All</option>
        </select>
        <select className={SELECT} value={filter.source} onChange={(e) => set({ source: e.target.value })} aria-label="Source filter">
          <option value="all">All sources</option>
          {Object.values(SOURCE).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select className={SELECT} value={filter.intent} onChange={(e) => set({ intent: e.target.value })} aria-label="Intent filter">
          <option value="all">All intents and attributes</option>
          {["informational", "commercial", "transactional", "navigational", "branded", "location-based", "long-tail", "product-based", "price-based"].map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        <select className={SELECT} value={filter.extraction} onChange={(e) => set({ extraction: e.target.value })} aria-label="Extraction category filter">
          <option value="all">All categories</option>
          {["questions", "prepositions", "comparisons", "alphabet", "number", "other"].map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        <button type="button" onClick={onValidate} disabled={validating || validateBlocked || !reviewCount} title={validateBlocked || undefined} className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/5 disabled:opacity-40">
          {validating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
          Validate {reviewCount} with AI
        </button>
      </div>
      <p className="text-[11px] text-white/45">
        Each keyword is shown once, in the section it fits; hover a keyword for its sources, relevance explanation and intent. Tags: G Google Autocomplete, C Competitor, AI AI Generated.
        Search volume and difficulty are not available for these keywords.
      </p>
    </div>
  );
}
