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
