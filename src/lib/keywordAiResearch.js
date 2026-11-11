import { AUTOCOMPLETE_REGIONS, UBERSUGGEST_CATEGORIES, buildKeywordRows, fetchAutocompleteBatch } from "./keywordTools.js";

// Client side of AI keyword research.
//   1. collect  - Google Autocomplete (existing /api/autocomplete integration) expanded with letters, question
//                 words, prepositions and comparisons. This is the only real keyword data source wired up.
//   2. analyse  - the collected list goes to /api/keywords/ai-research in batches (DeepSeek classifies intent,
//                 priority, reason, action), then one synthesis call builds clusters and a content plan.
// Search volume, difficulty, CPC, competition, trends, SERP features, People Also Ask and related searches have no
// data source in this app, so they are never shown as numbers: the UI says "Not Available". The only real
// metrics attached are the site's own Search Console figures when a keyword matches.

export const MAX_DISCOVERED = 400;
export const MAX_ANALYSED = 200;
export const BATCH_SIZE = 40;
export const BATCH_CONCURRENCY = 3;
export const BATCH_RETRIES = 2;
const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
const QUESTION_WORDS = ["who", "what", "where", "when", "why", "how", "can", "are", "is", "which", "does", "do", "should"];
const GSC_SNAPSHOT_KEYS = ["new-keywords", "low-hanging-keywords", "lost-keywords", "branded-keywords"];

export function regionForCountry(countryName) {
  const name = String(countryName || "").toLowerCase();
  return AUTOCOMPLETE_REGIONS.find((r) => r.name.toLowerCase() === name) || AUTOCOMPLETE_REGIONS[0];
}

export function buildCollectionTasks(seed, region) {
  const tasks = [{ key: "autocomplete", query: seed, region }];
  for (const letter of LETTERS) tasks.push({ key: "autocomplete", query: `${seed} ${letter}`, region });
  for (const [categoryKey, category] of Object.entries(UBERSUGGEST_CATEGORIES)) {
    for (const modifier of category.modifiers) {
      tasks.push({ key: categoryKey, query: category.buildQuery(seed, modifier), region });
      for (const sub of category.subModifiers?.[modifier] || []) {
        tasks.push({ key: categoryKey, query: category.buildQuery(seed, sub), region });
      }
    }
  }
  return tasks;
}

export const isQuestionKeyword = (keyword) => QUESTION_WORDS.includes(String(keyword).trim().toLowerCase().split(/\s+/)[0]);
export const isLongTailKeyword = (keyword) => String(keyword).trim().split(/\s+/).length >= 4;

/** Order and cap a collected set; keywords closest to the seed and found by more routes come first. */
export function rankCollected(seed, results) {
  const seedWords = String(seed).toLowerCase().split(/\s+/).filter(Boolean);
  const map = new Map();
  for (const [source, suggestions] of Object.entries(results)) {
    for (const suggestion of suggestions) {
      const keyword = String(suggestion).trim();
      const key = keyword.toLowerCase();
      if (!keyword || key === String(seed).toLowerCase()) continue;
      const entry = map.get(key) || { keyword, sources: new Set() };
      entry.sources.add(source);
      map.set(key, entry);
    }
  }
  return [...map.values()]
    .map((e) => ({
      keyword: e.keyword,
      sources: [...e.sources],
      isQuestion: isQuestionKeyword(e.keyword),
      isLongTail: isLongTailKeyword(e.keyword),
      fit: seedWords.filter((w) => e.keyword.toLowerCase().includes(w)).length,
    }))
    .sort((a, b) => b.fit - a.fit || b.sources.length - a.sources.length || a.keyword.localeCompare(b.keyword))
    .slice(0, MAX_DISCOVERED)
    .map(({ fit, ...rest }) => rest);
}

export async function collectKeywords(seed, region, { onProgress } = {}) {
  const tasks = buildCollectionTasks(seed, region);
  const results = await fetchAutocompleteBatch(tasks, { batchSize: 4, onProgress });
  return rankCollected(seed, results);
}

const normKeyword = (k) => String(k || "").trim().toLowerCase().replace(/\s+/g, " ");

/** Map of normalised keyword -> real Search Console figures, from server keyword-intelligence rows (all-keywords view). */
export function gscMetricsFromRows(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = normKeyword(row?.keyword);
    const impressions = Number(row?.impressions);
    if (!key || !(impressions > 0) || map.has(key)) continue;
    map.set(key, {
      clicks: Number(row.clicks) || 0,
      impressions,
      position: Number(row.position) || 0,
      ctr: Number(row.ctr) || 0,
    });
  }
  return map;
}

/**
 * Map of lower-case keyword -> the site's real Search Console figures. With `rows` (server dataset) those are used and
 * the legacy project_data snapshots are ignored (they are no longer written and may be stale); without `rows` the
 * old snapshot path is the fallback. A snapshot the project list left out for size (named in project_data_omitted, so
 * absent here) is treated as no data - this fallback never fetches.
 */
