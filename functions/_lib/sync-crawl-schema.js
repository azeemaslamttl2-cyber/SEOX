// Additive schema for the server-side crawl page store (automated project sync, stage 2).
// Every statement is CREATE TABLE IF NOT EXISTS, so repeated calls are harmless.
// No foreign key to user_projects (project rows can be deleted independently).
// Mirrored in mysql_tables.sql.

const CRAWL_TABLE_STATEMENTS = [
  `
    CREATE TABLE IF NOT EXISTS project_crawl_pages (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      url_hash CHAR(64) NOT NULL,
      url VARCHAR(1000) NOT NULL,
      status_code SMALLINT NULL,
      content_hash CHAR(64) NULL,
      prev_content_hash CHAR(64) NULL,
      title VARCHAR(500) NULL,
      meta_description VARCHAR(1000) NULL,
      canonical VARCHAR(1000) NULL,
      h1 VARCHAR(500) NULL,
      robots_meta VARCHAR(255) NULL,
      content_type VARCHAR(120) NULL,
      size_kb INT NULL,
      load_ms INT NULL,
      depth SMALLINT NOT NULL DEFAULT 0,
      state VARCHAR(20) NOT NULL,
      consecutive_failures SMALLINT NOT NULL DEFAULT 0,
      first_seen_at DATETIME NOT NULL,
      last_crawled_at DATETIME NOT NULL,
      last_changed_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_crawl_pages_url (user_id, project_id, url_hash),
      KEY idx_project_crawl_pages_state (user_id, project_id, state)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_crawl_state (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'idle',
      cycle_started_at DATETIME NULL,
      frontier JSON NULL,
      seen_count INT NOT NULL DEFAULT 0,
      sitemap_done TINYINT(1) NOT NULL DEFAULT 0,
      pages_this_cycle INT NOT NULL DEFAULT 0,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_crawl_state_project (user_id, project_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
];

export async function ensureSyncCrawlTables(pool) {
  if (!pool) return;
  for (const sql of CRAWL_TABLE_STATEMENTS) {
    await pool.query(sql);
  }
}
