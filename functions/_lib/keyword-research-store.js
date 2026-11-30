import { insert, query } from "./mysql.js";

// Persistence for /keywords/research. Mirrors migration/mysql/20261105_keyword_research_results.sql;
// the tables are also created on first use, like the other feature tables.

const INSERT_CHUNK = 200;
let tablesReady = null;

export function ensureKeywordResearchTables() {
  if (!tablesReady) {
    tablesReady = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS keyword_research_searches (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id varchar(128) NOT NULL,
        project_id varchar(255) NOT NULL DEFAULT '',
        mode varchar(16) NOT NULL,
        query varchar(512) NOT NULL,
        location_code int NOT NULL,
        language_code varchar(10) NOT NULL,
        source varchar(16) NOT NULL,
        estimated tinyint(1) NOT NULL DEFAULT 0,
        cost decimal(12,6) NOT NULL DEFAULT 0,
        result_count int NOT NULL DEFAULT 0,
        created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_kw_search_user_time (user_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      // Tables created before projects were tracked need the column added once.
      const [hasProject] = await query(
        `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'keyword_research_searches' AND COLUMN_NAME = 'project_id'`
      );
      if (!Number(hasProject?.n)) {
        await query("ALTER TABLE keyword_research_searches ADD COLUMN project_id varchar(255) NOT NULL DEFAULT '' AFTER user_id");
        await query("ALTER TABLE keyword_research_searches ADD KEY idx_kw_search_user_project (user_id, project_id, id)");
      }
      await query(`CREATE TABLE IF NOT EXISTS keyword_research_results (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        search_id bigint UNSIGNED NOT NULL,
        position int NOT NULL DEFAULT 0,
        keyword varchar(512) NOT NULL,
        search_volume bigint NOT NULL DEFAULT 0,
        cpc decimal(12,4) NOT NULL DEFAULT 0,
        competition varchar(32) DEFAULT NULL,
        competition_index int DEFAULT NULL,
        low_top_of_page_bid decimal(12,4) NOT NULL DEFAULT 0,
        high_top_of_page_bid decimal(12,4) NOT NULL DEFAULT 0,
        monthly_searches json DEFAULT NULL,
        PRIMARY KEY (id),
        KEY idx_kw_result_search (search_id, position)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    })().catch((error) => {
      tablesReady = null;
      throw error;
    });
  }
  return tablesReady;
}

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const nullableInt = (value) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Math.round(Number(value)));

/** Insert one search and its rows; resolves with the new search id. */
export async function saveKeywordSearch({ userId, projectId = "", mode, query: term, locationCode, languageCode, source, estimated, cost, results }) {
  await ensureKeywordResearchTables();
  const header = await insert(
    `INSERT INTO keyword_research_searches
       (user_id, project_id, mode, query, location_code, language_code, source, estimated, cost, result_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [String(userId), String(projectId || "").slice(0, 255), mode, String(term).slice(0, 512), Number(locationCode), languageCode, source, estimated ? 1 : 0, num(cost), results.length]
  );
  const searchId = Number(header.insertId);

  for (let start = 0; start < results.length; start += INSERT_CHUNK) {
    const chunk = results.slice(start, start + INSERT_CHUNK);
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const params = chunk.flatMap((item, offset) => [
      searchId,
      start + offset,
      String(item.keyword || "").slice(0, 512),
      Math.round(num(item.search_volume)),
      num(item.cpc),
      item.competition === undefined || item.competition === null ? null : String(item.competition).slice(0, 32),
      nullableInt(item.competition_index),
      num(item.low_top_of_page_bid),
      num(item.high_top_of_page_bid),
      Array.isArray(item.monthly_searches) && item.monthly_searches.length ? JSON.stringify(item.monthly_searches) : null,
    ]);
    await insert(
      `INSERT INTO keyword_research_results
         (search_id, position, keyword, search_volume, cpc, competition, competition_index,
          low_top_of_page_bid, high_top_of_page_bid, monthly_searches)
       VALUES ${placeholders}`,
      params
    );
  }
  return searchId;
}

/** The user's most recent saved search for a project (header + rows), or null. */
export async function loadLatestKeywordSearch(userId, projectId = "", { withResults = false } = {}) {
  await ensureKeywordResearchTables();
  const rows = await query(
    `SELECT id, mode, query, location_code, language_code, source, estimated, cost, result_count, created_at
       FROM keyword_research_searches WHERE user_id = ? AND project_id = ?${withResults ? " AND result_count > 0" : ""} ORDER BY id DESC LIMIT 1`,
    [String(userId), String(projectId || "").slice(0, 255)]
  );
  const search = rows[0];
  if (!search) return null;
  return {
    search: {
      id: Number(search.id),
      mode: search.mode,
      query: search.query,
      location_code: Number(search.location_code),
      language_code: search.language_code,
      project_id: projectId || "",
      source: search.source,
      estimated: Boolean(search.estimated),
      cost: Number(search.cost),
      created_at: search.created_at,
    },
    results: await loadKeywordSearch(search.id),
  };
}

/** The last query the user searched in each mode for a project: { seed, domain } ('' when never). */
export async function latestQueriesByMode(userId, projectId = "", run = null) {
  if (!run) await ensureKeywordResearchTables();
  const owner = [String(userId), String(projectId || "").slice(0, 255)];
  const rows = await (run || query)(
    `SELECT mode, query FROM keyword_research_searches
      WHERE user_id = ? AND project_id = ? AND id IN (
        SELECT MAX(id) FROM keyword_research_searches WHERE user_id = ? AND project_id = ? GROUP BY mode)`,
    [...owner, ...owner]
  );
  const latest = (mode) => (rows || []).find((row) => row.mode === mode)?.query || "";
  return { seed: latest("seed"), domain: latest("domain") };
}

/** Read a saved search back in the shape the research API has always returned. */
export async function loadKeywordSearch(searchId) {
  await ensureKeywordResearchTables();
  const rows = await query(
    `SELECT keyword, search_volume, cpc, competition, competition_index,
            low_top_of_page_bid, high_top_of_page_bid, monthly_searches
       FROM keyword_research_results WHERE search_id = ? ORDER BY position ASC`,
    [Number(searchId)]
  );
  return rows.map((row) => {
    let monthly = row.monthly_searches;
    if (typeof monthly === "string") {
      try { monthly = JSON.parse(monthly); } catch { monthly = []; }
    }
    return {
      keyword: row.keyword,
      search_volume: Number(row.search_volume),
      competition: row.competition,
      competition_index: row.competition_index === null ? null : Number(row.competition_index),
      cpc: Number(row.cpc),
      low_top_of_page_bid: Number(row.low_top_of_page_bid),
      high_top_of_page_bid: Number(row.high_top_of_page_bid),
      monthly_searches: Array.isArray(monthly) ? monthly : [],
    };
  });
}
