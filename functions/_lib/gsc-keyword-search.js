// Keyword Research search over the selected website's own Search Console data. Live query to Google: the real
// clicks, impressions, CTR and position, filtered by country. Nothing is estimated or generated.
import { queryOne } from "./mysql.js";
import { googleJson, loadMatchedSite } from "./gsc-server.js";
import { fetchSearchAnalytics } from "./sync-gsc.js";

const SITES_ENDPOINT = "https://www.googleapis.com/webmasters/v3/sites";
const DAY_MS = 86400000;
const LAG_DAYS = 3;
export const SEARCH_DAYS = 90;
const CACHE_MS = 15 * 60 * 1000;
const CACHE_ENTRIES = 100;
// Search Console filters countries by ISO 3166-1 alpha-3; keys are the page's location codes.
export const GSC_COUNTRY = { 2840: "usa", 2826: "gbr", 2586: "pak", 2356: "ind", 2124: "can", 2036: "aus", 2276: "deu", 2250: "fra", 2724: "esp", 2076: "bra" };
const FILLER = new Set(["a", "an", "and", "at", "for", "in", "is", "of", "on", "the", "to"]);
const MATCH_ORDER = { exact: 0, phrase: 1, "all-words": 2, partial: 3 };

const cache = new Map();
export const clearGscKeywordSearchCache = () => cache.clear();

const words = (text) => String(text ?? "").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
const stem = (word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);

export function seedTerms(seed) {
  const all = words(seed);
  const meaningful = all.filter((word) => !FILLER.has(word));
  return [...new Set((meaningful.length ? meaningful : all).map(stem))];
}

/** How a Search Console query relates to the seed: exact | phrase | all-words | partial, or null. */
export function matchType(query, seed) {
  const q = words(query);
  const s = words(seed);
  if (!q.length || !s.length) return null;
  const qText = q.join(" ");
  const sText = s.join(" ");
  if (qText === sText) return "exact";
  if (` ${qText} `.includes(` ${sText} `)) return "phrase";
  const terms = seedTerms(seed);
  const found = terms.filter((term) => q.some((word) => stem(word) === term || (term.length >= 4 && word.startsWith(term)))).length;
  if (found === terms.length) return "all-words";
  // Most of a longer seed: 2 of 3 words, 3 of 4. One or two words must all be present.
  return terms.length > 2 && found >= Math.ceil(terms.length * 0.6) ? "partial" : null;
}

export function searchWindow(now = new Date()) {
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - LAG_DAYS * DAY_MS;
  return { startDate: iso(end - (SEARCH_DAYS - 1) * DAY_MS), endDate: iso(end) };
}

const hostOf = (value) => String(value || "").trim().toLowerCase()
  .replace(/^sc-domain:/, "").replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
