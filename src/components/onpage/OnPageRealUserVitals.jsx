import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import CruxRealUserVitals from "../techseo/CruxRealUserVitals.jsx";
import { CRUX_ENABLED } from "../../lib/cruxMetrics.js";

/** On demand, so analysing a page never spends Chrome UX Report quota unless the user asks for real-user data. */
export default function OnPageRealUserVitals({ projectId, url }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [url, projectId]);
  if (!CRUX_ENABLED || !projectId || !url) return null;
  return open ? (
    <CruxRealUserVitals projectId={projectId} url={url} compact title="Real-user Core Web Vitals for this page" />
  ) : (
    <div className="mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.02] px-5 py-4">
      <Users className="h-5 w-5 text-sky-400" />
      <div className="text-sm">
        <div className="font-semibold text-white/80">Real-user Core Web Vitals (Chrome UX Report)</div>
        <div className="text-xs text-white/45">What real Chrome visitors experience on this page: LCP, INP and CLS. Uses site-wide data when this page has too little traffic.</div>
      </div>
      <button type="button" onClick={() => setOpen(true)} className="ml-auto rounded-lg border border-white/10 px-3 py-1.5 text-xs font-semibold text-white/80 hover:bg-white/[0.06]">Check real-user data</button>
    </div>
  );
}
