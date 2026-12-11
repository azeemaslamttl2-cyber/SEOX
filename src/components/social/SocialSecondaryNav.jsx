import { NavLink } from "react-router-dom";
import {
  LayoutDashboard,
  Plug,
  PenSquare,
  Calendar,
  BarChart2,
  Share2,
  Video,
  Instagram,
  Facebook,
  Youtube,
} from "lucide-react";

export default function SocialSecondaryNav() {
  const navItems = [
    { label: "Overview", to: "/social", end: true, icon: LayoutDashboard },
    { label: "Accounts & Connect", to: "/social/connect", icon: Plug },
    { label: "Post Composer", to: "/social/composer", icon: PenSquare },
    { label: "Calendar & Schedule", to: "/social/calendar", icon: Calendar },
    { label: "Analytics & Reach", to: "/social/analytics", icon: BarChart2 },
  ];

  return (
    <aside className="app-sidebar sticky top-0 hidden h-screen w-[240px] flex-shrink-0 flex-col justify-between overflow-y-auto border-r border-white/10 bg-ink-900/60 px-3 py-5 md:flex">
      <div className="space-y-6">
        <div>
          <div className="flex items-center gap-2 px-2 pb-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-500/15 text-brand-400">
              <Share2 className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-white">Social Media</h3>
              <p className="text-[10px] text-white/40">Multi-Channel Hub</p>
            </div>
          </div>

          <ul className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-all ${
                        isActive
                          ? "bg-brand-500/15 text-brand-300 shadow-sm border-l-2 border-brand-400"
                          : "text-white/60 hover:bg-white/[0.04] hover:text-white"
                      }`
                    }
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Supported Channels quick widget */}
        <div className="rounded-xl border border-white/5 bg-white/[0.02] p-3">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-white/50">
            Supported Channels
          </p>
          <div className="flex flex-wrap gap-1.5 text-xs">
            <span className="inline-flex items-center gap-1 rounded-md bg-blue-500/10 px-2 py-0.5 text-[10px] text-blue-300 border border-blue-500/20">
              <Facebook className="h-3 w-3" /> FB
            </span>
            <span className="inline-flex items-center gap-1 rounded-md bg-pink-500/10 px-2 py-0.5 text-[10px] text-pink-300 border border-pink-500/20">
              <Instagram className="h-3 w-3" /> Insta
            </span>
            <span className="inline-flex items-center gap-1 rounded-md bg-cyan-500/10 px-2 py-0.5 text-[10px] text-cyan-300 border border-cyan-500/20">
              <Video className="h-3 w-3" /> TikTok
            </span>
            <span className="inline-flex items-center gap-1 rounded-md bg-red-500/10 px-2 py-0.5 text-[10px] text-red-300 border border-red-500/20">
              <Youtube className="h-3 w-3" /> Shorts
            </span>
          </div>
        </div>
      </div>

      <div className="px-2 pt-4 border-t border-white/5">
        <p className="text-[10px] text-white/30">Synced with Selected Project</p>
      </div>
    </aside>
  );
}
