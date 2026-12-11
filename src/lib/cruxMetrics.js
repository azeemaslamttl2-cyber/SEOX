// Real-user (field) Core Web Vitals: the one place that knows the official thresholds, the CrUX / PSI response shapes
// and the units. Pure (no React, no I/O), shared by the server client, the Speed page and the tests.
//
// FIELD data (Chrome users, CrUX) and LAB data (Lighthouse) are different measurements. Nothing here produces a lab
// value, and nothing replaces a missing field value with a guess: a missing metric is `null`, never 0.

export const CRUX_THRESHOLDS = Object.freeze({
  // Google's published Core Web Vitals bands, assessed at the 75th percentile.
  lcp: { good: 2500, poor: 4000, unit: "ms", label: "Largest Contentful Paint" },
  inp: { good: 200, poor: 500, unit: "ms", label: "Interaction to Next Paint" },
  cls: { good: 0.1, poor: 0.25, unit: "", label: "Cumulative Layout Shift" },
  // Supporting metrics (not Core Web Vitals). Bands are the web.dev guidance for each.
  fcp: { good: 1800, poor: 3000, unit: "ms", label: "First Contentful Paint" },
  ttfb: { good: 800, poor: 1800, unit: "ms", label: "Time to First Byte" },
  fid: { good: 100, poor: 300, unit: "ms", label: "First Input Delay (retired, historical only)" },
});

// Master switch for the real-user (CrUX) screens and the scheduled CrUX refresh. Off until the Chrome UX Report API is enabled
// for the Google key's project; set to true to show everything again. The server code, tables and saved data stay in place.
export const CRUX_ENABLED = true;

export const CORE_METRICS = ["lcp", "inp", "cls"];
export const SUPPORTING_METRICS = ["ttfb", "fcp", "fid"];

// CrUX API metric names -> ours.
export const CRUX_API_METRICS = Object.freeze({
  largest_contentful_paint: "lcp",
  interaction_to_next_paint: "inp",
  cumulative_layout_shift: "cls",
  experimental_time_to_first_byte: "ttfb",
  first_contentful_paint: "fcp",
  first_input_delay: "fid",
});
// PSI loadingExperience metric names -> ours.
export const PSI_METRICS = Object.freeze({
  LARGEST_CONTENTFUL_PAINT_MS: "lcp",
  INTERACTION_TO_NEXT_PAINT: "inp",
  CUMULATIVE_LAYOUT_SHIFT_SCORE: "cls",
  EXPERIMENTAL_TIME_TO_FIRST_BYTE: "ttfb",
  FIRST_CONTENTFUL_PAINT_MS: "fcp",
  FIRST_INPUT_DELAY_MS: "fid",
});

/** "good" | "needs-improvement" | "poor" at the 75th percentile, or null when there is no value (null is not 0). */
export function rateMetric(metric, p75) {
  const t = CRUX_THRESHOLDS[metric];
  if (!t || p75 === null || p75 === undefined || p75 === "" || !Number.isFinite(Number(p75))) return null;
  const v = Number(p75);
  if (v <= t.good) return "good";
  return v <= t.poor ? "needs-improvement" : "poor";
}

const num = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const round = (value, digits) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);

/** Densities of the good / needs-improvement / poor buckets as fractions that sum to ~1, or null if unusable. */
function histogramOf(raw) {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const d = raw.slice(0, 3).map((bin) => num(bin?.density));
  if (d.some((x) => x === null)) return null;
  return { good: d[0], needsImprovement: d[1], poor: d[2] };
}

function metricEntry(metric, p75, histogram, extra = {}) {
  const value = metric === "cls" ? round(p75, 3) : p75 === null ? null : Math.round(p75);
  return { metric, p75: value, unit: CRUX_THRESHOLDS[metric].unit, rating: rateMetric(metric, value), histogram, ...extra };
}

/**
 * Parses the `record` of a CrUX API queryRecord response. Only metrics the API actually returned are present.
 * Units: LCP/INP/FCP/TTFB/FID percentiles are milliseconds (numbers); the CLS percentile is a unitless score that the
 * API returns as a STRING such as "0.05". The percentile is the 75th (p75) value, not an average.
 */
export function parseCruxRecord(record) {
  const out = {};
  const metrics = record?.metrics || {};
  for (const [apiName, key] of Object.entries(CRUX_API_METRICS)) {
    const m = metrics[apiName];
    if (!m) continue;
    const p75 = num(m.percentiles?.p75);
    if (p75 === null) continue; // a metric with no percentile is "not available", never 0
    out[key] = metricEntry(key, p75, histogramOf(m.histogram));
  }
  const cp = record?.collectionPeriod;
  const period = cp?.firstDate && cp?.lastDate
    ? { firstDate: dateOf(cp.firstDate), lastDate: dateOf(cp.lastDate) }
    : null;
  return { metrics: out, collectionPeriod: period };
}

function dateOf(d) {
  if (!d || !d.year) return null;
  return `${String(d.year).padStart(4, "0")}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}

/**
 * Parses PageSpeed Insights `loadingExperience` / `originLoadingExperience`. This is the same CrUX data surfaced by PSI.
 * Unit trap: PSI reports the CLS percentile multiplied by 100 (5 means 0.05), unlike the CrUX API.
 */
export function parsePsiFieldData(experience) {
  const metrics = {};
  for (const [name, key] of Object.entries(PSI_METRICS)) {
    const m = experience?.metrics?.[name];
    const raw = num(m?.percentile);
    if (raw === null) continue;
    const p75 = key === "cls" ? raw / 100 : raw;
    const dist = Array.isArray(m?.distributions) ? m.distributions.slice(0, 3).map((x) => num(x?.proportion)) : [];
    const histogram = dist.length === 3 && dist.every((x) => x !== null) ? { good: dist[0], needsImprovement: dist[1], poor: dist[2] } : null;
    metrics[key] = metricEntry(key, p75, histogram);
  }
  return { metrics, id: experience?.id || null, isOriginFallback: Boolean(experience?.origin_fallback) };
}

/**
 * Core Web Vitals assessment. A page passes only when all THREE of LCP, INP and CLS are good at p75. It is NOT an average
 * of the three. If any of the three is missing the verdict is "unknown" unless a measured one is already poor/needs-improvement.
 */
export function assessCoreWebVitals(metrics) {
  const ratings = CORE_METRICS.map((k) => metrics?.[k]?.rating ?? null);
  if (ratings.includes("poor")) return "failed";
  if (ratings.includes("needs-improvement")) return "failed";
  if (ratings.every((r) => r === "good")) return "passed";
  return "unknown";
}

export const RATING_LABEL = { good: "Good", "needs-improvement": "Needs improvement", poor: "Poor" };

/** "2.4 s" / "180 ms" / "0.05" for display. */
export function formatMetric(metric, p75) {
  if (p75 === null || p75 === undefined || !Number.isFinite(Number(p75))) return "—";
  const v = Number(p75);
  if (metric === "cls") return String(round(v, 3));
  if (v >= 1000 && metric !== "inp") return `${(v / 1000).toFixed(1)} s`;
  return `${Math.round(v)} ms`;
}
