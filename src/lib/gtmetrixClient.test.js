import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { readGtmetrixCache, writeGtmetrixCache, clearGtmetrixCache, slimDashboard, GTMETRIX_CACHE_TTL_MS } from "./gtmetrixCache.js";
import { formatBytes, formatMs, formatMetric, formatDelta, gradeTone, scoreTone, shortUrl } from "./gtmetrixFormat.js";
import { METRIC_ROWS, metricBand } from "./gtmetrixMetrics.js";
import { buildExportModel, buildXlsxBytes } from "./gtmetrixExport.js";

function installStorage() {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
  return map;
}

const DASH = {
  settings: { connected: true, account: { apiCredits: 5 }, apiKey: "SHOULD-NEVER-BE-CACHED" },
  latest: { id: 4, url: "https://example.com/", grade: "B", gtmetrixScore: 85, performanceScore: 78, structureScore: 91, metrics: { lcp: 3100 }, summary: { metrics: {} }, resources: { rows: [] }, config: {}, reportCreated: "2025-01-01T00:00:00Z", createdAt: "2025-01-01T00:00:00Z", notes: { aiSummary: { text: "long text" } } },
  history: Array.from({ length: 80 }, (_, i) => ({ id: i, date: "2025-01-01", grade: "B" })),
  recommendations: Array.from({ length: 60 }, (_, i) => ({ id: i, title: `r${i}`, description: "d".repeat(900), evidence: { displayValue: "x", items: [{ url: "https://e.com" }] } })),
  tests: [], inFlight: null, insights: [{ id: "a" }],
};

test("cache: slim payload only - no settings/key, no raw evidence, bounded sizes", () => {
  const slim = slimDashboard(DASH);
  assert.ok(!JSON.stringify(slim).includes("SHOULD-NEVER-BE-CACHED"));
  assert.equal("settings" in slim, false);
  assert.equal(slim.history.length, 50);
  assert.equal(slim.recommendations.length, 25);
  assert.equal(slim.recommendations[0].description.length, 300);
  assert.deepEqual(slim.recommendations[0].evidence.items, []);
  assert.equal(slim.latest.notes, null);
  assert.equal(slimDashboard(null), null);
});

test("cache: written per user and project, read back, expires, isolated, clearable", () => {
  const map = installStorage();
  writeGtmetrixCache("u1", "p1", DASH);
  assert.equal([...map.keys()].length, 1);
  assert.match([...map.keys()][0], /^gtmetrix_cache_v1_u1_p1$/);

  const hit = readGtmetrixCache("u1", "p1");
  assert.equal(hit.data.latest.grade, "B");
  assert.equal(hit.expired, false);
  assert.equal(readGtmetrixCache("u2", "p1"), null, "another user must not read it");
  assert.equal(readGtmetrixCache("u1", "p2"), null, "another project must not read it");

  // expiry
  const key = [...map.keys()][0];
  const stored = JSON.parse(map.get(key));
  stored.fetchedAt = Date.now() - GTMETRIX_CACHE_TTL_MS - 1000;
  map.set(key, JSON.stringify(stored));
  assert.equal(readGtmetrixCache("u1", "p1").expired, true);

  // a cached entry that claims to belong to someone else is rejected
  stored.userId = "intruder"; stored.fetchedAt = Date.now();
  map.set(key, JSON.stringify(stored));
  assert.equal(readGtmetrixCache("u1", "p1"), null);

  writeGtmetrixCache("u1", "p1", DASH);
  writeGtmetrixCache("u1", "p3", DASH);
  writeGtmetrixCache("u2", "p1", DASH);
  clearGtmetrixCache("u1", "p1");
  assert.equal(readGtmetrixCache("u1", "p1"), null);
  assert.ok(readGtmetrixCache("u1", "p3"));
  clearGtmetrixCache("u1");
  assert.equal(readGtmetrixCache("u1", "p3"), null);
  assert.ok(readGtmetrixCache("u2", "p1"), "clearing one user leaves others alone");
});

