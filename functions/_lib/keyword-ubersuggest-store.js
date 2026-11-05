import { insert, query } from "./mysql.js";
import { UBERSUGGEST_CATEGORIES } from "../../src/lib/keywordTools.js";

// Persistence for /keywords/ubersuggest. Mirrors migration/mysql/20261105_keyword_ubersuggest_results.sql;
// the tables are also created on first use.

const MAX_PER_GROUP = 100;
const INSERT_CHUNK = 300;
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
    const key = keyword.toLowerCase();
    if (!keyword || seen.has(key)) continue;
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

export async function saveKeywordUbersuggestSearch({ userId, projectId = "", keyword, regionCode, results }) {
  await ensureKeywordUbersuggestTables();
  const rows = [];
  for (const [categoryKey, group] of Object.entries(results)) {
    for (const [modifier, list] of Object.entries(group)) {
      list.forEach((item, i) => rows.push([categoryKey, modifier, i, item]));
    }
  }
  const header = await insert(
    "INSERT INTO keyword_ubersuggest_searches (user_id, project_id, keyword, region_code, result_count) VALUES (?, ?, ?, ?, ?)",
    [String(userId), String(projectId || "").slice(0, 255), String(keyword).slice(0, 512), String(regionCode).slice(0, 8), rows.length]
  );
  const searchId = Number(header.insertId);
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    await insert(
      `INSERT INTO keyword_ubersuggest_items (search_id, category, modifier, position, keyword)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?)").join(", ")}`,
      chunk.flatMap(([category, modifier, position, item]) => [searchId, category, modifier, position, item])
    );
  }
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

export async function loadLatestKeywordUbersuggestSearch(userId, projectId = "") {
  await ensureKeywordUbersuggestTables();
  const rows = await query(
    `SELECT id, keyword, region_code, created_at FROM keyword_ubersuggest_searches
      WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1`,
    [String(userId), String(projectId || "").slice(0, 255)]
  );
  const search = rows[0];
  if (!search) return null;
  return {
    search: { id: Number(search.id), keyword: search.keyword, region_code: search.region_code, created_at: search.created_at },
    results: await loadKeywordUbersuggestResults(search.id),
  };
}
