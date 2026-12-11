// Same normalisation as functions/_lib/entity-intelligence.js, so AI suggestions dedupe against NLP entities in the browser.
const tokensOf = (value) => String(value || "").toLowerCase().match(/[a-z0-9]+/g) || [];
const singular = (word) => (word.length > 3 && word.endsWith("ies") ? `${word.slice(0, -3)}y` : word.length > 3 && /[^su]s$/.test(word) && !word.endsWith("ss") ? word.slice(0, -1) : word);
export function normalizeEntity(value) {
  const words = tokensOf(String(value || "").replace(/['’]s\b/g, ""));
  if (!words.length) return "";
  words[words.length - 1] = singular(words[words.length - 1]);
  return words.join(" ");
}
