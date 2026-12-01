// Step screens declared inside the editor must be called, not used as <Elements />: as elements they are a new
// component type on every render, so React rebuilds them and a text box loses focus after each key.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../src/pages/content/SemanticContentWriter.jsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("no step screen is rendered as a component type created inside the editor", () => {
  assert.deepEqual(source.match(/<Step\d+[A-Za-z0-9]*[\s/>]/g), null);
});

test("step screens use no hooks, so calling them is safe", () => {
  const bodies = source.match(/^ {4}const Step\d+[A-Za-z0-9]* = \(\) => [({]\n[\s\S]*?^ {4}[})];$/gm) || [];
  assert.ok(bodies.length >= 9, `found ${bodies.length}`);
  for (const body of bodies) assert.doesNotMatch(body, /\buse[A-Z][A-Za-z]*\(/, body.split("\n")[0]);
});
