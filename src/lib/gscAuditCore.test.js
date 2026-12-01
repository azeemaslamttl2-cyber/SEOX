import test from "node:test";
import assert from "node:assert/strict";
import { buildGscResult, formatCtr, formatPosition } from "./gscAuditCore.js";

test("CTR and position show 4 decimals for raw and saved string values", () => {
  assert.equal(formatCtr(0.8894358515369339), "0.8894%");
  assert.equal(formatPosition(15.204178670321372), "15.2042");
  assert.equal(formatCtr("0.89%"), "0.8900%");
  assert.equal(formatPosition("15.20"), "15.2000");
  assert.equal(formatCtr(undefined), "0.0000%");
  assert.equal(formatPosition(""), "0.0000");
});

test("a live audit result keeps 4 decimals", () => {
  const result = buildGscResult({
    selectedSite: "https://example.com/",
    rangeDays: 28,
    dailyRows: [{ keys: ["2026-11-01"], clicks: 318, impressions: 35753, position: 15.204178670321372 }],
    queryRows: [],
    pageRows: [],
    pageQueryRows: [],
    prevPageQueryRows: [],
  });
  assert.equal(result.metrics.ctr, "0.8894%");
  assert.equal(result.metrics.position, "15.2042");
});
