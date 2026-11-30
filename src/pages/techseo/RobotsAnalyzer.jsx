import { useEffect, useState } from "react";
import {
  Bot,
  Search,
  Download,
  Globe,
  CheckCircle2,
  AlertCircle,
  Copy,
  ExternalLink,
  Sparkles,
  FileText,
} from "lucide-react";
import { Link } from "react-router-dom";
import { analyzeRobots, robotsUrlFor } from "../../lib/robotsAnalysis.js";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import ToolLoadingBanner from "../../components/techseo/ToolLoadingBanner.jsx";
import { useTechSeoToolResult } from "../../hooks/useTechSeoToolResult.js";

const EMPTY_ROBOTS_RESULT = {
  url: "",
  robotsContent: "",
  sitemaps: [],
  totalChecks: 0,
  passed: 0,
  notFound: 0,
  checks: [],
};

function downloadTextFile(filename, text, type = "text/plain;charset=utf-8") {
  const blob = new Blob([text], { type });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

export default function RobotsAnalyzer() {
  const { project, projectUrl, hasProject, displayUrl } = useSelectedProjectDomain();
  const { result: d, saveResult, reload, persistenceError, isPending } = useTechSeoToolResult({
    toolKey: "robots",
    project,
    projectUrl,
    emptyResult: EMPTY_ROBOTS_RESULT,
  });
  const [isWooCommerce, setIsWooCommerce] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
  }, [projectUrl]);

  // Read the stored result on every visit, so this page never shows an older copy than the dashboard card.
  useEffect(() => {
    reload();
  }, [reload]);

  function currentRobotsUrl() {
    try {
      return robotsUrlFor(d.url || projectUrl);
    } catch {
      return "";
    }
  }

  function buildReportText() {
    const robotsUrl = currentRobotsUrl();
    return [
      "PGC Robots.txt Analysis",
      robotsUrl ? `URL: ${robotsUrl}` : `Input: ${displayUrl}`,
      `Checks: ${passedCount} passed, ${notFoundCount} not found`,
      "",
      "Checks",
      ...d.checks.map((item) => `- [${item.status === "pass" ? "PASS" : "NOT FOUND"}] ${item.name}: ${item.desc} (${item.badge})`),
      "",
      d.sitemaps?.length ? "Sitemaps" : "",
      ...(d.sitemaps || []).map((item) => `- ${item}`),
      d.sitemaps?.length ? "" : "",
      "robots.txt",
      d.robotsContent,
    ].filter((line, index, lines) => line || lines[index - 1]).join("\n");
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(d.robotsContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      downloadTextFile("robots.txt", d.robotsContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  function handleDownloadReport() {
    downloadTextFile("robots-analysis-report.txt", buildReportText());
  }

  function handleDownloadRobots() {
    downloadTextFile("robots.txt", d.robotsContent);
  }

  function handleOpenRobots() {
    const robotsUrl = currentRobotsUrl();
    if (robotsUrl) window.open(robotsUrl, "_blank", "noopener,noreferrer");
  }

  async function handleAnalyze() {
    setIsAnalyzing(true);
    setError("");
    try {
      if (!hasProject) throw new Error("Select a website in the nav before running this audit.");
      await saveResult(await analyzeRobots(projectUrl, { isWooCommerce }));
    } catch (err) {
      setError(err?.message || "Could not fetch robots.txt");
    } finally {
      setIsAnalyzing(false);
    }
  }

  const passedCount = d.checks.filter((c) => c.status === "pass").length;
  const notFoundCount = d.checks.filter((c) => c.status === "notfound").length;

  return (
    <div className="">
      <ToolLoadingBanner active={isPending} />
      {/* ─── Hero Header ─── */}
      <div className="robots-hero rounded-2xl border border-brand-600 bg-brand-500 p-6">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/90">
            <Bot className="h-6 w-6 text-white" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-white">Robots.txt Analyzer</h1>
            <p className="text-sm text-white">Fetch and analyze robots.txt files for SEO best practices</p>
          </div>
        </div>
        <div className="mt-4">
          <button
            type="button"
            onClick={handleDownloadReport}
            className="ui-button robots-report-button"
          >
            <Download className="h-3.5 w-3.5" /> Download Report
          </button>
        </div>
      </div>

      {/* ─── Generator promo ─── */}
      <div className="robots-promo mt-4 flex items-center justify-between rounded-2xl px-5 py-3">
        <div className="flex items-center gap-3">
          <FileText className="h-5 w-5" />
          <div>
            <span className="text-sm font-semibold">Need a custom robots.txt?</span>
            <span className="ml-2 rounded bg-college-green px-1.5 py-0.5 text-[10px] font-bold text-white">New Tool</span>
            <p className="text-xs">Use our advanced generator to create the perfect robots.txt file for your site</p>
          </div>
        </div>
        <Link
          to="/seo-tools/robots-generator"
          className="robots-promo-button ui-button"
        >
          Try Generator <ExternalLink className="h-3 w-3" />
        </Link>
      </div>

      {/* ─── URL Input ─── */}
      <div className="mt-6 rounded-2xl border border-white/10 bg-white/[0.02] p-6">
        <div className="text-sm font-semibold text-white/60 mb-3">Enter Domain URL</div>
        <div className="flex items-center gap-2">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2.5">
            <Globe className="h-4 w-4 text-white/40" />
            <input
              value={displayUrl}
              readOnly
              onKeyDown={(e) => {
                if (e.key === "Enter") handleAnalyze();
              }}
              className="flex-1 cursor-not-allowed bg-transparent text-sm text-white placeholder:text-white/30 focus:outline-none"
              placeholder="Select a website in the nav"
            />
          </div>
          <button
            onClick={handleAnalyze}
            disabled={isAnalyzing || !hasProject}
            className="flex items-center gap-2 rounded-xl bg-rose-500 px-5 py-2.5 text-sm font-semibold text-white shadow transition hover:bg-rose-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Search className={`h-4 w-4 ${isAnalyzing ? "animate-pulse" : ""}`} /> {isAnalyzing ? "Analyzing..." : "Analyze"}
          </button>
        </div>
        {(error || persistenceError) && <p className="mt-3 text-xs font-semibold text-rose-300">{error || persistenceError}</p>}
        <label className="mt-3 flex items-center gap-2 text-xs text-white/50">
          <input
            type="checkbox"
            checked={isWooCommerce}
            onChange={(e) => setIsWooCommerce(e.target.checked)}
            className="accent-brand-500 h-3.5 w-3.5 rounded"
          />
          WooCommerce Site
          <span className="text-white/30">(Include cart, checkout, product sitemap checks)</span>
        </label>
      </div>

      {/* ─── Results: Two-column layout ─── */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {/* Left: Analysis Results */}
        <div>
          <div className="flex items-center gap-3 mb-4">
            <AlertCircle className="h-5 w-5 text-rose-400" />
            <div>
              <div className="font-display text-base font-bold">Analysis Results</div>
              <div className="flex items-center gap-3 text-xs text-white/50">
                <span className="flex items-center gap-1">
                  <CheckCircle2 className="h-3 w-3 text-emerald-400" /> {passedCount} passed
                </span>
                <span className="flex items-center gap-1">
                  <AlertCircle className="h-3 w-3 text-white/30" /> {notFoundCount} not found
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            {d.checks.map((check, i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.04] bg-white/[0.01] px-4 py-3 transition hover:bg-white/[0.03]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {check.status === "pass" ? (
                    <CheckCircle2 className="h-5 w-5 flex-shrink-0 text-emerald-400" />
                  ) : (
                    <AlertCircle className="h-5 w-5 flex-shrink-0 text-white/25" />
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white/90">{check.name}</div>
                    <div className="text-[11px] text-white/35">{check.desc}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      check.status === "pass"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {check.badge}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: robots.txt Content */}
        <div>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-amber-400" />
              <div className="font-display text-base font-bold">robots.txt Content</div>
              <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/40">
                {d.robotsContent.split("\n").length} lines
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleCopy}
                className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white/60 transition hover:bg-white/[0.08]"
              >
                <Copy className="h-3 w-3" /> {copied ? "Copied!" : "Copy"}
              </button>
              <button
                type="button"
                onClick={handleDownloadRobots}
                className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white/60 transition hover:bg-white/[0.08]"
              >
                <Download className="h-3 w-3" /> Download
              </button>
              <button
                type="button"
                onClick={handleOpenRobots}
                className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white/60 transition hover:bg-white/[0.08]"
              >
                <ExternalLink className="h-3 w-3" /> Open
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-ink-800 overflow-hidden">
            <pre className="overflow-x-auto p-4 text-[12px] leading-relaxed text-emerald-300/80 font-mono">
              {d.robotsContent}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
