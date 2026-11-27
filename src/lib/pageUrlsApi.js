import { clearSession, getSessionToken } from "./authSession.js";

const CHUNK = 500;

async function call(method, { query, body } = {}) {
  const url = new URL("/api/page-urls", window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => {
    if (v != null && v !== "") url.searchParams.set(k, String(v));
  });
  const token = getSessionToken();
  const headers = new Headers(body ? { "Content-Type": "application/json" } : undefined);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${url.pathname}${url.search}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) clearSession();
  if (!response.ok) throw new Error(payload.error || `Page URLs API returned HTTP ${response.status}`);
  return payload;
}

export const listPageUrls = (projectId, params = {}) =>
  call("GET", { query: { projectId, view: "list", ...params } });
export const getPageSummary = (projectId) => call("GET", { query: { projectId, view: "summary" } });
export const getPageDetail = (projectId, pageUrlId) =>
  call("GET", { query: { projectId, view: "page", pageUrlId } });
export const listPageReports = (projectId, pageUrlId) =>
  call("GET", { query: { projectId, view: "reports", pageUrlId } });
export const getPageReport = (projectId, reportId) =>
  call("GET", { query: { projectId, view: "report", reportId } });
export const claimPages = (projectId, pageUrlIds) =>
  call("POST", { body: { projectId, action: "claim", pageUrlIds } });
export const failPages = (projectId, pageUrlIds) =>
  call("POST", { body: { projectId, action: "fail", pageUrlIds } });
export const savePageReport = (projectId, payload) =>
  call("POST", { body: { projectId, action: "report", ...payload } });

/** Stable id for one audit run (its start time). */
export function auditIdFromStats(stats) {
  const t = new Date(stats?.startedAt || stats?.finishedAt || 0).getTime();
  return String(Number.isFinite(t) && t > 0 ? t : Date.now());
}

function slimRow(row, sitemapKeys) {
  return {
    url: row.url,
    status: row.status,
    contentType: row.contentType,
    title: row.title,
    canonicalUrl: row.canonicalUrl,
    robotsMeta: row.robotsMeta,
    xRobotsTag: row.xRobotsTag,
    redirectTo: row.redirectedTo || undefined,
    signals: row.audit?.pageSignals,
    inSitemap: sitemapKeys.has(row.url) || undefined,
  };
}

/**
 * Push every crawled page of an audit into the registry. Additive and idempotent:
 * pages are upserted, none are deleted. `finalize` (flagging pages that were not seen
 * in this audit) is only sent when the crawl state holds the complete row list.
 */
export async function syncAuditPages(projectId, stats) {
  const rows = Array.isArray(stats?.latestUrls) ? stats.latestUrls : [];
  if (!projectId || !rows.length) return null;
  const sitemapKeys = new Set();
  for (const row of rows) {
    if (/xml/i.test(String(row.contentType || "")) && Array.isArray(row.links)) {
      for (const link of row.links) sitemapKeys.add(typeof link === "string" ? link : link?.url);
    }
  }
  const auditId = auditIdFromStats(stats);
  const complete = !stats.latestUrlsTruncated;
  let last = null;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK).map((row) => slimRow(row, sitemapKeys));
    last = await call("POST", {
      body: {
        projectId,
        action: "sync",
        auditId,
        rows: slice,
        finalize: complete && i + CHUNK >= rows.length,
      },
    });
  }
  return last;
}