test("cache: corrupted, wrong-version or unavailable storage never throws", () => {
  const map = installStorage();
  map.set("gtmetrix_cache_v1_u1_p1", "{not json");
  assert.equal(readGtmetrixCache("u1", "p1"), null);
  assert.equal(map.has("gtmetrix_cache_v1_u1_p1"), false, "corrupted entry is dropped");
  map.set("gtmetrix_cache_v1_u1_p1", JSON.stringify({ version: 99, userId: "u1", projectId: "p1", fetchedAt: Date.now(), data: {} }));
  assert.equal(readGtmetrixCache("u1", "p1"), null);

  globalThis.localStorage = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); }, removeItem() { throw new Error("denied"); }, key() { return null; }, length: 0 };
  assert.equal(readGtmetrixCache("u1", "p1"), null);
  assert.doesNotThrow(() => writeGtmetrixCache("u1", "p1", DASH));
  assert.doesNotThrow(() => clearGtmetrixCache("u1"));
  assert.equal(readGtmetrixCache("", "p1"), null);
});

test("format: units, nulls are dashes, deltas carry sign and percent", () => {
  assert.equal(formatBytes(null), "—");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048000), "1.95 MB");
  assert.equal(formatMs(null), "—");
  assert.equal(formatMs(850), "850 ms");
  assert.equal(formatMs(3100), "3.10 s");
  assert.equal(formatMetric(0.05, ""), "0.05");
  assert.equal(formatMetric(64, "count"), "64");
  assert.equal(formatMetric(undefined, "ms"), "—");
  assert.equal(formatDelta({ delta: -1000, percent: -33.3, unit: "ms" }), "-1.00 s (-33.3%)");
  assert.equal(formatDelta({ delta: null }), "—");
  assert.equal(gradeTone("a"), "#10b981");
  assert.equal(gradeTone(null), "#94a3b8");
  assert.equal(scoreTone(95), "#10b981");
  assert.equal(scoreTone(null), "#94a3b8");
  assert.equal(shortUrl("x".repeat(100), 10).length, 10);
});

test("metrics: Core Web Vitals bands match Google thresholds, INP is not invented", () => {
  const lcp = METRIC_ROWS.find((m) => m.key === "lcp");
  assert.equal(metricBand(lcp, 2400), "good");
  assert.equal(metricBand(lcp, 3000), "needs-improvement");
  assert.equal(metricBand(lcp, 4500), "poor");
  assert.equal(metricBand(lcp, null), null);
  assert.equal(metricBand(METRIC_ROWS.find((m) => m.key === "pageBytes"), 999), null);
  assert.ok(!METRIC_ROWS.some((m) => /inp/i.test(m.key)));
});

const BUNDLE = {
  report: { id: 4, url: "https://example.com/", gtReportId: "rep1", grade: "B", gtmetrixScore: 85, performanceScore: 78, structureScore: 91, reportCreated: "2025-01-01T00:00:00Z", createdAt: "2025-01-01T00:00:00Z", config: { location: 2, browser: 3 }, metrics: { lcp: 3100, cls: 0.05, tti: null }, summary: { metrics: { lcp: { status: "needs-improvement" } } }, resources: { rows: [{ label: "Images", count: 20, transferred: 1000, uncompressed: 2000 }] } },
  recommendations: [{ title: 'Use <b>next-gen</b> & "modern" formats', category: "load-opportunities", severity: "high", displayValue: "300 KiB", resourceUrl: "https://e.com/a.png", savingsMs: 450, savingsBytes: 307200, description: "desc" }],
  waterfall: { rows: [{ url: "https://example.com/", resourceType: "document", method: "GET", status: 200, startMs: 0, durationMs: 320, sizeBytes: 51200, transferBytes: 12000 }] },
};

test("export model: metrics keep null as empty (not zero), comparison sheet only when provided", () => {
  const model = buildExportModel({ bundle: BUNDLE, history: [{ date: "2025-01-01", grade: "B", gtmetrixScore: 85, performanceScore: 78, structureScore: 91, lcp: 3100, tbt: 700, cls: 0.05, pageBytes: 2048000, pageRequests: 64 }] });
  const metrics = model.sheets.find((s) => s.name === "Metrics");
  assert.equal(metrics.rows.find((r) => r[0] === "Time to Interactive")[1], "");
  assert.equal(metrics.rows.find((r) => r[0] === "Largest Contentful Paint")[1], 3100);
  assert.ok(!model.sheets.some((s) => s.name === "Comparison"));
  const withCmp = buildExportModel({ bundle: BUNDLE, comparison: { rows: [{ label: "LCP", before: 4000, after: 3100, delta: -900, percent: -22.5, verdict: "better" }] } });
  assert.ok(withCmp.sheets.some((s) => s.name === "Comparison"));
  assert.throws(() => buildExportModel({ bundle: {} }), /no saved report/);
});

