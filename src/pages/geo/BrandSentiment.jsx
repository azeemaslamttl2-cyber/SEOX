import { useEffect, useState } from "react";
import {
  HeartPulse,
  Globe,
  Search,
  Clock,
} from "lucide-react";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { getSessionToken } from "../../lib/authSession.js";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { UnavailablePanel, LegacyNote, isCurrentResult } from "../../components/geo/GeoNotices.jsx";

export default function BrandSentiment() {
  const { projectUrl } = useSelectedProjectDomain();
  const [url, setUrl] = useState(projectUrl);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setUrl(projectUrl);
  }, [projectUrl]);

  async function analyzeBrandSentiment() {
    const targetUrl = url.trim();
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
      const response = await fetch("/api/geo/brand-sentiment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admin_token: adminToken, url: targetUrl }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.message || "Brand sentiment analysis failed.");
      setResult(payload.data?.brand_sentiment || null);
    } catch (requestError) {
      setError(requestError.message || "Brand sentiment analysis failed.");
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
              <HeartPulse className="h-5 w-5" />
            </div>
            <div>
              <h1 className="ctool-title font-display">Brand Sentiment Analysis</h1>
              <p className="ctool-help-text">Wording signal of your page text. Sentiment inside AI platform answers is not measured yet.</p>
            </div>
          </div>

          <div className="geo-well mt-6">
            <p className="ctool-help-text">Project or Website URL</p>
            {current && <p className="ctool-help-text mt-0.5">Last analyzed: {new Date(result.analyzedAt).toLocaleString()}</p>}
            <div className="mt-3 flex items-center gap-2">
              <div className="ctool-field flex-1">
                <Globe className="h-4 w-4" />
                <input
                  value={url} onChange={(e) => setUrl(e.target.value)}
                  className="stool-bare-input flex-1"
                  placeholder="https://example.com"
                />
              </div>
              <button onClick={analyzeBrandSentiment} disabled={loading} className="ui-button ui-button-primary">
                <Search className="h-4 w-4" /> {loading ? "Analyzing..." : "Analyze Page Wording"}
              </button>
            </div>
            {error && <p className="mt-2 text-[11px] text-red-500">{error}</p>}
            <p className="ctool-help-text mt-2">Enter a website URL. The page text is fetched and its positive and negative wording is counted.</p>
          </div>
        </div>
      </div>

      {!result && !loading && !error && (
        <div className="ctool-card"><p className="ctool-help-text">No analysis yet. Run an analysis to see the wording signal of the page.</p></div>
      )}
      {result && !current && <LegacyNote />}
      {current && (
        <div className="ctool-card">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <h2 className="geo-section-title font-display">
              Page wording signal for <span className="ctool-accent">{result.brand}</span>
            </h2>
            <ProvenanceBadge status="CALCULATED" />
          </div>
          <p className="ctool-help-text flex items-center gap-1">
            <Clock className="h-3 w-3" /> Checked {new Date(result.analyzedAt).toLocaleString()} - {result.wording?.note}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="geo-metric"><div className="geo-metric-value">{result.wording?.positive ?? 0}</div><div className="ctool-help-text">Positive words</div></div>
            <div className="geo-metric"><div className="geo-metric-value">{result.wording?.negative ?? 0}</div><div className="ctool-help-text">Negative words</div></div>
            <div className="geo-metric"><div className="geo-metric-value">{result.wording?.wordCount ?? 0}</div><div className="ctool-help-text">Words analysed</div></div>
            <div className="geo-metric"><div className="stool-strong">{result.wording?.label}</div><div className="ctool-help-text">Wording of this page</div></div>
          </div>
          <details className="mt-4">
            <summary className="cursor-pointer stool-label">Matched words</summary>
            <p className="ctool-help-text mt-2">Positive: {Object.entries(result.wording?.positiveTerms || {}).map(([w, n]) => `${w} (${n})`).join(", ") || "none"}</p>
            <p className="ctool-help-text mt-1">Negative: {Object.entries(result.wording?.negativeTerms || {}).map(([w, n]) => `${w} (${n})`).join(", ") || "none"}</p>
            <p className="ctool-help-text mt-1">Method: {result.method}</p>
          </details>
        </div>
      )}

      <UnavailablePanel
        title="AI platform sentiment"
        reason="Sentiment of what ChatGPT, Gemini, Claude, Perplexity and Grok say about the brand is not measured yet."
        linkTo="/brand-radar"
        linkLabel="See measured AI mentions in Brand Radar"
      />
    </div>
  );
}
