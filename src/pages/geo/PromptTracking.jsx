import { useEffect, useState } from "react";
import {
  Crosshair,
  Globe,
  Search,
  Clock,
  Tag,
  FileText,
  ChevronDown,
  ChevronUp,
  Sparkles,
} from "lucide-react";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { getSessionToken } from "../../lib/authSession.js";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { UnavailablePanel, LegacyNote, isCurrentResult } from "../../components/geo/GeoNotices.jsx";

export default function PromptTracking() {
  const { projectUrl } = useSelectedProjectDomain();
  const [url, setUrl] = useState(projectUrl);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [openSections, setOpenSections] = useState({});

  useEffect(() => {
    setUrl(projectUrl);
  }, [projectUrl]);

  async function runPromptTracking() {
    const targetUrl = url.trim();
    if (!targetUrl) {
      setError("Enter a website URL first.");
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
      const response = await fetch("/api/geo/prompt-tracking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admin_token: adminToken, url: targetUrl }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.message || "Prompt generation failed.");
      setResult(payload.data?.prompt_tracking || null);
    } catch (requestError) {
      setError(requestError.message || "Prompt generation failed.");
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
              <Crosshair className="h-5 w-5" />
            </div>
            <div>
              <h1 className="ctool-title font-display">Prompt Generator</h1>
              <p className="ctool-help-text">Generate prompt templates from your page. Nothing is run against an AI platform.</p>
            </div>
          </div>

          {/* Run Analysis */}
          <div className="geo-well mt-6">
            <h3 className="stool-title">Run analysis</h3>
            <p className="ctool-help-text mt-1">Project or website URL</p>
            <div className="mt-3 flex items-center gap-2">
              <div className="ctool-field flex-1">
                <Globe className="h-4 w-4" />
                <input
                  value={url} onChange={(e) => setUrl(e.target.value)}
                  className="stool-bare-input flex-1"
                  placeholder="https://example.com"
                />
              </div>
              <button
                onClick={runPromptTracking}
                disabled={loading}
                className="ui-button ui-button-primary"
              >
                <Search className="h-4 w-4" /> {loading ? "Analyzing..." : "Scrape & generate prompts"}
              </button>
            </div>
            {error && <p className="mt-2 text-[11px] text-red-500">{error}</p>}
            <p className="ctool-help-text mt-2">Enter a page URL. Keywords are read from the page and turned into prompt templates.</p>
          </div>
        </div>
      </div>

      {!result && !loading && !error && (
        <div className="ctool-card"><p className="ctool-help-text">No prompts generated yet. Run the generator to see templates.</p></div>
      )}
      {result && !current && <LegacyNote />}
      {current && (
        <>
          <div className="ctool-card">
            <h2 className="geo-section-title font-display">Generated from</h2>
            <div className="geo-well mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="stool-strong break-all">{result.url}</div>
                  <div className="ctool-help-text">{result.siteName}</div>
                </div>
                <div className="ctool-help-text flex items-center gap-1.5">
                  <Clock className="h-3 w-3" /> {new Date(result.analyzedAt).toLocaleString()}
                </div>
              </div>
              <div className="mt-4">
                <h4 className="stool-label flex flex-wrap items-center gap-1.5">
                  <Tag className="h-3 w-3" /> Extracted keywords <ProvenanceBadge status="CALCULATED" />
                </h4>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {result.extractedKeywords.map((kw, i) => (<span key={i} className="ctool-chip">{kw}</span>))}
                </div>
              </div>
              <div className="mt-4">
                <h4 className="stool-label flex items-center gap-1.5"><FileText className="h-3 w-3" /> Page text sample</h4>
                <div className="geo-well geo-scroll mt-2 max-h-[200px] overflow-y-auto">
                  <pre className="geo-sample">{result.pageTextSample}</pre>
                </div>
              </div>
            </div>
          </div>

          <div className="ctool-card">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <Sparkles className="h-5 w-5 ctool-accent" />
              <h2 className="geo-section-title font-display">Generated prompt templates</h2>
              <ProvenanceBadge status="CALCULATED" label="Generated template" />
            </div>
            <p className="ctool-help-text mb-5">Generated prompt templates, not run against any AI platform. They are the same for every model.</p>
            <div className="space-y-5">
              {result.promptTemplates.map((group, gi) => (
                <div key={gi} className="geo-panel">
                  <button onClick={() => setOpenSections((p) => ({ ...p, [gi]: p[gi] === false }))} className="geo-acc-head">
                    <h3 className="geo-acc-title">{group.keyword}</h3>
                    {openSections[gi] !== false ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                  {openSections[gi] !== false && (
                    <ul className="space-y-1.5 p-3">
                      {group.prompts.map((p, pi) => (<li key={pi} className="geo-prompt">{p}</li>))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      <UnavailablePanel
        title="Executing prompts and tracking answers"
        reason="Executing prompts and tracking answers is not available yet."
        linkTo="/brand-radar"
        linkLabel="See measured AI responses in Brand Radar"
      />
    </div>
  );
}
