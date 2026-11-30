import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Circle, Loader2 } from "lucide-react";
import { PROGRESS_STEPS as STEPS, formatElapsed, progressFor } from "../../lib/gtmetrixProgress.js";

const DESCRIPTION = {
  pending: "Sending your request to GTmetrix…",
  queued: "Waiting for a free GTmetrix test server…",
  started: "GTmetrix is loading your page in a real browser and running the audits…",
  saving: "Test finished. Saving the report, metrics and recommendations…",
  completed: "Test finished. Saving the report, metrics and recommendations…",
};

export default function GtmetrixTestProgress({ test, fallbackUrl }) {
  const startedAt = useRef(Date.now());
  const peak = useRef(0);
  const [, tick] = useState(0);

  // A new test (different id) restarts the clock and the monotonic guard.
  const testKey = test?.id;
  useEffect(() => { startedAt.current = test?.createdAt ? Date.parse(test.createdAt) || Date.now() : Date.now(); peak.current = 0; }, [testKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  if (!test) return null;
  const elapsed = Math.max(0, Math.round((Date.now() - startedAt.current) / 1000));
  const raw = progressFor(test.state, elapsed);
  peak.current = Math.max(peak.current, raw);
  const pct = Math.round(peak.current);
  const activeIndex = Math.max(0, STEPS.findIndex((s) => s.states.includes(test.state)));

  return (
    <div role="status" aria-live="polite" className="mt-4 rounded-2xl border border-sky-500/30 bg-sky-500/10 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-sky-300">
          <Loader2 className="h-4 w-4 animate-spin" /> {STEPS[activeIndex].label}…
        </div>
        <div className="flex items-center gap-3 text-xs text-white/55">
          <span className="tabular-nums">Elapsed {formatElapsed(elapsed)}</span>
          <span className="font-display text-sm font-bold tabular-nums text-white">{pct}%</span>
        </div>
      </div>

      <div
        className="mt-3 h-2 overflow-hidden rounded-full bg-white/[0.1]"
        role="progressbar" aria-label="GTmetrix test progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
        aria-valuetext={`${STEPS[activeIndex].label}, ${pct} percent`}
      >
        <div className="h-full rounded-full bg-gradient-to-r from-sky-500 to-brand-500 transition-[width] duration-700 ease-out" style={{ width: `${Math.max(3, pct)}%` }} />
      </div>

      <ol className="mt-3 grid gap-2 sm:grid-cols-4" aria-label="Test steps">
        {STEPS.map((step, i) => {
          const done = i < activeIndex;
          const current = i === activeIndex;
          return (
            <li key={step.id} className={`flex items-center gap-1.5 text-xs ${current ? "font-bold text-sky-300" : done ? "text-emerald-400" : "text-white/35"}`} aria-current={current ? "step" : undefined}>
              {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : current ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Circle className="h-3.5 w-3.5" />}
              {step.label}
            </li>
          );
        })}
      </ol>

      <p className="mt-3 text-xs text-white/55">
        {DESCRIPTION[test.state] || DESCRIPTION.pending} Testing {test.url || fallbackUrl}. This usually takes up to a minute. You can leave this page; the result is saved automatically.
      </p>
    </div>
  );
}
