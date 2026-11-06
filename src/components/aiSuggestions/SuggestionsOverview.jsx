import { AlertTriangle, RefreshCw } from "lucide-react";
import { formatTimestamp } from "../../lib/aiSuggestionsView.js";

function Stat({ label, value, tone = "text-white" }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
      <div className="text-[11px] font-bold uppercase tracking-wider text-white/40">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone}`}>{value}</div>
    </div>
  );
}

export default function SuggestionsOverview({ analysis, summary, stale, onRegenerate, generating }) {
  const response = analysis?.response || {};
  return (
    <div className="space-y-4">
      {stale && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <AlertTriangle className="h-4 w-4 flex-shrink-0" />
          <span className="flex-1">New audit data available. Regenerate to refresh these suggestions.</span>
          <button
            type="button"
            onClick={onRegenerate}
            disabled={generating}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 px-3 py-1 text-xs font-semibold hover:bg-amber-500/10 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Regenerate
          </button>
        </div>
      )}
      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold text-white">{response.overall_assessment}</h3>
          {response.health_status && (
            <span className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-white/70">{response.health_status}</span>
          )}
        </div>
        {response.summary && <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-white/70">{response.summary}</p>}
        <p className="mt-3 text-xs text-white/45">
          Last analysis: {formatTimestamp(analysis?.createdAt)}
          {analysis?.model ? ` · Model: ${analysis.model}` : ""}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Total" value={summary.total} />
        <Stat label="Critical" value={summary.critical} tone="text-red-300" />
        <Stat label="High" value={summary.high} tone="text-orange-300" />
        <Stat label="Resolved" value={summary.resolved} tone="text-emerald-300" />
      </div>
    </div>
  );
}
