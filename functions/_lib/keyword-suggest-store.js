import { insert, query } from "./mysql.js";

// Persistence for /keywords/suggest. Mirrors migration/mysql/20261105_keyword_suggest_results.sql;
// the tables are also created on first use.

const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
const DIGITS = "0123456789".split("");
const MAX_PER_GROUP = 100;
const INSERT_CHUNK = 300;
let tablesReady = null;

export function ensureKeywordSuggestTables() {
  if (!tablesReady) {
    tablesReady = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS keyword_suggest_searches (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id varchar(128) NOT NULL,
        project_id varchar(255) NOT NULL DEFAULT '',
        keyword varchar(512) NOT NULL,
        region_code varchar(8) NOT NULL,
        result_count int NOT NULL DEFAULT 0,
        created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_kw_suggest_user_project (user_id, project_id, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      await query(`CREATE TABLE IF NOT EXISTS keyword_suggest_items (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        search_id bigint UNSIGNED NOT NULL,
        group_type varchar(8) NOT NULL,
        group_key varchar(8) NOT NULL DEFAULT '',
        position int NOT NULL DEFAULT 0,
        keyword varchar(512) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_kw_suggest_item_search (search_id, id)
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

/** Validate the client payload into { suggestions, letters, numbers } with fixed keys. */
export function normalizeSuggestGroups(body) {
  const letters = {};
  for (const letter of LETTERS) letters[letter.toUpperCase()] = cleanList(body?.letters?.[letter.toUpperCase()]);
  const numbers = {};
  for (const digit of DIGITS) numbers[digit] = cleanList(body?.numbers?.[digit]);
  return { suggestions: cleanList(body?.suggestions), letters, numbers };
}

export async function saveKeywordSuggestSearch({ userId, projectId = "", keyword, regionCode, groups }) {
  await ensureKeywordSuggestTables();
  const rows = [];
  groups.suggestions.forEach((item, i) => rows.push(["base", "", i, item]));
  for (const [key, list] of Object.entries(groups.letters)) list.forEach((item, i) => rows.push(["letter", key, i, item]));
  for (const [key, list] of Object.entries(groups.numbers)) list.forEach((item, i) => rows.push(["number", key, i, item]));

  const header = await insert(
    "INSERT INTO keyword_suggest_searches (user_id, project_id, keyword, region_code, result_count) VALUES (?, ?, ?, ?, ?)",
    [String(userId), String(projectId || "").slice(0, 255), String(keyword).slice(0, 512), String(regionCode).slice(0, 8), rows.length]
  );
  const searchId = Number(header.insertId);
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    await insert(
      `INSERT INTO keyword_suggest_items (search_id, group_type, group_key, position, keyword)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?)").join(", ")}`,
      chunk.flatMap(([type, key, position, item]) => [searchId, type, key, position, item])
    );
  }
  return searchId;
}

/** Rebuild { suggestions, letters, numbers } with every A-Z / 0-9 key present, as the page expects. */
export async function loadKeywordSuggestGroups(searchId) {
  await ensureKeywordSuggestTables();
  const rows = await query(
    "SELECT group_type, group_key, keyword FROM keyword_suggest_items WHERE search_id = ? ORDER BY id ASC",
    [Number(searchId)]
  );
  const letters = Object.fromEntries(LETTERS.map((l) => [l.toUpperCase(), []]));
  const numbers = Object.fromEntries(DIGITS.map((d) => [d, []]));
  const suggestions = [];
  for (const row of rows) {
    if (row.group_type === "base") suggestions.push(row.keyword);
    else if (row.group_type === "letter" && letters[row.group_key]) letters[row.group_key].push(row.keyword);
    else if (row.group_type === "number" && numbers[row.group_key]) numbers[row.group_key].push(row.keyword);
  }
  return { suggestions, letters, numbers };
}

export async function loadLatestKeywordSuggestSearch(userId, projectId = "") {
  await ensureKeywordSuggestTables();
  const rows = await query(
    `SELECT id, keyword, region_code, created_at FROM keyword_suggest_searches
      WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1`,
    [String(userId), String(projectId || "").slice(0, 255)]
  );
  const search = rows[0];
  if (!search) return null;
  return {
    search: { id: Number(search.id), keyword: search.keyword, region_code: search.region_code, created_at: search.created_at },
    ...(await loadKeywordSuggestGroups(search.id)),
  };
}
