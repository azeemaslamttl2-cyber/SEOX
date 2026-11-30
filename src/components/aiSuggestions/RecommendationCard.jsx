import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

// Severity -> scoped chip class (see "AI SUGGESTIONS" in index.css).
export const SEVERITY_CLASS = {
  Critical: "ais-sev-critical",
  High: "ais-sev-high",
  Medium: "ais-sev-medium",
  Low: "ais-sev-low",
  Passed: "ais-sev-passed",
};

const STATUS_CLASS = {
  Resolved: "ais-st-resolved",
  "In Progress": "ais-st-in-progress",
};

const ACTIONS = [
  { status: "In Progress", label: "Mark In Progress" },
  { status: "Resolved", label: "Mark Resolved", primary: true },
  { status: "Ignored", label: "Ignore" },
  { status: "Pending", label: "Reset to Pending" },
];

function Field({ title, wide, children }) {
  if (!children) return null;
  return (
    <div className={`ais-field${wide ? " ais-field-wide" : ""}`}>
      <h5>{title}</h5>
      <p>{children}</p>
    </div>
  );
}

// All AI-generated text is rendered as plain React text nodes.
export default function RecommendationCard({ rec, status, onSetStatus }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState("");
  const steps = Array.isArray(rec.implementation_steps) ? rec.implementation_steps : [];
  const severity = rec.severity || "Low";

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
    <div className={`ais-card ais-rec is-${severity.toLowerCase()}`}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="ais-btn-toggle">
        <ChevronRight className={`ais-chevron h-4 w-4${open ? " is-open" : ""}`} aria-hidden="true" />
        <span className={`ais-chip ${SEVERITY_CLASS[severity] || SEVERITY_CLASS.Low}`}>{severity}</span>
        <span className="ais-rec-title">{rec.title}</span>
        <span className={`ais-chip ${STATUS_CLASS[status] || ""}`}>{status}</span>
      </button>
      {open && (
        <div className="ais-rec-body">
          {(rec.category || rec.implementation_complexity) && (
            <div className="ais-rec-tags">
              {rec.category && <span className="ais-chip">Category: {rec.category}</span>}
              {rec.implementation_complexity && <span className="ais-chip">Complexity: {rec.implementation_complexity}</span>}
            </div>
          )}
          <div className="ais-fields">
            <Field title="Issue">{rec.problem}</Field>
            <Field title="Why it matters">{rec.why_it_matters}</Field>
            <Field title="Recommended solution" wide>{rec.recommended_solution}</Field>
            {steps.length > 0 && (
              <div className="ais-field ais-field-wide">
                <h5>Implementation steps</h5>
                <ol>
                  {steps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>
            )}
            <Field title="Expected outcome" wide>{rec.expected_impact}</Field>
          </div>
          <div className="ais-actions">
            {ACTIONS.filter((a) => a.status !== status).map((a) => (
              <button
                key={a.status}
                type="button"
                onClick={() => act(a.status)}
                className={`ui-button ${a.primary ? "ui-button-primary" : "ui-button-secondary"}`}
              >
                {a.label}
              </button>
            ))}
            {saved && <span role="status" className="ais-saved">{saved}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
