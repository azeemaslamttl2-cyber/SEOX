import { useState } from "react";
import { ArrowUpDown, AlertCircle, Download, RefreshCw } from "lucide-react";
import ToolHeader from "../../components/seotools/ToolHeader.jsx";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../../components/Pager.jsx";
import { getJiraAdminToken, setJiraAdminToken } from "../../lib/jiraAdminToken.js";

const GRID = { gridTemplateColumns: "minmax(140px,2fr) minmax(160px,1fr) minmax(160px,1fr)", minWidth: 560 };
const ENDPOINT = "/api/seo-tools/da-pa-checker";

function csvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportCsv(rows) {
  const head = ["domain", "open_page_rank_0_10", "open_page_rank_status", "open_page_rank_error", "dataforseo_rank_0_1000", "dataforseo_rank_status", "dataforseo_rank_error", "retrieved_at"];
  const lines = rows.map((r) => [
    r.domain, r.open_page_rank.value, r.open_page_rank.status, r.open_page_rank.error,
    r.dataforseo_rank.value, r.dataforseo_rank.status, r.dataforseo_rank.error, r.open_page_rank.retrieved_at,
  ].map(csvCell).join(","));
  const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "domain-authority.csv";
  a.click();
  URL.revokeObjectURL(url);
}

function Metric({ metric }) {
  if (metric.status === "UNAVAILABLE") {
    return (
      <span className="flex flex-col gap-1" title={metric.error || ""}>
        <span className="text-white/40">&mdash;</span>
        <ProvenanceBadge status="UNAVAILABLE" />
        <span className="text-[10px] text-white/40 max-w-[220px] whitespace-normal">{metric.error}</span>
      </span>
    );
  }
  return (
    <span className="flex flex-col gap-1">
      <span className="dapa-score">{metric.value}</span>
      <ProvenanceBadge status={metric.status} title={`${metric.source}${metric.paid ? " (paid)" : ""} - ${metric.endpoint}`} />
    </span>
  );
}

import MozBulkMetrics from "../../components/moz/MozBulkMetrics.jsx";
export default function BulkDaPaChecker() {
  const [text, setText] = useState("");
  const [token, setToken] = useState(() => getJiraAdminToken());
  const [includeDfs, setIncludeDfs] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState(null);

  const results = data?.results || null;
  const { rows: pageRows, pagerProps } = usePagedList(results || [], { resetKey: String(results?.length ?? 0) });

  async function check() {
    if (!text.trim()) { setError("Enter at least one domain."); return; }
    if (!token.trim()) { setError("An admin token is required."); return; }
    setLoading(true);
    setError("");
    try {
      setJiraAdminToken(token);
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admin_token: token.trim(), text, include_dataforseo: includeDfs }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.success) throw new Error(body?.message || body?.error?.details || `Request failed (HTTP ${response.status}).`);
      setData(body.data);
    } catch (e) {
      setData(null);
      setError(e.message || "The check failed.");
    } finally {
      setLoading(false);
    }
  }

  const oprUnavailable = results?.length && results.every((r) => r.open_page_rank.status === "UNAVAILABLE");

  return (
    <div className="ctool-page space-y-4">
      <ToolHeader title="Domain Authority Checker (Open PageRank / DataForSEO Rank)" Icon={ArrowUpDown} gradient="from-slate-800 via-blue-800 to-indigo-700" subtitle="Real authority metrics from Open PageRank and, optionally, DataForSEO Rank" />

      <MozBulkMetrics />

      <div className="stool-card">
        <div className="app-alert app-alert-warning mb-4">
          <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <p className="ctool-help-text"><span className="font-bold">Note:</span> Moz scores are in the Moz card above. This section reports the Open PageRank score (0-10) and, only when you ask for it, the paid DataForSEO Rank (0-1000). Up to 100 domains per request.</p>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={9}
          className="ctool-textarea"
          placeholder="Enter domains (one per line)..."
        />

        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          autoComplete="off"
          className="ctool-input mt-3 w-full"
          placeholder="Admin token"
        />

        <label className="mt-3 flex items-center gap-2 text-xs text-white/60">
          <input type="checkbox" checked={includeDfs} onChange={(e) => setIncludeDfs(e.target.checked)} />
          Also fetch DataForSEO Rank (paid per request; skipped automatically if the provider is suspended or not configured)
        </label>

        <button onClick={check} disabled={loading} className="ui-button ui-button-primary mt-4 w-full">
          {loading ? (<><RefreshCw className="h-3.5 w-3.5 animate-spin mr-2" /> Checking...</>) : "Check Domain Authority"}
        </button>

        {error && <div className="app-alert app-alert-error mt-4" role="alert">{error}</div>}

        {!loading && !error && results && results.length === 0 && (
          <div className="app-empty-state mt-5">No valid domains were found in your input.</div>
        )}

        {oprUnavailable && (
          <div className="app-alert app-alert-warning mt-4">
            Open PageRank is unavailable. Add a free API key under Settings (setting <code>openpagerank_api_key</code>, from openpagerank.com). The free key only works from the IPv4 address registered for it.
          </div>
        )}

        {results && results.length > 0 && (
          <>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/50">
              <span>Last checked: {new Date(data.retrieved_at).toLocaleString()}{data.truncated ? ` - list capped at ${data.max_domains} domains` : ""}{data.rejected?.length ? ` - ${data.rejected.length} invalid skipped` : ""}</span>
              <button onClick={() => exportCsv(results)} className="ui-button" type="button"><Download className="h-3 w-3 mr-1" /> Export CSV</button>
            </div>
            <div className="stool-table mt-2 overflow-x-auto">
              <div className="stool-thead dapa-row" style={GRID}>
                <span className="stool-label">Domain</span>
                <span className="stool-label dapa-num">Open PageRank (0-10)</span>
                <span className="stool-label dapa-num">DataForSEO Rank (0-1000)</span>
              </div>
              {pageRows.map((r) => (
                <div key={r.domain} className="dapa-row stool-tr" style={GRID}>
                  <span className="dapa-domain">{r.domain}</span>
                  <span className="dapa-num flex justify-end"><Metric metric={r.open_page_rank} /></span>
                  <span className="dapa-num flex justify-end"><Metric metric={r.dataforseo_rank} /></span>
                </div>
              ))}
              <Pager {...pagerProps} className="border-t border-white/[0.06] px-4 py-3" />
            </div>
            <p className="mt-3 text-[11px] text-white/40">{data.methods}</p>
          </>
        )}
      </div>
    </div>
  );
}
