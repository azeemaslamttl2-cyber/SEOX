import { useEffect, useState } from "react";
import {
  Swords,
  Globe,
  Search,
  Plus,
  Trash2,
  Sparkles,
} from "lucide-react";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { getSessionToken } from "../../lib/authSession.js";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { UnavailablePanel, LegacyNote, isCurrentResult } from "../../components/geo/GeoNotices.jsx";

export default function CompetitorResearch() {
  const { projectUrl: selectedProjectUrl } = useSelectedProjectDomain();
  const [projectUrl, setProjectUrl] = useState(selectedProjectUrl);
  const [competitors, setCompetitors] = useState([""]);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setProjectUrl(selectedProjectUrl);
  }, [selectedProjectUrl]);

  async function analyzeCompetitors() {
    const targetUrl = projectUrl.trim();
    const competitorUrls = competitors.map((value) => value.trim()).filter(Boolean);
    if (!targetUrl) {
      setError("Select a website from the top URL selector first.");
      return;
    }
    if (competitorUrls.length > 5) {
      setError("You can analyze up to 5 competitors.");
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
      const response = await fetch("/api/geo/competitor-research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admin_token: adminToken, project_url: targetUrl, competitors: competitorUrls }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.message || "Competitor research failed.");
      setResult(payload.data || null);
    } catch (requestError) {
      setError(requestError.message || "Competitor research failed.");
    } finally {
      setLoading(false);
    }
  }

  const current = isCurrentResult(result);
  const rows = current ? result.results || [] : [];

  const addCompetitor = () => {
    if (competitors.length < 5) setCompetitors([...competitors, ""]);
  };
  const removeCompetitor = (idx) => {
    setCompetitors(competitors.filter((_, i) => i !== idx));
  };
  const updateCompetitor = (idx, val) => {
    const updated = [...competitors];
    updated[idx] = val;
    setCompetitors(updated);
  };

  return (
    <div className="ctool-page space-y-5">

      {/* Hero */}
      <div className="ctool-hero geo-hero">
        <div className="geo-hero-body">
          <div className="flex items-center gap-3">
            <div className="ctool-hero-icon">
              <Swords className="h-5 w-5" />
            </div>
            <div>
              <h1 className="ctool-title font-display">Competitor Research</h1>
              <p className="ctool-help-text">Compare observed page facts of your project and competitors. AI visibility is not measured here.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Project & Competitors Form */}
      <div className="ctool-card">
        <div className="flex items-center gap-2 mb-4">
          <Sparkles className="h-4 w-4 ctool-accent" />
          <h2 className="stool-title">Project & Competitors</h2>
        </div>

        <div className="ctool-field mb-4">
          <Globe className="h-4 w-4" />
          <input
            value={projectUrl} onChange={(e) => setProjectUrl(e.target.value)}
            className="stool-bare-input flex-1"
            placeholder="https://your-website.com"
          />
        </div>
        <p className="ctool-help-text mb-4">Enter your website URL to compare it against competitors.</p>

        <div className="mb-4">
          <h3 className="stool-title">Competitor URLs</h3>
          <p className="ctool-help-text">Add up to 5 competitor websites to compare against your project.</p>
        </div>

        <div className="space-y-2 mb-4">
          {competitors.map((comp, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="ctool-field flex-1">
                <Globe className="h-4 w-4" />
                <input
                  value={comp} onChange={(e) => updateCompetitor(i, e.target.value)}
                  className="stool-bare-input flex-1"
                  placeholder="https://competitor.com"
                />
              </div>
              <button onClick={() => removeCompetitor(i)} className="ui-button schema-remove">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between">
          <button onClick={addCompetitor} className="schema-addlink">
            <Plus className="h-3.5 w-3.5" /> Add another competitor
          </button>
          <button onClick={analyzeCompetitors} disabled={loading} className="ui-button ui-button-primary">
            <Sparkles className="h-4 w-4" /> {loading ? "Analyzing..." : "Analyze Competitors"}
          </button>
        </div>
        {error && <p className="mt-2 text-[11px] text-red-500">{error}</p>}
      </div>

      {result && !current && <LegacyNote />}
      {current && (
        <div className="ctool-card">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <h2 className="geo-section-title font-display">Page facts per URL</h2>
            <ProvenanceBadge status="MEASURED" />
          </div>
          <p className="ctool-help-text mb-4">Read from each fetched page. Checked {result.checkedAt ? new Date(result.checkedAt).toLocaleString() : ""}.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="geo-tr-head">
                  <th className="stool-label pb-3 text-left">Domain</th>
                  <th className="stool-label pb-3 text-right">Words</th>
                  <th className="stool-label pb-3 text-right">Headings</th>
                  <th className="stool-label pb-3 text-right">Links (external)</th>
                  <th className="stool-label pb-3 text-left pl-4">Schema types</th>
                  <th className="stool-label pb-3 text-left pl-4">Title / meta description</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="geo-tr align-top">
                    <td className="geo-td-name break-all">{r.domain}</td>
                    <td className="py-3 text-right">{r.wordCount}</td>
                    <td className="py-3 text-right">{r.headingCount} <span className="ctool-help-text">({r.h1Count} H1)</span></td>
                    <td className="py-3 text-right">{r.linkCount} <span className="ctool-help-text">({r.externalLinkCount})</span></td>
                    <td className="py-3 pl-4">{r.schemaTypes?.length ? r.schemaTypes.join(", ") : <span className="ctool-help-text">none found</span>}</td>
                    <td className="py-3 pl-4 min-w-[14rem]"><div className="stool-strong break-words">{r.title || "(no title)"}</div><div className="ctool-help-text break-words">{r.metaDescription || "(no meta description)"}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {!result && !loading && (
        <div className="ctool-card"><p className="ctool-help-text">No analysis yet. Enter your site and up to 5 competitors, then run the comparison.</p></div>
      )}

      <UnavailablePanel
        title="AI visibility of competitors"
        reason="How often each competitor is mentioned or cited by ChatGPT, Gemini, Claude, Perplexity and Grok is not measured here."
        linkTo="/brand-radar"
        linkLabel="See competitors in Brand Radar"
      />
    </div>
  );
}
