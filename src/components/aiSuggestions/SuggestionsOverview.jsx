import { AlertTriangle, RefreshCw } from "lucide-react";
import { formatTimestamp } from "../../lib/aiSuggestionsView.js";

function Stat({ label, value, tone = "", active, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={active ? "Showing these recommendations" : `Show ${label.toLowerCase()} recommendations`}
      className={`ais-card ais-stat ais-btn-stat ${tone}${active ? " is-active" : ""}`}
    >
      <span className="ais-stat-label">{label}</span>
      <span className="ais-stat-value">{value}</span>
    </button>
  );
}

export default function SuggestionsOverview({ analysis, summary, stale, onRegenerate, generating, filter = "all", onFilter }) {
  const response = analysis?.response || {};
  return (
    <div className="flex flex-col gap-4">
      {stale && (
        <div className="ais-alert ais-alert-warning">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <span>New audit data available. Regenerate to refresh these suggestions.</span>
          <button type="button" onClick={onRegenerate} disabled={generating} className="ui-button ui-button-secondary">
            <RefreshCw className="h-3.5 w-3.5" /> Regenerate
          </button>
        </div>
      )}
      <div className="ais-card ais-summary">
        <div className="ais-summary-head">
          <h3>{response.overall_assessment}</h3>
          {response.health_status && <span className="ais-chip">{response.health_status}</span>}
        </div>
        {response.summary && <p>{response.summary}</p>}
        <div className="ais-meta">
          Last analysis: {formatTimestamp(analysis?.createdAt)}
          {analysis?.model ? ` · Model: ${analysis.model}` : ""}
        </div>
      </div>
      <div className="ais-stats">
        <Stat label="Total" value={summary.total} active={filter === "all"} onClick={() => onFilter?.("all")} />
        <Stat label="Critical" value={summary.critical} tone="is-critical" active={filter === "critical"} onClick={() => onFilter?.("critical")} />
        <Stat label="High" value={summary.high} tone="is-high" active={filter === "high"} onClick={() => onFilter?.("high")} />
        <Stat label="Resolved" value={summary.resolved} tone="is-resolved" active={filter === "resolved"} onClick={() => onFilter?.("resolved")} />
      </div>
    </div>
  );
}
