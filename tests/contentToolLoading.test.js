// The content tools show a visible loading panel while they run.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const PAGES = {
  EntitiesGenerator: ["loading"],
  NGramsExtractor: ["loading", "uniqueLoading"],
  NLPExtractor: ["loading"],
  GrammarGenerator: ["loading"],
  UniqueNGrams: ["loading"],
  SkipGramWords: ["loading"],
  ContentOptimization: ["aiLoading"],
};

test("every content tool shows the loading panel for each thing it runs", () => {
  for (const [page, flags] of Object.entries(PAGES)) {
    const source = read(`pages/content/${page}.jsx`);
    for (const flag of flags) assert.match(source, new RegExp(`\\{${flag} && \\(\\s*<ProcessingStatus`), `${page}: ${flag}`);
  }
});

test("a run already going is not started again by Enter or a second click", () => {
  for (const [page, flags] of Object.entries(PAGES)) {
    const source = read(`pages/content/${page}.jsx`);
    for (const flag of flags) assert.match(source, new RegExp(`if \\([^\\n]*\\b${flag}\\b[^\\n]*\\) return;`), `${page}: ${flag}`);
  }
});

test("the panel is announced to screen readers and shows no invented percentage", () => {
  const panel = read("components/content/ProcessingStatus.jsx");
  assert.match(panel, /role="status"/);
  assert.doesNotMatch(panel, /}%|{percent/);
});
