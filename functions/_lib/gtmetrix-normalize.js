// Pure normalisation of GTmetrix report data. No network, no DB.
//
// Inputs are exactly what GTmetrix returns: the report resource (attributes + links), the optional resource summary,
// the Lighthouse JSON and the HAR. Every field is read defensively and nothing is invented: a value GTmetrix did not
// send is null and listed in `missing`, so the UI can say "not provided" instead of showing a made-up number.

import { normalizeSecurity, securityRecommendations } from './gtmetrix-security.js';

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const text = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Metric catalogue. `attr` is the documented report attribute name. Thresholds are Google's published Core Web Vitals /
 * Lighthouse bands (web.dev); they are display aids and are labelled as such. GTmetrix reports no INP, so none is invented.
 */
export const METRICS = [
  { key: 'lcp', attr: 'largest_contentful_paint', label: 'Largest Contentful Paint', short: 'LCP', unit: 'ms', good: 2500, poor: 4000, vital: true },
  { key: 'cls', attr: 'cumulative_layout_shift', label: 'Cumulative Layout Shift', short: 'CLS', unit: '', good: 0.1, poor: 0.25, vital: true },
  { key: 'fcp', attr: 'first_contentful_paint', label: 'First Contentful Paint', short: 'FCP', unit: 'ms', good: 1800, poor: 3000 },
  { key: 'tbt', attr: 'total_blocking_time', label: 'Total Blocking Time', short: 'TBT', unit: 'ms', good: 200, poor: 600 },
  { key: 'speedIndex', attr: 'speed_index', label: 'Speed Index', short: 'SI', unit: 'ms', good: 3400, poor: 5800 },
  { key: 'tti', attr: 'time_to_interactive', label: 'Time to Interactive', short: 'TTI', unit: 'ms', good: 3800, poor: 7300 },
  { key: 'ttfb', attr: 'time_to_first_byte', label: 'Time to First Byte', short: 'TTFB', unit: 'ms', good: 800, poor: 1800 },
  { key: 'onload', attr: 'onload_time', label: 'Onload Time', short: 'Onload', unit: 'ms' },
  { key: 'fullyLoaded', attr: 'fully_loaded_time', label: 'Fully Loaded Time', short: 'Fully loaded', unit: 'ms' },
  { key: 'pageBytes', attr: 'page_bytes', label: 'Total Page Size', short: 'Page size', unit: 'bytes' },
  { key: 'pageRequests', attr: 'page_requests', label: 'Total Requests', short: 'Requests', unit: 'count' },
  { key: 'htmlBytes', attr: 'html_bytes', label: 'HTML Size', short: 'HTML', unit: 'bytes' },
];

export function metricStatus(metric, value) {
  if (value === null || metric.good === undefined) return null;
  if (value <= metric.good) return 'good';
  if (value <= metric.poor) return 'needs-improvement';
  return 'poor';
}

/** GTmetrix documents scores as 0-100; a fractional 0-1 value is scaled so the UI never mixes scales. */
function score(v) {
  const n = num(v);
  if (n === null) return null;
  return n <= 1 && !Number.isInteger(n) ? Math.round(n * 1000) / 10 : n;
}

export function normalizeSummary(report) {
  const a = report?.attributes || {};
  const metrics = {};
  const missing = [];
  for (const m of METRICS) {
    const value = num(a[m.attr]);
    metrics[m.key] = { value, unit: m.unit, status: metricStatus(m, value) };
    if (value === null) missing.push(m.attr);
  }
  const summary = {
    grade: text(a.gtmetrix_grade, 4) || null,
    gtmetrixScore: score(a.gtmetrix_score),
    performanceScore: score(a.performance_score),
    structureScore: score(a.structure_score),
    metrics,
    reportCreated: a.created || null,
    expires: a.expires || null,
  };
  for (const k of ['gtmetrix_grade', 'performance_score', 'structure_score']) if (a[k] === undefined || a[k] === null) missing.push(k);
  return { summary, missing };
}

export function normalizeConfig(report) {
  const a = report?.attributes || {};
  return {
    url: text(a.url, 2000) || null,
    location: a.location ?? null,
    browser: a.browser ?? null,
    source: a.source ?? null,
    page: a.page ?? null,
    testId: a.test ?? null,
    pageTags: Array.isArray(a.page_tags) ? a.page_tags : [],
  };
}

/** Resource summary: { document, font, image, media, script, stylesheet, other } each { label, count, size_transferred, size_uncompressed }. */
export function normalizeResourceSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const rows = [];
  for (const [type, v] of Object.entries(summary)) {
    if (!v || typeof v !== 'object') continue;
    rows.push({ type, label: text(v.label, 60) || type, count: num(v.count), transferred: num(v.size_transferred), uncompressed: num(v.size_uncompressed) });
  }
  return rows.length ? rows : null;
}

