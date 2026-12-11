// Pure view-model for the Ubersuggest "View" popup. Everything here is derived from data the page already has
// (the keyword row and the shared Ubersuggest KD entry); nothing is estimated, and a missing metric stays missing.

export const KD_TTL_DAYS = 30;
const DAY = 86400000;
const CORE = ["transactional", "commercial", "navigational", "informational"]; // precedence for the primary intent

/** One primary intent; a secondary only when the rule-based classification found another core intent. */
export function intentSummary(classifications = [], categoryLabels = []) {
  const core = CORE.filter((c) => classifications.includes(c));
  const primary = core[0] || "informational";
  const secondary = core.slice(1);
  const asked = categoryLabels.includes("Questions");
  return {
    primary,
    secondary,
    explanation: `Rule-based classification from the keyword's wording${asked ? " and the question form it appears in" : ""}; not an Ubersuggest metric.`,
    descriptors: classifications.filter((c) => !CORE.includes(c)),
  };
}

/** Unique category labels, most frequent first, with a primary one. */
export function categorySummary(categories = [], labelFor = (k) => k) {
  const counts = new Map();
  for (const c of categories) counts.set(c.category, (counts.get(c.category) || 0) + 1);
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => labelFor(key));
  return { primary: ordered[0] || null, all: ordered, modifiers: [...new Set(categories.map((c) => c.modifier))] };
}

export function relevanceLabel(status) {
  return status === "relevant" ? "Relevant" : status === "review" ? "Partially Relevant" : "Irrelevant";
}

export function kdBand(kd) {
  if (kd == null || !Number.isFinite(kd)) return null;
  return kd < 30 ? "Easy" : kd < 60 ? "Moderate" : kd < 80 ? "Hard" : "Very hard";
}

/** Why a lookup failed, taken only from what the provider said. Never recommends an upgrade. */
export function failureCause(entry) {
  const text = String(entry?.message || "");
  if (!text) return null;
  if (/quota|limit|exceed|too many|daily|monthly|credits/i.test(text)) return { kind: "Quota or plan limit", text };
  if (/sign-in|expired|refused|connect the account|not connected|reauth/i.test(text)) return { kind: "Authentication", text };
  if (/\b403\b|forbidden|permission|subscription|plan/i.test(text)) return { kind: "Permission or subscription", text };
  if (/rate limit|429/i.test(text)) return { kind: "Rate limiting", text };
  return { kind: "Provider or network error", text };
}

/** Metric state words from the spec: value | Fetching... | Retrieval Failed | Not Available | Not Retrieved. */
export function metricState(entry, value) {
  if (!entry) return "Not Retrieved";
  if (entry.status === "pending" || entry.status === "loading") return "Fetching...";
  if (value != null) return entry.status === "done" ? (entry.cached ? "Cached" : "Live") : "Last saved result";
  if (["failed", "unavailable", "quota"].includes(entry.status)) return "Retrieval Failed";
  return "Not Available";
}

export function freshness(retrievedAt, now = Date.now()) {
  if (!retrievedAt) return null;
  const age = now - new Date(retrievedAt).getTime();
  if (!Number.isFinite(age)) return null;
  const days = Math.floor(age / DAY);
  return { days, label: days <= 0 ? "Today" : `${days} day${days === 1 ? "" : "s"} old`, stale: days >= KD_TTL_DAYS };
}

/** High / Medium / Low from what is actually present and how old it is. */
export function dataConfidence(entry, now = Date.now()) {
  const has = (k) => entry && entry[k] != null;
  if (!has("externalKd")) return { level: "Low", reason: "No Ubersuggest metrics have been retrieved for this keyword and country." };
  const fresh = freshness(entry.retrievedAt, now);
  if (fresh?.stale) return { level: "Low", reason: `The Ubersuggest result is ${fresh.label}, older than the ${KD_TTL_DAYS}-day freshness window.` };
  if (has("searchVolume")) return { level: "High", reason: `Ubersuggest returned KD and search volume for this country (${fresh?.label || "date unknown"}).` };
  return { level: "Medium", reason: "Ubersuggest returned KD only; search volume was not returned for this plan or keyword." };
}

/** Evidence-based only: needs a relevant keyword, KD and search volume. Otherwise "Insufficient Data" with what is missing. */
export function opportunity({ relevance, entry, primaryIntent }) {
  const missing = [];
  if (entry?.externalKd == null) missing.push("keyword difficulty");
  if (entry?.searchVolume == null) missing.push("search volume");
  if (missing.length) return { level: "Insufficient Data", reason: `Not rated because ${missing.join(" and ")} ${missing.length > 1 ? "were" : "was"} not returned by Ubersuggest. Opportunity is never estimated from missing metrics.` };
  if (relevance === "irrelevant") return { level: "Low Opportunity", reason: "The keyword is marked irrelevant to the seed keyword, so its metrics do not make it a good target." };
  const kd = entry.externalKd;
  const volume = entry.searchVolume;
  const facts = `KD ${kd} (${kdBand(kd)}), ${volume.toLocaleString()} searches/month, ${primaryIntent} intent, ${relevanceLabel(relevance).toLowerCase()}`;
  if (relevance === "relevant" && kd < 40 && volume >= 100) return { level: "High Opportunity", reason: `Relevant, easy to moderate difficulty and measurable demand: ${facts}.` };
  if (kd < 60 && volume >= 20 && relevance !== "irrelevant") return { level: "Medium Opportunity", reason: `Some demand at a manageable difficulty: ${facts}.` };
  return { level: "Low Opportunity", reason: `Either very competitive or very little demand: ${facts}.` };
}
