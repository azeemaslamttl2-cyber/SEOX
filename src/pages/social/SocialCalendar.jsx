import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Plus,
  Clock,
  Facebook,
  Instagram,
  Youtube,
  Video,
  Linkedin,
} from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";

export default function SocialCalendar() {
  const { project } = useProjectSelection();
  const [filterPlatform, setFilterPlatform] = useState("all");

  const days = Array.from({ length: 30 }, (_, i) => i + 1);

  const sampleEvents = {
    3: [
      { id: 1, title: "SEO Checklist Infographic", platform: "instagram", time: "10:00 AM", status: "published" },
    ],
    7: [
      { id: 2, title: "5 Mobile SEO Mistakes", platform: "tiktok", time: "2:00 PM", status: "scheduled" },
      { id: 3, title: "Core Web Vitals Guide", platform: "facebook", time: "6:30 PM", status: "scheduled" },
    ],
    12: [
      { id: 4, title: "YouTube Shorts: AI Search", platform: "youtube", time: "4:00 PM", status: "scheduled" },
    ],
    18: [
      { id: 5, title: "Schema Markup Case Study", platform: "linkedin", time: "11:00 AM", status: "scheduled" },
    ],
    24: [
      { id: 6, title: "Black Friday Local SEO Tips", platform: "facebook", time: "1:00 PM", status: "scheduled" },
      { id: 7, title: "TikTok Reels: Fast Crawl", platform: "tiktok", time: "5:00 PM", status: "scheduled" },
    ],
  };

  const getPlatformBadge = (platform) => {
    switch (platform) {
      case "facebook":
        return { icon: Facebook, bg: "bg-blue-500/20 text-blue-300 border-blue-500/30" };
      case "instagram":
        return { icon: Instagram, bg: "bg-pink-500/20 text-pink-300 border-pink-500/30" };
      case "tiktok":
        return { icon: Video, bg: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30" };
      case "youtube":
        return { icon: Youtube, bg: "bg-red-500/20 text-red-300 border-red-500/30" };
      case "linkedin":
        return { icon: Linkedin, bg: "bg-sky-500/20 text-sky-300 border-sky-500/30" };
      default:
        return { icon: CalendarIcon, bg: "bg-brand-500/20 text-brand-300 border-brand-500/30" };
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-white/10 pb-4">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <CalendarIcon className="h-5 w-5 text-brand-400" /> Content Calendar & Publishing Queue
          </h1>
          <p className="text-xs text-white/60">
            View upcoming schedule and planned posts for <strong>{project?.name || project?.domain || "Project"}</strong>
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center rounded-xl border border-white/10 bg-white/5 p-1 text-xs">
            <button
              onClick={() => setFilterPlatform("all")}
              className={`rounded-lg px-2.5 py-1 ${
                filterPlatform === "all" ? "bg-brand-500 text-white font-semibold" : "text-white/60"
              }`}
            >
              All
            </button>
            <button
              onClick={() => setFilterPlatform("facebook")}
              className={`rounded-lg px-2.5 py-1 ${
                filterPlatform === "facebook" ? "bg-blue-600 text-white font-semibold" : "text-white/60"
              }`}
            >
              FB
            </button>
            <button
              onClick={() => setFilterPlatform("instagram")}
              className={`rounded-lg px-2.5 py-1 ${
                filterPlatform === "instagram" ? "bg-pink-600 text-white font-semibold" : "text-white/60"
              }`}
            >
              IG
            </button>
            <button
              onClick={() => setFilterPlatform("tiktok")}
              className={`rounded-lg px-2.5 py-1 ${
                filterPlatform === "tiktok" ? "bg-cyan-600 text-white font-semibold" : "text-white/60"
              }`}
            >
              TikTok
            </button>
            <button
              onClick={() => setFilterPlatform("youtube")}
              className={`rounded-lg px-2.5 py-1 ${
                filterPlatform === "youtube" ? "bg-red-600 text-white font-semibold" : "text-white/60"
              }`}
            >
              YouTube
            </button>
          </div>

          <Link
            to="/social/composer"
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand-500 px-3.5 py-2 text-xs font-semibold text-white shadow-md hover:bg-brand-600 transition-colors"
          >
            <Plus className="h-4 w-4" /> Schedule Post
          </Link>
        </div>
      </div>

      {/* Month Header */}
      <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.02] p-4">
        <h2 className="text-base font-bold text-white">November 2026</h2>
        <div className="flex items-center gap-2">
          <button className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-white/70 hover:bg-white/10">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-white/70 hover:bg-white/10">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Calendar Grid */}
      <div className="rounded-2xl border border-white/10 bg-ink-900/60 overflow-hidden shadow-xl">
        <div className="grid grid-cols-7 border-b border-white/10 bg-white/[0.02] text-center text-xs font-bold text-white/50 py-3 uppercase tracking-wider">
          <div>Sun</div>
          <div>Mon</div>
          <div>Tue</div>
          <div>Wed</div>
          <div>Thu</div>
          <div>Fri</div>
          <div>Sat</div>
        </div>

        <div className="grid grid-cols-7 auto-rows-fr divide-x divide-y divide-white/5">
          {days.map((day) => {
            const rawEvents = sampleEvents[day] || [];
            const events =
              filterPlatform === "all"
                ? rawEvents
                : rawEvents.filter((e) => e.platform === filterPlatform);

            const isToday = day === 6;

            return (
              <div
                key={day}
                className={`min-h-[110px] p-2 transition-colors hover:bg-white/[0.02] flex flex-col justify-between ${
                  isToday ? "bg-brand-500/5 ring-1 ring-inset ring-brand-500/30" : ""
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                      isToday ? "bg-brand-500 text-white font-bold" : "text-white/70"
                    }`}
                  >
                    {day}
                  </span>
                  {events.length > 0 && (
                    <span className="text-[10px] text-white/40">{events.length} posts</span>
                  )}
                </div>

                <div className="space-y-1.5 mt-2">
                  {events.map((evt) => {
                    const badge = getPlatformBadge(evt.platform);
                    const Icon = badge.icon;
                    return (
                      <div
                        key={evt.id}
                        className={`rounded-lg border p-1.5 text-[11px] font-medium leading-tight shadow-sm flex items-start gap-1.5 ${badge.bg}`}
                      >
                        <Icon className="h-3 w-3 shrink-0 mt-0.5" />
                        <div className="truncate">
                          <p className="truncate font-semibold">{evt.title}</p>
                          <span className="text-[9px] opacity-75">{evt.time}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="pt-1" />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
