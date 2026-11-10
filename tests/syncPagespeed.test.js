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
  const r = await pagespeedSource.run({
    env: {}, project, settings,
    options: { psiFetch: async () => assert.fail("no call"), listChanged: async () => [], getApiKey: async () => "" },
  });
  assert.equal(r.status, "failed");
  assert.equal(r.error, "PageSpeed API key not configured.");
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
