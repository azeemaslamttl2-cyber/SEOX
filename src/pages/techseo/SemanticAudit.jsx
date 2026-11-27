import { useEffect, useState } from "react";
import {
  Search,
  Globe,
  Download,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Heading,
  Tags,
  Brain,
  Link2,
  Image,
  Languages,
  Gauge,
  BarChart3,
  Type,
  Copy,
  FileDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { csvEscape } from "../../lib/contentTools.js";
import { fetchServerEntities } from "../../lib/serverNlp.js";
import { exportSemanticPdf } from "../../lib/semanticExport.js";
import { fetchCrawlTarget } from "../../lib/siteCrawler.js";
import { auditPage as runPageAudit } from "../../lib/semanticAudit.js";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import ToolLoadingBanner from "../../components/techseo/ToolLoadingBanner.jsx";
import SemanticCompetitors from "../../components/techseo/SemanticCompetitors.jsx";
import { useTechSeoToolResult } from "../../hooks/useTechSeoToolResult.js";
import ModuleRunSchedule from "../../components/techseo/ModuleRunSchedule.jsx";

const EMPTY_SEMANTIC_RESULT = {
  url: "",
  cachedAgo: "Not run",
  seoScore: 0,
  semanticScore: 0,
  performanceScore: 0,
  targetKeyword: "",
  summaryAlert: null,
  keywordCloud: [],
  keywordOccurrences: [],
  seoAnalysis: [],
  headingHierarchy: [],
  relevantKeywords: [],
  entities: [],
  hyperlinks: [],
  imageAlts: [],
  languageEncoding: [],
  performance: [],
  plainText: "",
};

/* ── Score Gauge ── */
function ScoreGauge({ score, label, size = 120, color = "brand" }) {
  const r = (size - 12) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (score / 100) * circ;
  const colors = {
    brand: { stroke: "url(#gaugeGradBrand)", glow: "bg-brand-500/20", text: "text-brand-300" },
    blue: { stroke: "url(#gaugeGradBlue)", glow: "bg-blue-500/20", text: "text-blue-300" },
    emerald: { stroke: "url(#gaugeGradEmerald)", glow: "bg-emerald-500/20", text: "text-emerald-300" },
    rose: { stroke: "url(#gaugeGradRose)", glow: "bg-rose-500/20", text: "text-rose-300" },
  };
  const c = colors[color] || colors.brand;
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative" style={{ width: size, height: size }}>
        <div className={`absolute inset-0 rounded-full ${c.glow} blur-2xl`} />
        <svg width={size} height={size} className="-rotate-90 relative z-10">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e2e5ee" strokeWidth="8" />
          <circle
            cx={size / 2} cy={size / 2} r={r} fill="none"
            stroke={c.stroke} strokeWidth="8" strokeLinecap="round"
            strokeDasharray={circ} strokeDashoffset={offset}
            style={{ transition: "stroke-dashoffset 700ms ease" }}
          />
          <defs>
            <linearGradient id="gaugeGradBrand" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#df3c27" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>
            <linearGradient id="gaugeGradBlue" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#3b82f6" />
              <stop offset="100%" stopColor="#06b6d4" />
            </linearGradient>
            <linearGradient id="gaugeGradEmerald" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#10b981" />
              <stop offset="100%" stopColor="#34d399" />
            </linearGradient>
            <linearGradient id="gaugeGradRose" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#f43f5e" />
              <stop offset="100%" stopColor="#c72f1d" />
            </linearGradient>
          </defs>
        </svg>
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center">
          <span className="font-display text-3xl font-black text-white">{score}</span>
          <span className="text-[9px] font-bold uppercase tracking-wider text-white/40">/ 100</span>
        </div>
      </div>
      <span className={`text-xs font-bold ${c.text}`}>{label}</span>
    </div>
  );
}

/* ── Status Icon ── */
function StatusIcon({ status }) {
  if (status === "pass") return <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15"><CheckCircle2 className="h-4.5 w-4.5 text-emerald-400" /></span>;
  if (status === "fail") return <span className="flex h-7 w-7 items-center justify-center rounded-full bg-rose-500/15"><XCircle className="h-4.5 w-4.5 text-rose-400" /></span>;
  return <span className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-500/15"><AlertTriangle className="h-4.5 w-4.5 text-amber-400" /></span>;
}

