import { useState } from "react";
import {
  PenSquare,
  Sparkles,
  Image,
  Video,
  Calendar,
  Clock,
  Send,
  Eye,
  CheckCircle2,
  Facebook,
  Instagram,
  Youtube,
  Linkedin,
  Twitter,
  Hash,
  Smile,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";

export default function SocialComposer() {
  const { project } = useProjectSelection();
  const projectId = project?.id || "default";

  // Selected Channels
  const [channels, setChannels] = useState(["facebook", "instagram", "tiktok"]);
  const [caption, setCaption] = useState(
    "Boost your search visibility in 2026! 🚀 We just ran a comprehensive SEO audit revealing the critical Core Web Vitals and Schema tags that Google rewards the most.\n\nCheck out the full breakdown on our site! 👇\n#SEO #TechnicalSEO #DigitalMarketing #GoogleRank"
  );
  const [mediaUrl, setMediaUrl] = useState(
    "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80"
  );
  const [previewPlatform, setPreviewPlatform] = useState("instagram");
  const [scheduleType, setScheduleType] = useState("now"); // "now" or "schedule"
  const [scheduleDate, setScheduleDate] = useState("2026-11-07");
  const [scheduleTime, setScheduleTime] = useState("18:00");
  const [isGeneratingAi, setIsGeneratingAi] = useState(false);
  const [aiTopic, setAiTopic] = useState("");
  const [aiTone, setAiTone] = useState("engaging");
  const [publishSuccess, setPublishSuccess] = useState(false);

  const toggleChannel = (id) => {
    setChannels((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]
    );
  };

  const generateWithAi = () => {
    setIsGeneratingAi(true);
    setTimeout(() => {
      setIsGeneratingAi(false);
      const generated = `🔥 Ranking #1 on Google is not luck—it's systematic optimization!\n\nHere are 3 game-changing SEO pillars for ${
        project?.name || "your website"
      } today:\n1️⃣ Clean Internal Linking architecture\n2️⃣ Zero 404 broken redirect chains\n3️⃣ Rich Organization & FAQ Schema\n\nWhich one is your top priority this month? Comment below! 💬\n\n#SEOStrategy #OrganicTraffic #MarketingGrowth #GrowthHacking`;
      setCaption(generated);
    }, 1000);
  };

  const handlePublish = (e) => {
    e.preventDefault();
    try {
      const newPost = {
        id: "post_" + Date.now(),
        title: caption.slice(0, 45) + "...",
        preview: caption,
        platforms: channels,
        mediaUrl,
        status: scheduleType === "now" ? "published" : "scheduled",
        time: scheduleType === "now" ? "Just now" : `${scheduleDate} at ${scheduleTime}`,
        createdAt: new Date().toISOString(),
      };

      const key = `scheduled_posts_${projectId}`;
      const existing = JSON.parse(localStorage.getItem(key) || "[]");
      localStorage.setItem(key, JSON.stringify([newPost, ...existing]));

      setPublishSuccess(true);
      setTimeout(() => setPublishSuccess(false), 3000);
    } catch {}
  };

  // Character limit calculation
  const charLimits = {
    twitter: 280,
    instagram: 2200,
    facebook: 63206,
    tiktok: 2200,
    linkedin: 3000,
    youtube: 5000,
  };

  const isOverTwitter = channels.includes("twitter") && caption.length > charLimits.twitter;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-white/10 pb-4">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <PenSquare className="h-5 w-5 text-brand-400" /> Multi-Channel Post Composer
          </h1>
          <p className="text-xs text-white/60">
            Create, format and publish posts across multiple platforms simultaneously for <strong>{project?.name || project?.domain || "Your Project"}</strong>
          </p>
        </div>
      </div>

      {publishSuccess && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>
            {scheduleType === "now"
              ? "Post has been published successfully to selected channels!"
              : `Post successfully scheduled for ${scheduleDate} at ${scheduleTime}!`}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Side: Editor & Controls */}
        <div className="lg:col-span-7 space-y-5">
          {/* Channel Selector */}
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-2">
            <label className="text-xs font-semibold uppercase tracking-wider text-white/70 block">
              1. Select Target Social Channels
            </label>
            <div className="flex flex-wrap gap-2">
              {[
                { id: "facebook", name: "Facebook", icon: Facebook, color: "text-blue-400 border-blue-500/30" },
                { id: "instagram", name: "Instagram", icon: Instagram, color: "text-pink-400 border-pink-500/30" },
                { id: "tiktok", name: "TikTok", icon: Video, color: "text-cyan-400 border-cyan-500/30" },
                { id: "youtube", name: "YouTube Shorts", icon: Youtube, color: "text-red-400 border-red-500/30" },
                { id: "linkedin", name: "LinkedIn", icon: Linkedin, color: "text-sky-400 border-sky-500/30" },
                { id: "twitter", name: "X (Twitter)", icon: Twitter, color: "text-zinc-300 border-zinc-500/30" },
              ].map((plat) => {
                const Icon = plat.icon;
                const active = channels.includes(plat.id);
                return (
                  <button
                    key={plat.id}
                    type="button"
                    onClick={() => toggleChannel(plat.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-all ${
                      active
                        ? "bg-brand-500/20 border-brand-500 text-white shadow-sm"
                        : "border-white/10 bg-white/5 text-white/50 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${plat.color}`} />
                    <span>{plat.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* AI Generator Helper Bar */}
          <div className="rounded-xl border border-brand-500/20 bg-brand-500/5 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-500/20 text-brand-300">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <span className="text-xs font-semibold text-white">AI Post Copilot</span>
                <p className="text-[10px] text-white/50">Auto-generate viral caption with hashtags</p>
              </div>
            </div>
            <button
              type="button"
              onClick={generateWithAi}
              disabled={isGeneratingAi}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500/20 px-3 py-1.5 text-xs font-medium text-brand-200 border border-brand-500/30 hover:bg-brand-500/30 transition-colors"
            >
              {isGeneratingAi ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" /> Generate Post
                </>
              )}
            </button>
          </div>

          {/* Post Caption Box */}
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wider text-white/70">
                2. Caption & Content
              </label>
              <div className="flex items-center gap-3 text-[11px] text-white/50">
                {isOverTwitter && (
                  <span className="text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" /> Exceeds X limit (280)
                  </span>
                )}
                <span>{caption.length} characters</span>
              </div>
            </div>

            <textarea
              rows={6}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="What would you like to share?"
              className="w-full rounded-xl border border-white/10 bg-white/5 p-3 text-xs leading-relaxed text-white placeholder-white/20 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            />

            {/* Media Attachment URL */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-white/70 flex items-center gap-1.5">
                <Image className="h-3.5 w-3.5 text-brand-400" /> Media Image / Video URL
              </label>
              <input
                type="text"
                value={mediaUrl}
                onChange={(e) => setMediaUrl(e.target.value)}
                placeholder="https://example.com/image.jpg"
                className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Scheduling Options */}
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-4">
            <label className="text-xs font-semibold uppercase tracking-wider text-white/70 block">
              3. Timing & Publish
            </label>

            <div className="flex items-center gap-4">
              <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-white">
                <input
                  type="radio"
                  name="scheduleType"
                  value="now"
                  checked={scheduleType === "now"}
                  onChange={() => setScheduleType("now")}
                  className="text-brand-500 focus:ring-brand-500"
                />
                <span>Publish Immediately</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-white">
                <input
                  type="radio"
                  name="scheduleType"
                  value="schedule"
                  checked={scheduleType === "schedule"}
                  onChange={() => setScheduleType("schedule")}
                  className="text-brand-500 focus:ring-brand-500"
                />
                <span>Schedule for Later</span>
              </label>
            </div>

            {scheduleType === "schedule" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                <div>
                  <label className="block text-[11px] text-white/60 mb-1">Date</label>
                  <input
                    type="date"
                    value={scheduleDate}
                    onChange={(e) => setScheduleDate(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white focus:border-brand-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-white/60 mb-1">Time</label>
                  <input
                    type="time"
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white focus:border-brand-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handlePublish}
              className="w-full rounded-xl bg-gradient-to-r from-brand-500 to-brand-600 py-3 text-xs font-bold text-white shadow-lg shadow-brand-500/25 hover:from-brand-600 hover:to-brand-700 transition-all flex items-center justify-center gap-2"
            >
              <Send className="h-4 w-4" />
              <span>
                {scheduleType === "now"
                  ? `Publish to ${channels.length} Selected Platforms`
                  : `Schedule for ${scheduleDate} ${scheduleTime}`}
              </span>
            </button>
          </div>
        </div>

        {/* Right Side: Realistic Live Previews */}
        <div className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-white/70 flex items-center gap-1.5">
              <Eye className="h-4 w-4 text-brand-400" /> Live Platform Preview
            </span>
            <div className="flex gap-1">
              {[
                { id: "instagram", label: "IG" },
                { id: "facebook", label: "FB" },
                { id: "tiktok", label: "TikTok" },
                { id: "youtube", label: "Shorts" },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPreviewPlatform(p.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-all ${
                    previewPlatform === p.id
                      ? "bg-brand-500 text-white"
                      : "bg-white/5 text-white/50 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Instagram Post Card Preview */}
          {previewPlatform === "instagram" && (
            <div className="mx-auto max-w-sm rounded-2xl border border-white/10 bg-black/80 overflow-hidden shadow-2xl">
              <div className="flex items-center justify-between p-3 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <div className="h-8 w-8 rounded-full bg-gradient-to-tr from-amber-500 via-pink-500 to-purple-600 p-[2px]">
                    <div className="h-full w-full rounded-full bg-black flex items-center justify-center text-[10px] font-bold text-white">
                      {project?.name?.slice(0, 2).toUpperCase() || "SE"}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white">{project?.name || "Official Brand"}</div>
                    <div className="text-[10px] text-white/50">Sponsored &bull; Original audio</div>
                  </div>
                </div>
                <Instagram className="h-4 w-4 text-pink-400" />
              </div>

              {mediaUrl && (
                <div className="aspect-square w-full bg-ink-800 overflow-hidden">
                  <img src={mediaUrl} alt="Preview" className="h-full w-full object-cover" />
                </div>
              )}

              <div className="p-3 space-y-2">
                <div className="flex items-center justify-between text-white/80">
                  <div className="flex items-center gap-3">
                    <span className="text-sm">❤️</span>
                    <span className="text-sm">💬</span>
                    <span className="text-sm">↗️</span>
                  </div>
                  <span className="text-sm">🔖</span>
                </div>
                <div className="text-[11px] text-white/90">
                  <strong className="mr-1">{project?.name || "brand"}</strong>
                  <span className="whitespace-pre-line text-white/80">{caption}</span>
                </div>
              </div>
            </div>
          )}

          {/* Facebook Preview */}
          {previewPlatform === "facebook" && (
            <div className="mx-auto max-w-sm rounded-2xl border border-white/10 bg-slate-900/90 overflow-hidden shadow-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-full bg-blue-600 flex items-center justify-center font-bold text-white text-xs">
                    {project?.name?.slice(0, 2).toUpperCase() || "FB"}
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-white">{project?.name || "Official Page"}</h4>
                    <p className="text-[10px] text-white/40">Just now &bull; 🌐 Public</p>
                  </div>
                </div>
                <Facebook className="h-4 w-4 text-blue-400" />
              </div>

              <div className="text-xs text-white/90 whitespace-pre-line leading-relaxed">
                {caption}
              </div>

              {mediaUrl && (
                <div className="rounded-xl overflow-hidden border border-white/10 aspect-video">
                  <img src={mediaUrl} alt="Preview" className="h-full w-full object-cover" />
                </div>
              )}

              <div className="pt-2 border-t border-white/10 flex items-center justify-around text-xs text-white/60">
                <span>👍 Like</span>
                <span>💬 Comment</span>
                <span>↗️ Share</span>
              </div>
            </div>
          )}

          {/* TikTok Mobile Frame Preview */}
          {previewPlatform === "tiktok" && (
            <div className="mx-auto w-[280px] h-[480px] rounded-[32px] border-4 border-white/20 bg-black overflow-hidden relative shadow-2xl flex flex-col justify-between p-4">
              <div className="flex items-center justify-between z-10">
                <span className="text-[10px] font-bold text-white/80">Following | For You</span>
                <Video className="h-4 w-4 text-cyan-400" />
              </div>

              {mediaUrl ? (
                <img src={mediaUrl} alt="Background" className="absolute inset-0 h-full w-full object-cover opacity-60" />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-b from-ink-800 to-black" />
              )}

              {/* TikTok Right Actions */}
              <div className="absolute right-3 bottom-16 flex flex-col items-center gap-3 z-10 text-white text-xs">
                <div className="flex flex-col items-center">
                  <div className="h-8 w-8 rounded-full bg-white/20 backdrop-blur-md flex items-center justify-center">❤️</div>
                  <span className="text-[10px] font-bold">24.5K</span>
                </div>
                <div className="flex flex-col items-center">
                  <div className="h-8 w-8 rounded-full bg-white/20 backdrop-blur-md flex items-center justify-center">💬</div>
                  <span className="text-[10px] font-bold">482</span>
                </div>
                <div className="flex flex-col items-center">
                  <div className="h-8 w-8 rounded-full bg-white/20 backdrop-blur-md flex items-center justify-center">↗️</div>
                  <span className="text-[10px] font-bold">Share</span>
                </div>
              </div>

              {/* TikTok Bottom Caption */}
              <div className="z-10 space-y-1 max-w-[200px]">
                <p className="text-xs font-bold text-white">@{project?.name?.toLowerCase().replace(/\s+/g, "") || "brand"}</p>
                <p className="text-[10px] text-white/90 line-clamp-3 leading-tight">{caption}</p>
                <p className="text-[9px] text-white/60">🎵 Original Audio - Trending Track</p>
              </div>
            </div>
          )}

          {/* YouTube Shorts Preview */}
          {previewPlatform === "youtube" && (
            <div className="mx-auto w-[280px] h-[480px] rounded-[32px] border-4 border-red-500/20 bg-neutral-950 overflow-hidden relative shadow-2xl flex flex-col justify-between p-4">
              <div className="flex items-center justify-between z-10">
                <span className="text-[10px] font-bold text-red-500 uppercase tracking-wider flex items-center gap-1">
                  <Youtube className="h-3.5 w-3.5" /> Shorts
                </span>
                <span className="text-[10px] text-white/50">#SEO #Shorts</span>
              </div>

              {mediaUrl ? (
                <img src={mediaUrl} alt="Background" className="absolute inset-0 h-full w-full object-cover opacity-65" />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-b from-neutral-800 to-black" />
              )}

              {/* Shorts Right rail */}
              <div className="absolute right-3 bottom-14 flex flex-col items-center gap-3 z-10 text-white text-xs">
                <div className="h-8 w-8 rounded-full bg-black/40 backdrop-blur-md flex items-center justify-center">👍</div>
                <div className="h-8 w-8 rounded-full bg-black/40 backdrop-blur-md flex items-center justify-center">💬</div>
                <div className="h-8 w-8 rounded-full bg-black/40 backdrop-blur-md flex items-center justify-center">↗️</div>
              </div>

              <div className="z-10 space-y-1.5 max-w-[200px]">
                <div className="flex items-center gap-1.5">
                  <div className="h-5 w-5 rounded-full bg-red-600 flex items-center justify-center text-[9px] font-bold text-white">
                    YT
                  </div>
                  <span className="text-xs font-bold text-white">{project?.name || "Channel"}</span>
                  <button type="button" className="rounded-full bg-red-600 px-2 py-0.5 text-[9px] font-bold text-white">
                    Subscribe
                  </button>
                </div>
                <p className="text-[10px] text-white/90 line-clamp-2 leading-tight">{caption}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
