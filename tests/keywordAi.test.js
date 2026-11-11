import test from "node:test";
import assert from "node:assert/strict";
import { parseAnalysisBatch, parseIdeas, parseSynthesis, sanitizeKeywords } from "../functions/_lib/keyword-ai/schema.js";
import { onRequest } from "../functions/api/keywords/ai-research.js";
import {
  analyseCollected, assembleResult, buildCollectionTasks, gscMetricsFor, isLongTailKeyword, isQuestionKeyword, rankCollected, selectViews,
} from "../src/lib/keywordAiResearch.js";

const US = { name: "United States", gl: "US", hl: "en" };

test("sanitizeKeywords cleans, dedupes, caps and keeps only real GSC numbers", () => {
  const out = sanitizeKeywords([
    { keyword: "  seo\n tools ", sources: ["autocomplete"], gsc: { clicks: 3, impressions: 40, position: 8.2 } },
    "SEO tools",
    { keyword: "bad gsc", gsc: { impressions: "abc" } },
    { keyword: "" },
    { keyword: "x".repeat(500) },
  ]);
  assert.equal(out[0].keyword, "seo tools");
  assert.deepEqual(out[0].gsc, { clicks: 3, impressions: 40, position: 8.2 });
  assert.equal(out.length, 3);
  assert.equal(out[1].gsc, null);
  assert.equal(out[2].keyword.length, 120);
  assert.equal(sanitizeKeywords(Array.from({ length: 100 }, (_, i) => `k${i}`)).length, 60);
});

test("analysis batch keeps only keywords that were sent and forces fixed vocabularies", () => {
  const text = JSON.stringify({
    keywords: [
      { keyword: "seo tools", intent: "commercial", priority: "high", explanation: "Clear buying intent.", action: "Build a comparison page.", search_volume: 99999, cpc: 5 },
      { keyword: "invented keyword", intent: "Informational", priority: "High" },
      { keyword: "seo tools", intent: "Navigational", priority: "Low" },
      { keyword: "seo guide", intent: "weird", priority: "urgent" },
    ],
  });
  const out = parseAnalysisBatch(text, ["seo tools", "seo guide"]);
  assert.deepEqual(out.map((k) => k.keyword), ["seo tools", "seo guide"]);
  assert.equal(out[0].intent, "Commercial");
  assert.equal(out[0].priority, "High");
  assert.equal(out[1].intent, "Informational");
  assert.equal(out[1].priority, "Low");
  for (const k of out) assert.equal(Object.hasOwn(k, "search_volume") || Object.hasOwn(k, "cpc"), false, "model metrics must be dropped");
  assert.throws(() => parseAnalysisBatch("not json", ["a"]));
  assert.throws(() => parseAnalysisBatch(JSON.stringify({ keywords: [{ keyword: "zzz" }] }), ["a"]));
});

test("synthesis only accepts clusters and targets built from analysed keywords", () => {
  const text = JSON.stringify({
    clusters: [
      { name: "Tools", primary: "seo tools", secondary: ["seo guide", "made up", "seo tools"], rationale: "Related." },
      { name: "Ghost", primary: "not sent" },
    ],
    content: [{ topic: "Tools", title: "Best SEO tools", h1: "SEO tools", h2: ["a", "b"], targets: ["seo tools", "nope"] }],
    gaps: ["No comparison page"],
  });
  const plan = parseSynthesis(text, ["seo tools", "seo guide"]);
  assert.equal(plan.clusters.length, 1);
  assert.deepEqual(plan.clusters[0].secondary, ["seo guide"]);
  assert.deepEqual(plan.content[0].targets, ["seo tools"]);
  assert.throws(() => parseSynthesis(JSON.stringify({ clusters: [], content: [] }), ["a"]));
});

test("ideas need at least one titled idea", () => {
  assert.equal(parseIdeas(JSON.stringify({ ideas: [{ title: "T", h2: ["x"] }], supporting: ["s"] })).ideas.length, 1);
  assert.throws(() => parseIdeas(JSON.stringify({ ideas: [] })));
});

