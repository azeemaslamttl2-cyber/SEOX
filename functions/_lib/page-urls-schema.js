// Additive schema for the discovered-page registry (Site Audit -> On-Page Analyzer).
// Every statement is CREATE TABLE IF NOT EXISTS, so repeated calls are harmless and no
// existing table is altered. No foreign keys to user_projects (project rows can be deleted
// independently; same convention as project_crawl_pages). Mirrored in mysql_tables.sql.

const STATEMENTS = [
  `
    CREATE TABLE IF NOT EXISTS project_page_urls (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      site_url VARCHAR(1000) NULL,
      url_hash CHAR(64) NOT NULL,
      url VARCHAR(1000) NOT NULL,
      redirect_to VARCHAR(1000) NULL,
      title VARCHAR(500) NULL,
      status_code SMALLINT NULL,
      canonical VARCHAR(1000) NULL,
      indexability VARCHAR(20) NOT NULL DEFAULT 'unknown',
      page_type VARCHAR(20) NOT NULL DEFAULT 'other',
      discovery_source VARCHAR(30) NOT NULL DEFAULT 'internal_link',
      first_discovered_at DATETIME NOT NULL,
      last_discovered_at DATETIME NOT NULL,
      last_crawl_status VARCHAR(20) NOT NULL DEFAULT 'found',
      last_audit_id VARCHAR(64) NULL,
      analysis_status VARCHAR(20) NOT NULL DEFAULT 'not_analyzed',
      analysis_started_at DATETIME NULL,
      latest_report_id BIGINT NULL,
      latest_score SMALLINT NULL,
      last_analyzed_at DATETIME NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_page_urls_url (user_id, project_id, url_hash),
      KEY idx_page_urls_project (user_id, project_id, page_type),
      KEY idx_page_urls_analysis (user_id, project_id, analysis_status),
      KEY idx_page_urls_audit (user_id, project_id, last_audit_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_page_reports (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      page_url_id BIGINT NOT NULL,
      url VARCHAR(1000) NOT NULL,
      audit_id VARCHAR(64) NULL,
      keyword VARCHAR(255) NULL,
      score SMALLINT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'completed',
      result JSON NULL,
      issues JSON NULL,
      recommendations JSON NULL,
      analyzed_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_page_reports_page (user_id, project_id, page_url_id, analyzed_at),
      KEY idx_page_reports_audit (user_id, project_id, audit_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
];

export async function ensurePageUrlTables(pool) {
  if (!pool) return;
  for (const sql of STATEMENTS) await pool.query(sql);
}
