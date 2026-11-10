/**
 * PageSpeed Insights source for automated project sync.
 * The API key travels in the request URL, so every message that leaves this
 * module is scrubbed of the key and of any `key=...` text.
 */
import { getAdminSetting } from "./app-settings.js";
import { googleFetch } from "./google-fetch.js";
import { parsePublicHttpUrl } from "./url-security.js";
import { listPages } from "./sync-crawl-store.js";
import { sanitizeMessage } from "./sync-gsc.js";

const PSI_ENDPOINT = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
const MAX_CHANGED_PAGES = 2;

function scrub(message, apiKey) {
  let text = String(message ?? "");
  if (apiKey) text = text.split(apiKey).join("[redacted]");
  text = text
    .replace(/https?:\/\/[^\s"')]*pagespeedonline[^\s"')]*/gi, "[psi-url]")
    .replace(/([?&]|\b)key=[^&\s"')]+/gi, "$1key=[redacted]")
    .replace(/key=\[redacted\]/gi, "[redacted]");
  return sanitizeMessage(text);
}

const pct = (score) => (typeof score === "number" && Number.isFinite(score) ? Math.round(score * 100) : null);

function toPageResult(url, data) {
  const lh = data?.lighthouseResult;
  if (!lh) return null;
  const cat = (name) => pct(lh.categories?.[name]?.score);
  const lcp = lh.audits?.["largest-contentful-paint"]?.numericValue;
  const cls = lh.audits?.["cumulative-layout-shift"]?.numericValue;
  return {
    url,
    performance: cat("performance"),
    accessibility: cat("accessibility"),
    seo: cat("seo"),
    bestPractices: cat("best-practices"),
    lcpMs: Number.isFinite(lcp) ? Math.round(lcp) : null,
    cls: Number.isFinite(cls) ? Math.round(cls * 1000) / 1000 : null,
  };
}

const defaultPsiFetch = (apiUrl) =>
  googleFetch(apiUrl, { headers: { Accept: "application/json" } }, { timeoutMs: 55000, retries: 0, label: "PageSpeed API" });

function homepageUrl(project) {
  if (project.full_url) return String(project.full_url);
  if (project.domain) return `https://${project.domain}`;
  return null;
}

async function run({ env, project, settings, options = {} }) {
  const empty = { recordsProcessed: 0, recordsChanged: 0 };
  let apiKey = "";
  try {
    apiKey = await (options.getApiKey || ((e) => getAdminSetting("pagespeed_api_key", e)))(env);
    if (!apiKey) return { status: "failed", ...empty, error: "PageSpeed API key not configured.", summary: { pages: [] } };

    const psiFetch = options.psiFetch || defaultPsiFetch;
    const listChanged =
      options.listChanged ||
      (() => listPages(project.user_id, project.project_id, { state: "updated", limit: MAX_CHANGED_PAGES }));

    const candidates = [homepageUrl(project)];
    try {
      const changed = (await listChanged()) || [];
      for (const p of changed.slice(0, MAX_CHANGED_PAGES)) candidates.push(p?.url);
    } catch {
      // changed pages are best-effort; the homepage is still analysed
    }

    const urls = [];
    for (const raw of candidates) {
      if (!raw) continue;
      let parsed;
      try {
        parsed = parsePublicHttpUrl(raw);
      } catch {
        continue;
      }
      const href = parsed?.href || String(raw);
      if (!urls.includes(href)) urls.push(href);
    }
    if (!urls.length) return { status: "failed", ...empty, error: "No valid public URL to analyse.", summary: { pages: [] } };

    const pages = [];
    const errors = [];
    for (const url of urls) {
      const apiUrl = `${PSI_ENDPOINT}?url=${encodeURIComponent(url)}&key=${encodeURIComponent(apiKey)}&strategy=mobile&category=performance&category=accessibility&category=seo&category=best-practices`;
      try {
        const response = await psiFetch(apiUrl);
        if (!response.ok) {
          errors.push(`PageSpeed API returned HTTP ${response.status}`);
          if (response.status === 429 || response.status >= 500) break;
          continue;
        }
        const data = await response.json().catch(() => ({}));
        const result = toPageResult(url, data);
        if (!result) {
          errors.push("PageSpeed returned incomplete results.");
          continue;
        }
        pages.push(result);
      } catch (error) {
        errors.push(scrub(error?.message || "PageSpeed request failed", apiKey));
      }
    }

    if (!pages.length) {
      return { status: "failed", ...empty, error: scrub(errors[0] || "PageSpeed analysis failed.", apiKey), summary: { pages: [] } };
    }
    const summary = { pages };
    if (errors.length) summary.errors = errors.map((e) => scrub(e, apiKey));
    return { status: "completed", recordsProcessed: pages.length, recordsChanged: 0, summary };
  } catch (error) {
    return { status: "failed", ...empty, error: scrub(error?.message || "PageSpeed sync failed.", apiKey), summary: { pages: [] } };
  }
}

export const pagespeedSource = {
  key: "pagespeed",
  enabled: (settings) => Array.isArray(settings?.integrations) && settings.integrations.includes("pagespeed"),
  run,
};
