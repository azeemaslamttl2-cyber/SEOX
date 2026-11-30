// Additive schema for the automated project sync feature.
// Every statement is CREATE TABLE IF NOT EXISTS, so repeated calls are harmless.
// project_id is a string key into user_projects, but the sync tables deliberately
// do NOT declare a foreign key to it: project rows can be deleted independently.
// Mirrored verbatim in mysql_tables.sql.

const SYNC_TABLE_STATEMENTS = [
  `
    CREATE TABLE IF NOT EXISTS project_sync_settings (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 0,
      crawl_enabled TINYINT(1) NOT NULL DEFAULT 0,
      gsc_enabled TINYINT(1) NOT NULL DEFAULT 0,
      integrations_enabled JSON NULL,
      mode VARCHAR(20) NOT NULL DEFAULT 'incremental',
      frequency VARCHAR(20) NOT NULL DEFAULT 'daily',
      custom_interval_minutes INT NULL,
      start_at DATETIME NULL,
      timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Karachi',
      options JSON NULL,
      next_run_at DATETIME NULL,
      last_run_at DATETIME NULL,
      consecutive_failures INT NOT NULL DEFAULT 0,
      lease_token VARCHAR(64) NULL,
      lease_expires_at DATETIME NULL,
      paused_reason VARCHAR(255) NULL,
      resume_scope VARCHAR(100) NULL,
      normal_next_run_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_sync_settings_project (user_id, project_id),
      KEY idx_project_sync_settings_due (enabled, next_run_at),
      CONSTRAINT fk_project_sync_settings_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_sync_runs (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      trigger_type VARCHAR(20) NOT NULL,
      mode VARCHAR(20) NOT NULL,
      scope VARCHAR(50) NULL,
      status VARCHAR(30) NOT NULL,
      started_at DATETIME NOT NULL,
      finished_at DATETIME NULL,
      summary JSON NULL,
      error VARCHAR(1000) NULL,
      PRIMARY KEY (id),
      KEY idx_project_sync_runs_project (user_id, project_id, started_at),
      CONSTRAINT fk_project_sync_runs_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_sync_source_runs (
      id BIGINT NOT NULL AUTO_INCREMENT,
      run_id BIGINT NOT NULL,
      source VARCHAR(50) NOT NULL,
      status VARCHAR(30) NOT NULL,
      records_processed INT NOT NULL DEFAULT 0,
      records_changed INT NOT NULL DEFAULT 0,
      error VARCHAR(1000) NULL,
      summary JSON NULL,
      started_at DATETIME NOT NULL,
      finished_at DATETIME NULL,
      PRIMARY KEY (id),
      KEY idx_project_sync_source_runs_run (run_id),
      CONSTRAINT fk_project_sync_source_runs_run FOREIGN KEY (run_id) REFERENCES project_sync_runs (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_sync_module_schedules (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      module_key VARCHAR(40) NOT NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 0,
      frequency VARCHAR(20) NOT NULL DEFAULT 'daily',
      custom_interval_minutes INT NULL,
      start_at DATETIME NULL,
      next_run_at DATETIME NULL,
      last_run_at DATETIME NULL,
      last_status VARCHAR(30) NULL,
      last_error VARCHAR(1000) NULL,
      consecutive_failures INT NOT NULL DEFAULT 0,
      resume_sources VARCHAR(100) NULL,
      normal_next_run_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_sync_module_schedules (user_id, project_id, module_key),
      CONSTRAINT fk_project_sync_module_schedules_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
];

export async function ensureSyncTables(pool) {
  if (!pool) return;
  for (const sql of SYNC_TABLE_STATEMENTS) {
    await pool.query(sql);
  }
}

// Additive columns for installs created before the resume chain existed
// (fresh installs get them from the CREATE above). Mirrors ensureProfileColumns.
const RESUME_COLUMNS = [
  ["resume_scope", "VARCHAR(100) NULL"],
  ["normal_next_run_at", "DATETIME NULL"],
];

export async function ensureSyncResumeColumns(pool) {
  if (!pool) return;
  const names = RESUME_COLUMNS.map(([name]) => name);
  const [rows] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_sync_settings' AND COLUMN_NAME IN (${names.map(() => "?").join(", ")})`,
    names
  );
  const existing = new Set((rows || []).map((row) => String(row.COLUMN_NAME || row.column_name).toLowerCase()));
  for (const [name, definition] of RESUME_COLUMNS) {
    if (existing.has(name)) continue;
    try {
      await pool.query(`ALTER TABLE project_sync_settings ADD COLUMN ${name} ${definition}`);
    } catch (error) {
      if (error?.code === "ER_DUP_FIELDNAME" || error?.errno === 1060) continue;
      throw error;
    }
  }
}
