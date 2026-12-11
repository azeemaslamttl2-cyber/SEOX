// Brand Radar's non-AI "web" data: what the project's own crawl says about the brand, its competitors and its topics.
//
// Everything here comes from pages the crawler already saved (title, H1, meta description, URL) and from rule-based
// text analysis. No AI provider and no DataForSEO call is involved, and nothing here is presented as an AI metric.
// Each result says which method produced it, so a heuristic is never passed off as something stronger.
import { createHash } from "node:crypto";
import { extractEntitiesViaNlp } from "./nlp-client.js";

export const MAX_PAGES = 3000;
const MAX_EXAMPLES = 5;
const FIELDS = ["title", "h1", "meta", "url"];

/** Lower-case, accent-free, letters and digits only, single spaces. */
export function normalize(text) {
  return String(text ?? "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function levenshteinWithin1(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; let j = 0; let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (a.length < b.length) j += 1;
    else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Names to look for: the name itself and, for a domain, its first label ("playstation.com" -> "playstation"). */
export function aliasesFor(name, domain = "") {
  const out = new Set();
  const n = normalize(name);
  if (n) out.add(n);
  const label = normalize(String(domain || "").replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/)[0].split(".")[0]);
  if (label) out.add(label);
  return [...out];
}

function matchKind(haystack, alias) {
  if (!haystack || !alias) return null;
  const padded = ` ${haystack} `;
  if (padded.includes(` ${alias} `)) return "exact";
  const joined = alias.replace(/ /g, "");
  const tokens = haystack.split(" ");
  // "play station" written as one word, or a name split by a space.
  if (joined !== alias && tokens.includes(joined)) return "exact";
  if (alias.includes(" ") && haystack.replace(/ /g, "").includes(joined) && joined.length >= 6) return "fuzzy";
  // One-letter slips ("playstaton"), only for names long enough that it is not a different word.
  if (!alias.includes(" ") && alias.length >= 5 && tokens.some((t) => t.length >= 4 && levenshteinWithin1(t, alias))) return "fuzzy";
  return null;
}

const POSITIVE = new Set("best top great good excellent leading trusted award winning award-winning premium popular favorite favourite recommended reliable fast easy affordable quality perfect amazing innovative advanced improved better free new bestselling".split(" "));
const NEGATIVE = new Set("worst bad poor slow broken scam fake problem problems issue issues fail fails failed failure complaint complaints cheap expensive avoid risk risks warning danger dangerous outage banned lawsuit recall recalled error errors".split(" "));

/** Rule-based sentiment from a small word list. A signal about the wording of a snippet, not a measure of opinion. */
export function sentimentOf(text) {
  let score = 0;
  for (const token of normalize(text).split(" ")) {
    if (POSITIVE.has(token)) score += 1;
    else if (NEGATIVE.has(token)) score -= 1;
  }
  return score > 0 ? "positive" : score < 0 ? "negative" : "neutral";
}

function pageFields(page) {
  let path = "";
  try { path = new URL(page.url).pathname; } catch { path = String(page.url || ""); }
  return { title: normalize(page.title), h1: normalize(page.h1), meta: normalize(page.meta_description), url: normalize(path) };
}

/** Which of the given names appear in the crawled pages' title, H1, description or URL, and how. */
export function findMentions(pages, entities) {
  const prepared = pages.map((page) => ({ page, fields: pageFields(page) }));
  return entities.map(({ name, aliases }) => {
    let exact = 0; let fuzzy = 0;
    const examples = [];
    const sentiment = { positive: 0, neutral: 0, negative: 0 };
    for (const { page, fields } of prepared) {
      let best = null; let where = "";
      for (const field of FIELDS) {
        for (const alias of aliases) {
          const kind = matchKind(fields[field], alias);
          if (kind === "exact" || (kind === "fuzzy" && !best)) { best = kind; where = field; }
          if (best === "exact") break;
        }
        if (best === "exact") break;
      }
      if (!best) continue;
      if (best === "exact") exact += 1; else fuzzy += 1;
      const snippet = where === "meta" ? page.meta_description : where === "h1" ? page.h1 : page.title;
      const tone = sentimentOf(`${page.title || ""} ${page.h1 || ""} ${page.meta_description || ""}`);
      sentiment[tone] += 1;
      if (examples.length < MAX_EXAMPLES) examples.push({ url: page.url, field: where, match: best, snippet: String(snippet || page.url || "").slice(0, 200), sentiment: tone });
    }
    return { name, pages: exact + fuzzy, exact, fuzzy, sentiment, examples };
  });
}

const STOP = new Set("a about above after again all also am an and any are as at be because been before being below between both but by can did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up us very was we were what when where which while who whom why will with you your yours".split(" "));

function contentTokens(text) {
  return normalize(text).split(" ").filter(Boolean);
}

/** Phrases (1-3 words) that recur across the site's titles, headings and descriptions, ranked by how many pages use them. */
export function topicsFrom(pages, { limit = 25, exclude = [] } = {}) {
  const skip = new Set(exclude.flatMap((name) => normalize(name).split(" ")).filter(Boolean));
  const pagesByPhrase = new Map();
  for (const page of pages) {
    const seen = new Set();
    for (const text of [page.title, page.h1, page.meta_description]) {
      const tokens = contentTokens(text);
      for (let n = 1; n <= 3; n += 1) {
        for (let i = 0; i + n <= tokens.length; i += 1) {
          const gram = tokens.slice(i, i + n);
          if (STOP.has(gram[0]) || STOP.has(gram[n - 1])) continue;
          if (gram.some((t) => t.length < 3 && !/^\d+$/.test(t)) && n === 1) continue;
          if (gram.some((t) => skip.has(t))) continue; // phrases naming the brand are mentions, not topics
          if (n === 1 && (gram[0].length < 4 || /^\d+$/.test(gram[0]))) continue;
          seen.add(gram.join(" "));
        }
      }
    }
    for (const phrase of seen) pagesByPhrase.set(phrase, (pagesByPhrase.get(phrase) || 0) + 1);
  }
  const floor = pages.length >= 20 ? 2 : 1;
  const ranked = [...pagesByPhrase.entries()]
    .filter(([, count]) => count >= floor)
    .map(([phrase, count]) => ({ topic: phrase, pages: count, words: phrase.split(" ").length }))
    // Longer phrases first when they are as common as their parts, so "solar panel installation" beats "solar" alone.
    .sort((a, b) => b.pages - a.pages || b.words - a.words || a.topic.localeCompare(b.topic));
  const picked = [];
  for (const item of ranked) {
    if (picked.some((p) => p.pages === item.pages && p.topic.includes(item.topic))) continue;
    picked.push(item);
    if (picked.length >= limit) break;
  }
  return picked;
}

// ---------- storage ----------

const schema = new WeakMap();
export function ready(db) {
  if (!schema.has(db)) {
    const created = db.query(`CREATE TABLE IF NOT EXISTS brand_radar_web_snapshots (
      user_id bigint unsigned NOT NULL,
      project_id varchar(255) NOT NULL,
      request_key char(40) NOT NULL,
      result mediumtext NOT NULL,
      page_count int NOT NULL DEFAULT 0,
      computed_at datetime NOT NULL,
      PRIMARY KEY (user_id, project_id, request_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    created.catch(() => schema.delete(db));
    schema.set(db, created);
  }
  return schema.get(db);
}

export function requestKey({ brand, domain, competitors }) {
  return createHash("sha1").update(JSON.stringify({
    brand: normalize(brand), domain: normalize(domain), competitors: (competitors || []).map(normalize).filter(Boolean).sort(),
  })).digest("hex");
}

export async function loadPages(db, userId, projectId, limit = MAX_PAGES) {
  const rows = await db.query(
    `SELECT url, title, h1, meta_description, status_code, last_crawled_at
       FROM project_crawl_pages
      WHERE user_id = ? AND project_id = ? AND state <> 'removed' AND (status_code IS NULL OR status_code BETWEEN 200 AND 299)
      LIMIT ${Math.max(1, Math.min(Math.trunc(Number(limit)) || MAX_PAGES, MAX_PAGES))}`,
    [userId, projectId],
  );
  return rows || [];
}

export async function getStoredResult(db, userId, projectId, key) {
  await ready(db);
  const row = await db.queryOne("SELECT result, computed_at FROM brand_radar_web_snapshots WHERE user_id = ? AND project_id = ? AND request_key = ?", [userId, projectId, key]);
  if (!row) return null;
  try { return { result: JSON.parse(row.result), computedAt: row.computed_at }; } catch { return null; }
}

export async function storeResult(db, userId, projectId, key, result, pageCount, at, toSql) {
  await ready(db);
  await db.query(
    `INSERT INTO brand_radar_web_snapshots (user_id, project_id, request_key, result, page_count, computed_at) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE result = VALUES(result), page_count = VALUES(page_count), computed_at = VALUES(computed_at)`,
    [userId, projectId, key, JSON.stringify(result), pageCount, toSql(at)],
  );
}

// ---------- the result ----------

export async function buildWebVisibility({ pages, brand, domain, competitors = [], nlp = extractEntitiesViaNlp, now = new Date() }) {
  const entities = [
    { name: brand || domain, aliases: aliasesFor(brand, domain), role: "brand" },
    ...competitors.filter(Boolean).map((name) => ({ name, aliases: aliasesFor(name), role: "competitor" })),
  ].filter((item) => item.aliases.length);
  const mentions = findMentions(pages, entities).map((item, index) => ({ ...item, role: entities[index].role }));
  const topics = topicsFrom(pages, { exclude: [brand, String(domain || "").split(".")[0]] });

  // Named entities come from the NLP service (spaCy) when it is reachable; there is no stand-in if it is not.
  const sample = pages.map((p) => [p.title, p.h1].filter(Boolean).join(". ")).filter(Boolean).join(". ").slice(0, 20000);
  let entityResult = { available: false, engine: null, items: [] };
  const found = sample ? await nlp(sample, { limit: 30 }).catch(() => null) : null;
  if (found?.length) entityResult = { available: true, engine: found.engine || "nlp", items: found.map((e) => ({ entity: e.entity, type: e.type, mentions: e.mentions })) };

  return {
    computedAt: now.toISOString(),
    pagesAnalysed: pages.length,
    lastCrawledAt: pages.reduce((max, p) => (p.last_crawled_at && (!max || new Date(p.last_crawled_at) > new Date(max)) ? p.last_crawled_at : max), null),
    methods: {
      mentions: "Rule-based: exact and one-letter-slip matching of the name in each crawled page's title, H1, description and URL.",
      sentiment: "Rule-based: counts positive and negative words in the page's title, H1 and description. A wording signal, not a measure of opinion.",
      topics: "Local phrase counts over the same titles, headings and descriptions. Ranked by how many pages use the phrase.",
      entities: entityResult.available ? `Named entities from the NLP service (${entityResult.engine}).` : "Named-entity extraction is unavailable right now (NLP service did not answer).",
    },
    mentions,
    topics,
    entities: entityResult,
  };
}
