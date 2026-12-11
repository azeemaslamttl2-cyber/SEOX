import { createHash } from "node:crypto";
import { insert, query } from "./mysql.js";
import { UBERSUGGEST_CATEGORIES } from "../../src/lib/keywordTools.js";
import { buildUniqueKeywords, normalizeKeyword, summarizeKeywords } from "../../src/lib/ubersuggestAnalysis.js";

// Persistence for /keywords/ubersuggest. Mirrors migration/mysql/20261105_keyword_ubersuggest_results.sql and
// migration/mysql/20261202_keyword_ubersuggest_unique_keywords.sql; the tables are also created on first use.
//
//   keyword_ubersuggest_searches  one row per (user, project, seed, region), reused on every re-run
//   keyword_ubersuggest_items     the raw suggestions of that search per category + modifier (kept for the
//                                 existing consumers: Content Writer and AI research read this shape)
//   keyword_ubersuggest_keywords  one row per (user, project, normalized keyword): the de-duplicated,
//                                 classified keywords, with every category the keyword appeared under

const MAX_PER_GROUP = 100;
const INSERT_CHUNK = 300;
const OVERRIDES = new Set(["include", "exclude"]);
let tablesReady = null;

export function ensureKeywordUbersuggestTables() {
  if (!tablesReady) {
    tablesReady = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS keyword_ubersuggest_searches (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id varchar(128) NOT NULL,
        project_id varchar(255) NOT NULL DEFAULT '',
        keyword varchar(512) NOT NULL,
        region_code varchar(8) NOT NULL,
        result_count int NOT NULL DEFAULT 0,
        created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_kw_uber_user_project (user_id, project_id, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      await query(`CREATE TABLE IF NOT EXISTS keyword_ubersuggest_items (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        search_id bigint UNSIGNED NOT NULL,
        category varchar(32) NOT NULL,
        modifier varchar(32) NOT NULL,
        position int NOT NULL DEFAULT 0,
        keyword varchar(512) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_kw_uber_item_search (search_id, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      await query(`CREATE TABLE IF NOT EXISTS keyword_ubersuggest_keywords (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id varchar(128) NOT NULL,
        project_id varchar(255) NOT NULL DEFAULT '',
        norm_hash char(40) NOT NULL,
        normalized_keyword varchar(512) NOT NULL,
        keyword varchar(512) NOT NULL,
        seed_keyword varchar(512) NOT NULL,
        seed_normalized varchar(512) NOT NULL,
        region_code varchar(8) NOT NULL DEFAULT '',
        categories text NOT NULL,
        classifications text NOT NULL,
        relevance_score decimal(4,2) NOT NULL DEFAULT 0,
        relevance_status varchar(16) NOT NULL DEFAULT 'review',
        is_seed tinyint(1) NOT NULL DEFAULT 0,
        detected_year smallint NULL,
        source varchar(64) NOT NULL DEFAULT 'Google Autocomplete',
        user_override varchar(16) NULL,
        created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_kw_uber_keyword (user_id, project_id, norm_hash),
        KEY idx_kw_uber_kw_seed (user_id, project_id, seed_normalized(191))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      // Older installs created the searches table without the columns used to find and order a re-run.
      const columns = new Set((await query("SHOW COLUMNS FROM keyword_ubersuggest_searches")).map((row) => row.Field));
      if (!columns.has("seed_normalized")) {
        await query("ALTER TABLE keyword_ubersuggest_searches ADD COLUMN seed_normalized varchar(512) NOT NULL DEFAULT ''");
      }
      if (!columns.has("updated_at")) {
        await query("ALTER TABLE keyword_ubersuggest_searches ADD COLUMN updated_at datetime NULL");
      }
    })().catch((error) => {
      tablesReady = null;
      throw error;
    });
  }
  return tablesReady;
}

function cleanList(value) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(value) ? value : []) {
    const keyword = String(item ?? "").trim().slice(0, 200);
    const key = normalizeKeyword(keyword);
    if (!keyword || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(keyword);
    if (out.length >= MAX_PER_GROUP) break;
  }
  return out;
}

/** Fixed shape: every category and modifier the page knows about, each a cleaned list. */
export function normalizeUbersuggestResults(results) {
  const out = {};
  for (const [categoryKey, category] of Object.entries(UBERSUGGEST_CATEGORIES)) {
    out[categoryKey] = Object.fromEntries(
      category.modifiers.map((modifier) => [modifier, cleanList(results?.[categoryKey]?.[modifier])])
    );
  }
  return out;
}

export function cleanBrandTerms(value) {
  return (Array.isArray(value) ? value : String(value ?? "").split(","))
    .map((term) => normalizeKeyword(term))
    .filter((term) => term.length > 2)
    .slice(0, 5);
}

const hashKeyword = (normalized) => createHash("sha1").update(normalized).digest("hex");
const clip = (value, max) => String(value ?? "").slice(0, max);

function parseJsonList(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function mergeCategories(existing, incoming) {
  const out = [...existing];
  for (const item of incoming) {
    if (!out.some((c) => c.category === item.category && c.modifier === item.modifier)) out.push(item);
  }
  return out;
}

/**
 * Safe bulk upsert of unique keywords for one project. Keeps the first-seen keyword text and any
 * Include/Exclude decision; adds new category associations; refreshes relevance for the current seed.
 */
export async function upsertUniqueKeywords({ userId, projectId = "", seed, regionCode, keywords }) {
  const project = clip(projectId, 255);
  const seedNormalized = clip(normalizeKeyword(seed), 512);
  const rows = keywords.map((entry) => ({ ...entry, hash: hashKeyword(entry.normalized) }));
  const existing = new Map();
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    const found = await query(
      `SELECT norm_hash, seed_normalized, categories FROM keyword_ubersuggest_keywords
        WHERE user_id = ? AND project_id = ? AND norm_hash IN (${chunk.map(() => "?").join(", ")})`,
      [String(userId), project, ...chunk.map((row) => row.hash)]
    );
    for (const row of found) existing.set(row.norm_hash, row);
  }
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    const values = chunk.flatMap((entry) => {
      const previous = existing.get(entry.hash);
      // Categories describe the keyword for one seed; a different seed starts its own associations.
      const categories = previous && previous.seed_normalized === seedNormalized
        ? mergeCategories(parseJsonList(previous.categories), entry.categories)
        : entry.categories;
      return [
        String(userId), project, entry.hash, clip(entry.normalized, 512), clip(entry.keyword, 512),
        clip(seed, 512), seedNormalized, clip(regionCode, 8), JSON.stringify(categories),
        JSON.stringify(entry.classifications), entry.relevance_score, entry.relevance_status,
        entry.is_seed ? 1 : 0, entry.detected_year, clip(entry.source, 64),
      ];
    });
    await insert(
      `INSERT INTO keyword_ubersuggest_keywords
        (user_id, project_id, norm_hash, normalized_keyword, keyword, seed_keyword, seed_normalized, region_code,
         categories, classifications, relevance_score, relevance_status, is_seed, detected_year, source)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}
       ON DUPLICATE KEY UPDATE
         seed_keyword = VALUES(seed_keyword), seed_normalized = VALUES(seed_normalized),
         region_code = VALUES(region_code), categories = VALUES(categories),
         classifications = VALUES(classifications), relevance_score = VALUES(relevance_score),
         relevance_status = VALUES(relevance_status), is_seed = VALUES(is_seed),
         detected_year = VALUES(detected_year), updated_at = CURRENT_TIMESTAMP`,
      values
    );
  }
}

