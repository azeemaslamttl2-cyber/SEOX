import test from "node:test";
import assert from "node:assert/strict";
import { buildEeatExportModel, buildEeatPdf } from "./eeatExport.js";

const result = {
  url: "https://www.example.com/",
  score: 50,
  rating: "Poor",
  passedChecks: 1,
  failedChecks: 1,
  totalAutomated: 2,
  manualCompleted: 0,
  manualTotal: 47,
  sections: [
    {
      title: "Schema Markup",
      passed: 1,
      total: 2,
      percent: 50,
      checks: [
        { name: "JSON-LD Present", status: "pass", badge: "1 signal", desc: "d1" },
        { name: "Breadcrumb", status: "fail", badge: "Not found", desc: "d2" },
      ],
    },
  ],
};

test("model carries the summary and every check", () => {
  const model = buildEeatExportModel(result);
  assert.deepEqual(model.summary[1], ["Score", "50 / 100 (Poor)"]);
  assert.equal(model.sections[0].heading, "Schema Markup - 1 of 2 passed (50%)");
  assert.deepEqual(model.sections[0].rows, [
    ["JSON-LD Present", "Passed", "1 signal", "d1"],
    ["Breadcrumb", "Failed", "Not found", "d2"],
  ]);
  assert.match(model.filename, /^eeat-audit-https-www-example-com-\d{4}-\d{2}-\d{2}\.pdf$/);
});

test("refuses to export when no audit has been run", () => {
  assert.throws(() => buildEeatExportModel({ sections: [] }), /Run the audit/);
});

test("builds a real PDF document", async () => {
  const doc = await buildEeatPdf(buildEeatExportModel(result));
  assert.equal(Buffer.from(doc.output("arraybuffer")).subarray(0, 5).toString(), "%PDF-");
});