/* ── Section Wrapper ── */
function Section({ id, icon: Icon, title, description, children, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-white/[0.015]">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-4 px-6 py-4 text-left transition hover:bg-white/[0.02]"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500/10">
            <Icon className="h-5 w-5 text-brand-400" />
          </span>
          <div>
            <h3 className="font-display text-sm font-bold text-white/90">{title}</h3>
            {description && <p className="text-[11px] text-white/35">{description}</p>}
          </div>
        </div>
        {open ? <ChevronUp className="h-4 w-4 text-white/25" /> : <ChevronDown className="h-4 w-4 text-white/25" />}
      </button>
      {open && <div className="border-t border-white/[0.04] px-6 py-5">{children}</div>}
    </div>
  );
}

/* ── Top Keywords (ranked list) ── */
const CORE_TAGS = [["inTitle", "Title"], ["inMeta", "Meta"], ["inH1", "H1"]];

function TopKeywords({ keywords = [] }) {
  const rows = keywords.slice(0, 10);
  if (!rows.length) {
    return (
      <div className="app-empty-state">
        <p>No keyword data for this page yet.</p>
      </div>
    );
  }
  const max = Math.max(1, ...rows.map((kw) => kw.count));
  const columns = "grid grid-cols-[1.5rem_minmax(0,1fr)_3rem_3.5rem] items-center gap-3 px-3";
  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.08]">
      <div className={`${columns} border-b border-white/[0.08] py-2 text-[10px] font-bold uppercase tracking-wider text-white/40`}>
        <span>#</span>
        <span>Keyword</span>
        <span className="text-right">Count</span>
        <span className="text-right">Density</span>
      </div>
      <ol>
        {rows.map((kw, i) => (
          <li key={kw.keyword} className={`${columns} border-b border-white/[0.04] py-2 transition last:border-b-0 hover:bg-white/[0.03]`}>
            <span className="text-[11px] font-semibold tabular-nums text-white/35">{i + 1}</span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-semibold text-white/85" title={kw.keyword}>{kw.keyword}</span>
                {CORE_TAGS.filter(([key]) => kw[key]).map(([key, label]) => (
                  <span key={key} className="shrink-0 rounded border border-white/10 px-1.5 text-[9px] font-semibold uppercase text-white/45" title={`Used in the ${label} tag`}>
                    {label}
                  </span>
                ))}
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                <div className="h-full rounded-full" style={{ width: `${(kw.count / max) * 100}%`, backgroundColor: "#2a78d6" }} />
              </div>
            </div>
            <span className="text-right text-[12px] font-semibold tabular-nums text-white/80">{kw.count}</span>
            <span className="text-right text-[12px] tabular-nums text-white/50">{kw.density}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ── Mini Pie Chart (SVG) ── */
function PieChart({ data = [], size = 180 }) {
  const total = data.reduce((sum, d) => sum + d.percent, 0);
  // With no data every slice angle is NaN, so nothing but the centre
  // circle used to paint — which read as a solid dark disc.
  if (!data.length || total <= 0) {
    return (
      <div className="app-empty-state" style={{ minHeight: size }}>
        <p>No occurrence data for this page yet.</p>
      </div>
    );
  }
  let cumulative = 0;
  const slices = data.map((d) => {
    const start = cumulative;
    cumulative += (d.percent / total) * 360;
    return { ...d, startAngle: start, endAngle: cumulative };
  });

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function describeArc(cx, cy, r, startAngle, endAngle) {
    const start = polarToCartesian(cx, cy, r, endAngle);
    const end = polarToCartesian(cx, cy, r, startAngle);
    const largeArc = endAngle - startAngle > 180 ? 1 : 0;
    return `M ${cx} ${cy} L ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 0 ${end.x} ${end.y} Z`;
  }

  const cx = size / 2, cy = size / 2, r = size / 2 - 4;
  return (
    <div className="flex flex-col items-center gap-3">
      <svg width={size} height={size}>
        {slices.map((s, i) => (
          <path key={i} d={describeArc(cx, cy, r, s.startAngle, s.endAngle)} fill={s.color} stroke="#ffffff" strokeWidth="2" />
        ))}
        <circle cx={cx} cy={cy} r={r * 0.5} fill="#ffffff" />
      </svg>
      <div className="flex flex-wrap justify-center gap-x-4 gap-y-1">
        {data.map((d, i) => (
          <div key={i} className="flex items-center gap-1.5 text-[11px] text-white/60">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: d.color }} />
            {d.term} ({d.percent}%)
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Navigation Tabs ── */
const navSections = [
  { id: "summary", label: "Summary", icon: BarChart3 },
  { id: "seo-analysis", label: "SEO Analysis", icon: FileText },
  { id: "headings", label: "Page Map", icon: Heading },
  { id: "keywords", label: "Keywords", icon: Tags },
  { id: "entities", label: "Entities", icon: Brain },
  { id: "links", label: "Outbound Links", icon: Link2 },
  { id: "images", label: "Images", icon: Image },
  { id: "language", label: "Language", icon: Languages },
  { id: "performance", label: "Performance", icon: Gauge },
  { id: "competitors", label: "Competitors", icon: BarChart3 },
  { id: "plaintext", label: "Plain Text", icon: Type },
];

const FETCH_META_PATH = "/api/fetch-url-meta";

function getApiUrls(path) {
  if (
    import.meta.env?.DEV &&
    typeof window !== "undefined" &&
    ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
    window.location.port === "5173"
  ) {
    return [path, `http://127.0.0.1:8788${path}`];
  }

  return [path];
}

async function fetchPageHtml(url) {
  const path = `${FETCH_META_PATH}?url=${encodeURIComponent(url)}&returnHtml=true`;
  let lastError = null;

  for (const endpoint of getApiUrls(path)) {
    try {
      const response = await fetch(endpoint, { headers: { Accept: "application/json" } });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload?.html) return payload.html;
      lastError = new Error(payload?.error || `HTML fetch failed (${response.status})`);
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) console.warn("Semantic HTML fetch unavailable:", lastError.message);
  return "";
}

const auditPage = (url) => runPageAudit(url, { fetchCrawlTarget, fetchPageHtml, fetchEntities: fetchServerEntities });

async function measureCompetitorPage(url) {
  const page = await auditPage(url);
  if (page.status >= 400) throw new Error(`The page returned HTTP ${page.status}`);
  if (!page.html) throw new Error("The site did not return the page content");
  return { seoScore: page.result.seoScore, semanticScore: page.result.semanticScore, text: page.text };
}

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

function rowsToCsv(headers, rows) {
  return [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => headers.map((header) => csvEscape(row[header] ?? "")).join(",")),
  ].join("\n");
}

export default function SemanticAudit() {
  const { project, projectUrl, hasProject, displayUrl } = useSelectedProjectDomain();
  const { result, saveResult, reload, persistenceError, isPending, savedStatus } = useTechSeoToolResult({
    toolKey: "semantic",
    project,
    projectUrl,
    emptyResult: EMPTY_SEMANTIC_RESULT,
  });
  const d = result;
  const [activeSection, setActiveSection] = useState("summary");
  const [linkPage, setLinkPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const linksPerPage = 10;

  useEffect(() => {
    setLinkPage(1);
    setActiveSection("summary");
    setError("");
    setNotice("");
  }, [projectUrl]);

  async function exportPdf() {
    setError("");
    try {
      await exportSemanticPdf(d);
    } catch (err) {
      setError(err?.message || "Could not export the PDF.");
    }
  }

  async function analyze() {
    setLoading(true);
    setError("");
    setNotice("");

    try {
      if (!hasProject) throw new Error("Select a website in the nav before running this audit.");
      const { result: next } = await auditPage(projectUrl);

      await saveResult(next);
      setLinkPage(1);
      setActiveSection("summary");
    } catch (err) {
      setError(err?.message || "Could not run the semantic audit.");
    } finally {
      setLoading(false);
    }
  }

  async function copyTable(rows, columns, label) {
    const text = rows
      .map((row) => columns.map((column) => row[column] ?? "").join("\t"))
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copied to clipboard.`);
    } catch {
      downloadTextFile(`${label.toLowerCase().replace(/\s+/g, "-")}.txt`, text);
      setNotice(`${label} copied as a text download because clipboard access was blocked.`);
    }
  }

  function exportRows(filename, rows, columns, label) {
    downloadTextFile(filename, rowsToCsv(columns, rows), "text/csv;charset=utf-8");
    setNotice(`${label} exported.`);
  }

  return (
    <div className="">
      <ToolLoadingBanner active={isPending} />

      {/* ─────────── HERO ─────────── */}
      <div className="semantic-hero relative overflow-hidden rounded-3xl border border-brand-600 bg-brand-500">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -right-20 -top-20 h-80 w-80 rounded-full bg-blue-500/[0.08] blur-[100px]" />
          <div className="absolute -bottom-10 -left-10 h-60 w-60 rounded-full bg-cyan-500/[0.05] blur-[80px]" />
          <div className="absolute inset-0 opacity-[0.03]" style={{ backgroundImage: "radial-gradient(circle at 1px 1px, white 1px, transparent 0)", backgroundSize: "24px 24px" }} />
        </div>
        <div className="relative z-10 flex flex-col gap-6 p-6 lg:flex-row lg:items-center lg:p-8">
          <div className="flex-1">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/20 ring-1 ring-blue-500/30">
                <Brain className="h-5 w-5 text-blue-400" />
              </div>
              <div>
                <h1 className="font-display text-2xl font-black tracking-tight text-white">Semantic Audit</h1>
                <p className="text-xs text-white/40">In-depth semantic & on-page analysis</p>
              </div>
            </div>
            <div className="mt-5 flex items-center gap-2">
              <div className="flex flex-1 items-center gap-2 rounded-xl border border-white/70 bg-white px-4 py-2.5">
                <Globe className="h-4 w-4 text-blue-400/60" />
                <input
                  value={displayUrl}
                  readOnly
                  onKeyDown={(e) => {
                    if (e.key === "Enter") analyze();
                  }}
                  className="flex-1 cursor-not-allowed bg-transparent text-sm text-college-blue placeholder:text-college-blue/60 focus:outline-none"
                  placeholder="Select a website in the nav"
                />
              </div>
              <button
                type="button"
                onClick={analyze}
                disabled={loading || !hasProject}
                className="ui-button semantic-analyze-button rounded-xl"
              >
                <Search className={`h-4 w-4 ${loading ? "animate-pulse" : ""}`} /> {loading ? "Analyzing..." : "Analyze"}
              </button>
            </div>
            {(error || persistenceError) && (
              <p className="mt-3 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200">
                {error || persistenceError}
              </p>
            )}
            {notice && (
              <p className="mt-3 rounded-lg border border-blue-500/20 bg-blue-500/10 px-3 py-2 text-xs font-semibold text-blue-200">
                {notice}
              </p>
            )}
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={exportPdf}
                disabled={!d.url || loading || isPending}
                className="ui-button semantic-secondary-button"
              >
                <Download className="h-3 w-3" /> Export PDF
              </button>
              <span className="ml-1 text-[11px] text-white"><Clock className="mr-0.5 inline h-3 w-3" /> {d.cachedAgo}</span>
            </div>
          </div>
          {/* Scores */}
          <div className="flex items-center gap-6 lg:pr-4">
            <ScoreGauge score={d.seoScore} label="SEO Score" color="brand" size={100} />
            <ScoreGauge score={d.semanticScore} label="Semantic" color="blue" size={100} />
            <ScoreGauge score={d.performanceScore} label="Performance" color="rose" size={100} />
          </div>
        </div>
      </div>

      <ModuleRunSchedule projectId={project?.id} module="semantic" label="Semantic Audit" result={result} hasRun={savedStatus === "saved"} onNewer={reload} />

      {/* ─────────── Section Navigation (horizontal tabs) ─────────── */}
      <div className="mt-4">
        <div className="semantic-tabs flex flex-wrap items-center gap-1 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-1.5">
          {navSections.map((sec) => {
            const Icon = sec.icon;
            const isActive = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => setActiveSection(sec.id)}
                role="tab"
                aria-selected={isActive}
                className={`semantic-tab flex items-center gap-1.5 rounded-xl px-3 py-2 text-[12px] font-semibold transition whitespace-nowrap ${
                  isActive ? "bg-blue-500/15 text-blue-300 ring-1 ring-blue-500/30" : "text-white/45 hover:bg-white/[0.04] hover:text-white/70"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {sec.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ─────────── SECTIONS ─────────── */}
      <div className="mt-6 space-y-4">

        {/* ── SUMMARY ── */}
        <div id="semantic-summary" className={activeSection === "summary" ? "" : "hidden"}>
          <Section id="summary" icon={BarChart3} title="Summary Overview" description="Top keywords and occurrence distribution" defaultOpen={true}>
            <div className="grid gap-6 lg:grid-cols-2">
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-white/40">Page Optimized For</h4>
                <TopKeywords keywords={d.relevantKeywords} />
              </div>
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-white/40">Keyword Occurrences</h4>
                <PieChart data={d.keywordOccurrences} />
              </div>
            </div>
            {/* Alert */}
            <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3">
              <AlertTriangle className="h-5 w-5 flex-shrink-0 text-amber-400 mt-0.5" />
              <p className="text-sm text-amber-200/80">
                {d.summaryAlert || (
                  <>
                    The primary term <strong className="text-amber-300">{d.targetKeyword || "page topic"}</strong> needs stronger representation in the page.
                  </>
                )}
              </p>
            </div>
          </Section>
        </div>

        {/* ── SEO ANALYSIS ── */}
        <div id="semantic-seo-analysis" className={activeSection === "seo-analysis" ? "" : "hidden"}>
          <Section id="seo-analysis" icon={FileText} title="SEO Analysis of the Page" description="Technical and editorial on-page criteria" defaultOpen={true}>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Criterion</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Value</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-20">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {d.seoAnalysis.map((item, i) => (
                    <tr key={i} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 text-[13px] font-medium text-white/70 whitespace-nowrap">{item.criterion}</td>
                      <td className="py-3 pr-4">
                        <div className="text-[13px] text-white/60">{item.value || <span className="italic text-white/25">empty</span>}</div>
                        {item.note && <div className="mt-1 text-[11px] italic text-amber-300/70">{item.note}</div>}
                      </td>
                      <td className="py-3 text-center"><StatusIcon status={item.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>

        {/* ── HEADING HIERARCHY ── */}
        <div id="semantic-headings" className={activeSection === "headings" ? "" : "hidden"}>
          <Section id="headings" icon={Heading} title="Page Title Hierarchy" description="Check the heading structure of your page">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40 w-32">HTML Title Tag</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Title Text</th>
                  </tr>
                </thead>
                <tbody>
                  {d.headingHierarchy.map((item, i) => (
                    <tr key={i} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
                      <td className="py-3 pr-4">
                        <span className="rounded-md bg-blue-500/10 px-2 py-0.5 text-[12px] font-mono font-bold text-blue-300">{item.tag}</span>
                      </td>
                      <td className="py-3 text-[13px] text-white/70">{item.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {d.headingHierarchy.length === 0 && (
                <div className="py-8 text-center text-sm text-white/30">No headings found on this page.</div>
              )}
            </div>
          </Section>
        </div>

        {/* ── RELEVANT KEYWORDS ── */}
        <div id="semantic-keywords" className={activeSection === "keywords" ? "" : "hidden"}>
          <Section id="keywords" icon={Tags} title="Relevant Keywords & Tag Presence" description="Keywords most often found in the text and their presence in HTML tags">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Keyword</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-16">Count</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-14">Title</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-14">Meta</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-14">H1</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-14">H2</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-14">H3</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-14">URL</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-14">Alt</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-16">Density</th>
                  </tr>
                </thead>
                <tbody>
                  {d.relevantKeywords.map((kw, i) => (
                    <tr key={i} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
                      <td className="py-3 pr-3 text-[13px] font-medium text-blue-300">{kw.keyword}</td>
                      <td className="py-3 text-center text-[13px] text-white/60">{kw.count}</td>
                      <td className="py-3 text-center">{kw.inTitle ? <TagDot color="emerald" /> : <TagDotEmpty />}</td>
                      <td className="py-3 text-center">{kw.inMeta ? <TagDot color="emerald" /> : <TagDotEmpty />}</td>
                      <td className="py-3 text-center">{kw.inH1 ? <TagDot color="emerald" /> : <TagDotEmpty />}</td>
                      <td className="py-3 text-center">{kw.inH2 ? <TagDot color="emerald" /> : <TagDotEmpty />}</td>
                      <td className="py-3 text-center">{kw.inH3 ? <TagDot color="emerald" /> : <TagDotEmpty />}</td>
                      <td className="py-3 text-center">{kw.inUrl ? <TagDot color="emerald" /> : <TagDotEmpty />}</td>
                      <td className="py-3 text-center">{kw.inAlt ? <TagDot color="emerald" /> : <TagDotEmpty />}</td>
                      <td className="py-3 text-center"><span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-emerald-500/15 px-2 text-[11px] font-bold text-emerald-300">{kw.density}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>

        {/* ── ENTITIES ── */}
        <div id="semantic-entities" className={activeSection === "entities" ? "" : "hidden"}>
          <Section id="entities" icon={Brain} title="Analysis of Entities Found on the Page" description="Named entities sorted by relevance to the text being analyzed">
            <div className="mb-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => exportRows("semantic-entities.csv", d.entities, ["entity", "correspondingTerm", "englishLogin", "confidence", "wikidataId", "wikiUrl"], "Entities")}
                className="flex items-center gap-1.5 rounded-lg bg-blue-500/15 px-3 py-1.5 text-[11px] font-bold text-blue-300 ring-1 ring-blue-500/25"
              >
                <FileDown className="h-3 w-3" /> Excel
              </button>
              <button
                type="button"
                onClick={() => copyTable(d.entities, ["entity", "correspondingTerm", "englishLogin", "confidence", "wikidataId", "wikiUrl"], "Entities")}
                className="flex items-center gap-1.5 rounded-lg bg-blue-500/15 px-3 py-1.5 text-[11px] font-bold text-blue-300 ring-1 ring-blue-500/25"
              >
                <Copy className="h-3 w-3" /> Copy
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="flex items-center gap-1.5 rounded-lg bg-blue-500/15 px-3 py-1.5 text-[11px] font-bold text-blue-300 ring-1 ring-blue-500/25"
              >
                <FileDown className="h-3 w-3" /> Print
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Entity</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Corresponding Term</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">English</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40">Confidence</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Type</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Wikipedia</th>
                  </tr>
                </thead>
                <tbody>
                  {d.entities.map((ent, i) => (
                    <tr key={i} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
                      <td className="py-3 pr-3 text-[13px] font-medium text-white/80">{ent.entity}</td>
                      <td className="py-3 pr-3 text-[13px] text-white/60">{ent.correspondingTerm}</td>
                      <td className="py-3 pr-3 text-[13px] text-white/60">{ent.englishLogin}</td>
                      <td className="py-3 text-center">
                        <span className="inline-flex items-center rounded-md bg-blue-500/10 px-2 py-0.5 text-[12px] font-bold text-blue-300">
                          {ent.confidence.toFixed(2)}
                        </span>
                      </td>
                      <td className="py-3 pr-3 text-[12px] font-mono text-white/40">{ent.wikidataId}</td>
                      <td className="py-3">
                        <a href={ent.wikiUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12px] text-blue-400 hover:text-blue-300 hover:underline">
                          Link <ExternalLink className="h-3 w-3" />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>

        {/* ── HYPERLINKS ── */}
        <div id="semantic-links" className={activeSection === "links" ? "" : "hidden"}>
          <Section id="links" icon={Link2} title="Analysis of Hyperlinks (Outgoing Links)" description="Outgoing links from the analyzed page">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Links</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40 w-28">HTTP Code</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40 w-28">Category</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">First Link Anchor</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40 w-20">Title</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40 w-20">Rel</th>
                  </tr>
                </thead>
                <tbody>
                  {d.hyperlinks.slice((linkPage - 1) * linksPerPage, linkPage * linksPerPage).map((link, i) => (
                    <tr key={i} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
                      <td className="py-3 pr-3 text-[13px] font-medium text-amber-300/80">{link.link}</td>
                      <td className="py-3 pr-3 text-[13px] text-white/40">{link.httpCode}</td>
                      <td className="py-3 pr-3 text-[13px] text-white/40">{link.category || "—"}</td>
                      <td className="py-3 pr-3 text-[13px] text-white/60">{link.anchor}</td>
                      <td className="py-3 pr-3 text-[13px] text-white/40">{link.titleAttr || "—"}</td>
                      <td className="py-3 text-[13px] text-white/60">{link.relAttr}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Pagination */}
            {d.hyperlinks.length > linksPerPage && (
              <div className="mt-4 flex items-center justify-center gap-2">
                <button onClick={() => setLinkPage(Math.max(1, linkPage - 1))} disabled={linkPage === 1} className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 text-white/50 transition hover:bg-white/[0.05] disabled:opacity-30">
                  <ChevronLeft className="h-4 w-4" />
                </button>
                {Array.from({ length: Math.ceil(d.hyperlinks.length / linksPerPage) }, (_, i) => (
                  <button key={i} onClick={() => setLinkPage(i + 1)} className={`flex h-8 w-8 items-center justify-center rounded-lg text-[12px] font-bold transition ${linkPage === i + 1 ? "bg-blue-500/20 text-blue-300 ring-1 ring-blue-500/30" : "text-white/40 hover:bg-white/[0.05]"}`}>
                    {i + 1}
                  </button>
                ))}
                <button onClick={() => setLinkPage(Math.min(Math.ceil(d.hyperlinks.length / linksPerPage), linkPage + 1))} disabled={linkPage === Math.ceil(d.hyperlinks.length / linksPerPage)} className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 text-white/50 transition hover:bg-white/[0.05] disabled:opacity-30">
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </Section>
        </div>

        {/* ── IMAGE ALT TAGS ── */}
        <div id="semantic-images" className={activeSection === "images" ? "" : "hidden"}>
          <Section id="images" icon={Image} title="Analysis of Image Alt Tags" description="Check if images have proper alt text for accessibility and SEO">
            <div className="mb-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => exportRows("semantic-image-alts.csv", d.imageAlts, ["source", "alt", "titleAttr", "dimensions"], "Image alt data")}
                className="flex items-center gap-1.5 rounded-lg bg-blue-500/15 px-3 py-1.5 text-[11px] font-bold text-blue-300 ring-1 ring-blue-500/25"
              >
                <FileDown className="h-3 w-3" /> Excel
              </button>
              <button
                type="button"
                onClick={() => copyTable(d.imageAlts, ["source", "alt", "titleAttr", "dimensions"], "Image alt data")}
                className="flex items-center gap-1.5 rounded-lg bg-blue-500/15 px-3 py-1.5 text-[11px] font-bold text-blue-300 ring-1 ring-blue-500/25"
              >
                <Copy className="h-3 w-3" /> Copy
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="flex items-center gap-1.5 rounded-lg bg-blue-500/15 px-3 py-1.5 text-[11px] font-bold text-blue-300 ring-1 ring-blue-500/25"
              >
                <FileDown className="h-3 w-3" /> PDF
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Source</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Alt Attribute</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40 w-20">Title</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40 w-28">Dimensions</th>
                  </tr>
                </thead>
                <tbody>
                  {d.imageAlts.map((img, i) => (
                    <tr key={i} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
                      <td className="py-3 pr-3 max-w-[300px]">
                        <div className="truncate text-[12px] font-mono text-white/40">{img.source}</div>
                      </td>
                      <td className="py-3 pr-3 text-[13px]">
                        {img.alt ? (
                          <span className="text-white/70">{img.alt}</span>
                        ) : (
                          <span className="italic text-rose-400/70">Missing</span>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-[13px] text-white/40">{img.titleAttr || "—"}</td>
                      <td className="py-3 text-[13px] text-white/50">{img.dimensions}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>

        {/* ── LANGUAGE & ENCODING ── */}
        <div id="semantic-language" className={activeSection === "language" ? "" : "hidden"}>
          <Section id="language" icon={Languages} title="Language and Encoding" description="Language settings and character encoding detection">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Criterion Analysed</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {d.languageEncoding.map((item, i) => (
                    <tr key={i} className={`border-b border-white/[0.03] transition hover:bg-white/[0.02] ${i % 2 === 0 ? "bg-white/[0.01]" : ""}`}>
                      <td className="py-3 pr-4 text-[13px] font-medium text-white/70">{item.criterion}</td>
                      <td className="py-3 text-[13px] text-white/60">
                        {item.value === "not filled in" ? (
                          <span className="italic text-white/30">{item.value}</span>
                        ) : (
                          item.value
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>

        {/* ── PERFORMANCE ── */}
        <div id="semantic-performance" className={activeSection === "performance" ? "" : "hidden"}>
          <Section id="performance" icon={Gauge} title="Page Performance on Mobile" description="Lighthouse performance diagnostics summary (cached for 10 minutes)">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-[11px] text-white/30">Performance score of the page</p>
              <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.02] px-4 py-2">
                <span className="text-lg font-black text-rose-400">{d.performanceScore}</span>
                <span className="text-[11px] text-white/30">/ 100</span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Metric</th>
                    <th className="pb-3 text-left text-[11px] font-bold uppercase tracking-wider text-white/40">Explanation</th>
                    <th className="pb-3 text-right text-[11px] font-bold uppercase tracking-wider text-white/40 w-32">Value</th>
                    <th className="pb-3 text-center text-[11px] font-bold uppercase tracking-wider text-white/40 w-16">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {d.performance.map((item, i) => (
                    <tr key={i} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 text-[13px] font-semibold text-white/80 whitespace-nowrap">{item.metric}</td>
                      <td className="py-3 pr-4 text-[12px] text-white/45 leading-relaxed">{item.explanation}</td>
                      <td className="py-3 pr-4 text-right text-[13px] font-medium text-white/70">{item.value}</td>
                      <td className="py-3 text-center"><StatusIcon status={item.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>

        {/* ── COMPETITOR ANALYSIS ── */}
        <div id="semantic-competitors" className={activeSection === "competitors" ? "" : "hidden"}>
          <Section id="competitors" icon={BarChart3} title="Competitor Comparison" description="Real pages measured against yours, with their source">
            <SemanticCompetitors key={projectUrl} active={activeSection === "competitors"} project={project} projectUrl={projectUrl} audit={d} measurePage={measureCompetitorPage} />
          </Section>
        </div>

        {/* ── PLAIN TEXT ── */}
        <div id="semantic-plaintext" className={activeSection === "plaintext" ? "" : "hidden"}>
          <Section id="plaintext" icon={Type} title="Plain Text of the Page" description="The full text extracted from the page content">
            <div className="max-h-[400px] overflow-y-auto rounded-xl border border-white/[0.06] bg-ink-900/60 p-4">
              <pre className="whitespace-pre-wrap text-[12px] leading-relaxed text-white/55 font-sans">
                {d.plainText}
              </pre>
            </div>
          </Section>
        </div>

      </div>
    </div>
  );
}

/* ── Helper: Tag presence dot ── */
function TagDot({ color }) {
  const colors = { emerald: "bg-emerald-400 shadow-emerald-400/50" };
  return <span className={`inline-block h-3 w-3 rounded-full ${colors[color] || colors.emerald} shadow-sm`} />;
}
function TagDotEmpty() {
  return <span className="inline-block h-3 w-3 rounded-full border border-white/10 bg-transparent" />;
}
