import { insert, query } from "./mysql.js";

// Persistence for the Dashboard "Keyword Bucket", per user and project.
// Mirrors migration/mysql/20261106_keyword_bucket.sql; the table is also created on first use.
// Each generation is one batch; the latest batch is the bucket. Older batches are pruned after a
// new one is saved, so a failed regeneration never leaves the project with an empty bucket.

const INSERT_CHUNK = 200;
let tableReady = null;

export function ensureKeywordBucketTable() {
  if (!tableReady) {
    tableReady = query(`CREATE TABLE IF NOT EXISTS keyword_bucket (
      id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id varchar(128) NOT NULL,
      project_id varchar(255) NOT NULL DEFAULT '',
      batch_id bigint UNSIGNED NOT NULL,
      position int NOT NULL DEFAULT 0,
      keyword varchar(512) NOT NULL,
      search_volume bigint NOT NULL DEFAULT 0,
      cpc decimal(12,4) NOT NULL DEFAULT 0,
      competition varchar(32) DEFAULT NULL,
      source_domain varchar(512) NOT NULL DEFAULT '',
      created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_kw_bucket_project (user_id, project_id, batch_id, position)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`).catch((error) => {
      tableReady = null;
      throw error;
    });
  }
  return tableReady;
}

const clean = (value) => String(value ?? "").trim().slice(0, 255);

export async function saveKeywordBucket({ userId, projectId = "", domain = "", keywords }) {
  await ensureKeywordBucketTable();
  const user = String(userId);
  const project = clean(projectId);
  const batchId = Date.now();
  const rows = (Array.isArray(keywords) ? keywords : []).filter((item) => item?.keyword);
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    await insert(
      `INSERT INTO keyword_bucket (user_id, project_id, batch_id, position, keyword, search_volume, cpc, competition, source_domain)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
      chunk.flatMap((item, i) => [
        user,
        project,
        batchId,
        start + i,
        String(item.keyword).slice(0, 512),
        Number(item.search_volume) || 0,
        Number(item.cpc) || 0,
        item.competition || null,
        String(domain || "").slice(0, 512),
      ])
    );
  }
  await query("DELETE FROM keyword_bucket WHERE user_id = ? AND project_id = ? AND batch_id <> ?", [user, project, batchId]);
  return batchId;
}

export async function loadKeywordBucket(userId, projectId = "") {
  await ensureKeywordBucketTable();
  const rows = await query(
    `SELECT keyword, search_volume, cpc, competition, source_domain, batch_id FROM keyword_bucket
      WHERE user_id = ? AND project_id = ?
        AND batch_id = (SELECT MAX(batch_id) FROM keyword_bucket WHERE user_id = ? AND project_id = ?)
      ORDER BY position ASC`,
    [String(userId), clean(projectId), String(userId), clean(projectId)]
  );
  if (!rows.length) return null;
  return {
    generated_at: new Date(Number(rows[0].batch_id)).toISOString(),
    domain: rows[0].source_domain || "",
    keywords: rows.map((row) => ({
      keyword: row.keyword,
      search_volume: Number(row.search_volume) || 0,
      cpc: Number(row.cpc) || 0,
      competition: row.competition || null,
    })),
  };
}