async function findSearch(userId, project, seedNormalized, regionCode) {
  const rows = await query(
    `SELECT id, keyword, region_code FROM keyword_ubersuggest_searches
      WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 200`,
    [String(userId), project]
  );
  return rows.find((row) => row.region_code === regionCode && normalizeKeyword(row.keyword) === seedNormalized) || null;
}

/** Saves a run: reuses the project's search for this seed + region, adds only suggestions it lacks, upserts keywords. */
export async function saveKeywordUbersuggestSearch({ userId, projectId = "", keyword, regionCode, results, brandTerms = [] }) {
  await ensureKeywordUbersuggestTables();
  const project = clip(projectId, 255);
  const seedNormalized = clip(normalizeKeyword(keyword), 512);
  const built = buildUniqueKeywords(keyword, results, { regionCode, brandTerms });
  const rows = [];
  for (const [categoryKey, group] of Object.entries(results)) {
    for (const [modifier, list] of Object.entries(group)) {
      list.forEach((item, i) => rows.push([categoryKey, modifier, i, item]));
    }
  }

  let searchId;
  const reused = await findSearch(userId, project, seedNormalized, regionCode);
  if (reused) {
    searchId = Number(reused.id);
    await query(
      "UPDATE keyword_ubersuggest_searches SET result_count = ?, seed_normalized = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [rows.length, seedNormalized, searchId]
    );
  } else {
    const header = await insert(
      `INSERT INTO keyword_ubersuggest_searches (user_id, project_id, keyword, region_code, result_count, seed_normalized, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [String(userId), project, clip(keyword, 512), clip(regionCode, 8), rows.length, seedNormalized]
    );
    searchId = Number(header.insertId);
  }

  const present = new Set(
    (await query("SELECT category, modifier, keyword FROM keyword_ubersuggest_items WHERE search_id = ?", [searchId]))
      .map((row) => `${row.category}\u0000${row.modifier}\u0000${normalizeKeyword(row.keyword)}`)
  );
  const fresh = rows.filter(([category, modifier, , item]) => !present.has(`${category}\u0000${modifier}\u0000${normalizeKeyword(item)}`));
  for (let start = 0; start < fresh.length; start += INSERT_CHUNK) {
    const chunk = fresh.slice(start, start + INSERT_CHUNK);
    await insert(
      `INSERT INTO keyword_ubersuggest_items (search_id, category, modifier, position, keyword)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?)").join(", ")}`,
      chunk.flatMap(([category, modifier, position, item]) => [searchId, category, modifier, position, item])
    );
  }

  await upsertUniqueKeywords({ userId, projectId: project, seed: keyword, regionCode, keywords: built.keywords });
  return searchId;
}

