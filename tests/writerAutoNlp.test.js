// Entities are extracted automatically on Next Step from Competitor Content.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fingerprint, needsExtraction, shouldApplyStored } from "../src/lib/writerNlp.js";

const sources = [{ url: "a", text: "solar panels in Lahore" }];

test("a same-length edit to the competitor content changes the fingerprint", () => {
  assert.notEqual(fingerprint("k", sources), fingerprint("k", [{ url: "a", text: "solar panels in Multan".slice(0, sources[0].text.length) }]));
  assert.equal(fingerprint("K ", sources), fingerprint("k", [{ ...sources[0] }]));
});

test("Next Step extracts only when the stored result is not current", () => {
  const done = { status: "completed", runFingerprint: "f", currentFingerprint: "f", hasEntities: true };
  assert.equal(needsExtraction(done), false);
  assert.equal(needsExtraction({ ...done, status: "partial" }), false);
  assert.equal(needsExtraction({ ...done, currentFingerprint: "g" }), true, "content changed");
  assert.equal(needsExtraction({ ...done, hasEntities: false }), true, "nothing in the list yet");
  assert.equal(needsExtraction({ ...done, status: "failed" }), true);
  assert.equal(needsExtraction({ status: "idle", currentFingerprint: "f" }), true);
  assert.equal(needsExtraction({ ...done, status: "processing" }), false, "already running");
  assert.equal(needsExtraction({ status: "idle", blocked: "Enter the main keyword first." }), false, "nothing to analyse");
});

test("a run that finished while the writer was away fills the lists, without overwriting newer or older work", () => {
  const state = { version: 2, results: {} };
  assert.equal(shouldApplyStored(state, {}), true);
  assert.equal(shouldApplyStored(state, { nlpVersion: 1, competitorEntities: ["x"] }), true);
  assert.equal(shouldApplyStored(state, { nlpVersion: 0, competitorEntities: ["x"] }), true, "left while it was running");
  assert.equal(shouldApplyStored(state, { nlpVersion: 2, competitorEntities: ["x"] }), false);
  assert.equal(shouldApplyStored(state, { competitorEntities: ["old article, no version"] }), false);
  assert.equal(shouldApplyStored({ version: 2, results: null }, {}), false, "a failed run fills nothing");
});

const source = fs.readFileSync(new URL("../src/pages/content/SemanticContentWriter.jsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const between = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));

test("the editor starts it whenever the Entities step is open, one run at a time, to the right article", () => {
  const auto = between("// Entities are extracted by themselves", "eslint-disable-line");
  assert.match(auto, /currentStep !== 4 \|\| showWordCount/);
  assert.match(auto, /runNlp\(false\)/);
  assert.doesNotMatch(auto, /fetchCompetitorEntities|aiFetch/, "same NLP pipeline as the button, no AI");
  const run = between("const runNlp = (force = false)", "const nlpBlockedReason");
  assert.match(run, /nlpRunRef\.current\?\.key === key/, "repeated clicks reuse the running request");
  assert.match(run, /if \(!isCurrent\(\)\) return/, "a result is never written into another article");
  assert.match(source, /Extracting competitor entities/);
});
