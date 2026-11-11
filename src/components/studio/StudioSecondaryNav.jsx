import { NavLink } from "react-router-dom";
import {
  LayoutDashboard,
  Lightbulb,
  FileText,
  MessageSquareText,
  CalendarDays,
  Send,
  Settings,
  Wand2,
} from "lucide-react";

const nav = [
  { label: "Overview", to: "/studio/overview", icon: LayoutDashboard },
  { label: "Topics", to: "/studio/topics", icon: Lightbulb },
  { label: "Articles", to: "/studio/articles", icon: FileText },
  { label: "Prompts", to: "/studio/prompts", icon: MessageSquareText },
  { label: "Calendar", to: "/studio/calendar", icon: CalendarDays },
  { label: "Published", to: "/studio/published", icon: Send },
  { label: "Settings", to: "/studio/settings", icon: Settings },
];

export default function StudioSecondaryNav() {
  return (
    <aside className="app-sidebar sticky top-0 hidden h-screen w-[232px] flex-shrink-0 overflow-y-auto border-r border-white/10 bg-ink-900/60 px-3 py-5 md:block">
      <nav>
        <h4 className="flex items-center gap-1.5 px-2 pb-2 text-[11px] font-bold uppercase tracking-wider text-white/40">
          <Wand2 className="h-3.5 w-3.5" />
          AI Content Studio
        </h4>
        <ul className="space-y-0.5">
          {nav.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition ${
                      isActive
                        ? "bg-teal-500/15 text-teal-300 font-semibold"
                        : "text-white/50 hover:bg-white/[0.04] hover:text-white/80"
                    }`
                  }
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
