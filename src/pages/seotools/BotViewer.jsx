import { useState } from "react";
import { Eye, Globe, Loader2 } from "lucide-react";
import ToolHeader from "../../components/seotools/ToolHeader.jsx";
import ProvenanceBadge from "../../components/ProvenanceBadge.jsx";
import { getSessionToken } from "../../lib/authSession.js";

const bots = ["Googlebot", "Bingbot", "Facebook", "Twitter", "Baidu", "Yandex", "DuckDuckGo", "GPTBot (OpenAI)"];

export default function BotViewer() {
  const [selectedBot, setSelectedBot] = useState("Googlebot");
  const [url, setUrl] = useState("");
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function viewAs() {
    if (!url.trim() || loading) return;
    const adminToken = getSessionToken();
    if (!adminToken) { setError("Your session has expired. Please sign in again."); return; }
    setLoading(true); setError(""); setResult(null);
    try {
      const response = await fetch("/api/seo-tools/bot-viewer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admin_token: adminToken, bot: selectedBot, url: url.trim() }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) throw new Error(payload?.message || `Request failed (HTTP ${response.status}).`);
      setResult(payload.data);
    } catch (err) {
      setError(err.message || "Bot view failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <ToolHeader title="Bot Viewer" Icon={Eye} gradient="from-slate-800 via-indigo-800 to-blue-700" subtitle="See your site through the eyes of search engine and social bots" />

      <div className="stool-card">
        <label className="stool-label">Select Bot / Crawler</label>
        <div className="mt-2 flex flex-wrap gap-2">
          {bots.map((b) => (
            <button key={b} onClick={() => setSelectedBot(b)} className={`ui-button transition ${selectedBot === b ? "ctool-seg-btn active" : "ctool-seg-btn"}`}>
              {b}
            </button>
          ))}
        </div>

        <div className="mt-4 flex gap-2">
          <div className="ctool-field flex-1">
            <Globe className="h-4 w-4" />
            <input value={url} onChange={(e) => setUrl(e.target.value)} className="stool-bare-input flex-1" placeholder="Enter URL to view as bot (e.g., https://example.com)" />
          </div>
          <button onClick={viewAs} disabled={loading} className="ui-button ui-button-primary">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />} View as {selectedBot.split(" ")[0]}
          </button>
        </div>

        {error ? (
          <div className="stool-well mt-5 text-xs" role="alert">
            <div className="flex items-center gap-2"><ProvenanceBadge status="UNAVAILABLE" /><span className="stool-value">{error}</span></div>
            <p className="mt-2 stool-label">No page data is shown because the page could not be fetched. Nothing is estimated.</p>
          </div>
        ) : loading ? (
          <div className="ctool-empty mt-5"><p className="ctool-empty-text">Fetching the page as {selectedBot}...</p></div>
        ) : !result ? (
          <div className="ctool-empty mt-5">
            <div className="ctool-empty-icon"><Eye className="h-5 w-5 text-white" /></div>
            <h3 className="ctool-empty-title">Bot Viewer</h3>
            <p className="ctool-empty-text">Enter a URL and select a bot to fetch the page with that crawler's user-agent and check what robots.txt says about it.</p>
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="stool-title">Fetched as {result.bot}</span>
              <span className="flex flex-wrap items-center gap-2">
                <ProvenanceBadge status="MEASURED" />
                <span className={`app-badge ${result.status >= 200 && result.status < 400 ? "app-badge-success" : "app-badge-danger"}`}>HTTP {result.status}</span>
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Card label="robots.txt verdict" value={result.robots?.decision === "allowed" ? "Allowed" : result.robots?.decision === "blocked" ? "Blocked" : "Unknown"} sub={result.robots?.reason} />
              <Card label="Word count" value={result.htmlParsed ? result.wordCount : "n/a"} sub={result.htmlParsed ? "visible text, no JS rendering" : "Response is not HTML"} />
              <Card label="H1 headings" value={result.htmlParsed ? result.h1s?.length ?? 0 : "n/a"} />
              <Card label="Last checked" value={result.fetchedAt ? new Date(result.fetchedAt).toLocaleString() : "-"} />
            </div>
            <div className="stool-well">
              <div className="space-y-2 text-xs">
                <Row label="URL" value={result.url} />
                {result.redirected ? <Row label="Final URL" value={result.finalUrl} /> : null}
                <Row label="Title" value={result.title || "(none found)"} />
                <Row label="Meta" value={result.metaDescription || "(none found)"} />
                <Row label="Canonical" value={result.canonical || "(none found)"} />
                <Row label="Meta robots" value={result.metaRobots || "(none)"} />
                <Row label="X-Robots-Tag" value={result.headers?.xRobotsTag || "(none)"} />
                <Row label="H1" value={result.h1s?.length ? result.h1s.join(" | ") : "(none found)"} />
              </div>
            </div>
            <p className="text-[11px] stool-label">{result.note}</p>
            <details className="stool-well text-xs">
              <summary className="cursor-pointer stool-title">Raw details</summary>
              <div className="mt-3 space-y-2">
                <Row label="User-Agent" value={result.userAgent} mono />
                <Row label="Content-Type" value={result.headers?.contentType || "-"} mono />
                <Row label="Size" value={`${result.headers?.sizeKb ?? 0} KB${result.headers?.truncated ? " (truncated)" : ""}`} />
                <Row label="Load time" value={`${result.loadMs ?? 0} ms`} />
                <Row label="robots.txt" value={`${result.robots?.robotsUrl || ""}${result.robots?.httpStatus ? ` (HTTP ${result.robots.httpStatus})` : ""}`} mono />
                {result.robots?.matchedRules ? <Row label="Rules" value={`Disallow: ${(result.robots.matchedRules.disallow || []).join(", ") || "none"} / Allow: ${(result.robots.matchedRules.allow || []).join(", ") || "none"}`} mono /> : null}
              </div>
            </details>
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ label, value, mono }) {
  return (
    <div className="flex gap-3">
      <span className="w-24 flex-shrink-0 stool-label">{label}</span>
      <span className={`flex-1 stool-value break-all ${mono ? "font-mono" : ""}`}>{value}</span>
    </div>
  );
}

function Card({ label, value, sub }) {
  return (
    <div className="stool-well">
      <div className="stool-label">{label}</div>
      <div className="stool-title mt-1 break-words">{value}</div>
      {sub ? <div className="mt-1 text-[11px] stool-label">{sub}</div> : null}
    </div>
  );
}
