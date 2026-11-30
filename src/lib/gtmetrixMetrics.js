// Metric catalogue shared by the dashboard and exports (mirrors functions/_lib/gtmetrix-normalize.js METRICS).
// Thresholds are Google's published Core Web Vitals / Lighthouse bands, used only as display aids.
// GTmetrix reports no INP; it is intentionally absent rather than approximated from TBT.

export const METRIC_ROWS = [
  { key: "lcp", label: "Largest Contentful Paint", short: "LCP", unit: "ms", good: 2500, poor: 4000, vital: true, help: "Time until the largest visible element is rendered. Good ≤ 2.5 s." },
  { key: "cls", label: "Cumulative Layout Shift", short: "CLS", unit: "", good: 0.1, poor: 0.25, vital: true, help: "How much visible content shifts while loading. Good ≤ 0.1." },
  { key: "fcp", label: "First Contentful Paint", short: "FCP", unit: "ms", good: 1800, poor: 3000, help: "Time until the first text or image appears. Good ≤ 1.8 s." },
  { key: "tbt", label: "Total Blocking Time", short: "TBT", unit: "ms", good: 200, poor: 600, help: "Total time the main thread was blocked. A lab metric; it is not INP. Good ≤ 200 ms." },
  { key: "speedIndex", label: "Speed Index", short: "Speed Index", unit: "ms", good: 3400, poor: 5800, help: "How quickly the page content is visually populated. Good ≤ 3.4 s." },
  { key: "tti", label: "Time to Interactive", short: "TTI", unit: "ms", good: 3800, poor: 7300, help: "Time until the page is reliably interactive. Good ≤ 3.8 s." },
  { key: "ttfb", label: "Time to First Byte", short: "TTFB", unit: "ms", good: 800, poor: 1800, help: "Time until the first byte of the response arrives. Good ≤ 0.8 s." },
  { key: "onload", label: "Onload Time", short: "Onload", unit: "ms", help: "Time until the browser load event fired." },
  { key: "fullyLoaded", label: "Fully Loaded Time", short: "Fully loaded", unit: "ms", help: "Time until network activity stopped." },
  { key: "pageBytes", label: "Total Page Size", short: "Page size", unit: "bytes", help: "Total bytes transferred for the page." },
  { key: "pageRequests", label: "Total Requests", short: "Requests", unit: "count", help: "Number of HTTP requests made while loading the page." },
  { key: "htmlBytes", label: "HTML Size", short: "HTML", unit: "bytes", help: "Size of the main HTML document." },
];

export const metricByKey = Object.fromEntries(METRIC_ROWS.map((m) => [m.key, m]));

export function metricBand(metric, value) {
  if (value === null || value === undefined || metric.good === undefined) return null;
  if (value <= metric.good) return "good";
  if (value <= metric.poor) return "needs-improvement";
  return "poor";
}