function call(method, { url = "http://localhost/api/keywords/ai-research", body, deps } = {}) {
  return onRequest(
    { request: new Request(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env: {} },
    { requireUser: async () => ({ uid: "u1" }), ...deps }
  );
}
const noKey = { resolveDeepSeekApiKey: async () => "" };

test("endpoint needs a session and valid methods", async () => {
  const noAuth = await onRequest({ request: new Request("http://localhost/api/keywords/ai-research"), env: {} });
  assert.equal(noAuth.status, 401);
  assert.equal((await call("DELETE")).status, 405);
});

test("endpoint validates input and reports a missing DeepSeek key", async () => {
  assert.equal((await call("POST", { body: { action: "bogus", seed: "x" } })).status, 400);
  assert.equal((await call("POST", { body: { action: "analyze", seed: "", keywords: ["a"] } })).status, 400);
  assert.equal((await call("POST", { body: { action: "analyze", seed: "seo", keywords: [] }, deps: { resolveDeepSeekApiKey: async () => "k" } })).status, 400);
  const res = await call("POST", { body: { action: "analyze", seed: "seo", keywords: ["a b"] }, deps: noKey });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "DEEPSEEK_NOT_CONFIGURED");
});

test("endpoint analyse/synthesise/ideas/save/saved-keyword flow", async () => {
  const seen = {};
  const deps = {
    resolveDeepSeekApiKey: async () => "key",
    analyseBatch: async ({ keywords }) => { seen.analyse = keywords; return keywords.map((k) => ({ keyword: k.keyword, intent: "Informational", priority: "High", explanation: "e", action: "a" })); },
    synthesise: async ({ analysed }) => { seen.synth = analysed; return { clusters: [], content: [], gaps: [], internal_links: [] }; },
    contentIdeas: async ({ keyword }) => ({ ideas: [{ title: keyword }], supporting: [] }),
    saveAnalysis: async (args) => { seen.saved = args; return 7; },
    addSavedKeywords: async ({ items }) => { seen.added = items; return items.length; },
    listSavedKeywords: async () => [{ keyword: "k" }],
    removeSavedKeyword: async () => 1,
    loadLatestAnalysis: async () => null,
  };
  let res = await call("POST", { body: { action: "analyze", seed: "seo", project_id: "p", keywords: [{ keyword: "seo tools", gsc: { impressions: 5, clicks: 1, position: 3 } }] }, deps });
  assert.equal((await res.json()).analysed[0].keyword, "seo tools");
  assert.equal(seen.analyse[0].gsc.impressions, 5);
  res = await call("POST", { body: { action: "synthesize", seed: "seo", keywords: [{ keyword: "seo tools", intent: "commercial", priority: "high" }] }, deps });
  assert.equal(res.status, 200);
  assert.equal(seen.synth[0].intent, "Commercial");
  res = await call("POST", { body: { action: "ideas", seed: "seo", keyword: "seo tools" }, deps });
  assert.equal((await res.json()).ideas[0].title, "seo tools");
  res = await call("POST", { body: { action: "save", seed: "seo", project_id: "p", result: { keywords: [] } }, deps });
  assert.equal((await res.json()).id, 7);
  assert.equal((await call("POST", { body: { action: "save", seed: "seo" }, deps })).status, 400);
  res = await call("POST", { body: { action: "addKeywords", seed: "seo", keywords: [{ keyword: "seo tools", intent: "bogus", priority: "high" }] }, deps });
  assert.deepEqual(seen.added, [{ keyword: "seo tools", intent: "", priority: "High" }]);
  assert.equal((await (await call("GET", { url: "http://localhost/api/keywords/ai-research?view=saved&project_id=p", deps })).json()).keywords.length, 1);
  assert.equal((await (await call("GET", { deps })).json()).found, false);
});

test("a failing DeepSeek step returns a 502 with the reason", async () => {
  const res = await call("POST", { body: { action: "analyze", seed: "seo", keywords: ["a b"] }, deps: { resolveDeepSeekApiKey: async () => "k", analyseBatch: async () => { throw new Error("DeepSeek returned unreadable JSON."); } } });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /unreadable/);
});

test("collection tasks cover letters, questions and modifiers; keywords are ranked and flagged", () => {
  const tasks = buildCollectionTasks("seo tools", US);
  assert.ok(tasks.length > 40);
  assert.ok(tasks.some((t) => t.query === "seo tools a"));
  assert.ok(tasks.some((t) => t.query === "how seo tools"));
  const ranked = rankCollected("seo tools", { autocomplete: ["seo tools free", "SEO tools free", "best seo tools for small business"], questions: ["how seo tools work", "seo tools"] });
  assert.equal(ranked.filter((k) => k.keyword.toLowerCase() === "seo tools free").length, 1);
  assert.ok(ranked.every((k) => k.keyword.toLowerCase() !== "seo tools"), "the seed itself is not a suggestion");
  assert.equal(isQuestionKeyword("how seo tools work"), true);
  assert.equal(isLongTailKeyword("best seo tools for small business"), true);
  assert.equal(isLongTailKeyword("seo tools free"), false);
});

