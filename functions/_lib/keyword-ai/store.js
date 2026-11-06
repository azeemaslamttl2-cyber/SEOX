import { insert, query } from "../mysql.js";

// Persistence for AI keyword research. Mirrors migration/mysql/20261107_keyword_ai.sql; the tables are also
// created on first use. Per user and project.
//   keyword_ai_analyses - one row per saved analysis (the whole result as JSON, small), newest wins.
//   keyword_saved       - the user's "Add to Keyword List" picks.

let tablesReady = null;

export function ensureKeywordAiTables() {
  if (!tablesReady) {
    tablesReady = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS keyword_ai_analyses (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id varchar(128) NOT NULL,
        project_id varchar(255) NOT NULL DEFAULT '',
        seed varchar(255) NOT NULL,
        region varchar(64) NOT NULL DEFAULT '',
        keyword_count int NOT NULL DEFAULT 0,
        result longtext NOT NULL,
        created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_kw_ai_project (user_id, project_id, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      await query(`CREATE TABLE IF NOT EXISTS keyword_saved (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id varchar(128) NOT NULL,
        project_id varchar(255) NOT NULL DEFAULT '',
        keyword varchar(255) NOT NULL,
        seed varchar(255) NOT NULL DEFAULT '',
        intent varchar(32) NOT NULL DEFAULT '',
        priority varchar(16) NOT NULL DEFAULT '',
        created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_kw_saved (user_id, project_id, keyword),
        KEY idx_kw_saved_project (user_id, project_id, id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    })().catch((error) => {
      tablesReady = null;
      throw error;
    });
  }
  return tablesReady;
}

const project = (value) => String(value ?? "").trim().slice(0, 255);

export async function saveAnalysis({ userId, projectId = "", seed, region = "", result }) {
  await ensureKeywordAiTables();
  const header = await insert(
    "INSERT INTO keyword_ai_analyses (user_id, project_id, seed, region, keyword_count, result) VALUES (?, ?, ?, ?, ?, ?)",
    [String(userId), project(projectId), String(seed).slice(0, 255), String(region).slice(0, 64), Array.isArray(result?.keywords) ? result.keywords.length : 0, JSON.stringify(result)]
  );
  const id = Number(header.insertId);
  // Keep the five newest per project.
  await query(
    `DELETE FROM keyword_ai_analyses WHERE user_id = ? AND project_id = ?
       AND id NOT IN (SELECT id FROM (SELECT id FROM keyword_ai_analyses WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 5) keep)`,
    [String(userId), project(projectId), String(userId), project(projectId)]
  );
  return id;
}

/** Newest saved analysis for the project, or null. The id is found on narrow columns first, then the row is read. */
export async function loadLatestAnalysis(userId, projectId = "") {
  await ensureKeywordAiTables();
  const ids = await query(
    "SELECT id FROM keyword_ai_analyses WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1",
    [String(userId), project(projectId)]
  );
  if (!ids[0]) return null;
  const rows = await query("SELECT id, seed, region, result, created_at FROM keyword_ai_analyses WHERE id = ? LIMIT 1", [ids[0].id]);
  const row = rows[0];
  if (!row) return null;
  let result = null;
  try {
    result = JSON.parse(row.result);
  } catch {
    return null;
  }
  return { id: Number(row.id), seed: row.seed, region: row.region, created_at: row.created_at, result };
}

export async function addSavedKeywords({ userId, projectId = "", seed = "", items }) {
  await ensureKeywordAiTables();
  let added = 0;
  for (const item of items) {
    const res = await query(
      "INSERT IGNORE INTO keyword_saved (user_id, project_id, keyword, seed, intent, priority) VALUES (?, ?, ?, ?, ?, ?)",
      [String(userId), project(projectId), String(item.keyword).slice(0, 255), String(seed).slice(0, 255), String(item.intent || "").slice(0, 32), String(item.priority || "").slice(0, 16)]
    );
    added += Number(res?.affectedRows || 0);
  }
  return added;
}

export async function listSavedKeywords(userId, projectId = "") {
  await ensureKeywordAiTables();
  const rows = await query(
    "SELECT keyword, seed, intent, priority, created_at FROM keyword_saved WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1000",
    [String(userId), project(projectId)]
  );
  return rows.map((r) => ({ keyword: r.keyword, seed: r.seed, intent: r.intent, priority: r.priority, created_at: r.created_at }));
}

export async function removeSavedKeyword(userId, projectId = "", keyword) {
  await ensureKeywordAiTables();
  const res = await query("DELETE FROM keyword_saved WHERE user_id = ? AND project_id = ? AND keyword = ?", [String(userId), project(projectId), String(keyword).slice(0, 255)]);
  return Number(res?.affectedRows || 0);
}
