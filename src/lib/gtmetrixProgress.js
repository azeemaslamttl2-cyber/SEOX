// Progress for a running GTmetrix test. GTmetrix reports a state (queued -> started -> completed), never a percentage, so
// this is a step-based indication: a time-based fill inside each waiting step, capped below the next step. It is not a measurement.

const ease = (seconds, scale) => 1 - Math.exp(-Math.max(0, seconds) / scale);

export function progressFor(state, elapsedSec) {
  switch (state) {
    case "pending": return 6;
    case "queued": return 10 + 14 * ease(elapsedSec, 20); // 10 -> 24
    case "started": return 28 + 58 * ease(elapsedSec, 35); // 28 -> 86
    case "saving":
    case "completed": return 94;
    default: return 6;
  }
}

export const PROGRESS_STEPS = [
  { id: "submitted", label: "Submitted", states: ["pending"] },
  { id: "queued", label: "Queued at GTmetrix", states: ["queued"] },
  { id: "analysing", label: "Analysing your page", states: ["started"] },
  { id: "saving", label: "Saving the report", states: ["saving", "completed"] },
];

export function formatElapsed(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}