export function gscMetricsFor(projectData, rows) {
  if (Array.isArray(rows)) return gscMetricsFromRows(rows);
  const map = new Map();
  if (!projectData || typeof projectData !== "object") return map;
  for (const key of GSC_SNAPSHOT_KEYS) {
    const snap = projectData[key];
    // Absent (never saved, or omitted from the size-shaped list): no data.
    if (!snap || !Array.isArray(snap.currentRows)) continue;
    for (const row of buildKeywordRows(snap.currentRows, [], snap.selectedSite || "")) {
      if (row.impressions > 0 && !map.has(row.keyword.toLowerCase())) {
        map.set(row.keyword.toLowerCase(), { clicks: row.clicks, impressions: row.impressions, position: row.position });
      }
    }
  }
  return map;
}

const rank = { High: 0, Medium: 1, Low: 2 };

/** Join collected keywords with the AI analysis (and GSC figures); unanalysed keywords are kept and marked. */
export function assembleResult({ seed, region, collected, analysed, plan, gsc = new Map(), failedBatches = 0 }) {
  const byKey = new Map(analysed.map((a) => [a.keyword.toLowerCase(), a]));
  const keywords = collected.map((c) => {
    const a = byKey.get(c.keyword.toLowerCase());
    return {
      ...c,
      analysed: Boolean(a),
      intent: a?.intent || "",
      priority: a?.priority || "",
      explanation: a?.explanation || "",
      action: a?.action || "",
      gsc: gsc.get(c.keyword.toLowerCase()) || null,
    };
  });
  const intents = {};
  for (const k of keywords) if (k.analysed) intents[k.intent] = (intents[k.intent] || 0) + 1;
  return {
    seed,
    region: region?.name || "",
    discovered: collected.length,
    analysedCount: analysed.length,
    failedBatches,
    keywords,
    intents,
    plan: plan || { clusters: [], content: [], gaps: [], internal_links: [] },
    createdAt: new Date().toISOString(),
  };
}

export const byPriority = (a, b) =>
  (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3) || (b.gsc?.impressions || 0) - (a.gsc?.impressions || 0);

export function selectViews(result) {
  const all = result?.keywords || [];
  const analysed = all.filter((k) => k.analysed);
  return {
    best: analysed.filter((k) => k.priority === "High").sort(byPriority),
    longTail: analysed.filter((k) => k.isLongTail).sort(byPriority),
    questions: all.filter((k) => k.isQuestion).sort(byPriority),
    all: [...all].sort(byPriority),
  };
}

async function postAction(body) {
  const response = await fetch("/api/keywords/ai-research", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    const error = new Error(data.error || "AI keyword request failed.");
    error.code = data.code;
    throw error;
  }
  return data;
}
export const aiPost = postAction;

async function withRetry(fn, retries = BATCH_RETRIES) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (error?.code === "DEEPSEEK_NOT_CONFIGURED") throw error; // retrying cannot help
    }
  }
  throw last;
}

/**
 * Analyse collected keywords with DeepSeek in batches (a few at a time), then synthesise clusters and content.
 * Failed batches are retried, then skipped (those keywords stay "not analysed"); a missing DeepSeek key aborts.
 */
export async function analyseCollected({ seed, projectId, collected, gsc, onProgress, post = postAction, isCancelled = () => false }) {
  const candidates = collected.slice(0, MAX_ANALYSED);
  const batches = [];
  for (let i = 0; i < candidates.length; i += BATCH_SIZE) batches.push(candidates.slice(i, i + BATCH_SIZE));

  const analysed = [];
  let failedBatches = 0;
  let done = 0;
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < batches.length && !isCancelled()) {
      const batch = batches[nextIndex++];
      try {
        const data = await withRetry(() =>
          post({
            action: "analyze",
            project_id: projectId,
            seed,
            keywords: batch.map((k) => ({ keyword: k.keyword, sources: k.sources, gsc: gsc.get(k.keyword.toLowerCase()) || undefined })),
          })
        );
        analysed.push(...data.analysed);
      } catch (error) {
        if (error?.code === "DEEPSEEK_NOT_CONFIGURED") throw error;
        failedBatches += 1;
      }
      done += 1;
      onProgress?.({ stage: "analyse", done, total: batches.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, batches.length) }, worker));
  if (!analysed.length) throw new Error("DeepSeek could not analyse any keywords. Please try again.");

  let plan = null;
  if (!isCancelled()) {
    onProgress?.({ stage: "synthesise", done: batches.length, total: batches.length });
    try {
      const top = [...analysed].sort((a, b) => (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3));
      plan = (await withRetry(() => post({ action: "synthesize", project_id: projectId, seed, keywords: top }))).plan;
    } catch (error) {
      if (error?.code === "DEEPSEEK_NOT_CONFIGURED") throw error;
      plan = null; // the keyword analysis is still useful without the plan
    }
  }
  return { analysed, plan, failedBatches };
}

export function exportRows(result, keywords) {
  return [
    ["Keyword", "Search intent", "AI priority", "Search volume", "Keyword difficulty", "Competition", "GSC impressions", "GSC clicks", "GSC position", "Question", "Long-tail", "AI explanation", "Recommended action"],
    ...keywords.map((k) => [
      k.keyword, k.intent || "Not analysed", k.priority || "", "Not Available", "Not Available", "Not Available",
      k.gsc ? k.gsc.impressions : "", k.gsc ? k.gsc.clicks : "", k.gsc && k.gsc.position ? k.gsc.position.toFixed(1) : "",
      k.isQuestion ? "Yes" : "", k.isLongTail ? "Yes" : "", k.explanation, k.action,
    ]),
  ];
}
