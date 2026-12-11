import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Radar,
  Search,
  Globe,
  TrendingUp,
  Users,
  Plus,
  FileText,
  FolderOpen,
} from "lucide-react";
import {
  buildBrandRadarSearch,
  normalizeBrandInput,
  readStoredBrandRadarConfig,
  saveProjectBrandConfig,
  useProjectBrandConfig,
} from "../../lib/brandRadarDataforseo.js";
import BrandRadarOverview from "./BrandRadarOverview.jsx";
import { latestCollectedAt } from "../../lib/brandRadarCache.js";

const features = [
  {
    icon: Radar,
    title: "Share of voice",
    desc: "Compare how often Google AI Overview and ChatGPT answers mention your brand against the competitors you enter (share among those names only).",
    color: "#df3c27",
    bg: "rgba(251,146,60,0.12)",
  },
  {
    icon: TrendingUp,
    title: "Mentions & cited sources",
    desc: "See brand mentions and the source domains cited in those answers. Data is stored by the provider (DataForSEO LLM Mentions), not queried live.",
    color: "#22c55e",
    bg: "rgba(34,197,94,0.12)",
  },
  {
    icon: Users,
    title: "Competitor Benchmarking",
    desc: "Compare your brand against up to 9 competitors on the two measured AI sources: Google AI Overview and ChatGPT.",
    color: "#3b82f6",
    bg: "rgba(59,130,246,0.12)",
  },
  {
    icon: Globe,
    title: "Search & website visibility",
    desc: "Combine Google Search Console data and text analysis of your own crawled website pages. Video and social platforms are not measured.",
    color: "#a855f7",
    bg: "rgba(168,85,247,0.12)",
  },
];

export default function BrandRadar() {
  // The selected project is the default source: its saved setup, else its own domain. Never another project's.
  const { projectId, uid, config: projectConfig } = useProjectBrandConfig();
  const initial = projectConfig || readStoredBrandRadarConfig();
  const [url, setUrl] = useState(() => initial.domain || initial.brand || "");
  const [competitors, setCompetitors] = useState(() => initial.competitors.join(", "));
  const navigate = useNavigate();

  // Switching project replaces the form with that project's setup.
  useEffect(() => {
    const next = projectConfig || readStoredBrandRadarConfig();
    setUrl(next.domain || next.brand || "");
    setCompetitors(next.competitors.join(", "));
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const savedConfig = projectConfig || readStoredBrandRadarConfig();
  const lastRetrieved = projectId ? latestCollectedAt(uid, projectId) : null;
  const openOverview = () => navigate(`/brand-radar/overview?${buildBrandRadarSearch(savedConfig)}`);

  const handleAnalyze = (e) => {
    e.preventDefault();
    if (url.trim()) {
      const parsed = normalizeBrandInput(url);
      const config = {
        brand: parsed.name || url.trim(),
        domain: parsed.domain,
        competitors: competitors.split(",").map((item) => item.trim()).filter(Boolean),
      };
      saveProjectBrandConfig(uid, projectId, config);
      navigate(`/brand-radar/overview?${buildBrandRadarSearch(config)}`);
    }
  };

  return (
    <section className="pb-16">
      {/* Hero section */}
      {/* ─── Page header ─── */}
      <div className="radar-hero">
        <div className="radar-title flex items-center gap-3">
          <Radar className="h-5 w-5" />
          <div>
            <h1 className="font-display">
              Brand Radar <span className="radar-version">2.0</span>
            </h1>
            <p className="radar-description">
              Explore how Google AI Overview and ChatGPT answers mention a brand, using stored DataForSEO LLM Mentions data, plus your Search Console and website data.
            </p>
          </div>
        </div>

        {/* Analyse form */}
        <form onSubmit={handleAnalyze} className="radar-form">
          <div className="radar-field">
            <Globe className="h-4 w-4" />
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="e.g. nike.com"
            />
          </div>
          <div className="radar-field">
            <Users className="h-4 w-4" />
            <input
              value={competitors}
              onChange={(e) => setCompetitors(e.target.value)}
              placeholder="Competitors, comma separated"
            />
          </div>
          <button type="submit" className="ui-button ui-button-primary radar-analyze-button">
            <Search className="h-4 w-4" />
            Analyze
          </button>
        </form>

        <p className="radar-manual">
          or{" "}
          <button
            type="button"
            onClick={openOverview}
          >
            add your brand and competitors manually
          </button>
        </p>
      </div>

      {/* Feature cards */}
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {features.map((f) => (
          <div
            key={f.title}
            className="group relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5 transition-all duration-300 hover:border-brand-500/30 hover:-translate-y-1 hover:shadow-[0_16px_48px_-12px_rgba(249,115,22,0.15)]"
          >
            <span
              className="flex h-10 w-10 items-center justify-center rounded-xl"
              style={{ background: f.bg }}
            >
              <f.icon className="h-5 w-5" style={{ color: f.color }} />
            </span>
            <h3 className="mt-4 font-display text-sm font-bold text-white">{f.title}</h3>
            <p className="mt-1.5 text-[12px] leading-relaxed text-white/45">{f.desc}</p>
          </div>
        ))}
      </div>

      {projectId ? (
        // The selected project's data loads here by default: saved/cached first, refreshed in the background.
        <BrandRadarOverview embedded />
      ) : (
        <>
      {/* My Reports section */}
      <div className="mt-8 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
        <div className="flex items-center gap-3 border-b border-white/10 px-6 py-4">
          <FileText className="h-5 w-5 text-brand-400" />
          <h3 className="font-display text-sm font-bold">My Reports</h3>
        </div>
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03]">
            <FolderOpen className="h-7 w-7 text-white/20" />
          </div>
          <p className="mt-4 text-sm font-medium text-white/50">{lastRetrieved ? `Saved data for ${savedConfig.domain || savedConfig.brand}` : projectId ? `No Brand Radar data yet for ${savedConfig.domain || savedConfig.brand}` : "Add your first report"}</p>
          <p className="mt-1 text-xs text-white/35">
            {lastRetrieved
              ? `Last retrieved ${new Date(lastRetrieved).toLocaleString()}. Open it to see it instantly and refresh in the background.`
              : projectId ? "Open the overview to collect it, or press Analyze above." : "Save your setup and revisit whenever you need latest results."}
          </p>
          <button
            onClick={openOverview}
            className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-brand-500/30 bg-brand-500/10 px-4 py-2 text-xs font-semibold text-brand-300 transition-all hover:bg-brand-500/20 hover:scale-[1.02]"
          >
            <Plus className="h-3.5 w-3.5" />
            Report
          </button>
        </div>
      </div>
        </>
      )}
    </section>
  );
}
