// Compact, size-capped summaries of what the Off-Page tools did, saved per project so AI Suggestions can analyse them.
// Pure functions (no React, no network). Nothing is invented: every figure is counted from the tool's own state, and
// secrets (the IndexNow key) are reduced to a yes/no.

const MAX_SAMPLE_ROWS = 60;
const MAX_URL_SAMPLE = 30;
const clip = (value, max) => String(value ?? "").slice(0, max);
const nowIso = () => new Date().toISOString();

function countBy(items, keyFn) {
  const out = {};
  for (const item of items) {
    const key = keyFn(item);
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

function topEntries(counts, limit) {
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, limit));
}

const drBucket = (dr) => (dr < 20 ? "0-19" : dr < 40 ? "20-39" : dr < 60 ? "40-59" : "60+");
const tldOf = (domain) => {
  const parts = String(domain || "").toLowerCase().split(".");
  return parts.length > 1 ? parts[parts.length - 1] : "unknown";
};

/**
 * Backlink Cleaner: totals, the issue breakdown the tool computed, TLD and DR distributions, and a sample of the
 * flagged rows (lowest authority first). `rows` are the tool's classified rows.
 */
export function buildBacklinkCleanerSnapshot(rows, sourceLabel = "", at = nowIso()) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return null;
  const flagged = list.filter((r) => r.issues !== "Clean");
  const sample = [...flagged].sort((a, b) => (a.dr || 0) - (b.dr || 0)).slice(0, MAX_SAMPLE_ROWS);
  const avgDr = Math.round(list.reduce((sum, r) => sum + (Number(r.dr) || 0), 0) / list.length);
  return {
    analyzedAt: at,
    source: clip(sourceLabel, 120),
    totalLinks: list.length,
    clean: list.length - flagged.length,
    flagged: flagged.length,
    avgDR: avgDr,
    issueBreakdown: countBy(list, (r) => r.issues || "Unknown"),
    tldBreakdown: topEntries(countBy(list, (r) => tldOf(r.domain)), 10),
    drDistribution: countBy(list, (r) => drBucket(Number(r.dr) || 0)),
    uniqueDomains: new Set(list.map((r) => r.domain)).size,
    flaggedSample: sample.map((r) => ({ domain: clip(r.domain, 80), url: clip(r.url, 120), dr: Number(r.dr) || 0, issues: r.issues, status: clip(r.status, 20), category: clip(r.category, 40) })),
    sampleIsPartial: flagged.length > sample.length,
  };
}

/**
 * Backlink Indexer: what was submitted and with which services. The tool opens ping links in new tabs, so it records
 * submissions, not whether anything was indexed; that limit is stated in the snapshot itself.
 */
export function buildBacklinkIndexerSnapshot({ urls = [], invalidUrls = [], services = [], enabledServices = [], indexNowKeyProvided = false, pingLinks = [], opened = 0, googleSubmitted = 0 } = {}, at = nowIso()) {
  if (!urls.length && !invalidUrls.length) return null;
  const perService = countBy(pingLinks, (l) => l.service);
  return {
    analyzedAt: at,
    urlsSubmitted: urls.length,
    invalidUrlCount: invalidUrls.length,
    urlSample: urls.slice(0, MAX_URL_SAMPLE).map((u) => clip(u, 140)),
    distinctDomains: new Set(urls.map((u) => { try { return new URL(u).hostname; } catch { return u; } })).size,
    servicesAvailable: services,
    servicesEnabled: enabledServices,
    servicesDisabled: services.filter((s) => !enabledServices.includes(s)),
    indexNowKeyProvided: Boolean(indexNowKeyProvided),
    pingLinksGenerated: pingLinks.length,
    pingLinksPerService: perService,
    pingLinksOpened: Math.max(0, Number(opened) || 0),
    googleApiSubmissions: Math.max(0, Number(googleSubmitted) || 0),
    note: "Ping and bookmark links are opened manually in new tabs; this tool cannot confirm that any URL was actually indexed.",
  };
}
