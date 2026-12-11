// One keyword pipeline for the whole Content Writer keyword step.
//
//   raw sources -> normalize -> global de-duplication -> section validation -> relevance -> classification
//   -> one canonical record per keyword -> the section it is shown in
//
// Every list on the step (Questions / Prepositions / Comparisons / More suggestions, Suggested keywords, A-Z, 0-9,
// competitor suggestions, AI keywords) is built from the collection returned here, so a keyword can only ever be
// shown once and every list applies the same rules. Pure and deterministic: no network, no invented metrics.
// Relevance comes from the seed-based rules in ubersuggestAnalysis.js, or from the AI review the user ran
// (stored per keyword, with the AI's own score and explanation); the record says which of the two it is.

import { AUTOCOMPLETE_REGIONS, UBERSUGGEST_CATEGORIES } from "./keywordTools.js";
import {
  RELEVANCE,
  classifyKeyword,
  detectYear,
  isOutdatedYear,
  normalizeKeyword,
  relevanceStatus,
  scoreRelevance,
} from "./ubersuggestAnalysis.js";

export const SOURCE = { google: "Google Autocomplete", competitor: "Competitor", ai: "AI Generated" };
export const PLACEMENTS = ["questions", "comparisons", "prepositions", "more", "suggested", "alphabet", "number", "competitor", "ai"];
const STOP_END = new Set(["in", "for", "the", "of", "and", "with", "to", "a", "an", "is", "are", "at", "by", "or", "vs", "on"]);
const UNIT = "(?:kw|kva|kwh|mw|w|watt|watts|v|volt|volts|ah|mah|hp|ton|tons|inch|inches|ft|cm|mm|gb|tb|mb|pkr|rs|usd|k|%|years?|months?|days?|hours?|pcs|pieces)";
const NUMBER_OK = new RegExp(`(?:^|\\s)\\d+(?:[.,]\\d+)?\\s?${UNIT}(?=\\s|$)|(?:^|\\s)(?:19|20)\\d{2}(?=\\s|$)|\\b(?:top|best)\\s\\d+\\b|\\b\\d+\\s(?:best|top|ways|tips|types)\\b`);
const QUESTION_START = /^(who|what|where|when|why|how|which|can|could|are|is|does|do|did|should|will|would|was|were)\b/;
const COMPARISON = /\b(vs|versus|compar(?:e|ed|es|ing|ison|isons)|better than|difference between|alternatives?)\b|\b\d+\s?(?:kw|kva|w)\s+(?:or|and|vs)\s+\d+\s?(?:kw|kva|w)\b/;
const PREPOSITION_WORDS = ["for", "with", "without", "near", "per", "from", "under", "by", "on", "at", "in", "to"];
const PRICE = /\b(price|prices|pricing|cost|costs|rate|rates|pkr|rs|cheap|cheapest|affordable|installment|installments|quote)\b/;
const PRODUCT = new RegExp(`\\b(panels?|inverters?|batter(?:y|ies)|systems?|kits?|models?|brands?|machines?|devices?|tools?|products?)\\b|\\d+\\s?(?:kw|kva|w|watt|ah|v)\\b`);

const regionForCountry = (country) => AUTOCOMPLETE_REGIONS.find((region) => region.name === country) || AUTOCOMPLETE_REGIONS[0];

/** Folds case, spacing, punctuation, Unicode and a plain trailing plural. Never removes words like for / with / in. */
export function dedupeKey(text) {
  return normalizeKeyword(text)
    .split(" ")
    .filter(Boolean)
    .map((word) => (word.length > 3 && word.endsWith("s") && !/(ss|us|is)$/.test(word) ? word.slice(0, -1) : word))
    .join(" ");
}

