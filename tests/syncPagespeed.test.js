import test from "node:test";
import assert from "node:assert/strict";
import { pagespeedSource } from "../functions/_lib/sync-pagespeed.js";

const KEY = "AIzaSECRETKEY123";
const project = { user_id: 7, project_id: "p1", domain: "example.com", full_url: "https://example.com/" };
const settings = { integrations: ["pagespeed"] };

const lighthouse = (perf = 0.923) => ({
  lighthouseResult: {
    categories: {
      performance: { score: perf },
      accessibility: { score: 0.876 },
      seo: { score: 1 },
      "best-practices": { score: 0.5 },
    },
    audits: {
      "largest-contentful-paint": { numericValue: 2345.6 },
      "cumulative-layout-shift": { numericValue: 0.0123 },
    },
  },
});
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const getApiKey = async () => KEY;

test("enabled only when integrations includes pagespeed", () => {
  assert.equal(pagespeedSource.key, "pagespeed");
  assert.equal(pagespeedSource.enabled({ integrations: ["pagespeed"] }), true);
  assert.equal(pagespeedSource.enabled({ integrations: ["x"] }), false);
  assert.equal(pagespeedSource.enabled({}), false);
});

test("maps Lighthouse scores and analyses homepage + at most 2 changed pages", async () => {
  const urls = [];
  const psiFetch = async (u) => (urls.push(u), ok(lighthouse()));
  const listChanged = async () => [
    { url: "https://example.com/a" },
    { url: "https://example.com/b" },
    { url: "https://example.com/c" },
  ];
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged, getApiKey } });
  assert.equal(r.status, "completed");
  assert.equal(r.recordsProcessed, 3);
  assert.equal(r.recordsChanged, 0);
  assert.deepEqual(r.summary.pages[0], {
    url: "https://example.com/",
    performance: 92,
    accessibility: 88,
    seo: 100,
    bestPractices: 50,
    lcpMs: 2346,
    cls: 0.012,
  });
  assert.equal(urls.length, 3);
  assert.ok(urls[0].includes(`key=${KEY}`));
  assert.ok(urls[0].includes("strategy=mobile"));
  assert.ok(urls[0].includes(encodeURIComponent("https://example.com/")));
  assert.equal(JSON.stringify(r).includes(KEY), false);
});

test("deduplicates homepage and skips private/invalid changed URLs", async () => {
  const urls = [];
  const psiFetch = async (u) => (urls.push(u), ok(lighthouse()));
  const listChanged = async () => [
    { url: "http://127.0.0.1/admin" },
    { url: "https://example.com/" },
  ];
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged, getApiKey } });
  assert.equal(r.status, "completed");
  assert.equal(urls.length, 1);
});

test("missing API key fails", async () => {
  let calls = 0;
  const r = await pagespeedSource.run({
    env: {}, project, settings,
    options: { psiFetch: async () => (calls++, ok({})), listChanged: async () => [], getApiKey: async () => "" },
  });
  assert.equal(calls, 0);
  assert.equal(r.status, "completed");
  assert.equal(r.summary.skipped, "not_configured");
  assert.equal(r.recordsProcessed, 0);
});

test("429 fails with code and no key", async () => {
  const psiFetch = async () => ({ ok: false, status: 429, json: async () => ({ error: { message: `quota for key=${KEY}` } }) });
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: async () => [], getApiKey } });
  assert.equal(r.status, "failed");
  assert.match(r.error, /429/);
  assert.equal(JSON.stringify(r).includes(KEY), false);
});

test("thrown error containing the URL/key is scrubbed", async () => {
  const psiFetch = async (u) => { throw new Error(`fetch failed for ${u} (key=${KEY})`); };
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: async () => [], getApiKey } });
  assert.equal(r.status, "failed");
  assert.equal(JSON.stringify(r).includes(KEY), false);
  assert.equal(/key=/i.test(r.error), false);
});

