import { createHash } from "node:crypto";
import { query as mysqlQuery } from "./mysql.js";
import { loadMatchedSite, googleJson } from "./gsc-server.js";

const SITES_ENDPOINT = "https://www.googleapis.com/webmasters/v3/sites";
const BATCH_SIZE = 500;
const DAY_MS = 86400000;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (iso) => Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);

export function computeGscWindow({ mode, lastStoredDate, today, fullDays = 90, overlapDays = 3, lagDays = 3 }) {
  const todayMs = dayMs(today.toISOString());
  const endMs = todayMs - lagDays * DAY_MS;
  const fullStart = endMs - (fullDays - 1) * DAY_MS;
  let startMs = fullStart;
  if (mode === "incremental" && lastStoredDate) {
    startMs = dayMs(lastStoredDate) - overlapDays * DAY_MS;
  }
  if (startMs > endMs) startMs = endMs;
  return { startDate: isoDay(startMs), endDate: isoDay(endMs) };
}

export function gscRowId({ projectId, siteUrl, date, query, page }) {
  const hex = createHash("sha1")
    .update([projectId, siteUrl, date, query, page].map((v) => String(v ?? "")).join("\u0001"))
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export async function fetchSearchAnalytics({
  request,
  site,
  startDate,
  endDate,
  dimensions = ["date", "query", "page"],
  rowLimit = 25000,
  maxRows = 100000,
  shouldStop,
}) {
  rowLimit = Math.max(1, Math.floor(Number(rowLimit) || 1));
  const all = [];
  let startRow = 0;
  let truncated = false;
  let stopped = false;
  while (all.length < maxRows) {
    if (typeof shouldStop === "function" && shouldStop()) {
      stopped = true;
      break;
    }
    const page = (await request({ startDate, endDate, dimensions, rowLimit, startRow, dataState: "final" }, site)) || [];
    all.push(...page);
    if (page.length < rowLimit) break;
    startRow += rowLimit;
    if (all.length >= maxRows) truncated = true;
  }
  const rows = all.length > maxRows ? all.slice(0, maxRows) : all;
  rows.truncated = truncated;
  if (stopped) rows.stopped = true;
  return rows;
}

export function splitWindow(startDate, endDate, sliceDays = 30) {
  const slices = [];
  const endMs = dayMs(endDate);
  for (let cur = dayMs(startDate); cur <= endMs; cur += sliceDays * DAY_MS) {
    slices.push({ startDate: isoDay(cur), endDate: isoDay(Math.min(cur + (sliceDays - 1) * DAY_MS, endMs)) });
  }
  return slices;
}

const clip = (value, max) => {
  const chars = Array.from(String(value ?? ""));
  return chars.length > max ? chars.slice(0, max).join("") : chars.join("");
};

export function sanitizeMessage(message) {
  return String(message || "Search Console sync failed.")
    .replace(/Authorization:?\s*Bearer\s+\S+/gi, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "[redacted]")
    .replace(/ya29\.[\w-]+/g, "[redacted]")
    .replace(/["']?(refresh_token|access_token|client_secret)["']?\s*[:=]\s*["']?[^\s&"',]+/gi, "$1=[redacted]")
    .replace(/1\/\/[\w-]+/g, "[redacted]")
    .slice(0, 500);
}

const num = (v) => Number(v) || 0;

function toRecord(row, { project, site }) {
  const [date, query, page] = row.keys || [];
  const impressions = num(row.impressions);
  if (!date || impressions === 0) return null;
  return {
    id: gscRowId({ projectId: project.project_id, siteUrl: site, date, query, page }),
    date,
    query: clip(query, 500),
    page: clip(page, 1000),
    clicks: num(row.clicks),
    impressions,
    position: Math.round(num(row.position) * 100) / 100,
    ctr: Math.round(num(row.ctr) * 10000) / 100,
  };
}

async function upsertBatch(db, project, site, batch) {
  const params = [];
  for (const r of batch) {
    params.push(r.id, String(project.user_id), project.project_id, clip(site, 500), r.query, r.page, r.clicks, r.impressions, r.position, r.ctr, r.date);
  }
  await db.query(
    `INSERT INTO gsc_history (id, user_id, project_id, site_url, query, page_url, clicks, impressions, position, ctr, snapshot_date, created_at)
     VALUES ${batch.map(() => "(?,?,?,?,?,?,?,?,?,?,?,NOW())").join(",")}
     ON DUPLICATE KEY UPDATE clicks = VALUES(clicks), impressions = VALUES(impressions), position = VALUES(position), ctr = VALUES(ctr)`,
    params
  );
}

async function defaultListSitemaps(site, token) {
  return googleJson(
    `${SITES_ENDPOINT}/${encodeURIComponent(site)}/sitemaps`,
    { headers: { Authorization: `Bearer ${token}` } },
    "Search Console sitemaps"
  );
}

function ymd(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export async function syncSearchConsole({ env, project, mode = "incremental", now, options = {} }) {
  const db = options.db || { query: mysqlQuery };
  const loadSite = options.loadSite || loadMatchedSite;
  const today = options.now || now || new Date();
  const empty = { recordsProcessed: 0, recordsChanged: 0, latestDate: null };
  try {
    const loaded = await loadSite({ env, project });
    const site = loaded.site;
    const token = loaded.token;

    const lastRows = await db.query(
      "SELECT MAX(snapshot_date) AS last FROM gsc_history WHERE user_id = ? AND project_id = ? AND site_url = ?",
      [String(project.user_id), project.project_id, site]
    );
    const lastStoredDate = ymd(lastRows?.[0]?.last);
    const { startDate, endDate } = computeGscWindow({ mode, lastStoredDate, today });

    const request =
      options.request ||
      (async (body, s) => {
        const payload = await googleJson(
          `${SITES_ENDPOINT}/${encodeURIComponent(s)}/searchAnalytics/query`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
          "Search Console analytics"
        );
        return payload?.rows || [];
      });

    // Optional time budget, checked ONLY between date slices (oldest to newest), never
    // mid-pagination: MAX(snapshot_date) then only advances through fully fetched slices,
    // so the next incremental window (last stored date minus overlap) leaves no gap.
    const clock = options.clock || Date.now;
    const budgetStart = clock();
    const budgetMs = Number.isFinite(options.budgetMs) ? options.budgetMs : null;
    const shouldStop = () => budgetMs !== null && clock() - budgetStart >= budgetMs;
    let budgetExhausted = false;

    const apiRows = [];
    let truncatedSlices = 0;
    for (const slice of splitWindow(startDate, endDate)) {
      if (shouldStop()) {
        budgetExhausted = true;
        break;
      }
      const part = await fetchSearchAnalytics({ request, site, ...slice, ...(options.rowLimit && { rowLimit: options.rowLimit }), ...(options.maxRows && { maxRows: options.maxRows }) });
      if (part.truncated) truncatedSlices += 1;
      if (part.stopped) budgetExhausted = true;
      for (const row of part) apiRows.push(row);
    }
    const records = [...new Map(apiRows.map((r) => toRecord(r, { project, site })).filter(Boolean).map((r) => [r.id, r])).values()];
    for (let i = 0; i < records.length; i += BATCH_SIZE) {
      await upsertBatch(db, project, site, records.slice(i, i + BATCH_SIZE));
    }
    const latestDate = records.reduce((m, r) => (r.date > m ? r.date : m), "") || null;

    const summary = { site, mode, startDate, endDate, rowsFetched: apiRows.length };
    if (budgetExhausted) summary.budgetExhausted = true;
    if (truncatedSlices) {
      summary.truncated = true;
      summary.truncatedSlices = truncatedSlices;
    }
    try {
      const data = await (options.listSitemaps || defaultListSitemaps)(site, token);
      const list = data?.sitemap || [];
      summary.sitemaps = {
        count: list.length,
        errors: list.reduce((n, s) => n + num(s.errors), 0),
        warnings: list.reduce((n, s) => n + num(s.warnings), 0),
      };
    } catch (error) {
      summary.sitemapsError = sanitizeMessage(error?.message);
    }

    return { status: "completed", recordsProcessed: records.length, recordsChanged: records.length, latestDate, summary };
  } catch (error) {
    const code = error?.code;
    if (code === "GSC_NOT_CONNECTED") {
      return { status: "completed", ...empty, summary: { skipped: "not_connected" } };
    }
    const message = sanitizeMessage(error?.message);
    const reauth =
      code === "GSC_TOKEN_INVALID" ||
      code === "GSC_TOKEN_EXPIRED" ||
      error?.status === 401 ||
      /invalid_grant|UNAUTHENTICATED|revoked|invalid credentials/i.test(message);
    return { status: reauth ? "needs_reauth" : "failed", ...empty, error: message, summary: { code: code || null } };
  }
}
