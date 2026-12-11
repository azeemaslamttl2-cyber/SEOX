import { NavLink } from "react-router-dom";
import { useAuth } from "../../context/AuthContext.jsx";
import { filterNav } from "../../lib/filterNav.js";
import {
  LayoutDashboard,
  Share2,
  ShieldCheck,
  Brain,
  Bot,
  Zap,
  Gauge,
  Activity,
  BarChart3,
  Link2,
  Copy,
  FileSearch,
  Search,
  PenTool,
  Lightbulb,
  Wrench,
  Sparkles,
  TrendingUp,
  BookOpen,
  ListChecks,
  Hash,
  Wand2,
  Diff,
  Eraser,
  ExternalLink,
  FolderSearch,
  Compass,
  MessageSquare,
  Users,
  Network,
  SlidersHorizontal,
  FolderKanban,
  SquareKanban,
  Ticket,
  RefreshCcw,
  CalendarDays,
  ShieldAlert,
} from "lucide-react";

const nav = [
  {
    section: "Overview",
    items: [
      { label: "Dashboard", to: "/dashboard", icon: LayoutDashboard },
      { label: "Projects", to: "/projects", icon: FolderKanban },
      { label: "Auto Sync", to: "/sync", icon: RefreshCcw },
    ],
  },
  {
    section: "Technical SEO",
    items: [
      { label: "E-E-A-T Audit", to: "/tech-seo/eeat", icon: ShieldCheck },
      { label: "Semantic Audit", to: "/tech-seo/semantic", icon: Brain },
      { label: "Speed Optimization", to: "/tech-seo/speed", icon: Gauge },
      { label: "GTmetrix", to: "/tech-seo/gtmetrix", icon: Activity },
      { label: "Website Monitoring", to: "/tech-seo/monitoring", icon: Activity },
      { label: "Malware & Virus Scanner", to: "/tech-seo/malware-scan", icon: ShieldAlert },
      { label: "Robots.txt Analyzer", to: "/tech-seo/robots", icon: Bot },
      { label: "Crawl Optimization", to: "/tech-seo/crawl", icon: Zap },
      { label: "Backlinks Audit", to: "/tech-seo/backlinks", icon: Link2 },
      { label: "Duplicate Checker", to: "/tech-seo/duplicate", icon: Copy },
      { label: "AI Suggestions", to: "/tech-seo/ai-suggestions/technical", icon: Sparkles },
    ],
  },
  {
    section: "Search Console",
    items: [
      { label: "GSC Insights", to: "/gsc", icon: BarChart3 },
      { label: "GSC Audit", to: "/tech-seo/gsc-audit", icon: BarChart3 },
      { label: "AI Suggestions", to: "/tech-seo/ai-suggestions/search-console", icon: Sparkles },
    ],
  },
  {
    section: "On-Page SEO",
    items: [
      { label: "On-Page Analyzer", to: "/on-page/analyzer", icon: FileSearch },
      { label: "AI Suggestions", to: "/on-page/ai-suggestions", icon: Sparkles },
    ],
  },
  {
    section: "Off-Page SEO",
    hidden: true, // hidden from the menu on request; remove to show it again
    items: [
      { label: "Expired Domains", to: "/off-page/expired-domains", icon: ExternalLink },
      { label: "Backlink Cleaner", to: "/off-page/backlink-cleaner", icon: Eraser },
      { label: "Backlink Indexer", to: "/off-page/backlink-indexer", icon: FolderSearch },
      { label: "AI Suggestions", to: "/off-page/ai-suggestions", icon: Sparkles },
    ],
  },
  {
    section: "Keywords",
    items: [
      { label: "Keyword Research", to: "/keywords/research", icon: Search },
      { label: "Suggest Keywords", to: "/keywords/suggest", icon: Lightbulb },
      { label: "Ubersuggest", to: "/keywords/ubersuggest", icon: Sparkles },
      { label: "Low Hanging", to: "/keywords/low-hanging", icon: TrendingUp },
      { label: "Lost Keywords", to: "/keywords/lost", icon: Search },
      { label: "Cannibalization", to: "/keywords/cannibalization", icon: Diff },
      { label: "AI Suggestions", to: "/keywords/ai-suggestions", icon: Sparkles },
    ],
  },
  {
    section: "Content",
    items: [
      { label: "Outline Creator", to: "/content/outline", icon: BookOpen },
      { label: "Content Optimization", to: "/content/optimization", icon: PenTool },
      { label: "Writing Quality", to: "/content/writing-quality", icon: BookOpen },
      { label: "Entities Extractor", to: "/content/entities-extractor", icon: Hash },
      { label: "NLP Extractor", to: "/content/nlp", icon: Wand2 },
    ],
  },
  {
    section: "AI Content Studio",
    items: [
      { label: "Studio Overview", to: "/studio/overview", icon: Sparkles },
      { label: "Topic Strategy", to: "/studio/topics", icon: Compass },
      { label: "All Articles", to: "/studio/articles", icon: FileSearch },
      { label: "Article Prompts", to: "/studio/prompts", icon: MessageSquare },
      { label: "Content Calendar", to: "/studio/calendar", icon: CalendarDays },
      { label: "Published Articles", to: "/studio/published", icon: ListChecks },
      { label: "Studio Settings", to: "/studio/settings", icon: SlidersHorizontal },
    ],
  },
  {
    section: "SEO Tools",
    items: [
      { label: "Tools Hub", to: "/seo-tools", icon: Wrench },
      { label: "Sitemap Generator", to: "/seo-tools/sitemap-generator", icon: ListChecks },
      { label: "Robots Generator", to: "/seo-tools/robots-generator", icon: Bot },
      { label: "Domain Authority Checker", to: "/seo-tools/da-pa-checker", icon: BarChart3 },
    ],
  },
  {
    section: "GEO",
    items: [
      { label: "Prompt Generator", to: "/geo/prompt-tracking", icon: Compass },
      { label: "Brand Sentiment", to: "/geo/brand-sentiment", icon: Users },
      { label: "AI Citation Flow", to: "/geo/citation-flow", icon: Network },
      { label: "AI Chat Console", to: "/geo/ai-chat", icon: MessageSquare },
    ],
  },
  {
    section: "Social Media",
    items: [
      { label: "Social Hub", to: "/social", icon: Share2 },
      { label: "Connect Accounts", to: "/social/connect", icon: Link2 },
      { label: "Post Composer", to: "/social/composer", icon: PenTool },
      { label: "Schedule Calendar", to: "/social/calendar", icon: ListChecks },
      { label: "Social Analytics", to: "/social/analytics", icon: BarChart3 },
    ],
  },
  {
    section: "Jira",
    items: [
      // Tickets is a page of its own because it is a working surface spanning
      // every project, not a setting.
      { label: "Tickets", to: "/jira/tickets", icon: Ticket },
      // Settings stays deep-linked to its tab rather than getting a route of
      // its own - the rule below about per-category settings routes applies to
      // it too. It earns a nav entry because, unlike the credential tabs, it
      // is a surface a user returns to: connection health, sync errors and the
      // retry queue all live there.
      { label: "Jira Settings", to: "/settings/general?tab=jira", icon: SquareKanban },
    ],
  },
  {
    section: "Settings",
    items: [
      // One settings PAGE: every category is a tab on it. The rule this
      // preserves is that per-category settings *routes* stay gone - see
      // LegacySettingsRedirect, which exists because /settings/stripe and
      // friends were removed.
      { label: "General Settings", to: "/settings/general", icon: SlidersHorizontal },
    ],
  },
];

export default function DashboardSidebar() {
  const { canRoute } = useAuth();
  return (
    <aside className="app-sidebar sticky top-0 hidden h-screen w-[232px] flex-shrink-0 overflow-y-auto border-r border-white/10 bg-ink-900/60 px-3 py-5 md:block no-scrollbar">
      <nav className="space-y-5">
        {filterNav(nav, canRoute).map((section) => (
          <div key={section.section} style={section.hidden ? { display: "none" } : undefined}>
            <h4 className="flex items-center gap-1.5 px-2 pb-2 text-[11px] font-bold uppercase tracking-wider text-white/40">
              {section.section}
            </h4>
            <ul className="space-y-0.5">
              {section.items.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.to === "/dashboard"}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] transition-colors ${
                        isActive
                          ? "bg-gradient-to-r from-brand-500/15 to-transparent text-brand-200"
                          : "text-white/65 hover:bg-white/[0.04] hover:text-white"
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <item.icon className={`h-4 w-4 flex-shrink-0 ${isActive ? "text-brand-400" : "text-white/30"}`} />
                        <span className="truncate">{item.label}</span>
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}

      </nav>
    </aside>
  );
}
