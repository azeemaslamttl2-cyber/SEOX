// Pure keyword analysis for /keywords/ubersuggest: normalization, de-duplication across
// categories, relevance against the seed, search intent, and outdated-year detection.
// Shared by the API (authoritative, persisted) and the page (fallback when saving fails).
// No network, no AI, no invented metrics: every field is derived from the suggestion text.

import { AUTOCOMPLETE_REGIONS, UBERSUGGEST_CATEGORIES } from "./keywordTools.js";

export const SOURCE_GOOGLE_AUTOCOMPLETE = "Google Autocomplete";
export const RELEVANCE = { relevant: "relevant", review: "review", irrelevant: "irrelevant" };
export const RELEVANT_MIN = 0.65;
export const REVIEW_MIN = 0.4;

const STOPWORDS = new Set([
  "a", "an", "the", "in", "on", "of", "to", "for", "at", "by", "with", "without", "from", "and", "or",
  "is", "are", "am", "was", "were", "be", "it", "its", "my", "me", "do", "does", "can", "will", "i", "you",
  "who", "what", "where", "when", "why", "how", "which", "that", "this", "than", "vs", "versus", "like", "other",
]);
// Words that say "I want to compare / choose", not a topic.
const QUALITY_WORDS = new Set(["best", "top", "good", "better", "cheap", "cheapest", "affordable", "latest", "new", "right"]);
// Words that say the searcher cares about money.
const PRICE_WORDS = new Set(["price", "cost", "rate", "pricing", "quote", "pkr", "rs", "rupee", "buy", "sale", "charge", "fee"]);
const LOCATION_PREPS = new Set(["in", "near", "at"]);

const TRANSACTIONAL = /\b(buy|purchase|order|quote|for sale|near me|where to buy|shop|store|discount|deal|coupon|install(ation|ers?)?|dealer|supplier|contact|book(ing)?)\b/;
const COMMERCIAL = /\b(best|top|review|reviews|compare|comparison|vs|versus|alternative|alternatives|price|prices|pricing|cost|rate|rates|cheap|cheapest|affordable|which|worth|brand|brands)\b/;
const INFORMATIONAL = /^(who|what|when|why|how|is|are|can|does|do|should|will)\b|\b(guide|meaning|tutorial|benefits?|types?|example|examples|explained|definition|vs|difference|works?)\b/;
const NAVIGATIONAL = /\b(login|log in|sign in|official|website|www|portal|app download)\b|\b[a-z0-9-]+\.(com|net|org|pk|io|co|uk|in)\b/;
const YEAR = /\b(19\d{2}|20\d{2})\b/;

