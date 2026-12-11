// Pure helpers for the Entities Generator's Content (NLP) mode: filtering, sorting, include/exclude and CSV.
import { rowsToCsv } from "./auditorExport.js";

export const SOURCE_FILTERS = [["all", "All sources"], ["Hugging Face", "Hugging Face"], ["spaCy", "spaCy"], ["spaCy noun chunk", "spaCy noun chunk"], ["AI", "AI (not verified)"]];
export const DECISION_FILTERS = [["all", "All"], ["include", "Included"], ["exclude", "Excluded"], ["none", "Undecided"], ["review", "Needs review"]];

/** NLP rows plus the AI suggestions the user asked for (those are never presented as verified NER). */
export function allRows(intel, aiRows = []) {
  const base = intel?.entities || [];
  const seen = new Set(base.map((e) => e.key));
  return [...base, ...aiRows.filter((r) => !seen.has(r.key) && seen.add(r.key))];
}

export function filterEntities(rows, { query = "", category = "all", source = "all", decision = "all", comparison = "all" } = {}, decisions = {}, intel = null) {
  const needle = query.trim().toLowerCase();
  const group = comparison !== "all" ? new Set(intel?.comparison?.[comparison] || []) : null;
  return rows.filter((row) => {
    if (needle && !row.display.toLowerCase().includes(needle) && !(row.variants || []).some((v) => v.toLowerCase().includes(needle))) return false;
    if (category !== "all" && row.category !== category) return false;
    if (source !== "all" && !row.sources.includes(source)) return false;
    const d = decisions[row.key];
    if (decision === "include" && d !== "include") return false;
    if (decision === "exclude" && d !== "exclude") return false;
    if (decision === "none" && d) return false;
    if (decision === "review" && !row.needsReview) return false;
    if (group && !group.has(row.key)) return false;
    return true;
  });
}

const SORT = {
  relevance: (a, b) => (b.relevance ?? -1) - (a.relevance ?? -1),
  frequency: (a, b) => b.frequency - a.frequency,
  entity: (a, b) => a.display.localeCompare(b.display),
  category: (a, b) => a.category.localeCompare(b.category),
};
export function sortEntities(rows, key = "relevance") {
  const compare = SORT[key] || SORT.relevance;
  return [...rows].sort((a, b) => compare(a, b) || a.display.localeCompare(b.display));
}

export function entitiesCsv(rows, decisions = {}) {
  const header = ["Entity", "Category", "Type (model label)", "Frequency", "Relevance", "Sources", "Confidence", "In your content", "Competitors covering it", "Needs review", "Decision", "Context"];
  const body = rows.map((r) => Object.fromEntries(header.map((name, i) => [name, [
    r.display, r.category, r.nerType || "", r.frequency, r.relevance ?? "", r.sources.join(" + "), r.confidence ?? "",
    r.coverage ? (r.coverage.current ? "Yes" : "No") : "", r.coverage ? r.coverage.competitors : "", r.needsReview ? "Yes" : "", decisions[r.key] || "", r.context || "",
  ][i]])));
  return rowsToCsv(header, body);
}

/** What is shown for relevance: the calculated number, or n/a for AI suggestions that were never measured. */
export const relevanceText = (row) => (row.relevance == null ? "n/a" : String(row.relevance));
