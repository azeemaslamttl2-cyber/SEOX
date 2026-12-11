import { Link } from "react-router-dom";
import ProvenanceBadge from "../ProvenanceBadge.jsx";

/** Explicit UNAVAILABLE panel for GEO data that is not measured yet. Never shows substitute values. */
export function UnavailablePanel({ title, reason, linkTo, linkLabel }) {
  return (
    <div className="ctool-card" role="status">
      <div className="flex flex-wrap items-center gap-2">
        <ProvenanceBadge status="UNAVAILABLE" />
        <h2 className="geo-section-title font-display">{title}</h2>
      </div>
      <p className="ctool-help-text mt-2">{reason}</p>
      {linkTo ? (
        <Link to={linkTo} className="schema-addlink mt-3 inline-flex">{linkLabel}</Link>
      ) : null}
    </div>
  );
}

/** Collapsed note for a result without schema_version 2: its figures were estimates and are not shown as data. */
export function LegacyNote() {
  return (
    <details className="ctool-card">
      <summary className="cursor-pointer stool-title">Earlier run (legacy values were estimates, not measurements)</summary>
      <p className="ctool-help-text mt-2">
        This result came from an older version of the tool that derived its figures from page size rather than measuring them. The figures are hidden. Run the analysis again for current results.
      </p>
    </details>
  );
}

export const isCurrentResult = (result) => result?.schema_version === 2;
