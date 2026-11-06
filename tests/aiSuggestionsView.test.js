import test from "node:test";
import assert from "node:assert/strict";
import { summarize, statusOf, SEVERITY_ORDER } from "../src/lib/aiSuggestionsView.js";

const rec = (id, severity) => ({ id, severity, title: id });
const analysis = {
  response: {
    recommendations: [
      rec("a", "Critical"),
      rec("b", "High"),
      rec("c", "High"),
      rec("d", "Low"),
      rec("e", "Critical"),
    ],
  },
};

test("SEVERITY_ORDER lists severities most severe first", () => {
  assert.deepEqual(SEVERITY_ORDER, ["Critical", "High", "Medium", "Low", "Passed"]);
});

test("statusOf defaults to Pending for unknown ids", () => {
  assert.equal(statusOf({ a: "Resolved" }, "a"), "Resolved");
  assert.equal(statusOf({ a: "Resolved" }, "zzz"), "Pending");
  assert.equal(statusOf(undefined, "a"), "Pending");
});

test("summarize counts by severity", () => {
  const s = summarize(analysis, {});
  assert.equal(s.total, 5);
  assert.equal(s.critical, 2);
  assert.equal(s.high, 2);
  assert.equal(s.resolved, 0);
  assert.equal(s.bySeverity.Critical.length, 2);
  assert.equal(s.bySeverity.High.length, 2);
  assert.equal(s.bySeverity.Medium.length, 0);
  assert.equal(s.bySeverity.Low.length, 1);
  assert.equal(s.bySeverity.Passed.length, 0);
});

test("summarize counts Resolved, but not toward open critical/high", () => {
  const s = summarize(analysis, { a: "Resolved", b: "In Progress" });
  assert.equal(s.resolved, 1);
  assert.equal(s.total, 5);
  assert.equal(s.bySeverity.Critical.length, 2);
  assert.equal(s.critical, 1);
  assert.equal(s.high, 2);
});

test("summarize excludes Ignored from total and bySeverity", () => {
  const s = summarize(analysis, { a: "Ignored", d: "Ignored" });
  assert.equal(s.total, 3);
  assert.equal(s.critical, 1);
  assert.equal(s.bySeverity.Critical.length, 1);
  assert.equal(s.bySeverity.Low.length, 0);
});

test("summarize returns zeros for null analysis", () => {
  const s = summarize(null, {});
  assert.equal(s.total, 0);
  assert.equal(s.critical, 0);
  assert.equal(s.high, 0);
  assert.equal(s.resolved, 0);
  for (const sev of SEVERITY_ORDER) assert.deepEqual(s.bySeverity[sev], []);
});
