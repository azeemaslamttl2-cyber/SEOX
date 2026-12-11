import { useEffect, useState } from "react";
import {
  Quote,
  Search,
  Globe,
  Clock,
  ExternalLink,
  Hash,
  Layers,
  Target,
  Award,
} from "lucide-react";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { getSessionToken } from "../../lib/authSession.js";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { UnavailablePanel, LegacyNote, isCurrentResult } from "../../components/geo/GeoNotices.jsx";

export default function AiCitationFlow() {
  const { projectUrl } = useSelectedProjectDomain();
  const [keyword, setKeyword] = useState(projectUrl);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setKeyword(projectUrl);
  }, [projectUrl]);

  async function runCitationFlow() {
    const targetUrl = keyword.trim();
    if (!targetUrl) {
      setError("Select a website from the top URL selector first.");
      return;
    }
    const adminToken = getSessionToken();
    if (!adminToken) {
      setError("Your session has expired. Please sign in again.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/geo/citation-flow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admin_token: adminToken, url: targetUrl }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.message || "Citation Flow analysis failed.");
      setResult(payload.data?.citation_flow || null);
    } catch (requestError) {
      setError(requestError.message || "Citation Flow analysis failed.");
    } finally {
      setLoading(false);
    }
  }

  const current = isCurrentResult(result);

  return (
    <div className="ctool-page space-y-5">

      {/* Hero */}
      <div className="ctool-hero geo-hero">
        <div className="geo-hero-body">
          <div className="flex items-center gap-3">
            <div className="ctool-hero-icon">
              <Quote className="h-5 w-5" />
            </div>
            <div>
              <h1 className="ctool-title font-display">AI Citation Flow</h1>
              <p className="ctool-help-text">Outbound link facts read from your page. AI citations are not measured here.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Analysis Card + Search History Side */}
      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div className="ctool-card">
          <div className="flex items-center justify-between mb-1">
            <div className="flex items-center gap-2">
              <Quote className="h-4 w-4 ctool-accent" />
              <h2 className="stool-title">Page Link Analysis</h2>
            </div>
            {current && <span className="ctool-help-text flex items-center gap-1"><Clock className="h-3 w-3" /> Last checked: {new Date(result.analyzedAt).toLocaleString()}</span>}
          </div>

          <div className="mt-3 flex items-center gap-2">
            <div className="ctool-field flex-1">
              <Globe className="h-4 w-4" />
              <input
                value={keyword} onChange={(e) => setKeyword(e.target.value)}
                className="stool-bare-input flex-1"
                placeholder="https://example.com/page"
              />
            </div>
            <button onClick={runCitationFlow} disabled={loading} className="ui-button ui-button-primary">
              <Search className="h-4 w-4" /> {loading ? "Analyzing..." : "Analyze Page Links"}
            </button>
          </div>
          {error && <p className="mt-2 text-[11px] text-red-500">{error}</p>}

        </div>

        <div className="ctool-card geo-side">
          <div className="stool-label flex items-center gap-1.5 mb-3">
            <ProvenanceBadge status="MEASURED" /> What is shown
          </div>
          <p className="ctool-help-text">Links found in the HTML of the page you enter: counts, linked domains and the outbound URLs. Nothing is estimated.</p>
        </div>
      </div>

      {!result && !loading && !error && (
        <div className="ctool-card"><p className="ctool-help-text">No analysis yet. Enter a page URL and run the analysis.</p></div>
      )}
      {result && !current && <LegacyNote />}
      {current && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {result.metrics.map((m, i) => {
              const Icon = [Hash, Layers, Target, Award][i] || Hash;
              return (
                <div key={i} className="geo-metric">
                  <div className="flex items-center gap-3">
                    <span className="ctool-hero-icon geo-metric-icon"><Icon className="h-5 w-5" /></span>
                    <div className="min-w-0">
                      <div className="geo-metric-value">{m.value}</div>
                      <div className="ctool-help-text">{m.sub}</div>
                    </div>
                  </div>
                  <div className="geo-metric-label flex flex-wrap items-center gap-2">{m.label} <ProvenanceBadge status="MEASURED" /></div>
                </div>
              );
            })}
          </div>

          <div className="ctool-card">
            <h2 className="geo-section-title font-display mb-1">Linked domains</h2>
            <p className="ctool-help-text mb-3">External domains this page links to, most links first.</p>
            {result.domains?.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="geo-tr-head"><th className="stool-label pb-2 text-left">Domain</th><th className="stool-label pb-2 text-right">Links</th></tr></thead>
                  <tbody>
                    {result.domains.map((d) => (
                      <tr key={d.domain} className="geo-tr"><td className="py-2 break-all">{d.domain}</td><td className="py-2 text-right">{d.count}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="ctool-help-text">This page has no external links.</p>}
          </div>

          {result.outboundLinks?.length > 0 && (
            <details className="ctool-card">
              <summary className="cursor-pointer stool-title">Outbound URLs ({result.outboundLinks.length})</summary>
              <ul className="mt-3 space-y-1.5">
                {result.outboundLinks.map((l, i) => (
                  <li key={i} className="geo-result-url flex items-center gap-1">
                    <ExternalLink className="h-2.5 w-2.5 flex-shrink-0" />
                    <span className="truncate">{l.url}</span>
                    {l.nofollow && <span className="ctool-chip ml-auto">nofollow</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      <UnavailablePanel
        title="AI citations"
        reason="Which pages ChatGPT, Gemini, Claude, Perplexity and Grok cite is not measured by this tool."
        linkTo="/brand-radar/cited-pages"
        linkLabel="See measured AI citations in Brand Radar"
      />
    </div>
  );
}
