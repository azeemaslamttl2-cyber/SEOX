import { AlertTriangle, RefreshCw } from "lucide-react";
import { formatTimestamp } from "../../lib/aiSuggestionsView.js";

function Stat({ label, value, tone = "" }) {
  return (
    <div className={`ais-card ais-stat ${tone}`}>
      <div className="ais-stat-label">{label}</div>
      <div className="ais-stat-value">{value}</div>
    </div>
  );
}

export default function SuggestionsOverview({ analysis, summary, stale, onRegenerate, generating }) {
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
        <Stat label="Total" value={summary.total} />
        <Stat label="Critical" value={summary.critical} tone="is-critical" />
        <Stat label="High" value={summary.high} tone="is-high" />
        <Stat label="Resolved" value={summary.resolved} tone="is-resolved" />
      </div>
    </div>
  );
}
