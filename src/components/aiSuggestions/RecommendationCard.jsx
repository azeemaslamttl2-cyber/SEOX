import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

export const SEVERITY_STYLES = {
  Critical: "border-red-500/30 bg-red-500/10 text-red-300",
  High: "border-orange-500/30 bg-orange-500/10 text-orange-300",
  Medium: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  Low: "border-sky-500/30 bg-sky-500/10 text-sky-300",
  Passed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
};

const ACTIONS = [
  { status: "In Progress", label: "Mark In Progress" },
  { status: "Resolved", label: "Mark Resolved" },
  { status: "Ignored", label: "Ignore" },
  { status: "Pending", label: "Reset to Pending" },
];

function Field({ title, children }) {
  if (!children) return null;
  return (
    <div>
      <h5 className="text-[11px] font-bold uppercase tracking-wider text-white/40">{title}</h5>
      <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-white/75">{children}</p>
    </div>
  );
}

// All AI-generated text is rendered as plain React text nodes.
export default function RecommendationCard({ rec, status, onSetStatus }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState("");
  const steps = Array.isArray(rec.implementation_steps) ? rec.implementation_steps : [];

  const timerRef = useRef(null);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const act = async (next) => {
    try {
      await onSetStatus(rec.id, next);
    } catch {
      // The hook reports the error and rolls back; just skip the confirmation.
      return;
    }
    setSaved(`Saved: ${next}`);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setSaved(""), 2000);
  };

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        {open ? <ChevronDown className="h-4 w-4 flex-shrink-0 text-white/40" /> : <ChevronRight className="h-4 w-4 flex-shrink-0 text-white/40" />}
        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${SEVERITY_STYLES[rec.severity] || SEVERITY_STYLES.Low}`}>
          {rec.severity || "Low"}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-white">{rec.title}</span>
        <span className="flex-shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-white/60">{status}</span>
      </button>
      {open && (
        <div className="space-y-4 border-t border-white/10 px-4 py-4">
          <div className="flex flex-wrap gap-2 text-[11px] text-white/55">
            {rec.category && <span className="rounded bg-white/5 px-2 py-0.5">Category: {rec.category}</span>}
            {rec.implementation_complexity && (
              <span className="rounded bg-white/5 px-2 py-0.5">Complexity: {rec.implementation_complexity}</span>
            )}
            <span className="rounded bg-white/5 px-2 py-0.5">Status: {status}</span>
          </div>
          <Field title="Problem">{rec.problem}</Field>
          <Field title="Why it matters">{rec.why_it_matters}</Field>
          <Field title="Recommended solution">{rec.recommended_solution}</Field>
          {steps.length > 0 && (
            <div>
              <h5 className="text-[11px] font-bold uppercase tracking-wider text-white/40">Implementation steps</h5>
              <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-white/75">
                {steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </div>
          )}
          <Field title="Expected impact">{rec.expected_impact}</Field>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {ACTIONS.filter((a) => a.status !== status).map((a) => (
              <button
                key={a.status}
                type="button"
                onClick={() => act(a.status)}
                className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white/80 hover:bg-white/[0.08]"
              >
                {a.label}
              </button>
            ))}
            {saved && <span role="status" className="text-xs text-emerald-300">{saved}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
