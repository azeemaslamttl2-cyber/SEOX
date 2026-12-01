// Loading panel for the content tools. These runs report no real progress, so it shows what is being done, a moving
// bar and the time taken, never a percentage.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

export default function ProcessingStatus({ title, detail }) {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="ctool-card" role="status" aria-live="polite">
      <style>{"@keyframes processing-slide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}"}</style>
      <div className="flex items-center gap-3">
        <Loader2 className="h-6 w-6 shrink-0 animate-spin text-brand-500" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-slate-800">{title}</div>
          <div className="text-xs text-slate-500">
            {detail}
            {seconds >= 15 ? " This is taking longer than usual; please keep the page open." : ""}
          </div>
        </div>
        <span className="shrink-0 font-mono text-xs text-slate-500" aria-hidden="true">{seconds}s</span>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
        <div className="h-full w-2/5 rounded-full bg-brand-500" style={{ animation: "processing-slide 1.4s ease-in-out infinite" }} />
      </div>
    </div>
  );
}
