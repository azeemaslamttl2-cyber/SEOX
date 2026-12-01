// The editor component cannot be rendered under node --test, so these checks read its source.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { STATE_KEYS } from "../src/lib/writerAutosave.js";

const source = fs.readFileSync(new URL("../src/pages/content/SemanticContentWriter.jsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const between = (from, to) => {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `missing: ${from}`);
  return source.slice(start, source.indexOf(to, start));
};
const word = (text, name) => new RegExp(`\\b${name}\\b`).test(text);

test("every managed field is collected for saving", () => {
  const body = between("const collectArticleState", "...overrides");
  for (const key of STATE_KEYS) assert.ok(word(body, key), `collectArticleState misses ${key}`);
  assert.match(body, /extrasRef/);
});

test("a change to any managed field triggers autosave", () => {
  const effect = between("// Autosave: any change", "// Prefill sensible");
  const deps = effect.slice(effect.lastIndexOf("}, ["));
  for (const key of STATE_KEYS) assert.ok(word(deps, key), `autosave does not watch ${key}`);
});

test("article state goes through the per-article queue only", () => {
  assert.doesNotMatch(source, /articleStateSaveTimerRef/);
  assert.equal((source.match(/updateContentWriterProfile\(\{ \[`contentWriterStates_/g) || []).length, 2, "only the queue's save and the delete");
  assert.match(between("const deleteArticle", "const resetAllState"), /\.cancel\(articleId\)/);
});

test("New Article from the URL does not first re-save the previous article's session copy", () => {
  assert.match(source, /const hydratingRef = useRef\(Boolean\(searchParams\.get\('article'\)\) \|\| searchParams\.get\('action'\) === 'new'\)/);
  assert.match(between("if (actionParam === 'new') {", "} else if (articleParam)"), /hydratingRef\.current = false/);
});

test("an article that cannot be opened because its save failed says so", () => {
  assert.match(between("const loadArticle = async", "const collectArticleState"), /window\.alert\(/);
});