// ------------------------------------------------------------------ Lighthouse audits -> recommendations

const MAX_RECOMMENDATIONS = 200;

function severityFor(score) {
  if (score === null) return 'info';
  if (score < 0.5) return 'high';
  if (score < 0.9) return 'medium';
  return 'low';
}

/** Lighthouse descriptions are markdown with [Learn more](url) links: keep the sentence, drop the link syntax. */
function plainDescription(value) {
  return text(String(value || '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'), 1500);
}

function evidenceFrom(audit) {
  const details = audit?.details;
  const items = Array.isArray(details?.items) ? details.items : [];
  const evidence = { displayValue: text(audit?.displayValue, 300) || null, items: [] };
  if (num(details?.overallSavingsMs) !== null) evidence.overallSavingsMs = num(details.overallSavingsMs);
  if (num(details?.overallSavingsBytes) !== null) evidence.overallSavingsBytes = num(details.overallSavingsBytes);
  for (const item of items.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const entry = {};
    for (const k of ['url', 'node', 'source', 'label', 'groupLabel', 'totalBytes', 'wastedBytes', 'wastedMs', 'duration', 'transferSize', 'resourceSize']) {
      const v = item[k];
      if (typeof v === 'string') entry[k] = v.slice(0, 400);
      else if (typeof v === 'number' && Number.isFinite(v)) entry[k] = v;
      else if (k === 'node' && v && typeof v === 'object' && typeof v.snippet === 'string') entry[k] = v.snippet.slice(0, 300);
    }
    if (Object.keys(entry).length) evidence.items.push(entry);
  }
  return evidence;
}

/**
 * Audits that did not fully pass (score < 0.9), plus informative audits that carry measurable savings. Passed and
 * not-applicable audits are not recommendations. Severity is derived from the audit's own score and labelled as such by
 * the UI; GTmetrix/Lighthouse supply no separate severity field.
 */
export function normalizeRecommendations(lighthouse) {
  const audits = lighthouse?.audits && typeof lighthouse.audits === 'object' ? lighthouse.audits : null;
  if (!audits) return [];

  const groupOf = new Map();
  for (const category of Object.values(lighthouse.categories || {})) {
    for (const ref of Array.isArray(category?.auditRefs) ? category.auditRefs : []) {
      if (ref?.id && !groupOf.has(ref.id)) groupOf.set(ref.id, { category: text(category.title, 80), group: text(ref.group, 60) });
    }
  }

  const out = [];
  for (const [id, audit] of Object.entries(audits)) {
    if (!audit || typeof audit !== 'object') continue;
    const mode = audit.scoreDisplayMode;
    if (mode === 'notApplicable' || mode === 'manual' || mode === 'error') continue;
    const s = num(audit.score);
    const savingsMs = num(audit.details?.overallSavingsMs);
    const savingsBytes = num(audit.details?.overallSavingsBytes);
    const failing = s !== null && s < 0.9;
    const informativeSavings = mode === 'informative' && ((savingsMs || 0) > 0 || (savingsBytes || 0) > 0);
    if (!failing && !informativeSavings) continue;

    const evidence = evidenceFrom(audit);
    const meta = groupOf.get(id) || {};
    out.push({
      auditId: id.slice(0, 120),
      title: text(audit.title, 500) || id,
      description: plainDescription(audit.description),
      category: meta.group || meta.category || 'Other',
      severity: failing ? severityFor(s) : 'info',
      score: s,
      displayValue: evidence.displayValue,
      resourceUrl: evidence.items.find((i) => i.url)?.url || null,
      savingsMs,
      savingsBytes,
      evidence,
    });
  }

  const rank = { high: 0, medium: 1, low: 2, info: 3 };
  out.sort((a, b) => rank[a.severity] - rank[b.severity]
    || (b.savingsMs || 0) - (a.savingsMs || 0)
    || (b.savingsBytes || 0) - (a.savingsBytes || 0));
  return out.slice(0, MAX_RECOMMENDATIONS);
}

// ------------------------------------------------------------------ HAR -> waterfall

const MAX_WATERFALL = 500;

function typeFromMime(mime = '', url = '') {
  const m = String(mime).toLowerCase();
  if (m.includes('html')) return 'document';
  if (m.includes('css')) return 'stylesheet';
  if (m.includes('javascript') || m.includes('ecmascript')) return 'script';
  if (m.startsWith('image/')) return 'image';
  if (m.includes('font') || /\.(woff2?|ttf|otf)(\?|$)/i.test(url)) return 'font';
  if (m.startsWith('video/') || m.startsWith('audio/')) return 'media';
  return 'other';
}

const timingValue = (v) => (num(v) !== null && num(v) >= 0 ? num(v) : null);

