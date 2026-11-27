import { useEffect, useRef, useState } from "react";
import {
  ShieldCheck,
  Search,
  Download,
  Clock,
  CheckCircle2,
  XCircle,
  ChevronUp,
  ChevronDown,
  Globe,
  FileText,
  ClipboardCheck,
  Sparkles,
  ArrowRight,
  Shield,
  Code2,
  FileCheck,
  Footprints,
  Share2,
  Eye,
  UserCircle,
  Home,
  Settings2,
  Loader2,
  Info,
} from "lucide-react";
import { fetchCrawlTarget } from "../../lib/siteCrawler.js";
import { normalizeEeatResult, EMPTY_EEAT_RESULT } from "../../lib/eeatAuditUtils.js";
import { exportEeatPdf } from "../../lib/eeatExport.js";
import { runEeatAudit } from "../../lib/eeatAudit.js";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { useTechSeoToolResult } from "../../hooks/useTechSeoToolResult.js";
import ModuleRunSchedule from "../../components/techseo/ModuleRunSchedule.jsx";
import { useAuth } from "../../context/AuthContext.jsx";

const EEAT_DETAIL_LIBRARY = {
  "SSL Certificate (HTTPS)": {
    sourceName: "SSL Certificate (HTTPS)",
    description: "Website uses secure HTTPS connection",
    tutorial: "https://www.youtube.com/watch?v=hBr-C9OXgjg",
    recommendation: "Serve the site over HTTPS, redirect HTTP to HTTPS, and keep the certificate valid.",
  },
  "Canonical Tag Set": {
    sourceName: "Canonical Tag Set",
    description: "Canonical URL defined for page",
    tutorial: "https://youtu.be/HU5gxX55ebA",
    recommendation: "Add a canonical tag that points to the preferred URL for this page.",
  },
  "Open Graph Tags": {
    sourceName: "Open Graph Tags",
    description: "OG meta tags for social sharing",
    tutorial: "https://youtu.be/YcDBP9mThwg",
    recommendation: "Add core Open Graph tags such as og:title, og:description, og:url, and og:image.",
  },
  "Organization Schema": {
    sourceName: "Organization Schema",
    description: "Business/company structured data",
    tutorial: "https://youtu.be/xuXEHngLbZk",
    recommendation: "Add Organization or WebSite JSON-LD with brand, logo, sameAs, and contact details.",
  },
  "BreadcrumbList Schema": {
    sourceName: "BreadcrumbList Schema",
    description: "Navigation breadcrumb markup",
    tutorial: "https://www.youtube.com/watch?v=lyzqOVOgxmI",
    recommendation: "Add BreadcrumbList schema on pages where breadcrumbs are visible.",
  },
  "LocalBusiness Schema": {
    sourceName: "LocalBusiness Schema",
    description: "Local business information",
    tutorial: "https://youtu.be/S4pGo2bVFJ0",
    recommendation: "Use LocalBusiness schema only when the site represents a local business with address and phone data.",
  },
  "Privacy Policy Page": {
    sourceName: "Privacy Policy Page",
    description: "Link to privacy policy found",
    tutorial: "https://www.youtube.com/watch?v=2eJZElqfn0k",
    recommendation: "Expose a crawlable privacy policy link in the footer or primary trust navigation.",
  },
  "Terms of Service Page": {
    sourceName: "Terms of Service Page",
    description: "Link to terms of service found",
    tutorial: "https://www.youtube.com/watch?v=Je7FE83dczA",
    recommendation: "Expose terms, conditions, or legal pages from a stable footer or policy area.",
  },
  "About Us Page": {
    sourceName: "About Us Page",
    description: "Link to about page found",
    tutorial: "https://youtu.be/GCVKjUwMOZc",
    recommendation: "Link to an About page that explains who runs the site, what it does, and why it is credible.",
  },
  "Contact Us Page": {
    sourceName: "Contact Us Page",
    description: "Link to contact page found",
    tutorial: "https://www.youtube.com/watch?v=AR-cgCAhBXA",
    recommendation: "Add a crawlable contact path with at least one clear way for users to reach the business.",
  },
  "Authors/Team Page": {
    sourceName: "Authors/Team Page",
    description: "Link to authors or team page found",
    tutorial: "https://youtu.be/yFAn4yTi0aY",
    recommendation: "Surface author, team, staff, or expert profiles when content depends on expertise.",
  },
  "Editorial Guidelines": {
    sourceName: "Editorial Guidelines",
    description: "Link to editorial guidelines found",
    tutorial: "https://youtu.be/IZwoXq3MKyc",
    recommendation: "Publish an editorial policy, review process, or fact-checking page for content-heavy sites.",
  },
  "HTML Sitemap": {
    sourceName: "HTML Sitemap",
    description: "Link to HTML sitemap found",
    tutorial: "https://youtu.be/Rx3l4h6T0Es",
    recommendation: "Add a human-readable sitemap or important crawl paths when the site has many pages.",
  },
  "Copyright Notice": {
    sourceName: "Copyright Notice",
    description: "Copyright text found in footer",
    tutorial: "https://www.youtube.com/watch?v=R1BL4dz8kqE",
    recommendation: "Include ownership/legal text in the footer and keep it consistent across templates.",
  },
  "Copyright Current Year": {
    sourceName: "Copyright Current Year",
    description: "Copyright shows 2024/2025",
    tutorial: "https://youtu.be/YV3y3Le3mfM",
    recommendation: "Keep footer copyright year current or recent so users see the site is maintained.",
  },
  "Physical Address": {
    sourceName: "Physical Address",
    description: "Address information in footer",
    tutorial: "https://youtu.be/ilCA2XoVQxw",
    recommendation: "Show a physical address or location signal when it is relevant to the organization.",
  },
  "Contact Email": {
    sourceName: "Contact Email",
    description: "Email address visible",
    tutorial: "https://youtu.be/ilCA2XoVQxw",
    recommendation: "Make a support or business email visible on contact, footer, or policy pages.",
  },
  "Phone Number": {
    sourceName: "Phone Number",
    description: "Phone number visible",
    tutorial: "https://youtu.be/ilCA2XoVQxw",
    recommendation: "Show a phone number where direct contact is expected for the business model.",
  },
  "Social Links": {
    sourceName: "Social Links in Footer",
    description: "Social media links present",
    tutorial: "https://youtu.be/6rKWbiKIj0s",
    recommendation: "Link to real social profiles so users can verify the brand outside the website.",
  },
  "Footer Menu Links": {
    sourceName: "Footer Menu Links",
    description: "Footer has links to About, Contact, Terms, etc",
    tutorial: "https://youtu.be/4ViFSeSuLrw",
    recommendation: "Keep footer trust links visible on every page: About, Contact, Privacy, Terms, and Sitemap.",
  },
  "Short Website Description": {
    sourceName: "Short Website Description",
    description: "Footer contains a brief site description",
    tutorial: "https://youtu.be/w-LF42WwUAc",
    recommendation: "Add short, plain copy that describes the brand or website purpose.",
  },
  "Parent Company Listed": {
    sourceName: "Parent Company Listed",
    description: "Parent company or business entity mentioned",
    tutorial: "https://youtu.be/woxGyvD9DlU",
    recommendation: "Mention the company, agency, studio, group, or legal entity behind the site.",
  },
  "Search Functionality": {
    sourceName: "Search Functionality",
    description: "Search bar/form present",
    tutorial: "https://youtu.be/FjK9aeQkG9s",
    recommendation: "Add search for content-heavy sites so users can find articles, products, or resources.",
  },
  "Back to Top Button": {
    sourceName: "Back to Top Button",
    description: "Scroll to top button",
    tutorial: "https://youtu.be/GB0JCrbweNc",
    recommendation: "Use a back-to-top control on long templates where it improves navigation.",
  },
  "External Links New Tab": {
    sourceName: "External Links New Tab",
    description: "External links open in new tab",
    tutorial: "https://youtu.be/nZA7W6latJA",
    recommendation: "Set target=\"_blank\" with rel=\"noopener noreferrer\" for appropriate external links.",
  },
  "Images Have Alt Text": {
    sourceName: "Images Have Alt Text",
    description: "All images have alt attributes",
    tutorial: "https://youtu.be/2PLVWkGid6A",
    recommendation: "Add descriptive alt text to meaningful images and empty alt text to decorative images.",
  },
  "Homepage Not Noindexed": {
    sourceName: "Homepage Not Noindexed",
    description: "Homepage is indexable by search engines",
    tutorial: "https://youtu.be/TByjQWfAXpY",
    recommendation: "Remove noindex directives from the homepage unless intentionally blocking search.",
  },
  'Homepage Title Not "Home"': {
    sourceName: 'Homepage Title Not "Home"',
    description: 'Title tag is descriptive, not just "Home"',
    tutorial: "https://youtu.be/d1VnNWjTK6k",
    recommendation: "Use a descriptive homepage title that names the brand and core offer.",
  },
  "Homepage Content Visible": {
    sourceName: "Homepage Content Visible",
    description: "Homepage has substantial visible content",
    tutorial: "https://youtu.be/1W_oNRLzAnk",
    recommendation: "Ensure the homepage has crawlable text that explains the website, offer, and trust signals.",
  },
  "No Empty # Links": {
    sourceName: "No Empty # Links",
    description: 'No placeholder href="#" links',
    tutorial: "https://youtu.be/UFzAJhGngMg",
    recommendation: "Replace placeholder links with real destinations or buttons that do not pretend to be links.",
  },
  "Links Look Like Links": {
    sourceName: "Links Look Like Links",
    description: "Links should have underline or distinct color styling",
    recommendation: "Make clickable text visually distinct enough for users to recognize links.",
  },
  "No Content as Background Images": {
    sourceName: "No Content as Background Images",
    description: "Important images should use img tags, not CSS backgrounds",
    recommendation: "Use img elements for meaningful visual content so crawlers and assistive tools can inspect it.",
  },
  "External Links Not All Nofollow": {
    sourceName: "External Links Not All Nofollow",
    description: "Some external links should be followed for link equity",
    recommendation: "Use nofollow/sponsored where appropriate, but avoid blanket nofollow on all cited sources.",
  },
  "Menu/Footer Links Not Nofollow": {
    sourceName: "Menu/Footer Links Not Nofollow",
    description: "Navigation links should not have nofollow attribute",
    recommendation: "Keep internal navigation links followable so authority and discovery can flow through the site.",
  },
  "Robots Sitemap Not Broken": {
    sourceName: "Robots Sitemap Not Broken",
    description: "XML sitemap URL in robots.txt is accessible",
    recommendation: "Declare a valid sitemap URL in robots.txt and verify it returns a successful response.",
  },
};

