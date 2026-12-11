// Filtering, sorting and CSV rows for the Ubersuggest keyword table. Pure, so the on-screen list,
// "Copy Category" and "Export CSV" all agree on exactly the same unique keywords.

import { UBERSUGGEST_CATEGORIES } from "./keywordTools.js";
import { effectiveRelevance, isOutdatedYear } from "./ubersuggestAnalysis.js";

export const INTENT_FILTERS = [
  ["all", "All intents"],
  ["informational", "Informational"],
  ["commercial", "Commercial"],
  ["transactional", "Transactional"],
  ["navigational", "Navigational"],
  ["branded", "Branded"],
  ["location-based", "Location-Based"],
  ["long-tail", "Long-Tail"],
];
export const RELEVANCE_FILTERS = [
  ["relevant", "Relevant"],
  ["review", "Needs Review"],
  ["irrelevant", "Irrelevant"],
  ["all", "All relevance"],
];
export const RELEVANCE_LABELS = { relevant: "Relevant", review: "Needs Review", irrelevant: "Irrelevant" };
export const INTENT_LABELS = Object.fromEntries(INTENT_FILTERS.filter(([key]) => key !== "all"));
export const CORE_INTENTS = ["informational", "commercial", "transactional", "navigational"];

export const rowCategoryKeys = (row) => [...new Set(row.categories.map((c) => c.category))];
export const rowCategoryLabels = (row) => rowCategoryKeys(row).map((key) => UBERSUGGEST_CATEGORIES[key]?.label || key);

/** `overrides` is { normalizedKeyword: "include" | "exclude" } for decisions not yet saved or just made. */
export function withOverrides(rows, overrides = {}) {
  return rows.map((row) => {
    const decision = overrides[row.normalized];
    if (decision === undefined) return row;
    return { ...row, user_override: decision === "reset" ? null : decision };
  });
}

export function filterRows(rows, { category = "all", relevance = "relevant", intent = "all", year = "all", search = "" } = {}, now = new Date()) {
  const needle = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (row.is_seed) return false;
    if (category !== "all" && !row.categories.some((c) => c.category === category)) return false;
    if (relevance !== "all" && effectiveRelevance(row) !== relevance) return false;
    if (intent !== "all" && !row.classifications.includes(intent)) return false;
    const outdated = isOutdatedYear(row.detected_year, now);
    if (year === "outdated" && !outdated) return false;
    if (year === "current" && outdated) return false;
    return !needle || row.keyword.toLowerCase().includes(needle);
  });
}

const SORTERS = {
  keyword: (a, b) => a.keyword.localeCompare(b.keyword),
  category: (a, b) => rowCategoryLabels(a).join().localeCompare(rowCategoryLabels(b).join()),
  intent: (a, b) => a.classifications.filter((c) => CORE_INTENTS.includes(c)).join().localeCompare(b.classifications.filter((c) => CORE_INTENTS.includes(c)).join()),
  relevance: (a, b) => a.relevance_score - b.relevance_score,
};

export function sortRows(rows, key = "relevance", direction = "desc") {
  const compare = SORTERS[key] || SORTERS.relevance;
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => sign * compare(a, b) || a.keyword.localeCompare(b.keyword));
}

export function csvRowsFor(rows, now = new Date(), kdFor = null) {
  const header = ["Keyword", "Category", "Modifier", "Search Intent", "Other Classifications", "Relevance", "Relevance Score", "Outdated Year", "Source", ...(kdFor ? ["KD (Ubersuggest)"] : [])];
  const seen = new Set();
  const body = [];
  for (const row of rows) {
    if (seen.has(row.normalized)) continue; // one line per normalized keyword, however many categories it is in
    seen.add(row.normalized);
    body.push([
      row.keyword,
      rowCategoryLabels(row).join(" | "),
      [...new Set(row.categories.map((c) => c.modifier))].join(" | "),
      row.classifications.filter((c) => CORE_INTENTS.includes(c)).map((c) => INTENT_LABELS[c]).join(" | "),
      row.classifications.filter((c) => !CORE_INTENTS.includes(c)).map((c) => INTENT_LABELS[c]).join(" | "),
      RELEVANCE_LABELS[effectiveRelevance(row)],
      row.relevance_score,
      isOutdatedYear(row.detected_year, now) ? row.detected_year : "",
      row.source,
      ...(kdFor ? [kdFor(row.keyword)?.externalKd ?? ""] : []),
    ]);
  }
  return [header, ...body];
}

/** { modifier: [keyword] } for the mind-map; "all" groups by category instead of modifier. */
export function groupForVisualization(rows, category) {
  const out = {};
  for (const row of rows) {
    for (const c of row.categories) {
      if (category !== "all" && c.category !== category) continue;
      const key = category === "all" ? UBERSUGGEST_CATEGORIES[c.category]?.label || c.category : c.modifier;
      (out[key] ||= []);
      if (!out[key].includes(row.keyword)) out[key].push(row.keyword);
    }
  }
  return out;
}
