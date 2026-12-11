import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import {
  Users,
  Calendar,
  TrendingUp,
  Share2,
  Plug,
  PenSquare,
  Facebook,
  Instagram,
  Youtube,
  Video,
  Linkedin,
  Twitter,
  ArrowUpRight,
  Clock,
  CheckCircle2,
  AlertCircle,
  Sparkles,
} from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";

export default function SocialOverview() {
  const { project } = useProjectSelection();
  const projectId = project?.id || "default";

  // Load connected channels for this project
  const [connections, setConnections] = useState(() => {
    try {
      const saved = localStorage.getItem(`social_accounts_${projectId}`);
      return saved ? JSON.parse(saved) : {
        facebook: { connected: true, handle: "@" + (project?.domain?.replace(/\..*/, "") || "brand") + "_official", followers: "14.2K" },
        instagram: { connected: true, handle: "@" + (project?.domain?.replace(/\..*/, "") || "brand") + ".ig", followers: "28.5K" },
        tiktok: { connected: true, handle: "@" + (project?.domain?.replace(/\..*/, "") || "brand") + "_tok", followers: "52.1K" },
        youtube: { connected: false, handle: "", followers: "0" },
        linkedin: { connected: true, handle: project?.name || "Company Page", followers: "6.8K" },
        twitter: { connected: false, handle: "", followers: "0" },
      };
    } catch {
      return {};
    }
  });

  useEffect(() => {
    try {
      const saved = localStorage.getItem(`social_accounts_${projectId}`);
      if (saved) setConnections(JSON.parse(saved));
    } catch {}
  }, [projectId]);

  const stats = [
    { label: "Total Audience", value: "101.6K", change: "+12.4%", icon: Users, color: "text-blue-400" },
    { label: "Scheduled Posts", value: "8", change: "Next in 2h", icon: Calendar, color: "text-emerald-400" },
    { label: "Avg Engagement", value: "4.82%", change: "+0.6%", icon: TrendingUp, color: "text-purple-400" },
    { label: "Published This Month", value: "24", change: "+8 vs last mo", icon: Share2, color: "text-amber-400" },
  ];

  const platforms = [
    {
      id: "facebook",
      name: "Facebook Page",
      icon: Facebook,
      color: "from-blue-600/20 to-blue-800/10 border-blue-500/30 text-blue-400",
      connected: connections?.facebook?.connected,
      handle: connections?.facebook?.handle || "Not connected",
      metric: connections?.facebook?.followers || "0 followers",
    },
    {
      id: "instagram",
      name: "Instagram Business",
      icon: Instagram,
      color: "from-pink-600/20 to-purple-800/10 border-pink-500/30 text-pink-400",
      connected: connections?.instagram?.connected,
      handle: connections?.instagram?.handle || "Not connected",
      metric: connections?.instagram?.followers || "0 followers",
    },
    {
      id: "tiktok",
      name: "TikTok for Business",
      icon: Video,
      color: "from-cyan-600/20 to-teal-800/10 border-cyan-500/30 text-cyan-400",
      connected: connections?.tiktok?.connected,
      handle: connections?.tiktok?.handle || "Not connected",
      metric: connections?.tiktok?.followers || "0 followers",
    },
    {
      id: "youtube",
      name: "YouTube Channel",
      icon: Youtube,
      color: "from-red-600/20 to-rose-800/10 border-red-500/30 text-red-400",
      connected: connections?.youtube?.connected,
      handle: connections?.youtube?.handle || "Not connected",
      metric: connections?.youtube?.followers || "0 subscribers",
    },
    {
      id: "linkedin",
      name: "LinkedIn Company",
      icon: Linkedin,
      color: "from-sky-600/20 to-indigo-800/10 border-sky-500/30 text-sky-400",
      connected: connections?.linkedin?.connected,
      handle: connections?.linkedin?.handle || "Not connected",
      metric: connections?.linkedin?.followers || "0 followers",
    },
    {
      id: "twitter",
      name: "X (Twitter)",
      icon: Twitter,
      color: "from-zinc-600/20 to-neutral-800/10 border-zinc-500/30 text-zinc-300",
      connected: connections?.twitter?.connected,
      handle: connections?.twitter?.handle || "Not connected",
      metric: connections?.twitter?.followers || "0 followers",
    },
  ];

  const recentPosts = [
    {
      id: "p1",
      title: "How Technical SEO Boosts Conversion Rates in 2026",
      platforms: ["facebook", "instagram", "linkedin"],
      status: "scheduled",
      time: "Today, 6:00 PM",
      preview: "Discover how optimizing Core Web Vitals and schema tags directly impacts your organic revenue.",
    },
    {
      id: "p2",
      title: "Top 5 Mobile SEO Mistakes to Avoid #Shorts",
      platforms: ["tiktok", "youtube"],
      status: "published",
      time: "Yesterday, 3:30 PM",
      preview: "Watch out for uncompressed LCP hero images and broken viewport tags! Quick breakdown in 30 seconds.",
    },
    {
      id: "p3",
      title: "Generative Engine Optimization (GEO) Guide",
      platforms: ["facebook", "linkedin"],
      status: "published",
      time: "Nov 4, 11:00 AM",
      preview: "How to ensure your brand gets cited in ChatGPT Search and Perplexity AI answers.",
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top Welcome / Action Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-r from-brand-600/20 via-brand-500/10 to-transparent p-6 shadow-xl backdrop-blur-md">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-brand-500/20 px-3 py-1 text-xs font-semibold text-brand-300">
              <Sparkles className="h-3.5 w-3.5" /> Project-Connected Social Engine
            </div>
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-white">
              Social Media Suite &bull; {project?.name || project?.domain || "All Projects"}
            </h1>
            <p className="text-xs md:text-sm text-white/60">
              Publish, schedule, and track engagement across Facebook, Instagram, TikTok, and YouTube in one place.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Link
              to="/social/connect"
              className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-semibold text-white/80 hover:bg-white/10 transition-colors"
            >
              <Plug className="h-4 w-4" /> Manage Accounts
            </Link>
            <Link
              to="/social/composer"
              className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-brand-500/25 hover:bg-brand-600 transition-colors"
            >
              <PenSquare className="h-4 w-4" /> Create New Post
            </Link>
          </div>
        </div>
      </div>

      {/* Aggregate Stats */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => {
          const Icon = s.icon;
          return (
            <div key={s.label} className="rounded-xl border border-white/10 bg-white/[0.02] p-4 shadow-sm backdrop-blur-sm">
              <div className="flex items-center justify-between pb-2">
                <span className="text-xs font-medium text-white/50">{s.label}</span>
                <span className={`flex h-8 w-8 items-center justify-center rounded-lg bg-white/5 ${s.color}`}>
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <div className="text-2xl font-bold text-white">{s.value}</div>
              <div className="mt-1 text-xs text-white/40">{s.change}</div>
            </div>
          );
        })}
      </div>

      {/* Connected Channels Grid */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wider text-white/80">Connected Channels</h2>
          <Link to="/social/connect" className="text-xs text-brand-300 hover:text-brand-200 inline-flex items-center gap-1">
            Configure APIs <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {platforms.map((p) => {
            const Icon = p.icon;
            return (
              <div
                key={p.id}
                className={`group relative overflow-hidden rounded-xl border bg-gradient-to-br p-4 transition-all hover:border-white/20 ${p.color}`}
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 backdrop-blur-sm shadow-inner">
                      <Icon className="h-5 w-5" />
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold text-white">{p.name}</h3>
                      <p className="text-xs text-white/60">{p.handle}</p>
                    </div>
                  </div>
                  {p.connected ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400 border border-emerald-500/20">
                      <CheckCircle2 className="h-3 w-3" /> Connected
                    </span>
                  ) : (
                    <Link
                      to="/social/connect"
                      className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300 border border-amber-500/20 hover:bg-amber-500/20"
                    >
                      <AlertCircle className="h-3 w-3" /> Connect
                    </Link>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between pt-3 border-t border-white/10 text-xs">
                  <span className="text-white/50">{p.connected ? p.metric : "Not configured"}</span>
                  {p.connected && (
                    <Link
                      to="/social/composer"
                      className="font-medium text-white/80 hover:text-white inline-flex items-center gap-1"
                    >
                      Post now <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Recent Posts & Upcoming Schedule */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5 shadow-sm">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-brand-400" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-white">Upcoming & Recent Queue</h2>
          </div>
          <Link to="/social/calendar" className="text-xs text-brand-300 hover:text-brand-200">
            View Full Calendar &rarr;
          </Link>
        </div>

        <div className="space-y-3">
          {recentPosts.map((post) => (
            <div
              key={post.id}
              className="flex flex-col gap-3 rounded-lg border border-white/5 bg-white/[0.01] p-3.5 transition-colors hover:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-white">{post.title}</h3>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      post.status === "scheduled"
                        ? "bg-amber-500/15 text-amber-300 border border-amber-500/20"
                        : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/20"
                    }`}
                  >
                    {post.status.toUpperCase()}
                  </span>
                </div>
                <p className="text-xs text-white/50 line-clamp-1">{post.preview}</p>
              </div>

              <div className="flex items-center gap-4 text-xs">
                <div className="flex items-center gap-1.5 text-white/40">
                  <Clock className="h-3.5 w-3.5" />
                  <span>{post.time}</span>
                </div>
                <div className="flex items-center gap-1">
                  {post.platforms.map((plat) => (
                    <span
                      key={plat}
                      className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase font-bold text-white/70"
                    >
                      {plat}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
