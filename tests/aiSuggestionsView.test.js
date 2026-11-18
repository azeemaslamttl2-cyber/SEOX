import test from "node:test";
import assert from "node:assert/strict";
import { summarize, statusOf, filterRecommendations, SEVERITY_ORDER } from "../src/lib/aiSuggestionsView.js";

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

test("unknown or missing severity is bucketed under Low and counted in total", () => {
  const s = summarize(
    { response: { recommendations: [rec("a", "Bogus"), { id: "b" }, rec("c", "High")] } },
    {}
  );
  assert.equal(s.total, 3);
  assert.equal(s.bySeverity.Low.length, 2);
  const sum = SEVERITY_ORDER.reduce((n, k) => n + s.bySeverity[k].length, 0);
  assert.equal(sum, s.total);
});

test("missing id falls back to rec-<index> and statusOf works with it", () => {
  const a = { response: { recommendations: [{ severity: "High" }, { severity: "High" }] } };
  const s = summarize(a, { "rec-1": "Ignored" });
  assert.equal(s.total, 1);
  assert.equal(s.bySeverity.High[0].id, "rec-0");
  assert.equal(statusOf({ "rec-0": "Resolved" }, "rec-0"), "Resolved");
});

test("non-array recommendations yields zeros without crashing", () => {
  const s = summarize({ response: { recommendations: "nope" } }, {});
  assert.equal(s.total, 0);
  assert.deepEqual(s.bySeverity.Low, []);
});

import { groupRecommendations, formatTimestamp } from "../src/lib/aiSuggestionsView.js";

test("groupRecommendations orders by severity then priority and splits ignored", () => {
  const a = {
    response: {
      recommendations: [
        { id: "a", severity: "Low", priority: 1 },
        { id: "b", severity: "Critical", priority: 3 },
        { id: "c", severity: "Critical", priority: 1 },
        { id: "d", severity: "High", priority: 2 },
        { id: "e", severity: "High", priority: 1 },
      ],
    },
  };
  const { groups, ignored } = groupRecommendations(a, { e: "Ignored" });
  assert.deepEqual(groups.map((g) => g.severity), ["Critical", "High", "Low"]);
  assert.deepEqual(groups[0].items.map((r) => r.id), ["c", "b"]);
  assert.deepEqual(groups[1].items.map((r) => r.id), ["d"]);
  assert.deepEqual(ignored.map((r) => r.id), ["e"]);
});

test("groupRecommendations handles empty analysis and missing ids", () => {
  assert.deepEqual(groupRecommendations(null, {}), { groups: [], ignored: [] });
  const { groups } = groupRecommendations({ response: { recommendations: [{ severity: "Low" }] } }, {});
  assert.equal(groups[0].items[0].id, "rec-0");
});

test("formatTimestamp returns a label or a dash for invalid input", () => {
  assert.equal(formatTimestamp(null), "-");
  assert.equal(formatTimestamp("garbage"), "-");
  assert.match(formatTimestamp("2026-11-06T10:00:00Z"), /2026/);
});

import { panelState } from "../src/lib/aiSuggestionsView.js";

test("panelState decides the empty state from audit availability, not analysis", () => {
  const base = { loading: false, generating: false, auditAvailable: false, hasAnalysis: false };
  assert.equal(panelState({ ...base, loading: true }), "loading");
  assert.equal(panelState(base), "no_audit");
  assert.equal(panelState({ ...base, auditAvailable: true }), "no_analysis");
  assert.equal(panelState({ ...base, auditAvailable: true, generating: true }), "analysis_pending");
  assert.equal(panelState({ ...base, auditAvailable: true, hasAnalysis: true }), "analysis");
  assert.equal(panelState({ ...base, hasAnalysis: true }), "analysis");
});

test("filterRecommendations returns exactly the items behind each summary tile", () => {
  const data = {
    response: {
      recommendations: [
        { id: "a", severity: "Critical", priority: 2, title: "A" },
        { id: "b", severity: "Critical", priority: 1, title: "B" },
        { id: "c", severity: "High", priority: 1, title: "C" },
        { id: "d", severity: "High", priority: 2, title: "D" },
        { id: "e", severity: "Medium", priority: 1, title: "E" },
        { id: "f", severity: "Low", title: "F" },
      ],
    },
  };
  const statuses = { b: "Resolved", d: "Ignored", e: "Resolved" };
  const s = summarize(data, statuses);
  const ids = (f) => filterRecommendations(data, statuses, f).map((r) => r.id);
  assert.deepEqual(ids("critical"), ["a"]);
  assert.equal(ids("critical").length, s.critical);
  assert.deepEqual(ids("high"), ["c"]);
  assert.equal(ids("high").length, s.high);
  assert.deepEqual(ids("resolved"), ["b", "e"]);
  assert.equal(ids("resolved").length, s.resolved);
  assert.deepEqual(ids("all"), ["b", "a", "c", "e", "f"]);
  assert.equal(ids("all").length, s.total);
  assert.deepEqual(filterRecommendations(null, {}, "high"), []);
});