/** Lowercase, Unicode-normalized (NFKC), punctuation and spacing collapsed. Comparison key only. */
export function normalizeKeyword(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‛]/g, "'")
    .replace(/[‐-―]/g, "-")
    .replace(/[^\p{L}\p{N}\s'+#%.-]/gu, " ")
    .replace(/(^|\s)[.'-]+|[.'-]+(\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stem(word) {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  return w;
}

function tokens(normalized) {
  return normalized.split(" ").filter(Boolean).map(stem);
}

function regionFor(regionCode) {
  return AUTOCOMPLETE_REGIONS.find((region) => region.gl === regionCode) || null;
}

/** Splits the seed into topic / price / quality / location token groups. */
function describeSeed(seedNormalized, regionCode) {
  const region = regionFor(regionCode);
  const locationTokens = new Set(region ? tokens(normalizeKeyword(region.name)) : []);
  const words = seedNormalized.split(" ").filter(Boolean);
  words.forEach((word, i) => {
    if (i > 0 && LOCATION_PREPS.has(words[i - 1]) && i >= words.length - 2) locationTokens.add(stem(word));
  });
  const groups = { topic: new Set(), price: new Set(), quality: new Set(), location: new Set() };
  for (const word of words) {
    const s = stem(word);
    if (STOPWORDS.has(word) || STOPWORDS.has(s)) continue;
    if (locationTokens.has(s) && seedNormalized.includes(word)) groups.location.add(s);
    else if (PRICE_WORDS.has(word) || PRICE_WORDS.has(s)) groups.price.add(s);
    else if (QUALITY_WORDS.has(word) || QUALITY_WORDS.has(s)) groups.quality.add(s);
    else groups.topic.add(s);
  }
  if (region && !groups.location.size) tokens(normalizeKeyword(region.name)).forEach((t) => groups.location.add(t));
  return { groups, regionName: region ? normalizeKeyword(region.name) : "", hasLocationInSeed: groups.location.size > 0 && words.some((w) => groups.location.has(stem(w))) };
}

const GROUP_WEIGHTS = { topic: 0.45, price: 0.3, quality: 0.05, location: 0.2 };

/**
 * Relevance of `candidateNormalized` to the seed, 0..1. Not an exact-word match: each concept of the seed
 * (topic, price intent, "best"-style quality, location) earns its weight when the candidate carries it.
 */
export function scoreRelevance(candidateNormalized, seedNormalized, regionCode = "") {
  const seed = describeSeed(seedNormalized, regionCode);
  const candidateTokens = new Set(tokens(candidateNormalized));
  const reasons = [];
  let used = 0;
  let earned = 0;
  for (const [group, groupTokens] of Object.entries(seed.groups)) {
    if (!groupTokens.size) continue;
    // A seed that never named a location does not reward or punish the candidate for one.
    if (group === "location" && !seed.hasLocationInSeed) continue;
    const weight = GROUP_WEIGHTS[group];
    used += weight;
    const matched = [...groupTokens].filter((t) => candidateTokens.has(t)).length;
    let fraction = matched / groupTokens.size;
    if (group === "price" && !fraction && [...candidateTokens].some((t) => PRICE_WORDS.has(t))) fraction = 1;
    if (group === "quality" && !fraction && [...candidateTokens].some((t) => QUALITY_WORDS.has(t))) fraction = 1;
    earned += weight * fraction;
    reasons.push(`${group}:${matched}/${groupTokens.size}`);
  }
  let score = used ? earned / used : 0;
  // A different country's name in an otherwise matching suggestion is a different search.
  const otherRegion = AUTOCOMPLETE_REGIONS.find((region) => (
    region.gl !== regionCode && new RegExp(`(^|\\s)${normalizeKeyword(region.name)}(\\s|$)`).test(candidateNormalized)
  ));
  if (otherRegion && !candidateNormalized.includes(seed.regionName)) {
    score = Math.min(score, 0.3);
    reasons.push(`other-region:${otherRegion.name}`);
  }
  return { score: Math.round(score * 100) / 100, reasons };
}

export function relevanceStatus(score) {
  if (score >= RELEVANT_MIN) return RELEVANCE.relevant;
  if (score >= REVIEW_MIN) return RELEVANCE.review;
  return RELEVANCE.irrelevant;
}

/** Search-intent and descriptive classifications. Always includes at least one of the four intents. */
export function classifyKeyword(keyword, { regionCode = "", brandTerms = [], categoryKeys = [] } = {}) {
  const text = normalizeKeyword(keyword);
  const intents = [];
  if (NAVIGATIONAL.test(text)) intents.push("navigational");
  if (TRANSACTIONAL.test(text)) intents.push("transactional");
  if (COMMERCIAL.test(text)) intents.push("commercial");
  if (INFORMATIONAL.test(text) || categoryKeys.includes("questions")) intents.push("informational");
  if (!intents.length) intents.push("informational");

  const out = [...new Set(intents)];
  const brand = brandTerms.map((t) => normalizeKeyword(t)).filter((t) => t.length > 2);
  if (brand.some((t) => text.includes(t))) out.push("branded");
  const region = regionFor(regionCode);
  const placeNames = AUTOCOMPLETE_REGIONS.map((r) => normalizeKeyword(r.name));
  const locationWords = region ? [normalizeKeyword(region.name)] : [];
  if (/\bnear me\b/.test(text) || [...locationWords, ...placeNames].some((p) => new RegExp(`(^|\\s)${p}(\\s|$)`).test(text))) out.push("location-based");
  if (text.split(" ").length >= 4) out.push("long-tail");
  return out;
}

/** The first four-digit year in the keyword, or null. Outdated-ness is decided at read time against today. */
export function detectYear(keyword) {
  const match = YEAR.exec(String(keyword ?? ""));
  return match ? Number(match[1]) : null;
}

export function isOutdatedYear(year, now = new Date()) {
  return Number.isInteger(year) && year < now.getFullYear();
}

/**
 * Raw suggestions ({category: {modifier: [keyword]}}) to unique keyword records, one per normalized keyword,
 * each keeping every {category, modifier} it appeared under. The seed itself is flagged, not counted.
 */
export function buildUniqueKeywords(seed, results, { regionCode = "", brandTerms = [] } = {}) {
  const seedNormalized = normalizeKeyword(seed);
  const byKey = new Map();
  let rawCount = 0;
  for (const [category, group] of Object.entries(results || {})) {
    if (!UBERSUGGEST_CATEGORIES[category]) continue;
    for (const [modifier, list] of Object.entries(group || {})) {
      for (const original of Array.isArray(list) ? list : []) {
        const text = String(original ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 200);
        const key = normalizeKeyword(text);
        if (!key) continue;
        rawCount += 1;
        let entry = byKey.get(key);
        if (!entry) {
          entry = { keyword: text, normalized: key, categories: [] };
          byKey.set(key, entry);
        }
        if (!entry.categories.some((c) => c.category === category && c.modifier === modifier)) {
          entry.categories.push({ category, modifier });
        }
      }
    }
  }
  const keywords = [...byKey.values()].map((entry) => {
    const categoryKeys = [...new Set(entry.categories.map((c) => c.category))];
    const { score, reasons } = scoreRelevance(entry.normalized, seedNormalized, regionCode);
    return {
      keyword: entry.keyword,
      normalized: entry.normalized,
      categories: entry.categories,
      is_seed: entry.normalized === seedNormalized,
      relevance_score: score,
      relevance_status: relevanceStatus(score),
      relevance_reasons: reasons,
      classifications: classifyKeyword(entry.keyword, { regionCode, brandTerms, categoryKeys }),
      detected_year: detectYear(entry.keyword),
      source: SOURCE_GOOGLE_AUTOCOMPLETE,
    };
  });
  return { keywords, rawCount };
}

/** Effective relevance after a user's Include / Exclude decision. */
export function effectiveRelevance(row) {
  if (row.user_override === "include") return RELEVANCE.relevant;
  if (row.user_override === "exclude") return RELEVANCE.irrelevant;
  return row.relevance_status;
}

/** Summary cards. Seed rows are not discoveries; category counts are per unique keyword. */
export function summarizeKeywords(rows, rawCount, now = new Date()) {
  const found = rows.filter((row) => !row.is_seed);
  const count = (status) => found.filter((row) => effectiveRelevance(row) === status).length;
  const perCategory = Object.fromEntries(Object.keys(UBERSUGGEST_CATEGORIES).map((category) => [
    category,
    found.filter((row) => row.categories.some((c) => c.category === category)).length,
  ]));
  return {
    raw_total: rawCount,
    unique_total: found.length,
    relevant: count(RELEVANCE.relevant),
    needs_review: count(RELEVANCE.review),
    irrelevant: count(RELEVANCE.irrelevant),
    duplicates_removed: Math.max(0, rawCount - found.length),
    outdated: found.filter((row) => isOutdatedYear(row.detected_year, now)).length,
    categories: perCategory,
  };
}
