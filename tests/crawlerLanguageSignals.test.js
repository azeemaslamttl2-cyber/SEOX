// The crawl endpoint exists twice: vite.config.js serves it in production (vite preview) and
// functions/_handlers/crawler-fetch.js elsewhere. Both must record the Localization report's language signals.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../vite.config.js", import.meta.url), "utf8");
const helpers = source.slice(source.indexOf("function extractHtmlAudit("), source.indexOf("async function createWebRequest("));
const context = { URL };
vm.createContext(context);
vm.runInContext(helpers, context);
const audit = (html) => JSON.parse(JSON.stringify(context.extractHtmlAudit(html, "https://example.com/en/", { links: [], resources: [] })));

test("the production crawler records html lang and hreflang links", () => {
  const result = audit(`<!doctype html><html class="x" lang="en-GB"><head>
    <link rel="alternate" hreflang="en-GB" href="/en/"><link href="https://example.com/ur/" hreflang="ur" rel="alternate">
    <link rel="alternate" type="application/rss+xml" href="/feed"><link rel="canonical" href="/en/"></head><body></body></html>`);
  assert.equal(result.htmlLang, "en-GB");
  assert.deepEqual(result.hreflangs, [{ lang: "en-GB", url: "https://example.com/en/" }, { lang: "ur", url: "https://example.com/ur/" }]);
  assert.equal(result.canonicalUrl, "https://example.com/en/");
});

test("a page without them records empty values, not nothing", () => {
  const result = audit("<html><head><title>t</title></head><body></body></html>");
  assert.equal(result.htmlLang, "");
  assert.deepEqual(result.hreflangs, []);
});
