// Per-page Search Console figures for the last 28 days and the 28 days before (Auditor "Other" report).
// Read live from Google with the page dimension, so the totals match Search Console's own page report.
import { queryOne } from "./mysql.js";
import { googleJson, loadMatchedSite } from "./gsc-server.js";
import { fetchSearchAnalytics } from "./sync-gsc.js";
import { explainGscError } from "./gsc-keyword-search.js";

const SITES_ENDPOINT = "https://www.googleapis.com/webmasters/v3/sites";
const DAY_MS = 86400000;
const LAG_DAYS = 3;
const DAYS = 28;
const CACHE_MS = 15 * 60 * 1000;
const cache = new Map();

export const clearPageChangesCache = () => cache.clear();

function periods(now) {
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - LAG_DAYS * DAY_MS;
  const range = (last) => ({ startDate: iso(last - (DAYS - 1) * DAY_MS), endDate: iso(last) });
  return { current: range(end), previous: range(end - DAYS * DAY_MS) };
}

const defaultLoadProject = (userId, projectId) =>
  queryOne("SELECT project_id, user_id, domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1", [userId, projectId]);

/** Resolves { ok: true, body: { window, previousWindow, pages } } or { ok: false, error, status, code }. */
export async function runPageChanges({ userId, projectId, env }, deps = {}) {
  const project = await (deps.loadProject || defaultLoadProject)(userId, projectId);
  if (!project) return { ok: false, error: "Project not found", status: 404, code: "PROJECT" };

  const { current, previous } = periods(deps.now || new Date());
  const key = JSON.stringify([userId, projectId, current.endDate]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ok: true, body: hit.body };

  let now;
  let before;
  try {
    const { site, token } = await (deps.loadSite || loadMatchedSite)({ env, project });
    const send = deps.request || (async (body) => {
      const payload = await googleJson(
        `${SITES_ENDPOINT}/${encodeURIComponent(site)}/searchAnalytics/query`,
        { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) },
        "Search Console analytics"
      );
      return payload?.rows || [];
    });
    const read = (window) => fetchSearchAnalytics({ request: send, site, ...window, dimensions: ["page"] });
    now = await read(current);
    before = await read(previous);
  } catch (error) {
    console.error("[page-changes] Search Console:", error?.code || error?.status || error?.name || "error");
    return explainGscError(error);
  }

  const pages = new Map();
  const entry = (url) => {
    if (!pages.has(url)) pages.set(url, { url, clicks: 0, impressions: 0, position: 0, prevClicks: 0, prevImpressions: 0, prevPosition: 0 });
    return pages.get(url);
  };
  const round = (value) => Math.round((Number(value) || 0) * 10) / 10;
  for (const row of now) {
    if (!row.keys?.[0]) continue;
    Object.assign(entry(row.keys[0]), { clicks: Number(row.clicks) || 0, impressions: Number(row.impressions) || 0, position: round(row.position) });
  }
  for (const row of before) {
    if (!row.keys?.[0]) continue;
    Object.assign(entry(row.keys[0]), { prevClicks: Number(row.clicks) || 0, prevImpressions: Number(row.impressions) || 0, prevPosition: round(row.position) });
  }

  const body = { window: current, previousWindow: previous, pages: [...pages.values()] };
  if (cache.size >= 100) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), body });
  return { ok: true, body };
}
