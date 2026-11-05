import proxyHandler from "../_handlers/proxy.js";
import { describeDataForSeoError } from "./dataforseo-errors.js";
import { resolveDeepSeekApiKey } from "./deepseek-key.js";
import { generateKeywordsWithDeepSeek } from "./deepseek-keywords.js";
import { saveKeywordSearch, loadKeywordSearch } from "./keyword-research-store.js";
import { DATAFORSEO_LOCATIONS } from "../../src/lib/keywordTools.js";

function responseAdapter() {
  let statusCode = 200;
  let body = {};
  return {
    status(code) { statusCode = code; return this; },
    setHeader() { return this; },
    json(payload) { body = payload; return this; },
    end() { return this; },
    result() { return { statusCode, body }; },
  };
}

/** DataForSEO through the existing proxy handler, unchanged from the original route. */
export async function fetchFromDataForSeo({ mode, query, location, language, env }) {
  const response = responseAdapter();
  await proxyHandler(
    {
      method: "POST",
      headers: {},
      body: {
        service: "dataforseo",
        action: mode === "domain" ? "keywords_for_site" : "keyword_suggestions",
        ...(mode === "domain" ? { domain: query } : { keyword: query }),
        location_code: location.code,
        language_code: language,
      },
      env,
      internalAdminAuthorized: true,
    },
    response
  );
  const result = response.result();
  if (result.statusCode >= 400 || result.body?.error) {
    const described = describeDataForSeoError({
      httpStatus: result.statusCode,
      statusCode: result.body?.status_code,
      statusMessage: result.body?.status_message,
      fallback: result.body?.message || result.body?.error,
    });
    return { ok: false, error: described.message, code: described.code, status: described.status };
  }
  return { ok: true, body: result.body };
}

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
  return { mode, query, location, language };
}

const defaultDeps = {
  fetchFromDataForSeo,
  resolveDeepSeekApiKey,
  generateKeywordsWithDeepSeek,
  saveKeywordSearch,
  loadKeywordSearch,
};

/**
 * DataForSEO first; DeepSeek only when it fails. The outcome is saved, then read
 * back from the database. A save failure never fails the search.
 *
 * Resolves with { ok: true, body } (body keeps the original DataForSEO response
 * fields and adds source/estimated/search_id/saved) or { ok: false, ... } carrying
 * the original DataForSEO error.
 */
export async function runKeywordResearch({ mode, query, location, language, userId, env }, deps = {}) {
  const d = { ...defaultDeps, ...deps };

  let source = "dataforseo";
  let estimated = false;
  let body;

  const primary = await d.fetchFromDataForSeo({ mode, query, location, language, env });
  if (primary.ok) {
    body = primary.body;
  } else {
    let results = null;
    try {
      const apiKey = await d.resolveDeepSeekApiKey({ id: userId }, env);
      if (apiKey) {
        results = await d.generateKeywordsWithDeepSeek({
          apiKey,
          mode,
          query,
          countryName: location.country,
          languageCode: language,
        });
      }
    } catch (error) {
      console.error("DeepSeek keyword fallback failed:", error?.message || error);
    }
    if (!results) return primary;
    source = "deepseek";
    estimated = true;
    body = {
      success: true,
      action: mode === "domain" ? "keywords_for_site" : "keyword_suggestions",
      results,
      cost: 0,
      total_count: results.length,
    };
  }

  const fresh = Array.isArray(body.results) ? body.results : [];
  let results = fresh;
  let searchId = null;
  let saved = false;
  try {
    searchId = await d.saveKeywordSearch({
      userId,
      mode,
      query,
      locationCode: location.code,
      languageCode: language,
      source,
      estimated,
      cost: body.cost,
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
    body: { ...body, results, total_count: results.length, source, estimated, search_id: searchId, saved },
  };
}
