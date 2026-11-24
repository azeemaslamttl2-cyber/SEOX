import { tuneOutboundNetworking } from "./google-fetch.js";
import { callAi } from "./ai-client.js";

// AI fallback for keyword research (runs on the active AI provider). The model has no live search data, so
// every figure it returns is an estimate and the caller marks it as such.

const MAX_KEYWORDS = 60;
const COMPETITION_LEVELS = new Set(["LOW", "MEDIUM", "HIGH"]);

const nonNegative = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Validate and normalise the model's JSON into the research result shape. */
export function parseDeepSeekKeywords(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text || "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
  } catch {
    throw new Error("DeepSeek returned an unreadable keyword list.");
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.keywords;
  if (!Array.isArray(list)) throw new Error("DeepSeek returned an unreadable keyword list.");

  const seen = new Set();
  const results = [];
  for (const item of list) {
    const keyword = String(item?.keyword || "").trim().slice(0, 200);
    const key = keyword.toLowerCase();
    if (!keyword || seen.has(key)) continue;
    seen.add(key);
    const competition = String(item?.competition || "").toUpperCase();
    const index = Number(item?.competition_index);
    results.push({
      keyword,
      search_volume: Math.round(nonNegative(item?.search_volume)),
      cpc: Math.round(nonNegative(item?.cpc) * 100) / 100,
      competition: COMPETITION_LEVELS.has(competition) ? competition : null,
      competition_index: Number.isFinite(index) ? Math.max(0, Math.min(100, Math.round(index))) : null,
      low_top_of_page_bid: 0,
      high_top_of_page_bid: 0,
      monthly_searches: [],
    });
    if (results.length >= MAX_KEYWORDS) break;
  }
  if (!results.length) throw new Error("DeepSeek returned no keywords.");
  return results;
}

export async function generateKeywordsWithDeepSeek({ apiKey, provider = "deepseek", model, mode, query, countryName, languageCode }) {
  const subject = mode === "domain"
    ? `the website ${query} (keywords it likely ranks for or should target)`
    : `the seed keyword(s) "${query}" (related, long-tail and question keywords)`;
  const prompt =
    `List up to ${MAX_KEYWORDS} keyword ideas for ${subject}. Audience: ${countryName}, language code "${languageCode}". ` +
    `Return JSON: {"keywords":[{"keyword":string,"search_volume":integer monthly searches estimate,` +
    `"cpc":number USD estimate,"competition":"LOW"|"MEDIUM"|"HIGH","competition_index":integer 0-100}]}. ` +
    `Order by relevance. These are estimates, not measured data.`;

  await tuneOutboundNetworking();
  const { text } = await callAi({
    module: 'keyword-research',
    provider, apiKey, model,
    system: "You are an SEO keyword research assistant.",
    prompt,
    temperature: 0.4,
    maxTokens: 4096,
    json: true,
    timeoutMs: 60000,
  });
  return parseDeepSeekKeywords(text);
}
