import { NavLink } from "react-router-dom";
import { useAuth } from "../../context/AuthContext.jsx";
import { filterNav, filterItems } from "../../lib/filterNav.js";
import {
  BookOpen,
  Brain,
  CalendarDays,
  Eye,
  FileText,
  Fingerprint,
  Hash,
  LayoutDashboard,
  Lightbulb,
  MessageSquareText,
  Network,
  PenTool,
  Scan,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import { CONTENT_CREATION_GROUPS } from "../../lib/contentCreationNav.js";

const ICONS = {
  BookOpen, Brain, CalendarDays, Eye, FileText, Fingerprint, Hash, LayoutDashboard, Lightbulb,
  MessageSquareText, Network, PenTool, Scan, Send, Settings, ShieldCheck, Sparkles, Wand2,
};

/**
 * The Content Creation menu: the content tools and the AI Content Studio pages in one secondary nav,
 * shown on every /content/* and /studio/* page.
 */
export default function ContentCreationNav() {
  const { canRoute } = useAuth();
  return (
    <aside className="app-sidebar sticky top-0 hidden h-screen w-[232px] flex-shrink-0 overflow-y-auto border-r border-white/10 bg-ink-900/60 px-3 py-5 md:block">
      <nav className="space-y-5">
        {filterNav(CONTENT_CREATION_GROUPS, canRoute).map((group) => {
          const GroupIcon = ICONS[group.icon];
          return (
            <div key={group.title}>
              <h4 className="flex items-center gap-1.5 px-2 pb-2 text-[11px] font-bold uppercase tracking-wider text-white/40">
                {GroupIcon && <GroupIcon className="h-3.5 w-3.5" />}
                {group.title}
              </h4>
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = ICONS[item.icon];
                  return (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={group.exact}
                        className={({ isActive }) =>
                          `flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition ${
                            isActive
                              ? "bg-teal-500/15 text-teal-300 font-semibold"
                              : "text-white/50 hover:bg-white/[0.04] hover:text-white/80"
                          }`
                        }
                      >
                        {Icon && <Icon className="h-4 w-4" />}
                        {item.label}
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
