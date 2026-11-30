// The one place that decides whether a speed metric or score is good, needs improvement or poor.
// Pure (no React): used by the Speed page, the result builder and the Jira findings.
// Thresholds come from the shared metric catalogue (Lighthouse / Core Web Vitals bands, mobile).
import { metricBand, metricByKey } from "./gtmetrixMetrics.js";

const CATALOG_KEY = { LCP: "lcp", FCP: "fcp", CLS: "cls", TBT: "tbt", SI: "speedIndex", TTFB: "ttfb" };

export const STATUS_META = Object.freeze({
  good: { label: "Good", color: "#10b981" },
  "needs-improvement": { label: "Needs improvement", color: "#f59e0b" },
  poor: { label: "Poor", color: "#f43f5e" },
});
export const UNMEASURED = Object.freeze({ label: "Not measured", color: "#cbd0dd" });

/** "2.6 s" -> 2600, "1,150 ms" -> 1150, "Root document took 190 ms" -> 190, "0.007" -> 0.007, "--" -> null. */
export function parseMetricValue(display) {
  const match = /(\d[\d,]*(?:\.\d+)?)\s*(ms|s)?(?![\w])/i.exec(String(display ?? ""));
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return match[2]?.toLowerCase() === "s" ? value * 1000 : value;
}

/**
 * Status of one Core Web Vitals entry ({ metric, value, numericValue?, source? }), or null when it was not
 * measured. Derived from the value every time, so reports saved earlier are coloured correctly too.
 */
export function speedMetricStatus(entry, { estimated = false } = {}) {
  const metric = metricByKey[CATALOG_KEY[entry?.metric]];
  if (!metric) return null;
  // Without a PageSpeed result the TTFB slot holds our own page-load timing, which is not a TTFB.
  if (entry.metric === "TTFB" && (estimated || entry.source === "crawl")) return null;
  const value = Number.isFinite(entry.numericValue) ? entry.numericValue : parseMetricValue(entry.value);
  return metricBand(metric, value);
}

/** Lighthouse's TTFB text is a sentence ("Root document took 190 ms"); show just the time. */
export function speedMetricDisplay(entry) {
  const text = String(entry?.value ?? "--");
  if (entry?.metric !== "TTFB") return text;
  const value = parseMetricValue(text);
  return value === null ? text : `${Math.round(value).toLocaleString("en-US")} ms`;
}

/** Overall Lighthouse score bands: 90-100 good, 50-89 needs improvement, 0-49 poor. */
export function scoreBand(score) {
  if (score >= 90) return "good";
  return score >= 50 ? "needs-improvement" : "poor";
}
