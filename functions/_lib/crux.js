// Google Chrome UX Report (CrUX) API client: real-user (field) Core Web Vitals.
//   POST https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=...        current 28-day record
//   POST https://chromeuxreport.googleapis.com/v1/records:queryHistoryRecord?key=... weekly p75 history
// Free, 150 queries/minute per Cloud project. The key is the app's Google Cloud API key (setting `pagespeed_api_key`), and the
// "Chrome UX Report API" must be enabled for that project. The key never leaves this module: every error text is scrubbed.
import { googleFetch } from "./google-fetch.js";
import {
  CRUX_API_METRICS,
  CORE_METRICS,
  assessCoreWebVitals,
  parseCruxRecord,
} from "../../src/lib/cruxMetrics.js";

const BASE = "https://chromeuxreport.googleapis.com/v1/records";
export const FORM_FACTORS = Object.freeze({ mobile: "PHONE", desktop: "DESKTOP" });
// FID is retired by Google (replaced by INP), so it is not requested.
const METRIC_NAMES = Object.keys(CRUX_API_METRICS).filter((m) => m !== "first_input_delay");

// Saved in the snapshot's `source` column, so a cached record keeps its label without a schema change.
export const ALL_DEVICES_SOURCE = "CrUX API (all devices)";

const scrub = (text, key) => {
  let s = String(text ?? "");
  if (key) s = s.split(key).join("[redacted]");
  return s.replace(/([?&]|\b)key=[^&\s"')]+/gi, "$1key=[redacted]").slice(0, 300);
};

/**
 * Status vocabulary (never a fabricated value):
 *  ok            a record with at least one real metric
 *  no_data       Google has no record for that URL/origin and form factor (not enough Chrome traffic)
 *  not_configured no API key
 *  api_not_enabled / invalid_key  the key cannot call the CrUX API
 *  quota_exceeded HTTP 429
 *  error         timeout or another failure
 */
export async function queryCrux({ apiKey, target, formFactor, history = false, fetchImpl = googleFetch, timeoutMs = 20000 }) {
  if (!apiKey) return { status: "not_configured", message: "Google API key is not configured (Settings > General, PageSpeed API key)." };
  const body = { ...target, formFactor, metrics: history ? METRIC_NAMES.filter((m) => ["largest_contentful_paint", "interaction_to_next_paint", "cumulative_layout_shift"].includes(m)) : METRIC_NAMES };
  if (history) body.collectionPeriodCount = 25;
  let response;
  try {
    response = await fetchImpl(`${BASE}:${history ? "queryHistoryRecord" : "queryRecord"}?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    }, { timeoutMs, retries: 0, label: "CrUX API" });
  } catch (error) {
    const timeout = error?.name === "AbortError" || error?.name === "TimeoutError" || /timed? ?out/i.test(String(error?.message));
    return { status: "error", message: timeout ? "The Chrome UX Report API timed out." : scrub(error?.message || "The Chrome UX Report API could not be reached.", apiKey) };
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return { status: "ok", data };
  const reason = String(data?.error?.message || "");
  if (response.status === 404) return { status: "no_data", message: "Google has no Chrome user data for this address and device type (not enough real-user traffic)." };
  if (response.status === 429) return { status: "quota_exceeded", message: "The Chrome UX Report API quota was exceeded. Saved results are shown; try again later." };
  if (response.status === 403 || /has not been used|is disabled|not enabled|accessNotConfigured/i.test(reason)) {
    return { status: "api_not_enabled", message: "The Google API key cannot use the Chrome UX Report API. Enable \"Chrome UX Report API\" for the key's Google Cloud project." };
  }
  if (response.status === 400 && /API key/i.test(reason)) return { status: "invalid_key", message: "The Google API key was rejected." };
  return { status: "error", message: scrub(reason || `Chrome UX Report API returned HTTP ${response.status}`, apiKey) };
}

/** Weekly p75 series (up to 25 periods) for LCP / INP / CLS. CLS values arrive as strings. */
export function parseCruxHistory(data) {
  const record = data?.record || {};
  const periods = (record.collectionPeriods || []).map((p) => {
    const d = p?.lastDate;
    return d?.year ? `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}` : null;
  });
  const series = {};
  for (const key of CORE_METRICS) {
    const apiName = Object.keys(CRUX_API_METRICS).find((k) => CRUX_API_METRICS[k] === key);
    const p75s = record.metrics?.[apiName]?.percentilesTimeseries?.p75s;
    if (!Array.isArray(p75s)) continue;
    series[key] = p75s.map((v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v)));
  }
  return { periods, series };
}

/**
 * Real-user vitals for one form factor. Tries the page URL first; if Google has no URL-level record it uses the origin and
 * says so (`level: "origin"`, `fallbackFromUrl: true`). Origin figures are never presented as the page's own.
 */
export async function fetchFormFactor(args) {
  const device = await lookupRecord(args);
  const hasSpeed = (r) => Boolean(r.metrics?.lcp || r.metrics?.inp);
  if (device.status === "ok" ? hasSpeed(device) : device.status !== "no_data") return device;
  // A quieter site can be under Google's traffic threshold per device but over it for all devices together. That record
  // replaces the device one as a whole (never mixed metric by metric) and is flagged so the screen can say so.
  const combined = await lookupRecord({ ...args, formFactor: undefined });
  if (combined.status !== "ok" || !hasSpeed(combined)) return device;
  return { ...combined, formFactor: args.formFactor, allDevices: true, source: ALL_DEVICES_SOURCE };
}

async function lookupRecord({ apiKey, url, origin, formFactor, withHistory = true, fetchImpl }) {
  const attempts = [];
  if (url) attempts.push({ level: "url", target: { url } });
  if (origin) attempts.push({ level: "origin", target: { origin } });
  let last = { status: "no_data", message: "No address to look up." };
  let urlNoData = false;
  for (const attempt of attempts) {
    const res = await queryCrux({ apiKey, target: attempt.target, formFactor, fetchImpl });
    if (res.status === "no_data" && attempt.level === "url") { urlNoData = true; last = res; continue; }
    if (res.status !== "ok") return { ...res, level: attempt.level, requested: { url: url || null, origin: origin || null }, formFactor };
    const parsed = parseCruxRecord(res.data?.record);
    if (!Object.keys(parsed.metrics).length) {
      last = { status: "no_data", message: "Google returned a record without usable metrics.", level: attempt.level };
      continue;
    }
    let trend = null;
    if (withHistory) {
      const h = await queryCrux({ apiKey, target: attempt.target, formFactor, history: true, fetchImpl });
      if (h.status === "ok") trend = parseCruxHistory(h.data);
    }
    return {
      status: "ok",
      level: attempt.level,
      fallbackFromUrl: attempt.level === "origin" && urlNoData,
      requested: { url: url || null, origin: origin || null },
      resolved: res.data?.record?.key || attempt.target,
      formFactor,
      metrics: parsed.metrics,
      collectionPeriod: parsed.collectionPeriod,
      assessment: assessCoreWebVitals(parsed.metrics),
      trend,
      source: "CrUX API",
    };
  }
  return { ...last, level: attempts.at(-1)?.level || null, requested: { url: url || null, origin: origin || null }, formFactor };
}

/** Mobile and desktop are always fetched and kept separate. */
export async function fetchCruxVitals({ apiKey, url, origin, withHistory = true, fetchImpl }) {
  const [mobile, desktop] = await Promise.all(
    Object.values(FORM_FACTORS).map((formFactor) => fetchFormFactor({ apiKey, url, origin, formFactor, withHistory, fetchImpl }))
  );
  return { mobile, desktop };
}