/** Rebuild the page's { category: { modifier: [keywords] } } with every key present. */
export async function loadKeywordUbersuggestResults(searchId) {
  await ensureKeywordUbersuggestTables();
  const rows = await query(
    "SELECT category, modifier, keyword FROM keyword_ubersuggest_items WHERE search_id = ? ORDER BY id ASC",
    [Number(searchId)]
  );
  const results = normalizeUbersuggestResults({});
  for (const row of rows) {
    if (results[row.category]?.[row.modifier]) results[row.category][row.modifier].push(row.keyword);
  }
  return results;
}

function shapeKeywordRow(row) {
  return {
    id: Number(row.id),
    keyword: row.keyword,
    normalized: row.normalized_keyword,
    seed_keyword: row.seed_keyword,
    categories: parseJsonList(row.categories),
    classifications: parseJsonList(row.classifications),
    relevance_score: Number(row.relevance_score),
    relevance_status: row.relevance_status,
    user_override: row.user_override || null,
    is_seed: Boolean(row.is_seed),
    detected_year: row.detected_year === null || row.detected_year === undefined ? null : Number(row.detected_year),
    source: row.source,
  };
}

export async function loadUniqueKeywords(userId, projectId, seedNormalized) {
  await ensureKeywordUbersuggestTables();
  const rows = await query(
    `SELECT id, keyword, normalized_keyword, seed_keyword, categories, classifications, relevance_score,
            relevance_status, user_override, is_seed, detected_year, source
       FROM keyword_ubersuggest_keywords
      WHERE user_id = ? AND project_id = ? AND seed_normalized = ?`,
    [String(userId), clip(projectId, 255), clip(seedNormalized, 512)]
  );
  return rows.map(shapeKeywordRow);
}

export async function loadLatestKeywordUbersuggestSearch(userId, projectId = "", { brandTerms = [] } = {}) {
  await ensureKeywordUbersuggestTables();
  const project = clip(projectId, 255);
  const rows = await query(
    `SELECT id, keyword, region_code, result_count, created_at FROM keyword_ubersuggest_searches
      WHERE user_id = ? AND project_id = ? ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 1`,
    [String(userId), project]
  );
  const search = rows[0];
  if (!search) return null;
  const results = await loadKeywordUbersuggestResults(search.id);
  const seedNormalized = normalizeKeyword(search.keyword);
  let keywords = await loadUniqueKeywords(userId, project, seedNormalized);
  if (!keywords.length) {
    // A search saved before unique keywords existed: build them from its saved suggestions once.
    const built = buildUniqueKeywords(search.keyword, results, { regionCode: search.region_code, brandTerms });
    await upsertUniqueKeywords({ userId, projectId: project, seed: search.keyword, regionCode: search.region_code, keywords: built.keywords });
    keywords = await loadUniqueKeywords(userId, project, seedNormalized);
  }
  const rawCount = Number(search.result_count) || 0;
  return {
    search: { id: Number(search.id), keyword: search.keyword, region_code: search.region_code, created_at: search.created_at },
    results,
    keywords,
    summary: summarizeKeywords(keywords, rawCount),
  };
}

/** Records a user's Include / Exclude decision on one of their project's keywords. Returns false if not theirs. */
export async function setKeywordOverride(userId, projectId, keywordId, action) {
  await ensureKeywordUbersuggestTables();
  const value = action === "reset" ? null : action;
  if (value !== null && !OVERRIDES.has(value)) throw Object.assign(new Error("Action must be include, exclude or reset."), { status: 422 });
  const result = await query(
    "UPDATE keyword_ubersuggest_keywords SET user_override = ? WHERE id = ? AND user_id = ? AND project_id = ?",
    [value, Number(keywordId), String(userId), clip(projectId, 255)]
  );
  return Number(result?.affectedRows || 0) > 0;
}
