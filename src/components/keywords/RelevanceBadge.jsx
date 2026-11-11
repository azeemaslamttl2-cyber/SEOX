import { relevanceLabel, relevanceTone } from "../../lib/keywordIntelUi.js";

const TONE_STYLE = {
  success: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20",
  info: "bg-sky-500/10 text-sky-300 border-sky-500/20",
  warning: "bg-amber-500/10 text-amber-300 border-amber-500/20",
  error: "bg-red-500/10 text-red-300 border-red-500/20",
  muted: "bg-slate-500/10 text-slate-300 border-slate-500/20",
};

export default function RelevanceBadge({ category, score, className = "" }) {
  const label = relevanceLabel(category);
  const hasScore = score != null && Number.isFinite(Number(score));
  const title = hasScore ? `${label} (score ${Math.round(Number(score))}/100)` : label;
  return (
    <span
      title={title}
      aria-label={`Relevance: ${title}`}
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONE_STYLE[relevanceTone(category)]} ${className}`}
    >
      {label}
    </span>
  );
}