const pathOf = (value) => {
  const rest = String(value || "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const slash = rest.indexOf("/");
  const path = slash === -1 ? "" : rest.slice(slash).replace(/[?#].*$/, "");
  return path === "/" ? "" : path;
};

const failure = (error, status, code) => ({ ok: false, error, status, code });

/** Search Console errors as messages a user can act on. Google's own text is never echoed. */
export function explainGscError(error) {
  const code = error?.code;
  const status = Number(error?.status) || 0;
  if (code === "GSC_NOT_CONNECTED") return failure("Search Console is not connected for this website. Connect it on the Search Console page.", 409, code);
  if (code === "GSC_SITE_NOT_FOUND") return failure("No Search Console property in the connected Google account matches this website.", 409, code);
  if (code === "GSC_TOKEN_INVALID" || code === "GSC_TOKEN_EXPIRED" || status === 401) {
    return failure("Search Console access has expired or was revoked. Reconnect Search Console.", 409, "GSC_REAUTH");
  }
  if (code === "GSC_NOT_CONFIGURED") return failure("Google sign-in is not configured. Ask an administrator to add the Google credentials in Settings.", 503, code);
  if (status === 429 || /quota|rate limit/i.test(error?.message || "")) return failure("Google's Search Console request limit has been reached. Please try again in a few minutes.", 429, "GSC_QUOTA");
  if (status === 403) return failure("The connected Google account does not have permission to read this Search Console property.", 403, "GSC_FORBIDDEN");
  if (code === "GSC_API_ERROR") return failure("Search Console could not complete this request. Please try again.", 502, code);
  return failure("Could not reach Google Search Console. Check the connection and try again.", 502, "GSC_UNREACHABLE");
}

const defaultLoadProject = (userId, projectId) =>
  queryOne("SELECT project_id, user_id, domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1", [userId, projectId]);

/**
 * Resolves { ok: true, body } or { ok: false, error, status, code }.
 * deps (tests): now, loadProject, loadSite, request, rowLimit.
 */
export async function runGscKeywordSearch({ userId, projectId, mode, query, location, env }, deps = {}) {
  if (!projectId) return failure("Select a website in the top bar first.", 400, "NO_PROJECT");
  const country = GSC_COUNTRY[location?.code];
  if (!country) return failure("This country is not supported.", 422, "COUNTRY");

  const project = await (deps.loadProject || defaultLoadProject)(userId, projectId);
  if (!project) return failure("Project not found", 404, "PROJECT");

  const window = searchWindow(deps.now || new Date());
  const term = String(query || "").trim();
  const filters = [{ dimension: "country", operator: "equals", expression: country }];
  if (mode === "domain") {
    if (hostOf(term) !== hostOf(project.domain || project.full_url)) {
      return failure(`Search Console only has data for your own website. Enter ${hostOf(project.domain || project.full_url)} or one of its pages.`, 422, "GSC_NOT_YOUR_SITE");
    }
    if (pathOf(term)) filters.push({ dimension: "page", operator: "contains", expression: pathOf(term) });
  } else {
    const terms = seedTerms(term);
    if (!terms.length) return failure("Enter at least one word to search for.", 400, "SEED");
    // Terms are letters and digits only, so they need no escaping in Google's RE2 expression.
    filters.push({ dimension: "query", operator: "includingRegex", expression: terms.slice(0, 20).join("|") });
  }

  const cacheKey = JSON.stringify([userId, projectId, mode, term.toLowerCase(), country, window.endDate]);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ok: true, body: hit.body };

  let rows;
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
    rows = await fetchSearchAnalytics({
      site,
      ...window,
      dimensions: ["query"],
      ...(deps.rowLimit && { rowLimit: deps.rowLimit }),
      request: (body) => send({ ...body, dimensionFilterGroups: [{ filters }] }),
    });
  } catch (error) {
    console.error("[keyword-research] Search Console:", error?.code || error?.status || error?.name || "error");
    return explainGscError(error);
  }

  const seen = new Map();
  for (const row of rows) {
    const keyword = row.keys?.[0];
    if (!keyword || seen.has(keyword)) continue;
    const match = mode === "domain" ? null : matchType(keyword, term);
    if (mode !== "domain" && !match) continue;
    seen.set(keyword, {
      keyword,
      clicks: Number(row.clicks) || 0,
      impressions: Number(row.impressions) || 0,
      ctr: Math.round((Number(row.ctr) || 0) * 10000) / 100,
      position: Math.round((Number(row.position) || 0) * 10) / 10,
      match,
    });
  }
  const results = [...seen.values()].sort(
    (a, b) => (MATCH_ORDER[a.match] ?? 0) - (MATCH_ORDER[b.match] ?? 0) || b.impressions - a.impressions || b.clicks - a.clicks
  );

  const body = {
    success: true,
    source: "gsc",
    estimated: false,
    results,
    total_count: results.length,
    window,
    country: location.country,
    truncated: Boolean(rows.truncated),
  };
  if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(cacheKey, { at: Date.now(), body });
  return { ok: true, body };
}
