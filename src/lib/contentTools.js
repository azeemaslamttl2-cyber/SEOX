import { fetchUrlContent, extractMainContent, getPageTitle } from "../utils/fetchAndParse.js";

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "your", "you", "are", "was",
  "were", "have", "has", "had", "not", "but", "what", "when", "where", "which", "will",
  "can", "all", "our", "their", "they", "its", "into", "about", "more", "than", "then",
  "them", "these", "those", "there", "here", "how", "why", "who", "use", "using", "used",
]);

export async function getSourceText({ mode = "text", text = "", url = "", urls = [], fetchHtml }) {
  if (mode === "text") return cleanText(text);
  const fetcher = typeof fetchHtml === "function" ? fetchHtml : fetchUrlContent;
  const targets = (urls.length ? urls : [url]).map((item) => item.trim()).filter(Boolean);
  const fetched = await Promise.all(
    targets.map(async (target) => {
      const normalized = normalizeUrl(target);
      const html = await fetcher(normalized);
      return {
        url: normalized,
        title: getPageTitle(html),
        text: cleanText(extractMainContent(html)),
        html,
      };
    })
  );
  return fetched.length === 1 ? fetched[0].text : fetched;
}

export function extractEntitiesFromText(text, limit = 40) {
  const source = cleanText(text);
  const candidates = new Map();
  const proper = source.match(/\b[A-Z][a-zA-Z0-9]+(?:\s+[A-Z][a-zA-Z0-9]+){0,4}\b/g) || [];
  const nounish = source.match(/\b[a-zA-Z][a-zA-Z0-9-]{4,}(?:\s+[a-zA-Z][a-zA-Z0-9-]{4,}){0,2}\b/g) || [];

  [...proper, ...nounish].forEach((raw) => {
    const entity = raw.replace(/\s+/g, " ").trim();
    const key = entity.toLowerCase();
    const first = key.split(/\s+/)[0];
    if (!entity || STOP_WORDS.has(first) || entity.length < 4) return;
    const current = candidates.get(key) || { entity, type: inferEntityType(entity), mentions: 0 };
    current.mentions += 1;
    candidates.set(key, current);
  });

  const max = Math.max(1, ...Array.from(candidates.values()).map((item) => item.mentions));
  return Array.from(candidates.values())
    .sort((a, b) => b.mentions - a.mentions || a.entity.localeCompare(b.entity))
    .slice(0, limit)
    .map((item) => ({
      ...item,
      salience: Number((item.mentions / max).toFixed(2)),
    }));
}

export function extractNgramsFromText(text) {
  const tokens = tokenize(text);
  return {
    unigrams: countNgrams(tokens, 1),
    bigrams: countNgrams(tokens, 2),
    trigrams: countNgrams(tokens, 3),
  };
}

export const RELEVANCE_BASIS =
  "Frequency share (0-100): entities use salience (mentions divided by the mentions of the most-mentioned entity); phrases use their count divided by the count of the most frequent phrase. Not a ranking or search-demand score.";
export const WORDING_SIGNAL_BASIS =
  "Word-list signal only: Positive/Negative when the phrase contains a word from a short fixed list (for example best, growth, risk, penalty); otherwise Neutral. This is not a sentiment model.";

export function unavailableResult(reason) {
  return { available: false, reason: String(reason || "no analysis engine produced a result") };
}

export function unavailableMessage(reason) {
  return `Analysis unavailable: ${String(reason || "no analysis engine produced a result").replace(/[.\s]+$/, "")}. No placeholder results are shown.`;
}