test("xlsx: a valid OOXML package with every sheet, escaped text and numeric cells", () => {
  const model = buildExportModel({ bundle: BUNDLE, history: [] });
  const files = unzipSync(buildXlsxBytes(model));
  for (const name of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels"]) assert.ok(files[name], name);
  const workbook = strFromU8(files["xl/workbook.xml"]);
  for (const sheet of model.sheets) assert.ok(workbook.includes(`name="${sheet.name}"`), sheet.name);
  const sheetFiles = Object.keys(files).filter((f) => f.startsWith("xl/worksheets/"));
  assert.equal(sheetFiles.length, model.sheets.length);
  const recIndex = model.sheets.findIndex((s) => s.name === "Recommendations") + 1;
  const rec = strFromU8(files[`xl/worksheets/sheet${recIndex}.xml`]);
  assert.match(rec, /&lt;b&gt;next-gen&lt;\/b&gt; &amp; &quot;modern&quot;/);
  assert.match(rec, /<c r="F2"><v>450<\/v><\/c>/);
  assert.doesNotMatch(rec, /<b>next-gen/);
  const metricsIdx = model.sheets.findIndex((s) => s.name === "Metrics") + 1;
  assert.match(strFromU8(files[`xl/worksheets/sheet${metricsIdx}.xml`]), /<c r="B2"><v>3100<\/v><\/c>/);
});

import { progressFor, formatElapsed, PROGRESS_STEPS } from "./gtmetrixProgress.js";

test("progress: bounded, increases within a step, never exceeds the next step, steps cover every state", () => {
  assert.equal(progressFor("pending", 0), 6);
  assert.ok(progressFor("queued", 0) >= 10 && progressFor("queued", 1000) < 25);
  assert.ok(progressFor("started", 0) >= 28 && progressFor("started", 1000) < 87);
  assert.ok(progressFor("started", 10) < progressFor("started", 30), "fills over time");
  assert.ok(progressFor("started", 5) > progressFor("queued", 1000), "analysing is always ahead of queued");
  assert.ok(progressFor("saving", 0) > progressFor("started", 100000));
  assert.equal(progressFor("saving", 0), progressFor("completed", 0));
  assert.equal(progressFor("weird", 5), 6);
  assert.ok(progressFor("started", -5) >= 28, "negative elapsed (clock skew) is clamped");
  for (const s of ["pending", "queued", "started", "saving", "completed"]) assert.ok(PROGRESS_STEPS.some((st) => st.states.includes(s)), s);
  assert.equal(formatElapsed(5), "5s");
  assert.equal(formatElapsed(65), "1m 05s");
});

test("export model: Security sheets appear when the report has a security analysis and are omitted when it has none", () => {
  const security = { source: "har", pageUrl: "https://example.com/", requests: 3, counts: { pass: 1, warn: 1, fail: 0, info: 0 }, note: "n",
    checks: [{ id: "hsts", label: "HSTS", status: "warn", detail: "Missing", fix: "Add it" }, { id: "https", label: "HTTPS", status: "pass", detail: "ok" }],
    headers: [{ name: "strict-transport-security", value: null }, { name: "server", value: "cloudflare" }], cookies: [], protocols: [], thirdPartyHosts: [] };
  const withSec = buildExportModel({ bundle: { ...BUNDLE, report: { ...BUNDLE.report, summary: { ...BUNDLE.report.summary, security } } } });
  const s = withSec.sheets.find((x) => x.name === "Security");
  assert.deepEqual(s.rows[0], ["HSTS", "warn", "Missing", "Add it"]);
  assert.deepEqual(s.rows[1], ["HTTPS", "pass", "ok", ""]);
  assert.deepEqual(withSec.sheets.find((x) => x.name === "Security headers").rows, [["strict-transport-security", "Not set"], ["server", "cloudflare"]]);
  const files = unzipSync(buildXlsxBytes(withSec));
  assert.ok(strFromU8(files["xl/workbook.xml"]).includes('name="Security"'));
  const without = buildExportModel({ bundle: BUNDLE });
  assert.ok(!without.sheets.some((x) => x.name === "Security" || x.name === "Security headers"));
});
