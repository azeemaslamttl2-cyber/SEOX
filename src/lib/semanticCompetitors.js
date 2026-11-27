// Competitor comparison for the Semantic Audit. Every figure comes from pages that were actually fetched; positions
// come from a live Google search (DataForSEO). Nothing is estimated.

export const MAX_COMPETITORS = 10;
export const COUNTRIES = ["Pakistan", "United States", "United Kingdom", "United Arab Emirates", "Saudi Arabia", "India", "Canada", "Australia"];
const COUNTRY_BY_TLD = { pk: "Pakistan", uk: "United Kingdom", ae: "United Arab Emirates", sa: "Saudi Arabia", in: "India", ca: "Canada", au: "Australia" };

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

export const defaultCountry = (url) => COUNTRY_BY_TLD[hostOf(url).split(".").pop()] || "United States";

export function countTerm(text, term) {
  const words = String(term || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return (String(text || "").toLowerCase().match(new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "gu")) || []).length;
}

/** Word total and how often each keyword occurs in a page's visible text. */
export function measureTerms(text, terms) {
  const perTerm = Object.fromEntries(terms.map((term) => [term, countTerm(text, term)]));
  return {
    words: String(text || "").split(/\s+/).filter(Boolean).length,
    matches: Object.values(perTerm).reduce((sum, n) => sum + n, 0),
    perTerm,
  };
}

/** Organic Google results -> competitor pages, plus where the user's own site ranks (null when it is not there). */
export function pickResults(results, ownUrl) {
  const ownHost = hostOf(ownUrl);
  const seen = new Set();
  const competitors = [];
  let ownPosition = null;
  for (const item of results || []) {
    const host = hostOf(item?.url);
    if (!host || seen.has(item.url)) continue;
    seen.add(item.url);
    if (host === ownHost) {
      if (ownPosition === null) ownPosition = item.rank;
      continue;
    }
    competitors.push({ url: item.url, position: item.rank, title: item.title || "" });
  }
  return { ownPosition, competitors: competitors.slice(0, MAX_COMPETITORS) };
}

export function parseManualUrls(input, ownUrl) {
  const ownHost = hostOf(ownUrl);
  const out = new Set();
  for (const line of String(input || "").split(/[\n,]+/)) {
    const raw = line.trim();
    if (!raw || /\s/.test(raw)) continue;
    try {
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (!url.hostname.includes(".") || hostOf(url.href) === ownHost) continue;
      url.hash = "";
      out.add(url.href);
    } catch {
      // not a URL
    }
  }
  return [...out].slice(0, MAX_COMPETITORS);
}

export function serpErrorMessage(status, payload) {
  const detail = payload?.status_message || payload?.message || payload?.error || `HTTP ${status}`;
  if (status === 402 || /payment|balance|money|insufficient/i.test(detail)) {
    return "The DataForSEO account balance is too low for a Google search. Top it up at app.dataforseo.com, or compare competitor URLs you enter yourself below.";
  }
  return `Google search failed: ${detail}`;
}

/** One row per keyword: your count, and how many of the successfully fetched competitors use it. */
export function keywordCoverage(terms, ownPerTerm, rows) {
  const fetched = rows.filter((row) => row.perTerm);
  return terms.map((term) => {
    const counts = fetched.map((row) => row.perTerm[term] || 0);
    return {
      term,
      yours: ownPerTerm?.[term] || 0,
      usedBy: counts.filter((n) => n > 0).length,
      of: fetched.length,
      average: fetched.length ? Math.round(counts.reduce((a, b) => a + b, 0) / fetched.length) : 0,
    };
  });
}
