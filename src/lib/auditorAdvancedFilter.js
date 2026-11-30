// Rules of the Auditor "Advanced filter": { field, operator, value }, combined with "and" or "or".
const NO_VALUE_NEEDED = new Set(["exists", "not-exists"]);

/** Rules that can be applied: a comparison whose value is still blank is left out. */
export function activeRules(rules) {
  return (rules || []).filter((rule) => NO_VALUE_NEEDED.has(rule.operator) || String(rule.value ?? "").trim());
}

function matchesRule(raw, rule) {
  const text = String(raw ?? "").trim().toLowerCase();
  const query = String(rule.value ?? "").trim().toLowerCase();
  switch (rule.operator) {
    case "exists": return text.length > 0;
    case "not-exists": return text.length === 0;
    case "contains": return text.includes(query);
    case "not-contains": return !text.includes(query);
    case "equals": return text === query;
    case "not-equals": return text !== query;
    case "greater-than":
    case "less-than": {
      const a = Number(text);
      const b = Number(query);
      if (!text || !Number.isFinite(a) || !Number.isFinite(b)) return false;
      return rule.operator === "greater-than" ? a > b : a < b;
    }
    default: return true;
  }
}

export function matchesRules(row, rules, logic, getValue) {
  const usable = activeRules(rules);
  if (!usable.length) return true;
  const test = (rule) => matchesRule(getValue(row, rule.field), rule);
  return logic === "or" ? usable.some(test) : usable.every(test);
}