function tidy(text) {
  return String(text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** The question / comparison / preposition kinds a keyword genuinely is, in priority order, with the group name. */
export function extractionKinds(keyword, regionName = "") {
  const text = normalizeKeyword(keyword);
  const kinds = [];
  const question = QUESTION_START.exec(text);
  if (question) kinds.push({ category: "questions", group: question[1] });
  const comparison = COMPARISON.exec(text);
  if (comparison) kinds.push({ category: "comparisons", group: /compar/.test(comparison[0]) ? "compare" : /alternativ/.test(comparison[0]) ? "alternatives" : /better than/.test(comparison[0]) ? "better than" : /difference/.test(comparison[0]) ? "difference" : "vs" });
  // "in <country>" is the seed's own location, not a preposition search.
  const stripped = regionName ? text.replace(new RegExp(`\\b(?:in|at) ${regionName}\\b`, "g"), " ") : text;
  const body = question ? stripped.replace(/^\S+\s/, "") : stripped;
  const preposition = PREPOSITION_WORDS.find((word) => new RegExp(`\\b${word}\\b`).test(body));
  if (preposition && !(preposition === "to" && !/\bto\s+\S+/.test(body))) kinds.push({ category: "prepositions", group: preposition });
  return kinds;
}

/** Why a keyword is not a usable search query, or null. */
export function qualityProblem(keyword, seedKey, { strictNumbers = false, strictLetters = false } = {}) {
  const text = normalizeKeyword(keyword);
  const words = text.split(" ").filter(Boolean);
  if (!words.length) return "empty";
  if (dedupeKey(text) === seedKey) return "seed";
  if (/https?:|www\./.test(text)) return "url";
  if (words.length > 12) return "too long";
  if (words.some((word, i) => i > 0 && word === words[i - 1] && !/^\d+$/.test(word))) return "repeated word";
  if (strictLetters && words.length > 1 && /^[a-z]$/.test(words[words.length - 1])) return "dangling letter";
  if (STOP_END.has(words[words.length - 1])) return "ends mid-phrase";
  if (strictNumbers && /\d/.test(text) && !NUMBER_OK.test(text)) return "number without a unit";
  return null;
}

function reasonText(status, reasons, by) {
  if (by === "ai") return null;
  const part = (name) => reasons.find((r) => r.startsWith(`${name}:`));
  const matched = (name) => { const p = part(name); return p ? Number(p.split(":")[1].split("/")[0]) > 0 : null; };
  const other = reasons.find((r) => r.startsWith("other-region:"));
  if (other) return `Rule-based: names a different country (${other.split(":")[1]}).`;
  const have = []; const miss = [];
  for (const [name, label] of [["topic", "the topic"], ["price", "price intent"], ["location", "the location"]]) {
    const m = matched(name);
    if (m === true) have.push(label); else if (m === false) miss.push(label);
  }
  const base = have.length ? `Rule-based: covers ${have.join(", ")}` : "Rule-based: shares nothing with the main keyword";
  return `${base}${miss.length ? `; missing ${miss.join(", ")}` : ""}.`;
}

/**
 * inputs:
 *   seed, country, title, brandTerms[]
 *   questionResults  { questions: { who: [] }, prepositions: {}, comparisons: {} }  (Google Autocomplete)
 *   autoSuggest      { base: [], A: [], ..., 0: [], ... }                          (Google Autocomplete)
 *   competitor       [{ keyword, source, type, relevance }]                          (competitor NLP + live Google rows)
 *   aiGenerated      [{ keyword, reason }]                                           (AI Generated)
 *   aiPicked         [keyword]                                                       (AI picks from the above)
 *   aiReview         { [dedupeKey]: { status, score, reason } }                      (AI relevance review the user ran)
 */
export function buildKeywordCollection(inputs = {}, now = new Date()) {
  const seed = tidy(inputs.seed);
  const seedKey = dedupeKey(seed);
  const region = regionForCountry(inputs.country);
  const regionName = normalizeKeyword(region.name);
  const raw = [];
  const push = (keyword, source, origin, group = "", detail = "") => {
    const text = tidy(keyword);
    if (text) raw.push({ keyword: text, source, origin, group, detail });
  };

  for (const [category, modifiers] of Object.entries(inputs.questionResults || {})) {
    if (!UBERSUGGEST_CATEGORIES[category]) continue;
    for (const [modifier, list] of Object.entries(modifiers || {})) (list || []).forEach((k) => push(k, SOURCE.google, "questionPanel", modifier, category));
  }
  for (const [key, list] of Object.entries(inputs.autoSuggest || {})) {
    const origin = key === "base" ? "suggested" : /^\d$/.test(key) ? "number" : "alphabet";
    (list || []).forEach((k) => push(k, SOURCE.google, origin, key === "base" ? "" : key.toUpperCase()));
  }
  for (const row of inputs.competitor || []) {
    if (row?.source === SOURCE.google) push(row.keyword, SOURCE.google, "competitorPanel", "", "live");
    else push(row?.keyword, SOURCE.competitor, "competitorPanel", "", row?.source || "");
  }
  for (const item of inputs.aiGenerated || []) push(item?.keyword, SOURCE.ai, "ai", "", item?.reason || "");

  const byKey = new Map();
  for (const entry of raw) {
    const key = dedupeKey(entry.keyword);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, { key, keyword: entry.keyword, entries: [] });
    byKey.get(key).entries.push(entry);
  }

  const brandTerms = (inputs.brandTerms || []).map((t) => normalizeKeyword(t)).filter((t) => t.length > 2);
  const records = [];
  for (const group of byKey.values()) {
    const { key, entries } = group;
    const has = (origin) => entries.some((e) => e.origin === origin);
    const googleOrigin = entries.some((e) => e.source === SOURCE.google);
    const sources = [...new Set(entries.map((e) => e.source))];
    const competitorDetail = entries.filter((e) => e.source === SOURCE.competitor).map((e) => e.detail).filter(Boolean);
    const text = group.keyword;
    const kinds = extractionKinds(text, regionName);
    const categories = kinds.map((k) => k.category);
    const problem = qualityProblem(text, seedKey, {
      strictLetters: !has("questionPanel") && !has("suggested") && has("alphabet"),
      strictNumbers: !has("questionPanel") && !has("suggested") && !has("alphabet") && has("number"),
    });

    // Where it lives: question-panel keywords by what they really are, otherwise the first source that found them.
    let placement;
    let extraction;
    let groupName = "";
    if (has("questionPanel")) {
      const hint = entries.find((e) => e.origin === "questionPanel");
      if (kinds.length) {
        placement = kinds[0].category;
        groupName = kinds[0].group;
      } else {
        placement = "more";
        groupName = "related";
      }
      extraction = kinds.length ? kinds[0].category : "other";
      if (hint.detail !== extraction && hint.detail && kinds.length && !kinds.some((k) => k.category === hint.detail)) group.reclassified = `${hint.detail} -> ${extraction}`;
      else if (!kinds.length && hint.detail && hint.detail !== "other") group.reclassified = `${hint.detail} -> other`;
    } else if (has("suggested")) { placement = "suggested"; extraction = "other"; }
    else if (has("alphabet")) { placement = "alphabet"; extraction = "alphabet"; groupName = entries.find((e) => e.origin === "alphabet").group; }
    else if (has("number")) { placement = "number"; extraction = "number"; groupName = entries.find((e) => e.origin === "number").group; }
    else if (googleOrigin) { placement = "more"; extraction = "other"; groupName = "related"; }
    else if (sources.includes(SOURCE.competitor)) { placement = "competitor"; extraction = "other"; }
    else { placement = "ai"; extraction = "other"; }

    const keywordNormalized = normalizeKeyword(text);
    const rule = scoreRelevance(keywordNormalized, normalizeKeyword(seed), region.gl);
    const review = inputs.aiReview?.[key];
    const validatedBy = review ? "ai" : "rule";
    const score = review ? Number(review.score) : rule.score;
    const status = review ? review.status : relevanceStatus(rule.score);
    const reason = review ? String(review.reason || "") : reasonText(status, rule.reasons, "rule");
    const classes = classifyKeyword(text, { regionCode: region.gl, brandTerms, categoryKeys: categories });
    if (PRICE.test(keywordNormalized)) classes.push("price-based");
    if (PRODUCT.test(keywordNormalized)) classes.push("product-based");
    const year = detectYear(text);
    records.push({
      id: key,
      key,
      keyword: text,
      placement,
      extraction,
      group: groupName,
      categories: [...new Set([...(extraction === "alphabet" || extraction === "number" || extraction === "other" ? [extraction] : []), ...categories])],
      reclassified: group.reclassified || null,
      sources,
      competitorDetail,
      origins: [...new Set(entries.map((e) => e.origin))],
      relevance: { status, score, reason, by: validatedBy },
      intents: classes.filter((c) => ["informational", "commercial", "transactional", "navigational"].includes(c)),
      attributes: classes.filter((c) => !["informational", "commercial", "transactional", "navigational"].includes(c)),
      year,
      outdated: isOutdatedYear(year, now),
      rejected: problem,
      aiPicked: (inputs.aiPicked || []).some((k) => dedupeKey(k) === key),
    });
  }

  // A rejected keyword is kept for the counts but never shown, selected or passed on.
  const usable = records.filter((r) => !r.rejected);
  const visible = (r) => !r.rejected;
  const order = (a, b) => b.relevance.score - a.relevance.score || a.keyword.localeCompare(b.keyword);
  const sorted = [...usable].sort(order);
  const byPlacement = Object.fromEntries(PLACEMENTS.map((p) => [p, sorted.filter((r) => r.placement === p)]));
  const rawCount = raw.length;
  const counts = { relevant: 0, review: 0, irrelevant: 0 };
  for (const r of records) counts[r.rejected ? "irrelevant" : r.relevance.status] += 1;
  const byKeyMap = new Map(records.map((r) => [r.key, r]));
  return {
    seed,
    seedKey,
    records,
    usable,
    byKey: byKeyMap,
    byPlacement,
    visible,
    summary: {
      raw: rawCount,
      unique: records.length,
      relevant: counts.relevant,
      review: counts.review,
      irrelevant: counts.irrelevant,
      duplicatesRemoved: Math.max(0, rawCount - records.length),
      rejected: records.filter((r) => r.rejected).length,
    },
  };
}

/** The question panel's layout: [{ label, groups: [{ name, records }] }] from the same records. */
export function questionSections(collection, filter = {}) {
  const pick = (placement) => collection.byPlacement[placement].filter((r) => matchesFilter(r, filter));
  const sectionFor = (category) => {
    const config = UBERSUGGEST_CATEGORIES[category];
    const rows = pick(category);
    const order = [...config.modifiers, ...PREPOSITION_WORDS, "vs", "compare", "alternatives", "better than", "difference"];
    const names = [...new Set(rows.map((r) => r.group))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return { label: config.label, groups: names.map((name) => ({ name, records: rows.filter((r) => r.group === name) })) };
  };
  const more = pick("more");
  return [
    ...["questions", "prepositions", "comparisons"].map(sectionFor),
    ...(more.length ? [{ label: "More suggestions", groups: [{ name: "related", records: more }] }] : []),
  ].filter((section) => section.groups.length);
}

export const DEFAULT_FILTER = { relevance: "usable", source: "all", intent: "all", extraction: "all", query: "" };

export function matchesFilter(record, filter = DEFAULT_FILTER) {
  if (record.rejected) return false;
  const status = record.relevance.status;
  const f = { ...DEFAULT_FILTER, ...filter };
  if (f.relevance === "usable" ? status === RELEVANCE.irrelevant : f.relevance !== "all" && status !== f.relevance) return false;
  if (f.source !== "all" && !record.sources.includes(f.source)) return false;
  if (f.intent !== "all" && !record.intents.includes(f.intent) && !record.attributes.includes(f.intent)) return false;
  if (f.extraction !== "all" && !record.categories.includes(f.extraction) && record.extraction !== f.extraction) return false;
  const q = f.query.trim().toLowerCase();
  return !q || record.keyword.toLowerCase().includes(q);
}

/** Records that "Select all" may tick: unique, relevant, not outdated, in the lists the user can currently see. */
export function selectableRecords(collection, filter = DEFAULT_FILTER) {
  return collection.usable.filter((r) => r.relevance.status === RELEVANCE.relevant && !r.outdated && matchesFilter(r, filter));
}

export const checkedKeySet = (checked) => new Set([...(checked || [])].map(dedupeKey));

/** Toggle by canonical key, so the same keyword ticked from two places is one selection. */
export function toggleChecked(checked, keyword) {
  const key = dedupeKey(keyword);
  const next = new Set(checked || []);
  const existing = [...next].filter((k) => dedupeKey(k) === key);
  if (existing.length) existing.forEach((k) => next.delete(k));
  else next.add(tidy(keyword));
  return next;
}

export function setCheckedMany(checked, keywords, on) {
  let next = new Set(checked || []);
  const have = checkedKeySet(next);
  for (const keyword of keywords) {
    const key = dedupeKey(keyword);
    if (on && !have.has(key)) { next.add(tidy(keyword)); have.add(key); }
    if (!on && have.has(key)) { next = new Set([...next].filter((k) => dedupeKey(k) !== key)); have.delete(key); }
  }
  return next;
}

/**
 * The keywords that go into the article prompt: ticked, unique, validated and not irrelevant.
 * A ticked keyword that is outdated is kept (ticking it is the explicit approval); one that is irrelevant or malformed is not.
 */
export function approvedKeywords(collection, checked) {
  const out = [];
  const seen = new Set();
  for (const keyword of checked || []) {
    const key = dedupeKey(keyword);
    if (seen.has(key)) continue;
    const record = collection.byKey.get(key);
    // A keyword the collection does not know (typed or from an older save) is judged by the same rules before it passes.
    if (!record || record.rejected || record.relevance.status === RELEVANCE.irrelevant) continue;
    seen.add(key);
    out.push(record.keyword);
  }
  return out;
}

/** The AI's answer for "new keyword" ideas, kept only when truly new, usable and not irrelevant. */
export function acceptAiKeywords(collection, items) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    const keyword = tidy(typeof item === "string" ? item : item?.keyword);
    const key = dedupeKey(keyword);
    if (!key || seen.has(key) || collection.byKey.has(key) || qualityProblem(keyword, collection.seedKey)) continue;
    const probe = scoreRelevance(normalizeKeyword(keyword), normalizeKeyword(collection.seed), "");
    if (relevanceStatus(probe.score) === RELEVANCE.irrelevant) continue;
    seen.add(key);
    out.push({ keyword, reason: tidy(typeof item === "object" ? item?.reason : "").slice(0, 160) });
  }
  return out;
}

export function parseAiReview(items, collection) {
  const out = {};
  const statuses = { relevant: RELEVANCE.relevant, review: RELEVANCE.review, "needs review": RELEVANCE.review, irrelevant: RELEVANCE.irrelevant };
  for (const item of Array.isArray(items) ? items : []) {
    const key = dedupeKey(item?.keyword);
    const status = statuses[String(item?.status || "").toLowerCase()];
    const score = Number(item?.score);
    if (!collection.byKey.has(key) || !status || !Number.isFinite(score)) continue;
    out[key] = { status, score: Math.max(0, Math.min(1, Math.round((score > 1 ? score / 100 : score) * 100) / 100)), reason: tidy(item?.reason).slice(0, 200) };
  }
  return out;
}