function getEeatDetail(checkItem) {
  const source = EEAT_DETAIL_LIBRARY[checkItem.name] || {};
  return {
    sourceName: source.sourceName || checkItem.name,
    description: source.description || checkItem.desc,
    tutorial: source.tutorial || "",
    recommendation:
      source.recommendation ||
      (checkItem.status === "pass"
        ? "This signal is present. Keep it visible, crawlable, and consistent across important templates."
        : "Add or fix this signal so users and search engines can verify the site more easily."),
  };
}

/* ── Large hero score gauge (brand-orange theme) ── */
function HeroGauge({ score, size = 140, loading = false, empty = false }) {
  const r = (size - 12) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - ((loading || empty ? 0 : score) / 100) * circ;
  return (
    <div className="relative" style={{ width: size, height: size }}>
      {/* Glow */}
      <div className="absolute inset-0 rounded-full bg-brand-500/20 blur-2xl" />
      <svg width={size} height={size} className="-rotate-90 relative z-10">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e2e5ee" strokeWidth="10" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="url(#gaugeGrad)"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset 700ms ease" }}
        />
        <defs>
          <linearGradient id="gaugeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#df3c27" />
            <stop offset="100%" stopColor="#fbbf24" />
          </linearGradient>
        </defs>
      </svg>
      <div className="absolute inset-0 z-20 flex flex-col items-center justify-center">
        {loading ? (
          <Loader2 className="h-10 w-10 animate-spin text-white" aria-label="Loading" />
        ) : empty ? (
          <span className="font-display text-4xl font-black text-white/70" aria-label="No score yet">&mdash;</span>
        ) : (
          <>
            <span className="font-display text-4xl font-black text-white">{score}</span>
            <span className="text-[10px] font-bold uppercase tracking-wider text-brand-300">/ 100</span>
          </>
        )}
      </div>
    </div>
  );
}

/* ── Section progress arc (small) ── */
function MiniArc({ percent, size = 36 }) {
  const r = (size - 4) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (percent / 100) * circ;
  let color = "#10b981";
  if (percent < 50) color = "#f43f5e";
  else if (percent < 80) color = "#f59e0b";
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e2e5ee" strokeWidth="3" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-[9px] font-bold text-white/70">
        {percent}%
      </span>
    </div>
  );
}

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
      if (response.ok && payload?.success === false) return "";
      lastError = new Error(payload?.error || `HTML fetch failed (${response.status})`);
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) console.warn("EEAT HTML fetch unavailable:", lastError.message);
  return "";
}

