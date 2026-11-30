import { Loader2 } from "lucide-react";

/**
 * Shown while a tool's saved result is still on its way (signed-in user
 * resolving, or the database read in flight), so an empty-looking page is never
 * mistaken for "loaded, but the data failed to appear".
 */
export default function ToolLoadingBanner({ active, title = "Loading saved results…", detail }) {
  if (!active) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-4 flex items-center gap-3 rounded-2xl border border-brand-500/40 bg-brand-500/10 px-5 py-3.5"
    >
      <Loader2 className="h-5 w-5 flex-shrink-0 animate-spin text-brand-500" />
      <div>
        <div className="text-sm font-bold text-brand-600">{title}</div>
        <div className="text-xs text-brand-600/70">
          {detail || "Fetching the latest saved results for this website from the database. Please wait."}
        </div>
      </div>
    </div>
  );
}