test("5xx fails; incomplete result is a page error", async () => {
  let r = await pagespeedSource.run({
    env: {}, project, settings,
    options: { psiFetch: async () => ({ ok: false, status: 503, json: async () => ({}) }), listChanged: async () => [], getApiKey },
  });
  assert.equal(r.status, "failed");
  assert.match(r.error, /503/);
  r = await pagespeedSource.run({
    env: {}, project, settings,
    options: { psiFetch: async () => ok({}), listChanged: async () => [], getApiKey },
  });
  assert.equal(r.status, "failed");
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const three = async () => [{ url: "https://example.com/a" }, { url: "https://example.com/b" }];

test("pages are analysed concurrently (all started before any resolves)", async () => {
  let active = 0, peak = 0, started = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const psiFetch = async () => {
    active++; started++; peak = Math.max(peak, active);
    if (started === 3) release();
    await gate;
    active--;
    return ok(lighthouse());
  };
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: three, getApiKey } });
  assert.equal(r.recordsProcessed, 3);
  assert.equal(peak, 3);
  assert.equal(r.summary.budgetMs, 60000);
  assert.deepEqual(r.summary.skippedPages, []);
});

test("hanging response body is cut at the budget", async () => {
  const psiFetch = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) });
  const r = await pagespeedSource.run({
    env: {}, project, settings,
    options: { psiFetch, listChanged: async () => [], getApiKey, budgetMs: 80, minBudgetMs: 0 },
  });
  assert.equal(r.status, "failed");
  assert.match(r.error, /timed out/);
});

test("psiFetch gets timeoutMs = min(55000, budget)", async () => {
  const seen = [];
  const psiFetch = async (u, o) => (seen.push(o.timeoutMs), ok(lighthouse()));
  await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: async () => [], getApiKey } });
  await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: async () => [], getApiKey, budgetMs: 20000 } });
  assert.deepEqual(seen, [55000, 20000]);
});

test("slow page is cut at the budget without failing the others", async () => {
  const psiFetch = async (u) => (u.includes(encodeURIComponent("/a")) ? sleep(5000).then(() => ok(lighthouse())) : ok(lighthouse()));
  const t0 = Date.now();
  const r = await pagespeedSource.run({
    env: {}, project, settings,
    options: { psiFetch, listChanged: three, getApiKey, budgetMs: 80, minBudgetMs: 0 },
  });
  assert.ok(Date.now() - t0 < 4000);
  assert.equal(r.status, "completed");
  assert.equal(r.recordsProcessed, 2);
  assert.match(r.summary.errors[0], /timed out/);
});

test("mid-run 429 on one page keeps the successful pages", async () => {
  const psiFetch = async (u) => (u.includes(encodeURIComponent("/b")) ? { ok: false, status: 429, json: async () => ({}) } : ok(lighthouse()));
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: three, getApiKey } });
  assert.equal(r.status, "completed");
  assert.equal(r.recordsProcessed, 2);
  assert.match(r.summary.errors[0], /429/);
  assert.equal(JSON.stringify(r).includes(KEY), false);
});

test("5xx on all pages: every page still attempted, failed, no key", async () => {
  let calls = 0;
  const psiFetch = async () => (calls++, { ok: false, status: 503, json: async () => ({}) });
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: three, getApiKey } });
  assert.equal(calls, 3);
  assert.equal(r.status, "failed");
  assert.equal(JSON.stringify(r).includes(KEY), false);
});

test("budget below minimum skips pages", async () => {
  let calls = 0;
  const psiFetch = async () => (calls++, ok(lighthouse()));
  const r = await pagespeedSource.run({ env: {}, project, settings, options: { psiFetch, listChanged: three, getApiKey, budgetMs: 5000 } });
  assert.equal(calls, 0);
  assert.equal(r.status, "failed");
  assert.equal(r.summary.skippedPages.length, 3);
});
