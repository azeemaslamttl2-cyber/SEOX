import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUbersuggestResults } from "../functions/_lib/keyword-ubersuggest-store.js";
import { onRequest } from "../functions/api/keywords/ubersuggest-search.js";

test("ubersuggest results keep only known categories and modifiers, cleaned and capped", () => {
  const data = normalizeUbersuggestResults({
    questions: { how: ["how to seo", "HOW TO SEO", "", "how much seo"], bogus: ["x"] },
    unknown: { how: ["y"] },
    comparisons: { and: Array.from({ length: 150 }, (_, i) => `seo and ${i}`) },
  });
  assert.deepEqual(Object.keys(data), ["questions", "prepositions", "comparisons"]);
  assert.deepEqual(data.questions.how, ["how to seo", "how much seo"]);
  assert.equal(data.questions.bogus, undefined);
  assert.equal(data.unknown, undefined);
  assert.deepEqual(data.questions.who, []);
  assert.equal(data.comparisons.and.length, 100);
  assert.deepEqual(data.prepositions.near, []);
});

test("ubersuggest-search requires a session and rejects other methods", async () => {
  const request = (method) => new Request("http://localhost/api/keywords/ubersuggest-search", { method });
  assert.equal((await onRequest({ request: request("GET"), env: {} })).status, 401);
  assert.equal((await onRequest({ request: request("DELETE"), env: {} })).status, 405);
});