// `entities` may be supplied by a smarter engine (spaCy + BERT on the server); otherwise the regex extractor runs.
export function extractNlpKeywords(text, entities = null) {
  entities = Array.isArray(entities) && entities.length ? entities : extractEntitiesFromText(text, 20);
  const ngrams = extractNgramsFromText(text);
  // relevance (0-100) is a documented frequency share, see RELEVANCE_BASIS: entities use salience
  // (mentions / mentions of the most-mentioned candidate), phrases use count / count of the most frequent bigram.
  // `sentiment` is only a word-list wording signal (inferSentiment), not a sentiment model.
  const topBigram = Math.max(1, ...ngrams.bigrams.slice(0, 15).map((item) => item.count));
  const merged = [
    ...entities.map((item) => ({
      keyword: item.entity,
      relevance: Math.min(100, Math.round(item.salience * 100)),
      type: item.type,
      sentiment: inferSentiment(item.entity),
    })),
    ...ngrams.bigrams.slice(0, 15).map((item) => ({
      keyword: item.ngram,
      relevance: Math.min(100, Math.round((item.count / topBigram) * 100)),
      type: "Concept",
      sentiment: inferSentiment(item.ngram),
    })),
  ];
  const seen = new Set();
  return merged.filter((item) => {
    const key = item.keyword.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 30);
}

export function extractOutlineFromHtml(html, fallbackTitle = "") {
  const headings = [];
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  for (const match of html.matchAll(re)) {
    const text = stripTags(match[2]);
    if (text) headings.push({ tag: `h${match[1]}`, text });
  }
  if (!headings.length && fallbackTitle) headings.push({ tag: "h1", text: fallbackTitle });
  return headings;
}

export async function extractOutlineFromUrls(urls, { fetchHtml } = {}) {
  const fetcher = typeof fetchHtml === "function" ? fetchHtml : fetchUrlContent;
  const pages = await Promise.all(
    urls.filter(Boolean).map(async (url) => {
      const html = await fetcher(normalizeUrl(url));
      return extractOutlineFromHtml(html, getPageTitle(html));
    })
  );
  return pages.flat();
}

// The generators below used to emit template phrases (for example "<topic> for neglected intents") when no
// NLP service or AI provider answered. Template text is not analysis, so they now return an explicit
// UNAVAILABLE result and callers must show it as such.
const NO_GENERATOR = "no NLP service or AI provider produced a result";

export function generateEntitiesForKeywords() {
  return unavailableResult(NO_GENERATOR);
}

export function generateGrammarRelations() {
  return unavailableResult(NO_GENERATOR);
}

export function generateUniqueNgrams() {
  return unavailableResult(NO_GENERATOR);
}

export function generateSkipGramWords() {
  return unavailableResult(NO_GENERATOR);
}

export function analyzeContentOptimization(content) {
  const text = cleanText(content);
  const words = tokenize(text);
  const entities = extractEntitiesFromText(text, 12);
  const nlp = extractNlpKeywords(text).slice(0, 12);
  const hasTitle = /^.{10,80}(\n|$)/.test(content.trim());
  const checks = [
    { item: "Add a clear title", done: hasTitle },
    { item: "Write at least 800 words", done: words.length >= 800 },
    { item: "Use semantic entities", done: entities.length >= 8 },
    { item: "Keep sentences readable", done: averageSentenceLength(text) <= 24 },
    { item: "Use headings or sections", done: /^#{1,3}\s|\n[A-Z][^\n]{4,80}\n/gm.test(content) || (content.match(/\n/g) || []).length > 5 },
    { item: "Avoid thin content", done: words.length >= 300 },
  ];
  const score = Math.round((checks.filter((item) => item.done).length / checks.length) * 100);
  return { score, checklist: checks, entities, nlp, words: words.length };
}

export function removeAiWatermarks(text, options = {}) {
  let cleaned = String(text);
  const invisiblePattern = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
  const invisibleCount = (cleaned.match(invisiblePattern) || []).length;
  cleaned = cleaned.replace(invisiblePattern, "");
  if (options.normalizeWhitespace !== false) cleaned = cleaned.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n");
  if (options.normalizeQuotes) cleaned = cleaned.replace(/[“”]/g, "\"").replace(/[‘’]/g, "'");
  return {
    cleaned,
    stats: {
      invisibleCount,
      originalChars: text.length,
      cleanedChars: cleaned.length,
    },
  };
}

export function csvEscape(value) {
  const str = String(value ?? "");
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, "\"\"")}"` : str;
}

function countNgrams(tokens, size) {
  const counts = new Map();
  for (let i = 0; i <= tokens.length - size; i += 1) {
    const gram = tokens.slice(i, i + size).join(" ");
    if (!gram || gram.split(" ").some((word) => STOP_WORDS.has(word))) continue;
    counts.set(gram, (counts.get(gram) || 0) + 1);
  }
  const total = Math.max(1, tokens.length - size + 1);
  return Array.from(counts.entries())
    .map(([ngram, count]) => ({ ngram, count, density: `${((count / total) * 100).toFixed(2)}%` }))
    .sort((a, b) => b.count - a.count || a.ngram.localeCompare(b.ngram))
    .slice(0, 50);
}

function tokenize(text) {
  return cleanText(text)
    .toLowerCase()
    .match(/\b[a-z][a-z0-9-]{2,}\b/g)
    ?.filter((word) => !STOP_WORDS.has(word)) || [];
}

function splitInput(input) {
  return unique(String(input).split(/[,\n]/).map((item) => item.trim()).filter(Boolean));
}

function inferEntityType(entity) {
  if (/\b(inc|llc|ltd|company|agency|google|microsoft|openai)\b/i.test(entity)) return "Organization";
  if (/\b(tool|software|platform|app|framework)\b/i.test(entity)) return "Product";
  if (/^[A-Z]/.test(entity)) return "Named Entity";
  return "Concept";
}

function inferSentiment(value) {
  if (/\b(best|growth|benefit|win|improve|trusted|safe)\b/i.test(value)) return "Positive";
  if (/\b(risk|problem|bad|fail|loss|penalty)\b/i.test(value)) return "Negative";
  return "Neutral";
}

function averageSentenceLength(text) {
  const sentences = text.split(/[.!?]+/).map((item) => item.trim()).filter(Boolean);
  if (!sentences.length) return 0;
  return tokenize(text).length / sentences.length;
}

function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function stripTags(value) {
  return String(value).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeUrl(value) {
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

function unique(items) {
  return Array.from(new Set(items.map((item) => String(item).trim()).filter(Boolean)));
}
