// Localization data kept per completed Site Audit crawl. The crawl itself is overwritten by the next one
// (project_data.crawlState), so what the report needs is copied here when a finished crawl is saved.
// Additive table, mirrored in mysql_tables.sql. Rows are never deleted or recalculated.
import { query, queryOne, update } from "./mysql.js";
import { isLightValue } from "./project-data-guard.js";
import { compactLocalizationPages, localizationDataStatus } from "../../src/lib/localizationReport.js";

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS auditor_localization_snapshots (
    id BIGINT NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    project_id VARCHAR(255) NOT NULL,
    crawl_key VARCHAR(40) NOT NULL,
    project_url VARCHAR(500) NULL,
    finished_at DATETIME NOT NULL,
    crawled_count INT NOT NULL DEFAULT 0,
    html_pages INT NOT NULL DEFAULT 0,
    data_status VARCHAR(10) NOT NULL,
    pages MEDIUMTEXT NOT NULL,
    created_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_localization_snapshot (user_id, project_id, crawl_key),
    KEY idx_localization_snapshot_date (user_id, project_id, finished_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
`;

// Times are stored and returned as UTC, independent of the server's time zone.
const COLUMNS = `id, project_url, DATE_FORMAT(finished_at, '%Y-%m-%dT%H:%i:%sZ') AS finished_at, crawled_count, html_pages, data_status`;

let tableReady = null;
function ensureTable() {
  tableReady ||= query(CREATE_TABLE).catch((error) => {
    tableReady = null;
    throw error;
  });
  return tableReady;
}

const toIso = (value) => {
  const time = Date.parse(value || "");
  return Number.isFinite(time) ? new Date(time).toISOString() : "";
};

const toSummary = (row) => ({
  id: String(row.id),
  crawledAt: row.finished_at,
  status: "complete",
  projectUrl: row.project_url || "",
  crawledCount: Number(row.crawled_count),
  htmlPages: Number(row.html_pages),
  dataStatus: row.data_status,
});

/** Records one finished crawl. Saving the same crawl again updates its row; another crawl never touches it. */
export async function recordCrawl(userId, projectId, crawlState) {
  const stats = crawlState?.stats;
  const finishedAt = toIso(stats?.finishedAt);
  if (crawlState?.status !== "complete" || !finishedAt || isLightValue(crawlState) || !stats.latestUrls?.length) return false;
  const pages = compactLocalizationPages(stats.latestUrls);
  const project = await queryOne("SELECT full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1", [userId, projectId]);
  if (!project) return false;
  await ensureTable();
  // A crawl is identified by when it started, so a re-save with a later finish time stays one entry.
  const crawlKey = toIso(stats.startedAt) || finishedAt;
  // Assignments run left to right: crawled_count goes last so the guards compare against the stored value.
  const keepFuller = (column) => `${column} = IF(VALUES(crawled_count) >= crawled_count, VALUES(${column}), ${column})`;
  await update(
    `INSERT INTO auditor_localization_snapshots
       (user_id, project_id, crawl_key, project_url, finished_at, crawled_count, html_pages, data_status, pages, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE ${["finished_at", "html_pages", "data_status", "pages", "crawled_count"].map(keepFuller).join(", ")}`,
    [
      userId, projectId, crawlKey, project.full_url || "", finishedAt.slice(0, 19).replace("T", " "),
      Number(stats.crawledCount) || stats.latestUrls.length, pages.length, localizationDataStatus(pages), JSON.stringify(pages),
    ]
  );
  return true;
}

/** Crawls completed before this table existed: the one still saved on the project can be recorded once. */
async function recordSavedCrawl(userId, projectId) {
  const head = await queryOne(
    `SELECT JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.crawlState.status')) AS status,
            JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.crawlState.stats.startedAt')) AS started_at,
            JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.crawlState.stats.finishedAt')) AS finished_at
     FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [userId, projectId]
  );
  if (head?.status !== "complete" || !toIso(head.finished_at)) return;
  const known = await queryOne(
    "SELECT 1 AS present FROM auditor_localization_snapshots WHERE user_id = ? AND project_id = ? AND crawl_key = ? LIMIT 1",
    [userId, projectId, toIso(head.started_at) || toIso(head.finished_at)]
  );
  if (known) return;
  const row = await queryOne(
    "SELECT JSON_EXTRACT(project_data, '$.crawlState') AS state FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1",
    [userId, projectId]
  );
  await recordCrawl(userId, projectId, typeof row?.state === "string" ? JSON.parse(row.state) : row?.state);
}

export async function listCrawls(userId, projectId) {
  await ensureTable();
  await recordSavedCrawl(userId, projectId).catch((error) => console.warn("Localization history:", error?.message));
  const rows = await query(
    `SELECT ${COLUMNS} FROM auditor_localization_snapshots WHERE user_id = ? AND project_id = ? ORDER BY auditor_localization_snapshots.finished_at DESC LIMIT 100`,
    [userId, projectId]
  );
  return rows.map(toSummary);
}

export async function loadCrawl(userId, projectId, crawlId) {
  await ensureTable();
  const row = /^\d{1,18}$/.test(String(crawlId || ""))
    ? await queryOne(
        `SELECT ${COLUMNS}, pages FROM auditor_localization_snapshots WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1`,
        [crawlId, userId, projectId]
      )
    : null;
  if (!row) {
    const error = new Error("This crawl is no longer available");
    error.status = 404;
    throw error;
  }
  return { ...toSummary(row), pages: JSON.parse(row.pages) };
}
