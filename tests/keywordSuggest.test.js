import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSuggestGroups } from "../functions/_lib/keyword-suggest-store.js";
import { onRequest } from "../functions/api/keywords/suggest-search.js";

function call(method, { url = "http://localhost/api/keywords/suggest-search", body, headers = {}, deps } = {}) {
  return onRequest(
    {
      request: new Request(url, {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env: {},
    },
    deps
  );
}

test("suggest groups are cleaned, de-duplicated, capped and keep every A-Z / 0-9 key", () => {
  const groups = normalizeSuggestGroups({
    suggestions: ["Seo", "seo", "  ", "seo tools", 5],
    letters: { A: ["seo a", "SEO A"], "?": ["ignored"] },
    numbers: { 1: Array.from({ length: 150 }, (_, i) => `seo 1 ${i}`) },
  });
  assert.deepEqual(groups.suggestions, ["Seo", "seo tools", "5"]);
  assert.equal(Object.keys(groups.letters).length, 26);
  assert.equal(Object.keys(groups.numbers).length, 10);
  assert.deepEqual(groups.letters.A, ["seo a"]);
  assert.equal(groups.letters["?"], undefined);
  assert.equal(groups.numbers["1"].length, 100);
  assert.deepEqual(groups.numbers["2"], []);
});

test("suggest-search requires a session", async () => {
  const response = await call("GET");
  assert.equal(response.status, 401);
});

test("suggest-search rejects other methods", async () => {
  const response = await call("DELETE");
  assert.equal(response.status, 405);
});

test("route module imports successfully", async () => {
  const route = await import("../functions/api/keywords/suggest-search.js");
  assert.equal(typeof route.onRequest, "function");
});
