// Pure view helpers for AI suggestions (no React). The lists are duplicated
// from functions/_lib/ai-suggestions/schema.js, which uses node:crypto and
// cannot be bundled for the browser.
export const SEVERITY_ORDER = ["Critical", "High", "Medium", "Low", "Passed"];
export const STATUS_LIST = ["Pending", "In Progress", "Resolved", "Ignored"];

export function statusOf(statuses, id) {
  const value = statuses?.[id];
  return STATUS_LIST.includes(value) ? value : "Pending";
}

// Ignored items are excluded from total and bySeverity. Resolved items stay in
// total/bySeverity but not in critical/high, which represent open work.
export function summarize(analysis, statuses) {
  const bySeverity = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, []]));
  const recs = analysis?.response?.recommendations;
  let total = 0;
  let critical = 0;
  let high = 0;
  let resolved = 0;

  const list = Array.isArray(recs) ? recs : [];
  for (let index = 0; index < list.length; index += 1) {
    const raw = list[index] || {};
    // A missing id falls back to rec-<index> so status lookups stay stable.
    const rec = raw.id ? raw : { ...raw, id: `rec-${index}` };
    const status = statusOf(statuses, rec.id);
    if (status === "Ignored") continue;
    total += 1;
    // Unknown or missing severities are bucketed under Low so no item is lost.
    const bucket = bySeverity[rec.severity] ? rec.severity : "Low";
    bySeverity[bucket].push(rec);
    if (status === "Resolved") {
      resolved += 1;
      continue;
    }
    if (rec.severity === "Critical") critical += 1;
    if (rec.severity === "High") high += 1;
  }

  return { total, critical, high, resolved, bySeverity };
}

// Cards ordered by severity, then priority (ascending). Ignored items are
// returned separately so the UI can collapse them.
export function groupRecommendations(analysis, statuses) {
  const recs = analysis?.response?.recommendations;
  const list = Array.isArray(recs) ? recs : [];
  const buckets = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, []]));
  const ignored = [];
  list.forEach((raw, index) => {
    const base = raw || {};
    const rec = base.id ? base : { ...base, id: `rec-${index}` };
    if (statusOf(statuses, rec.id) === "Ignored") {
      ignored.push(rec);
      return;
    }
    buckets[buckets[rec.severity] ? rec.severity : "Low"].push(rec);
  });
  const byPriority = (a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0);
  ignored.sort(byPriority);
  const groups = SEVERITY_ORDER.filter((s) => buckets[s].length).map((severity) => ({
    severity,
    items: buckets[severity].sort(byPriority),
  }));
  return { groups, ignored };
}

// The cards behind a summary tile. Membership mirrors summarize(): critical and high are OPEN items of that
// severity, resolved is Resolved items, "all" is every non-ignored item. Ordered by severity, then priority.
export const STAT_FILTERS = ["all", "critical", "high", "resolved"];
export function filterRecommendations(analysis, statuses, filter) {
  const recs = analysis?.response?.recommendations;
  const list = Array.isArray(recs) ? recs : [];
  const out = [];
  list.forEach((raw, index) => {
    const base = raw || {};
    const rec = base.id ? base : { ...base, id: `rec-${index}` };
    const status = statusOf(statuses, rec.id);
    if (status === "Ignored") return;
    if (filter === "resolved" && status !== "Resolved") return;
    if (filter === "critical" && (status === "Resolved" || rec.severity !== "Critical")) return;
    if (filter === "high" && (status === "Resolved" || rec.severity !== "High")) return;
    out.push(rec);
  });
  const rank = (rec) => {
    const at = SEVERITY_ORDER.indexOf(rec.severity);
    return at === -1 ? SEVERITY_ORDER.indexOf("Low") : at;
  };
  return out.sort((a, b) => rank(a) - rank(b) || (Number(a.priority) || 0) - (Number(b.priority) || 0));
}

export function formatTimestamp(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// Which body the module panel shows: "loading" | "no_audit" | "no_analysis" | "analysis".
export function panelState({ loading, generating, auditAvailable, hasAnalysis }) {
  if (loading) return "loading";
  if (hasAnalysis) return "analysis";
  if (!auditAvailable) return "no_audit";
  return generating ? "analysis_pending" : "no_analysis";
}
