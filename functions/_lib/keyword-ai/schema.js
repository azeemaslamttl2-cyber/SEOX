// Validation for the AI keyword research flow. Everything the model returns is untrusted: it is parsed,
// restricted to the keywords we actually sent, and coerced to fixed vocabularies. The model is never asked
// for, and never allowed to return, numeric metrics (volume, CPC, difficulty, competition, trends).

export const INTENTS = ["Informational", "Commercial", "Transactional", "Navigational"];
export const PRIORITIES = ["High", "Medium", "Low"];
export const MAX_BATCH = 60;
export const MAX_KEYWORD_LENGTH = 120;
export const MAX_SYNTHESIS_KEYWORDS = 150;

const clean = (value, max) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const keyOf = (value) => clean(value, MAX_KEYWORD_LENGTH).toLowerCase();

/** Strip a code fence and parse the first JSON object/array. Throws on unreadable output. */
export function extractJson(text) {
  const raw = String(text ?? "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.search(/[\[{]/);
    const end = Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1));
    throw new Error("DeepSeek returned unreadable JSON.");
  }
}

const finite = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null);

/**
 * Client keyword list -> [{ keyword, sources, gsc }]. Capped, de-duplicated, control characters removed.
 * gsc (the site's own Search Console figures) is kept only when it holds real numbers.
 */
export function sanitizeKeywords(input, max = MAX_BATCH) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(input) ? input : []) {
    const keyword = clean(typeof item === "string" ? item : item?.keyword, MAX_KEYWORD_LENGTH);
    const key = keyword.toLowerCase();
    if (!keyword || seen.has(key)) continue;
    seen.add(key);
    const sources = (Array.isArray(item?.sources) ? item.sources : []).map((s) => clean(s, 24)).filter(Boolean).slice(0, 4);
    const clicks = finite(item?.gsc?.clicks);
    const impressions = finite(item?.gsc?.impressions);
    const position = finite(item?.gsc?.position);
    const gsc = impressions !== null ? { clicks: clicks ?? 0, impressions, position } : null;
    out.push({ keyword, sources, gsc });
    if (out.length >= max) break;
  }
  return out;
}

const pick = (value, allowed, fallback) => {
  const match = allowed.find((item) => item.toLowerCase() === String(value ?? "").trim().toLowerCase());
  return match || fallback;
};

/** Per-keyword analysis. Unknown keywords are dropped; intent/priority are forced into the fixed sets. */
export function parseAnalysisBatch(text, allowedKeywords) {
  const parsed = extractJson(text);
  const list = Array.isArray(parsed) ? parsed : parsed?.keywords;
  if (!Array.isArray(list)) throw new Error("DeepSeek returned no keyword analysis.");
  const allowed = new Map(allowedKeywords.map((k) => [keyOf(k), k]));
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = keyOf(item?.keyword);
    const original = allowed.get(key);
    if (!original || seen.has(key)) continue;
    seen.add(key);
    out.push({
      keyword: original,
      intent: pick(item?.intent, INTENTS, "Informational"),
      priority: pick(item?.priority, PRIORITIES, "Low"),
      explanation: clean(item?.explanation, 280),
      action: clean(item?.action, 220),
    });
  }
  if (!out.length) throw new Error("DeepSeek returned no usable keyword analysis.");
  return out;
}

const list = (value, max, len) => (Array.isArray(value) ? value : []).map((v) => clean(v, len)).filter(Boolean).slice(0, max);

/** Clusters and content plan. Cluster keywords must come from the analysed set. */
export function parseSynthesis(text, allowedKeywords) {
  const parsed = extractJson(text);
  const allowed = new Map(allowedKeywords.map((k) => [keyOf(k), k]));
  const resolve = (value) => allowed.get(keyOf(value));

  const clusters = (Array.isArray(parsed?.clusters) ? parsed.clusters : [])
    .map((c) => {
      const primary = resolve(c?.primary);
      const secondary = (Array.isArray(c?.secondary) ? c.secondary : []).map(resolve).filter((v) => v && v !== primary);
      return primary
        ? { name: clean(c?.name, 80) || primary, primary, secondary: [...new Set(secondary)].slice(0, 12), rationale: clean(c?.rationale, 240) }
        : null;
    })
    .filter(Boolean)
    .slice(0, 12);

  const content = (Array.isArray(parsed?.content) ? parsed.content : [])
    .map((c) => ({
      topic: clean(c?.topic, 120),
      title: clean(c?.title, 120),
      h1: clean(c?.h1, 120),
      h2: list(c?.h2, 6, 120),
      targets: (Array.isArray(c?.targets) ? c.targets : []).map(resolve).filter(Boolean).slice(0, 6),
      note: clean(c?.note, 220),
    }))
    .filter((c) => c.topic || c.title)
    .slice(0, 10);

  const result = {
    clusters,
    content,
    gaps: list(parsed?.gaps, 8, 200),
    internal_links: list(parsed?.internal_links, 8, 200),
  };
  if (!result.clusters.length && !result.content.length) throw new Error("DeepSeek returned no clusters or content plan.");
  return result;
}

/** Content ideas for one keyword. */
export function parseIdeas(text) {
  const parsed = extractJson(text);
  const ideas = (Array.isArray(parsed?.ideas) ? parsed.ideas : [])
    .map((i) => ({
      title: clean(i?.title, 120),
      h1: clean(i?.h1, 120),
      h2: list(i?.h2, 6, 120),
      format: clean(i?.format, 40),
      angle: clean(i?.angle, 220),
    }))
    .filter((i) => i.title)
    .slice(0, 6);
  if (!ideas.length) throw new Error("DeepSeek returned no content ideas.");
  return { ideas, supporting: list(parsed?.supporting, 6, 120) };
}