test("gscMetricsFor reads the real Search Console snapshots only", () => {
  const rows = [{ keys: ["seo tools free", "https://x.com/"], clicks: 4, impressions: 90, position: 6 }];
  const map = gscMetricsFor({ "new-keywords": { currentRows: rows, selectedSite: "https://x.com/" } });
  assert.deepEqual(map.get("seo tools free"), { clicks: 4, impressions: 90, position: 6 });
  assert.equal(gscMetricsFor(null).size, 0);
});

test("analyseCollected batches, retries, tolerates a failed batch and aborts without a key", async () => {
  const collected = Array.from({ length: 95 }, (_, i) => ({ keyword: `kw ${i}`, sources: ["autocomplete"], isQuestion: false, isLongTail: false }));
  let calls = 0;
  const post = async (body) => {
    calls += 1;
    if (body.action === "analyze") {
      if (body.keywords[0].keyword === "kw 40") throw new Error("boom"); // the second batch always fails
      return { analysed: body.keywords.map((k) => ({ keyword: k.keyword, intent: "Informational", priority: "Low", explanation: "", action: "" })) };
    }
    return { plan: { clusters: [], content: [], gaps: [], internal_links: [] } };
  };
  const out = await analyseCollected({ seed: "kw", projectId: "p", collected, gsc: new Map(), post });
  assert.equal(out.analysed.length, 55);
  assert.equal(out.failedBatches, 1);
  assert.ok(calls >= 3 + 2 + 1, "batches, retries of the failed one, and the synthesis call");

  const noKeyPost = async () => { const e = new Error("no key"); e.code = "DEEPSEEK_NOT_CONFIGURED"; throw e; };
  await assert.rejects(() => analyseCollected({ seed: "kw", projectId: "p", collected, gsc: new Map(), post: noKeyPost }), /no key/);
  await assert.rejects(() => analyseCollected({ seed: "kw", projectId: "p", collected: collected.slice(0, 5), gsc: new Map(), post: async () => { throw new Error("x"); } }), /could not analyse/);
});

test("result assembly keeps unanalysed keywords marked and selects the right views", () => {
  const collected = [
    { keyword: "best seo tools for small business", sources: ["autocomplete"], isQuestion: false, isLongTail: true },
    { keyword: "how seo tools work", sources: ["questions"], isQuestion: true, isLongTail: true },
    { keyword: "seo tools free", sources: ["autocomplete"], isQuestion: false, isLongTail: false },
  ];
  const analysed = [
    { keyword: "best seo tools for small business", intent: "Commercial", priority: "High", explanation: "e", action: "a" },
    { keyword: "how seo tools work", intent: "Informational", priority: "Medium", explanation: "e", action: "a" },
  ];
  const result = assembleResult({ seed: "seo tools", region: US, collected, analysed, gsc: new Map() });
  assert.equal(result.discovered, 3);
  assert.equal(result.analysedCount, 2);
  assert.deepEqual(result.intents, { Commercial: 1, Informational: 1 });
  assert.equal(result.keywords.find((k) => k.keyword === "seo tools free").analysed, false);
  const views = selectViews(result);
  assert.deepEqual(views.best.map((k) => k.keyword), ["best seo tools for small business"]);
  assert.equal(views.questions.length, 1);
  assert.equal(views.longTail.length, 2);
});

test("gscMetricsFor with server rows uses them (normalised keys, impressions > 0) and ignores stale snapshots", () => {
  const rows = [
    { keyword: "  SEO  Tools Free ", clicks: 4, impressions: 90, position: 6.2, ctr: 4.44 },
    { keyword: "zero impressions", clicks: 0, impressions: 0, position: 0, ctr: 0 },
    { keyword: "seo tools free", clicks: 99, impressions: 999, position: 1, ctr: 9 },
  ];
  const snapshot = { "new-keywords": { currentRows: [{ keys: ["old kw", "https://x.com/"], clicks: 1, impressions: 5, position: 3 }], selectedSite: "https://x.com/" } };
  const map = gscMetricsFor(snapshot, rows);
  assert.deepEqual(map.get("seo tools free"), { clicks: 4, impressions: 90, position: 6.2, ctr: 4.44 });
  assert.equal(map.has("zero impressions"), false);
  assert.equal(map.has("old kw"), false);
  assert.equal(gscMetricsFor(snapshot, []).size, 0);
  assert.equal(gscMetricsFor(snapshot, undefined).has("old kw"), true);
});
