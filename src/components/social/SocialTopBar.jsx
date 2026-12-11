import { Link } from "react-router-dom";
import { PenSquare, Sparkles } from "lucide-react";
import ProjectSelector from "../ProjectSelector.jsx";
import UserMenu from "../UserMenu.jsx";

export default function SocialTopBar() {
  return (
    <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-white/10 bg-ink-900/85 px-4 backdrop-blur-xl">
      <div className="flex items-center gap-3">
        <ProjectSelector />
        <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
          Social Hub Active
        </span>
      </div>

      <div className="flex items-center gap-3">
        <Link
          to="/social/composer"
          className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-brand-500 to-brand-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-md hover:from-brand-600 hover:to-brand-700 transition-all"
        >
          <PenSquare className="h-3.5 w-3.5" />
          <span>New Post</span>
        </Link>
        <UserMenu />
      </div>
    </header>
  );
}