export default function EeatAudit() {
  const { project, projectUrl, hasProject, displayUrl } = useSelectedProjectDomain();
  const { result, saveResult, reload, persistenceError, isLoadingSaved, savedStatus } = useTechSeoToolResult({
    toolKey: "eeat",
    project,
    projectUrl,
    emptyResult: EMPTY_EEAT_RESULT,
  });
  const normalized = normalizeEeatResult(result, projectUrl);
  const { user, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(false);
  // No audit on screen yet. A stored object without any checks (older releases
  // wrote partial results) counts as "no data" rather than a real score.
  const hasData = normalized.sections.length > 0;
  // Something is on its way: the signed-in user is still resolving, the saved
  // copy is being read from the database, or an audit is running from scratch.
  // Never claim "Not run" or show a score while any of those is true.
  const lookupPending =
    isLoadingSaved ||
    savedStatus === "loading" ||
    (savedStatus === "idle" && (authLoading || Boolean(hasProject && user?.uid)));
  const showLoading = !hasData && (lookupPending || loading);
  const showEmpty = !hasData && !showLoading;
  const d = showLoading
    ? { ...normalized, score: 0, rating: "Loading", cachedAgo: loading ? "Running audit…" : "Loading saved result…" }
    : showEmpty
    ? { ...normalized, score: 0, rating: "Not run", cachedAgo: "Not run" }
    : normalized;
  const activeProjectUrlRef = useRef(projectUrl);
  activeProjectUrlRef.current = projectUrl;
  const [tab, setTab] = useState("automated");
  const [error, setError] = useState("");
  const [openSections, setOpenSections] = useState({});
  const [openCheckDetails, setOpenCheckDetails] = useState({});

  useEffect(() => {
    setOpenSections({});
    setOpenCheckDetails({});
    setError("");
  }, [projectUrl]);

  function toggleSection(id) {
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function toggleCheckDetails(sectionId, checkIndex) {
    const key = `${sectionId}-${checkIndex}`;
    setOpenCheckDetails((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function exportPdf() {
    setError("");
    try {
      await exportEeatPdf(normalized);
    } catch (err) {
      setError(err?.message || "Could not export the PDF.");
    }
  }

  async function analyze() {
    const startedFor = projectUrl;
    setLoading(true);
    setError("");

    try {
      if (!hasProject) throw new Error("Select a website in the nav before running this audit.");
      const { result: next } = await runEeatAudit(projectUrl, { fetchCrawlTarget, fetchPageHtml });

      // The previous result stays on screen until this point: it is only
      // replaced once the new audit has fully completed.
      await saveResult(next);
      // Skip UI updates if the user switched projects while this ran; the
      // result was still saved for the project that started it.
      if (activeProjectUrlRef.current === startedFor) {
        setOpenSections(Object.fromEntries(next.sections.map((sectionItem) => [sectionItem.id, true])));
        setOpenCheckDetails({});
        setTab("automated");
      }
    } catch (err) {
      if (activeProjectUrlRef.current === startedFor) {
        setError(err?.message || "Could not run the EEAT audit.");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="">

      {/* ─────────── HERO: Split layout ─────────── */}
      <div className="eeat-hero relative overflow-hidden rounded-3xl border border-brand-600 bg-brand-500">
        {/* Background texture */}
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -right-20 -top-20 h-80 w-80 rounded-full bg-brand-500/[0.08] blur-[100px]" />
          <div className="absolute -bottom-10 -left-10 h-60 w-60 rounded-full bg-amber-500/[0.05] blur-[80px]" />
          <div
            className="absolute inset-0 opacity-[0.03]"
            style={{
              backgroundImage:
                "radial-gradient(circle at 1px 1px, white 1px, transparent 0)",
              backgroundSize: "24px 24px",
            }}
          />
        </div>

        <div className="relative z-10 flex flex-col gap-6 p-6 lg:flex-row lg:items-center lg:p-8">
          {/* Left column */}
          <div className="flex-1">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500/20 ring-1 ring-brand-500/30">
                <ShieldCheck className="h-5 w-5 text-brand-400" />
              </div>
              <div>
                <h1 className="font-display text-2xl font-black tracking-tight text-white">
                  EEAT Audit
                </h1>
                <p className="text-xs text-white/40">
                  Experience · Expertise · Authority · Trust
                </p>
              </div>
            </div>

            {/* URL bar */}
            <div className="mt-5 flex items-center gap-2">
              <div className="flex flex-1 items-center gap-2 rounded-xl border border-white/70 bg-white px-4 py-2.5">
                <Globe className="h-4 w-4 text-brand-400/60" />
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
                onClick={analyze}
                disabled={loading || !hasProject}
                className="ui-button eeat-analyze-button rounded-xl"
              >
                <Search className={`h-4 w-4 ${loading ? "animate-pulse" : ""}`} /> {loading ? "Analyzing..." : "Analyze"}
              </button>
            </div>
            {(error || persistenceError) && (
              <p className="mt-3 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200">
                {error || persistenceError}
              </p>
            )}

            {/* Actions */}
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={exportPdf}
                disabled={!hasData || loading}
                className="ui-button eeat-secondary-button"
              >
                <Download className="h-3 w-3" /> Export PDF
              </button>
              <span className="ml-1 text-[11px] text-white">
                <Clock className="mr-0.5 inline h-3 w-3" /> {d.cachedAgo}
              </span>
            </div>
          </div>

          {/* Right column — Score gauge */}
          <div className="flex flex-col items-center gap-2 lg:pr-4">
            <HeroGauge score={d.score} loading={showLoading} empty={showEmpty} />
            <span className="eeat-rating rounded-full bg-brand-500/15 px-3 py-1 text-xs font-black uppercase tracking-wider text-brand-300">
              {d.rating}
            </span>
          </div>
        </div>
      </div>

      {showLoading && (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 flex items-center gap-3 rounded-2xl border border-brand-500/40 bg-brand-500/10 px-5 py-4"
        >
          <Loader2 className="h-6 w-6 flex-shrink-0 animate-spin text-brand-500" />
          <div>
            <div className="text-sm font-bold text-brand-600">
              {loading ? "Running EEAT audit…" : "Loading saved EEAT audit…"}
            </div>
            <div className="text-xs text-brand-600/70">
              {loading
                ? "Crawling the site and evaluating every check. This can take a little while."
                : "Fetching the latest saved results for this website from the database. Please wait."}
            </div>
          </div>
        </div>
      )}

      {showEmpty && !error && (
        <div
          role="status"
          className="mt-4 flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-4"
        >
          <Info className="h-5 w-5 flex-shrink-0 text-brand-500" />
          <div>
            <div className="text-sm font-bold">No EEAT audit has been run for this website yet</div>
            <div className="text-xs opacity-70">
              Nothing is saved for {projectUrl ? projectUrl.replace(/^https?:\/\//, "") : "this project"}. Click Analyze to run the first audit.
            </div>
          </div>
        </div>
      )}

      <ModuleRunSchedule projectId={project?.id} module="eeat" label="EEAT Audit" result={result} hasRun={savedStatus === "saved"} onNewer={reload} />

      {/* ─────────── Metric Strip ─────────── */}
      <div className={`mt-4 grid grid-cols-4 gap-px overflow-hidden rounded-2xl border border-white/[0.06] bg-white/[0.02] transition-opacity ${showLoading ? "animate-pulse opacity-40" : ""}`}>
        <MetricTile
          value={hasData ? d.passedChecks : "—"}
          label="Passed"
          sub={hasData ? `of ${d.totalAutomated}` : "no data yet"}
          accent="text-emerald-400"
          dotColor="bg-emerald-400"
        />
        <MetricTile
          value={hasData ? d.failedChecks : "—"}
          label="Failed"
          sub="need attention"
          accent="text-rose-400"
          dotColor="bg-rose-400"
        />
        <MetricTile
          value={hasData ? d.totalAutomated : "—"}
          label="Automated"
          sub="total checks"
          accent="text-brand-300"
          dotColor="bg-brand-400"
        />
        <MetricTile
          value={`${d.manualCompleted}/${d.manualTotal}`}
          label="Manual"
          sub="completed"
          accent="text-violet-400"
          dotColor="bg-violet-400"
        />
      </div>

      {/* ─────────── Tabs ─────────── */}
      <div className="mt-8 flex items-center gap-1">
        <button
          onClick={() => setTab("automated")}
          className={`rounded-xl px-5 py-2 text-sm font-bold transition ${tab === "automated"
              ? "bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30"
              : "text-white/40 hover:bg-white/[0.04] hover:text-white/70"
            }`}
        >
          Automated Checks ({d.totalAutomated})
        </button>
        <button
          onClick={() => setTab("manual")}
          className={`rounded-xl px-5 py-2 text-sm font-bold transition ${tab === "manual"
              ? "bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30"
              : "text-white/40 hover:bg-white/[0.04] hover:text-white/70"
            }`}
        >
          Manual Review ({d.manualCompleted}/{d.manualTotal})
        </button>
      </div>

      {/* ─────────── Sections ─────────── */}
      {showLoading && (
        <div className="mt-4 space-y-3" aria-hidden="true">
          {[0, 1, 2, 3].map((n) => (
            <div key={n} className="h-16 animate-pulse rounded-2xl border border-white/[0.05] bg-white/[0.04]" />
          ))}
        </div>
      )}

      {tab === "automated" && !showLoading && (
        <div className="mt-4 space-y-3">
          {d.sections.map((section) => (
            <div
              key={section.id}
              className="overflow-hidden rounded-2xl border border-white/[0.05] bg-white/[0.01]"
            >
              {/* Section header */}
              <button
                onClick={() => toggleSection(section.id)}
                className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition hover:bg-white/[0.02]"
              >
                <div className="flex items-center gap-3">
                  <SectionIcon id={section.id} />
                  <div>
                    <div className="font-display text-[13px] font-bold text-white/90">
                      {section.title}
                    </div>
                    <div className="text-[11px] text-white/30">
                      {section.passed} of {section.total} passed
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <MiniArc percent={section.percent} />
                  {openSections[section.id] ? (
                    <ChevronUp className="h-4 w-4 text-white/20" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-white/20" />
                  )}
                </div>
              </button>

              {/* Checks */}
              {openSections[section.id] && (
                <div className="border-t border-white/[0.04]">
                  {section.checks.map((check, i) => {
                    const detailKey = `${section.id}-${i}`;
                    const isDetailOpen = Boolean(openCheckDetails[detailKey]);

                    return (
                      <div
                        key={i}
                        className={`group px-5 py-3 transition hover:bg-white/[0.02] ${i < section.checks.length - 1
                            ? "border-b border-white/[0.03]"
                            : ""
                          }`}
                      >
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-3 min-w-0">
                            {check.status === "pass" ? (
                              <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-emerald-500/15">
                                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                              </span>
                            ) : (
                              <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-rose-500/15">
                                <XCircle className="h-4 w-4 text-rose-400" />
                              </span>
                            )}
                            <div className="min-w-0">
                              <div className="text-[13px] font-semibold text-white/85">
                                {check.name}
                              </div>
                              <div className="text-[11px] text-white/30">
                                {check.desc}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span
                              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${check.status === "pass"
                                  ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/20"
                                  : "bg-rose-500/10 text-rose-300 ring-1 ring-rose-500/20"
                                }`}
                            >
                              {check.badge}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleCheckDetails(section.id, i)}
                              aria-expanded={isDetailOpen}
                              aria-label={`${isDetailOpen ? "Hide" : "Show"} details for ${check.name}`}
                              className={`flex h-6 w-6 items-center justify-center rounded-lg bg-brand-500/80 text-white transition hover:bg-brand-400 ${isDetailOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}
                            >
                              <ArrowRight className={`h-3 w-3 transition-transform ${isDetailOpen ? "rotate-90" : ""}`} />
                            </button>
                          </div>
                        </div>
                        {isDetailOpen && <EeatDetailsPanel checkItem={check} />}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "manual" && !showLoading && (
        <div className="mt-8 flex flex-col items-center justify-center rounded-2xl border border-white/[0.05] bg-white/[0.01] py-20 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-500/10">
            <ClipboardCheck className="h-8 w-8 text-brand-400/40" />
          </div>
          <p className="mt-4 text-sm text-white/35">
            No manual checklists completed yet.
          </p>
          <button className="mt-4 flex items-center gap-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-brand-500/25 transition hover:shadow-brand-500/40">
            <Sparkles className="h-4 w-4" /> Start Manual Review
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Metric tile for the strip ── */
function MetricTile({ value, label, sub, accent, dotColor }) {
  return (
    <div className="relative px-5 py-4 text-center border-r border-white/[0.04] last:border-r-0">
      <div className="flex items-center justify-center gap-1.5">
        <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
        <span className="text-[10px] font-bold uppercase tracking-wider text-white/35">{label}</span>
      </div>
      <div className={`mt-1 font-display text-2xl font-black ${accent}`}>{value}</div>
      <div className="text-[10px] text-white/25">{sub}</div>
    </div>
  );
}

/* ── Section icons (Lucide-based, no emoji) ── */
function SectionIcon({ id }) {
  const map = {
    authority: { Icon: Shield, bg: "bg-sky-500/10 text-sky-400" },
    schema: { Icon: Code2, bg: "bg-violet-500/10 text-violet-400" },
    "eeat-pages": { Icon: FileCheck, bg: "bg-amber-500/10 text-amber-400" },
    footer: { Icon: Footprints, bg: "bg-emerald-500/10 text-emerald-400" },
    social: { Icon: Share2, bg: "bg-pink-500/10 text-pink-400" },
    ux: { Icon: Eye, bg: "bg-cyan-500/10 text-cyan-400" },
    about: { Icon: UserCircle, bg: "bg-green-500/10 text-green-400" },
    homepage: { Icon: Home, bg: "bg-indigo-500/10 text-indigo-400" },
    onsite: { Icon: Settings2, bg: "bg-brand-500/10 text-brand-400" },
  };
  const item = map[id] || { Icon: CheckCircle2, bg: "bg-white/10 text-white/50" };
  return (
    <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${item.bg}`}>
      <item.Icon className="h-4.5 w-4.5" />
    </span>
  );
}

function EeatDetailsPanel({ checkItem }) {
  const detail = getEeatDetail(checkItem);
  const passed = checkItem.status === "pass";

  return (
    <div className="mt-3 rounded-xl border border-brand-500/20 bg-brand-500/[0.04] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-wide text-brand-200">
            SemanticsX EEAT Detail
          </div>
          <div className="mt-1 text-sm font-semibold text-white/80">{detail.sourceName}</div>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-[10px] font-bold ${
            passed
              ? "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/20"
              : "bg-rose-500/10 text-rose-300 ring-1 ring-rose-500/20"
          }`}
        >
          {passed ? "Passed" : "Needs attention"}: {checkItem.badge}
        </span>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-white/[0.05] bg-ink-950/50 p-3">
          <div className="text-[10px] font-bold uppercase tracking-wide text-white/30">What this checks</div>
          <p className="mt-1 text-[12px] leading-relaxed text-white/55">{detail.description}</p>
        </div>
        <div className="rounded-lg border border-white/[0.05] bg-ink-950/50 p-3">
          <div className="text-[10px] font-bold uppercase tracking-wide text-white/30">Recommended action</div>
          <p className="mt-1 text-[12px] leading-relaxed text-white/55">{detail.recommendation}</p>
        </div>
      </div>

      <div className="mt-3 rounded-lg bg-ink-900/60 px-3 py-2 text-[11px] text-white/45">
        Current evidence: <span className="font-semibold text-white/65">{checkItem.desc}</span>
      </div>

      {detail.tutorial && (
        <a
          href={detail.tutorial}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-brand-500/25 bg-brand-500/10 px-3 py-1.5 text-[11px] font-bold text-brand-200 hover:bg-brand-500/20"
        >
          View SemanticsX tutorial
          <ArrowRight className="h-3 w-3" />
        </a>
      )}
    </div>
  );
}
