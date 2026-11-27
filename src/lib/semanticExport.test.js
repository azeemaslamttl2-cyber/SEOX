import test from "node:test";
import assert from "node:assert/strict";
import { buildSemanticExportModel, buildSemanticPdf } from "./semanticExport.js";

const result = {
  url: "https://example.com/",
  seoScore: 92,
  semanticScore: 90,
  performanceScore: 58,
  targetKeyword: "carbon",
  seoAnalysis: [{ criterion: "Canonical tag", value: "", status: "warning", note: "n" }],
  headingHierarchy: [{ tag: "h1", text: "Hello" }],
  relevantKeywords: [{ keyword: "carbon", count: 4, inTitle: true, inMeta: false, density: "1.0%" }],
  entities: [{ entity: "Pakistan", englishLogin: "Location", confidence: 100, wikiUrl: "u" }],
  hyperlinks: [],
  imageAlts: [],
  languageEncoding: [],
  performance: [],
  competitorAnalysis: { keyword: "carbon", chartData: [{ pos: 5 }] },
  plainText: "word ".repeat(2000),
};

test("model carries the scores and only the sections that have rows", () => {
  const model = buildSemanticExportModel(result);
  assert.deepEqual(model.summary[1], ["SEO score", "92 / 100"]);
  assert.deepEqual(model.sections.map((s) => s.title), ["SEO analysis", "Page title hierarchy", "Relevant keywords", "Entities"]);
  assert.deepEqual(model.sections[0].rows, [["Canonical tag", "empty", "Warning", "n"]]);
  assert.deepEqual(model.sections[2].rows[0].slice(0, 4), ["carbon", 4, "Yes", "No"]);
  assert.match(model.filename, /^semantic-audit-https-example-com-\d{4}-\d{2}-\d{2}\.pdf$/);
});

test("refuses to export when no audit has been run", () => {
  assert.throws(() => buildSemanticExportModel({ url: "", seoAnalysis: [] }), /Run the audit/);
});

test("builds a multi-page PDF including the plain text", async () => {
  const doc = await buildSemanticPdf(buildSemanticExportModel(result));
  assert.equal(Buffer.from(doc.output("arraybuffer")).subarray(0, 5).toString(), "%PDF-");
  assert.ok(doc.getNumberOfPages() > 1);
});
