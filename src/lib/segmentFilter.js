// The Auditor "Segment": a saved-or-ad-hoc set of rules that narrows every crawl view to the pages that match.
//
// segment = { logic: "and" | "or", rules: [rule | group] }
//   rule  = { id, field, operator, value }
//   group = { id, group: true, logic: "and" | "or", rules: [rule] }
// Groups are one level deep: enough for "(status = 404 OR status = 500) AND depth > 2".
import { activeRules, matchesRules } from "./auditorAdvancedFilter.js";

const TEXT_OPS = [
  ["contains", "Contains"],
  ["not-contains", "Does not contain"],
  ["equals", "Equals"],
  ["not-equals", "Does not equal"],
  ["exists", "Exists"],
  ["not-exists", "Does not exist"],
];
const NUMBER_OPS = [
  ["equals", "Equals"],
  ["not-equals", "Does not equal"],
  ["greater-than", "Greater than"],
  ["less-than", "Less than"],
  ["exists", "Exists"],
  ["not-exists", "Does not exist"],
];
const CHOICE_OPS = [
  ["equals", "Is"],
  ["not-equals", "Is not"],
];

export const SEGMENT_FIELDS = [
  { key: "url", label: "URL", kind: "text", operators: TEXT_OPS },
  { key: "title", label: "Page title", kind: "text", operators: TEXT_OPS },
  { key: "status", label: "HTTP status code", kind: "number", operators: NUMBER_OPS, placeholder: "e.g. 404" },
  { key: "contentType", label: "Content type", kind: "text", operators: TEXT_OPS, placeholder: "e.g. text/html" },
  { key: "depth", label: "Crawl depth", kind: "number", operators: NUMBER_OPS, placeholder: "e.g. 3" },
  { key: "indexable", label: "Indexable", kind: "choice", operators: CHOICE_OPS, choices: ["Yes", "No"] },
];

const FIELD_BY_KEY = new Map(SEGMENT_FIELDS.map((field) => [field.key, field]));
export const fieldDef = (key) => FIELD_BY_KEY.get(key) || SEGMENT_FIELDS[0];

let seq = 0;
const nextId = () => `r${Date.now().toString(36)}${(seq++).toString(36)}`;

export function makeRule(field = "url") {
  const def = fieldDef(field);
  return { id: nextId(), field: def.key, operator: def.operators[0][0], value: def.kind === "choice" ? def.choices[0] : "" };
}
export const makeGroup = () => ({ id: nextId(), group: true, logic: "or", rules: [makeRule()] });
export const emptySegment = () => ({ logic: "and", rules: [makeRule()] });

/** Changing the field can leave the operator or value meaningless for the new field; reset what no longer fits. */
export function changeField(rule, field) {
  const def = fieldDef(field);
  const operator = def.operators.some(([key]) => key === rule.operator) ? rule.operator : def.operators[0][0];
  const value = def.kind === "choice" ? (def.choices.includes(rule.value) ? rule.value : def.choices[0]) : fieldDef(rule.field).kind === def.kind ? rule.value : "";
  return { ...rule, field: def.key, operator, value };
}

/** A value of a crawl row. Accepts both a raw crawl row and a Page Explorer row. */
export function segmentFieldValue(row, field) {
  switch (field) {
    case "title": return row.title || row.rawTitle || row.audit?.titleText || "";
    case "status": return row.status || "";
    case "contentType": return row.ct || row.contentType || "";
    case "depth": {
      if (typeof row.depth === "number") return row.depth;
      try {
        const path = new URL(row.url).pathname.replace(/^\/|\/$/g, "");
        return path ? path.split("/").filter(Boolean).length : 0;
      } catch { return 0; }
    }
    case "indexable": {
      if (typeof row.indexable === "boolean") return row.indexable ? "Yes" : "No";
      const ok = row.status >= 200 && row.status < 300;
      return ok && String(row.contentType || "").toLowerCase().includes("text/html") ? "Yes" : "No";
    }
    case "url":
    default: return row.url || "";
  }
}

const isGroup = (item) => Boolean(item?.group);
const usableRule = (rule) => activeRules([rule]).length > 0;

/** The rules that will actually filter: blank comparisons and empty groups are left out. */
export function activeItems(segment) {
  return (segment?.rules || [])
    .map((item) => (isGroup(item) ? { ...item, rules: activeRules(item.rules) } : item))
    .filter((item) => (isGroup(item) ? item.rules.length > 0 : usableRule(item)));
}

export const isSegmentActive = (segment) => activeItems(segment).length > 0;

export function matchesSegment(row, segment, getValue = segmentFieldValue) {
  const items = activeItems(segment);
  if (!items.length) return true;
  const test = (item) => (isGroup(item)
    ? matchesRules(row, item.rules, item.logic, getValue)
    : matchesRules(row, [item], "and", getValue));
  return segment.logic === "or" ? items.some(test) : items.every(test);
}

export function countMatching(rows, segment, getValue = segmentFieldValue) {
  if (!isSegmentActive(segment)) return rows.length;
  let n = 0;
  for (const row of rows) if (matchesSegment(row, segment, getValue)) n += 1;
  return n;
}

/** A short human summary, for the top-bar chip and saved segments. */
export function describeSegment(segment) {
  const one = (rule) => {
    const def = fieldDef(rule.field);
    const op = (def.operators.find(([key]) => key === rule.operator) || [, rule.operator])[1].toLowerCase();
    return ["exists", "not-exists"].includes(rule.operator) ? `${def.label} ${op}` : `${def.label} ${op} ${rule.value}`;
  };
  const joiner = segment?.logic === "or" ? " or " : " and ";
  return activeItems(segment)
    .map((item) => (isGroup(item) ? `(${item.rules.map(one).join(item.logic === "or" ? " or " : " and ")})` : one(item)))
    .join(joiner);
}

/** Structure of a segment read back from storage; anything unexpected becomes "no segment". */
export function normalizeSegment(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.rules)) return null;
  const rule = (r) => (r && typeof r === "object" && FIELD_BY_KEY.has(r.field) ? { id: String(r.id || nextId()), field: r.field, operator: String(r.operator || "contains"), value: String(r.value ?? "") } : null);
  const rules = value.rules
    .map((item) => (item?.group
      ? { id: String(item.id || nextId()), group: true, logic: item.logic === "and" ? "and" : "or", rules: (item.rules || []).map(rule).filter(Boolean) }
      : rule(item)))
    .filter(Boolean);
  return { logic: value.logic === "or" ? "or" : "and", rules };
}
