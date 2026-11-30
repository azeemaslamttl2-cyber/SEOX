import { aiNotConfiguredMessage, resolveCredentialsFromDeps } from "./ai-provider.js";
import { generateKeywordsWithDeepSeek } from "./deepseek-keywords.js";
import { saveKeywordSearch, loadKeywordSearch } from "./keyword-research-store.js";
import { DATAFORSEO_LOCATIONS } from "../../src/lib/keywordTools.js";

function findLocation(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  return DATAFORSEO_LOCATIONS.find(
    (item) => String(item.code) === raw || item.country.toLowerCase() === raw.toLowerCase()
  ) || null;
}

/** Shared request validation. Resolves { mode, query, location, language } or { error, status }. */
export function parseResearchInput(body) {
  const mode = String(body?.mode || (body?.domain ? "domain" : "seed")).trim().toLowerCase();
  if (mode !== "seed" && mode !== "domain") return { error: "Mode must be seed or domain.", status: 400 };

  const query = String(
    mode === "domain"
      ? body?.domain ?? body?.seed_keywords ?? ""
      : body?.seed_keywords ?? body?.keyword ?? ""
  ).trim();
  if (!query) return { error: mode === "domain" ? "Domain is required." : "Seed keywords are required.", status: 400 };

  const location = findLocation(body?.country);
  if (!location) return { error: "Country is required or invalid.", status: 422 };

  const language = String(body?.language || "").trim().toLowerCase();
  if (!language) return { error: "Language is required.", status: 400 };
  if (!/^[a-z]{2,3}$/.test(language) || language !== location.language) {
    return { error: "Language is required or invalid for the selected country.", status: 422 };
  }
  const projectId = String(body?.project_id ?? "").trim().slice(0, 255);
  return { mode, query, location, language, projectId };
}

const defaultDeps = {
  generateKeywordsWithDeepSeek,
  saveKeywordSearch,
  loadKeywordSearch,
};

function failure(error, status, code) {
  return { ok: false, error, status, code };
}

/**
 * Keyword research with DeepSeek. The result is saved, then read back from the
 * database; a save failure never fails the search. DeepSeek has no live search
 * data, so every figure is an estimate and is marked as one.
 *
 * Resolves { ok: true, body } or { ok: false, error, status, code }.
 */
export async function runKeywordResearch({ mode, query, location, language, userId, projectId = "", env }, deps = {}) {
  const d = { ...defaultDeps, ...deps };

  let creds = { provider: "deepseek", apiKey: "" };
  try {
    creds = await resolveCredentialsFromDeps(d, { id: userId }, env);
  } catch (error) {
    console.error("AI key lookup failed:", error?.message || error);
  }
  const { apiKey, provider } = creds;
  if (!apiKey) return failure(aiNotConfiguredMessage(provider), 503, "DEEPSEEK_NOT_CONFIGURED");

  let fresh;
  try {
    fresh = await d.generateKeywordsWithDeepSeek({
      apiKey,
      provider,
      model: creds.model,
      mode,
      query,
      countryName: location.country,
      languageCode: language,
    });
  } catch (error) {
    console.error("DeepSeek keyword research failed:", error?.message || error);
    return failure(error?.message || "DeepSeek keyword research failed.", 502, "DEEPSEEK_FAILED");
  }

  let results = fresh;
  let searchId = null;
  let saved = false;
  try {
    searchId = await d.saveKeywordSearch({
      userId,
      projectId,
      mode,
      query,
      locationCode: location.code,
      languageCode: language,
      source: "deepseek",
      estimated: true,
      cost: 0,
      results: fresh,
    });
    results = await d.loadKeywordSearch(searchId);
    saved = true;
  } catch (error) {
    console.error("Keyword research save failed:", error?.message || error);
    results = fresh;
    searchId = null;
  }

  return {
    ok: true,
    body: {
      success: true,
      action: mode === "domain" ? "keywords_for_site" : "keyword_suggestions",
      results,
      cost: 0,
      total_count: results.length,
      source: "deepseek",
      estimated: true,
      search_id: searchId,
      saved,
    },
  };
}
