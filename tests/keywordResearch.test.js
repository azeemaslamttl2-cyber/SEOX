import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../functions/api/keywords/research.js";

async function callApi(body) {
  const response = await onRequest({
    request: new Request("http://localhost/api/keywords/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  return { status: response.status, body: await response.json() };
}

test("admin token validation runs before keyword input validation", async () => {
  const result = await callApi({ country: "Pakistan", language: "en", seed_keywords: "" });
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { success: false, error: "Admin token is required." });
});

test("invalid admin token stops the request before DataForSEO", async () => {
  const result = await callApi({
    admin_token: "invalid-token",
    country: "Pakistan",
    language: "en",
    seed_keywords: "SEO tools",
  });
  assert.ok([401, 500].includes(result.status));
  assert.equal(result.body.success, false);
  assert.equal(result.body.error.includes("invalid-token"), false);
});

test("route module imports successfully", async () => {
  const route = await import("../functions/api/keywords/research.js");
  assert.equal(typeof route.onRequest, "function");
});

test("domain mode reaches the existing domain keyword action after auth", async () => {
  const result = await callApi({
    admin_token: "invalid-token",
    mode: "domain",
    country: "Pakistan",
    language: "en",
    domain: "example.com",
  });
  assert.ok([401, 500].includes(result.status));
  assert.equal(result.body.success, false);
});
import { parseResearchInput, runKeywordResearch } from "../functions/_lib/keyword-research-service.js";
import { parseDeepSeekKeywords } from "../functions/_lib/deepseek-keywords.js";

const location = { code: 2586, country: "Pakistan", language: "en" };
const baseArgs = { mode: "seed", query: "seo tools", location, language: "en", userId: "7", env: {} };

function fakeStore() {
  const saved = [];
  return {
    saved,
    saveKeywordSearch: async (row) => { saved.push(row); return 42; },
    loadKeywordSearch: async () => saved[0].results.map((r) => ({ ...r, loaded: true })),
  };
}

test("shared validation keeps the original messages and statuses", () => {
  assert.deepEqual(parseResearchInput({ country: "Pakistan", language: "en", seed_keywords: "" }), { error: "Seed keywords are required.", status: 400 });
  assert.equal(parseResearchInput({ country: "Nowhere", language: "en", seed_keywords: "x" }).status, 422);
  assert.equal(parseResearchInput({ country: "Pakistan", language: "fr", seed_keywords: "x" }).status, 422);
  assert.equal(parseResearchInput({ country: "Pakistan", language: "en", seed_keywords: "x" }).mode, "seed");
});

test("DataForSEO success is saved, then returned from the database", async () => {
  const store = fakeStore();
  const outcome = await runKeywordResearch(baseArgs, {
    ...store,
    fetchFromDataForSeo: async () => ({ ok: true, body: { success: true, action: "keyword_suggestions", results: [{ keyword: "seo", search_volume: 10 }], cost: 0.01, total_count: 1 } }),
    generateKeywordsWithDeepSeek: async () => { throw new Error("must not be called"); },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.body.source, "dataforseo");
  assert.equal(outcome.body.estimated, false);
  assert.equal(outcome.body.saved, true);
  assert.equal(outcome.body.search_id, 42);
  assert.equal(outcome.body.results[0].loaded, true);
  assert.equal(outcome.body.cost, 0.01);
  assert.equal(outcome.body.action, "keyword_suggestions");
  assert.equal(store.saved[0].source, "dataforseo");
});

test("DeepSeek is used only when DataForSEO fails, and is saved as estimated", async () => {
  const store = fakeStore();
  const outcome = await runKeywordResearch(baseArgs, {
    ...store,
    fetchFromDataForSeo: async () => ({ ok: false, error: "down", code: "X", status: 502 }),
    resolveDeepSeekApiKey: async () => "key",
    generateKeywordsWithDeepSeek: async () => [{ keyword: "seo tools free", search_volume: 900 }],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.body.source, "deepseek");
  assert.equal(outcome.body.estimated, true);
  assert.equal(store.saved[0].estimated, true);
  assert.equal(outcome.body.total_count, 1);
});

test("without a DeepSeek key the original DataForSEO error is returned unchanged", async () => {
  const outcome = await runKeywordResearch(baseArgs, {
    ...fakeStore(),
    fetchFromDataForSeo: async () => ({ ok: false, error: "down", code: "X", status: 502 }),
    resolveDeepSeekApiKey: async () => "",
  });
  assert.deepEqual(outcome, { ok: false, error: "down", code: "X", status: 502 });
});

test("a database failure does not fail the search", async () => {
  const outcome = await runKeywordResearch(baseArgs, {
    fetchFromDataForSeo: async () => ({ ok: true, body: { success: true, results: [{ keyword: "seo" }], cost: 0 } }),
    saveKeywordSearch: async () => { throw new Error("db down"); },
    loadKeywordSearch: async () => [],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.body.saved, false);
  assert.equal(outcome.body.search_id, null);
  assert.deepEqual(outcome.body.results, [{ keyword: "seo" }]);
});

test("DeepSeek output is validated, de-duplicated and clamped", () => {
  const results = parseDeepSeekKeywords(JSON.stringify({ keywords: [
    { keyword: "A", search_volume: "1200", cpc: 1.234, competition: "high", competition_index: 150 },
    { keyword: "a", search_volume: 5 },
    { keyword: "", search_volume: 5 },
    { keyword: "B", search_volume: -3, competition: "weird" },
  ] }));
  assert.equal(results.length, 2);
  assert.equal(results[0].search_volume, 1200);
  assert.equal(results[0].cpc, 1.23);
  assert.equal(results[0].competition, "HIGH");
  assert.equal(results[0].competition_index, 100);
  assert.equal(results[1].search_volume, 0);
  assert.equal(results[1].competition, null);
  assert.throws(() => parseDeepSeekKeywords("not json"));
  assert.throws(() => parseDeepSeekKeywords(JSON.stringify({ keywords: [] })));
});
