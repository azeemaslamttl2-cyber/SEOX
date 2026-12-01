// Semantic Generator crashed with "Cannot read properties of null (reading 'currentUser')": Firebase was removed, and
// the page also called /api/ai-tools, which does not exist.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const store = new Map();
globalThis.window = { localStorage: { getItem: (k) => store.get(k) || null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }, sessionStorage: { getItem: () => null }, location: { origin: "https://app.example" } };

const { authenticatedFetch } = await import("../src/semanticsx/lib/authenticatedFetch.js");
const { runSemanticSections, SEMANTIC_SECTIONS } = await import("../src/lib/semanticGeneratorService.js");

async function capture(run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push([url, new Headers(init.headers)]); return new Response("{}"); };
  try { await run(); } finally { globalThis.fetch = real; }
  return calls;
}

test("signed-in requests carry the session token, to our own server only", async () => {
  store.set("mysql-auth-user", JSON.stringify({ id: 1, accessToken: "tok-1" }));
  const calls = await capture(async () => {
    await authenticatedFetch("/api/proxy?url=x", {});
    await authenticatedFetch("https://other.example/x", {});
  });
  assert.equal(calls[0][1].get("authorization"), "Bearer tok-1");
  assert.equal(calls[1][1].get("authorization"), null);
});

test("signed out gives a plain message, not a crash", async () => {
  store.clear();
  await assert.rejects(() => authenticatedFetch("/api/proxy"), /Please sign in/);
});

const ok = (section) => ({ results: { [section]: { section } }, errors: {} });

test("each section is generated in order and reported", async () => {
  const steps = [];
  const out = await runSemanticSections("solar", { generate: async ({ sections }) => ok(sections[0]), onStep: (s) => steps.push(s) });
  assert.deepEqual(steps, SEMANTIC_SECTIONS);
  assert.deepEqual(Object.keys(out.results), SEMANTIC_SECTIONS);
  assert.equal(out.error, "");
});

test("one failed section keeps the others and says which failed", async () => {
  const out = await runSemanticSections("solar", { generate: async ({ sections }) => (sections[0] === "nlp" ? { results: {}, errors: { nlp: "Section could not be generated." } } : ok(sections[0])) });
  assert.equal(Object.keys(out.results).length, 5);
  assert.match(out.error, /NLP keywords/);
});

test("an account problem stops at once and shows the provider's reason", async () => {
  let calls = 0;
  const reason = "Claude API error 400: Your credit balance is too low to access the Anthropic API.";
  const out = await runSemanticSections("solar", { generate: async ({ sections }) => { calls += 1; return { results: {}, errors: { [sections[0]]: reason } }; } });
  assert.equal(calls, 1);
  assert.deepEqual(out.results, {});
  assert.match(out.error, /credit balance is too low/);
});

test("the page uses the shared generator, not the route that does not exist", () => {
  const page = fs.readFileSync(new URL("../src/semanticsx/components/SemanticKeywordAnalyzer.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /api\/ai-tools|authenticatedJson/);
  assert.match(page, /runSemanticSections\(/);
  assert.match(page, /if \(isGenerating\) return;/);
});