/** HAR 1.2 entries -> waterfall rows. Chrome's `_resourceType` / `_initiator` / `_transferSize` extensions are used when present. */
export function normalizeWaterfall(har) {
  const entries = Array.isArray(har?.log?.entries) ? har.log.entries : [];
  if (!entries.length) return [];
  const first = Date.parse(entries[0]?.startedDateTime || '');
  const rows = [];
  entries.slice(0, MAX_WATERFALL).forEach((e, i) => {
    const url = text(e?.request?.url, 2000);
    if (!url) return;
    const started = Date.parse(e?.startedDateTime || '');
    const t = e?.timings || {};
    const mime = e?.response?.content?.mimeType || '';
    const chromeType = typeof e?._resourceType === 'string' ? e._resourceType.toLowerCase() : '';
    const mapped = { document: 'document', stylesheet: 'stylesheet', script: 'script', image: 'image', font: 'font', media: 'media' }[chromeType];
    const transfer = num(e?.response?._transferSize) ?? (num(e?.response?.bodySize) !== null && num(e.response.bodySize) >= 0 ? num(e.response.bodySize) : null);
    const initiator = e?._initiator;
    rows.push({
      seq: i,
      url,
      method: text(e?.request?.method, 10) || null,
      status: num(e?.response?.status),
      resourceType: mapped || typeFromMime(mime, url),
      mimeType: text(mime, 100) || null,
      startMs: Number.isFinite(started) && Number.isFinite(first) ? Math.max(0, started - first) : null,
      durationMs: num(e?.time),
      sizeBytes: num(e?.response?.content?.size),
      transferBytes: transfer,
      timings: {
        blocked: timingValue(t.blocked), dns: timingValue(t.dns), connect: timingValue(t.connect), ssl: timingValue(t.ssl),
        send: timingValue(t.send), wait: timingValue(t.wait), receive: timingValue(t.receive),
      },
      initiator: text(initiator?.url || initiator?.type, 2000) || null,
    });
  });
  return rows;
}

/** Fallback when GTmetrix' resource summary is unavailable: the same breakdown, derived from the HAR rows. */
export function resourceSummaryFromWaterfall(rows) {
  if (!rows?.length) return null;
  const labels = { document: 'HTML', font: 'Fonts', image: 'Images', media: 'Videos', script: 'JavaScript', stylesheet: 'CSS Stylesheets', other: 'Other' };
  const acc = {};
  for (const r of rows) {
    const k = labels[r.resourceType] ? r.resourceType : 'other';
    acc[k] ||= { type: k, label: labels[k], count: 0, transferred: 0, uncompressed: 0 };
    acc[k].count += 1;
    acc[k].transferred += r.transferBytes || 0;
    acc[k].uncompressed += r.sizeBytes || 0;
  }
  return Object.values(acc);
}

/** How many audits Lighthouse actually scored, and how many passed, so "no recommendations" can be explained honestly. */
export function auditCounts(lighthouse) {
  const audits = lighthouse?.audits && typeof lighthouse.audits === 'object' ? Object.values(lighthouse.audits) : [];
  const scored = audits.filter((a) => a && typeof a === 'object' && a.scoreDisplayMode !== 'notApplicable' && a.scoreDisplayMode !== 'manual' && a.scoreDisplayMode !== 'error' && num(a.score) !== null);
  return { evaluated: scored.length, passed: scored.filter((a) => num(a.score) >= 0.9).length, total: audits.length };
}

/** Everything the service persists for one report. */
export function normalizeReport({ report, resourceSummary, lighthouse, har }) {
  const { summary, missing } = normalizeSummary(report);
  const waterfall = normalizeWaterfall(har);
  const fromGtmetrix = normalizeResourceSummary(resourceSummary);
  const resources = fromGtmetrix || resourceSummaryFromWaterfall(waterfall);
  // GTmetrix's Lighthouse run is performance-only (no security audits); security observations come from the HAR.
  const security = normalizeSecurity(har);
  summary.security = security;
  const rank = { high: 0, medium: 1, low: 2, info: 3 };
  const recommendations = [...normalizeRecommendations(lighthouse), ...securityRecommendations(security)]
    .sort((a, b) => rank[a.severity] - rank[b.severity] || (b.savingsMs || 0) - (a.savingsMs || 0) || (b.savingsBytes || 0) - (a.savingsBytes || 0));
  const notes = { missingAttributes: missing };
  if (!lighthouse) notes.lighthouse = 'not available';
  else notes.lighthouseAudits = auditCounts(lighthouse);
  if (!har) { notes.har = 'not available'; notes.security = 'needs the HAR file, which GTmetrix did not provide'; }
  if (!fromGtmetrix) notes.resourceSummary = resources ? 'derived from the HAR' : 'not available';
  return {
    summary,
    config: normalizeConfig(report),
    resources,
    resourcesSource: fromGtmetrix ? 'gtmetrix' : resources ? 'har' : null,
    recommendations,
    waterfall,
    security,
    notes,
  };
}
