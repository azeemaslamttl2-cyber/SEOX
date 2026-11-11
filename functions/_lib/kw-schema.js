// Additive schema for GSC keyword intelligence (server-side keyword dataset).
// Every statement is CREATE TABLE IF NOT EXISTS, so repeated calls are harmless.
// No foreign keys (project rows can be deleted independently). Mirrored in mysql_tables.sql.
// All tables are utf8mb4_general_ci; user_projects is 0900_ai_ci in prod, so never
// compare string columns against it without an explicit COLLATE.

const KW_TABLE_STATEMENTS = [
  `
    CREATE TABLE IF NOT EXISTS project_keywords (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      keyword_hash CHAR(64) NOT NULL,
      keyword VARCHAR(500) NOT NULL,
      normalized_keyword VARCHAR(500) NOT NULL,
      first_observed_at DATE NOT NULL,
      last_observed_at DATE NOT NULL,
      is_branded TINYINT(1) NOT NULL DEFAULT 0,
      relevance_score SMALLINT NULL,
      relevance_category VARCHAR(24) NULL,
      relevance_reason VARCHAR(500) NULL,
      relevance_method VARCHAR(20) NULL,
      relevance_version SMALLINT NOT NULL DEFAULT 0,
      classified_at DATETIME NULL,
      override_state VARCHAR(12) NULL,
      override_by BIGINT NULL,
      override_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_keywords_hash (user_id, project_id, keyword_hash),
      KEY idx_project_keywords_category (user_id, project_id, relevance_category),
      KEY idx_project_keywords_first (user_id, project_id, first_observed_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_keyword_rollups (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      keyword_id BIGINT NOT NULL,
      window_days SMALLINT NOT NULL,
      window_end DATE NOT NULL,
      clicks INT NOT NULL DEFAULT 0,
      impressions INT NOT NULL DEFAULT 0,
      prev_clicks INT NOT NULL DEFAULT 0,
      prev_impressions INT NOT NULL DEFAULT 0,
      position DECIMAL(6,2) NOT NULL DEFAULT 0,
      prev_position DECIMAL(6,2) NOT NULL DEFAULT 0,
      ctr DECIMAL(6,2) NOT NULL DEFAULT 0,
      prev_ctr DECIMAL(6,2) NOT NULL DEFAULT 0,
      top_page VARCHAR(1000) NULL,
      prev_top_page VARCHAR(1000) NULL,
      last_seen_date DATE NULL,
      is_new TINYINT(1) NOT NULL DEFAULT 0,
      is_lost TINYINT(1) NOT NULL DEFAULT 0,
      is_declining TINYINT(1) NOT NULL DEFAULT 0,
      is_low_hanging TINYINT(1) NOT NULL DEFAULT 0,
      visible TINYINT(1) NOT NULL DEFAULT 0,
      rank_score DOUBLE NOT NULL DEFAULT 0,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_keyword_rollups_kw (keyword_id, window_days),
      KEY idx_pkr_new (user_id, project_id, window_days, is_new, visible, rank_score),
      KEY idx_pkr_low_hanging (user_id, project_id, window_days, is_low_hanging, visible, rank_score),
      KEY idx_pkr_lost (user_id, project_id, window_days, is_lost, visible, rank_score),
      KEY idx_pkr_declining (user_id, project_id, window_days, is_declining, visible, rank_score)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_business_context (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      context JSON NOT NULL,
      content_hash CHAR(64) NOT NULL,
      version SMALLINT NOT NULL DEFAULT 1,
      built_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_business_context_project (user_id, project_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_keyword_settings (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      brand_variations JSON NULL,
      low_hanging_min_position SMALLINT NOT NULL DEFAULT 4,
      low_hanging_max_position SMALLINT NOT NULL DEFAULT 20,
      min_impressions INT NOT NULL DEFAULT 50,
      lost_min_prev_impressions INT NOT NULL DEFAULT 50,
      lost_confirm_checks SMALLINT NOT NULL DEFAULT 2,
      decline_pct SMALLINT NOT NULL DEFAULT 50,
      visible_min_score SMALLINT NOT NULL DEFAULT 60,
      partial_min_score SMALLINT NOT NULL DEFAULT 40,
      default_limit SMALLINT NOT NULL DEFAULT 10,
      ai_batches_per_run SMALLINT NOT NULL DEFAULT 3,
      description TEXT NULL,
      kw_progress JSON NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_keyword_settings_project (user_id, project_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS project_keyword_relevance_log (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      keyword_id BIGINT NOT NULL,
      old_category VARCHAR(24) NULL,
      new_category VARCHAR(24) NULL,
      old_score SMALLINT NULL,
      new_score SMALLINT NULL,
      old_state VARCHAR(12) NULL,
      new_state VARCHAR(12) NULL,
      method VARCHAR(20) NULL,
      actor VARCHAR(64) NULL,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_pkrl_keyword (keyword_id, id),
      KEY idx_pkrl_project (user_id, project_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
];

export async function ensureKwTables(pool) {
  if (!pool) return;
  for (const sql of KW_TABLE_STATEMENTS) {
    await pool.query(sql);
  }
}

// Additive column for the keywords sync source's resumable progress (JSON, never exposed by the
// settings API). Guarded like ensureSyncResumeColumns: information_schema check, ignore 1060 races.
export async function ensureKwProgressColumn(pool) {
  if (!pool) return;
  const res = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_keyword_settings' AND COLUMN_NAME = 'kw_progress'`
  );
  const rows = Array.isArray(res) ? res[0] : [];
  if (rows && rows.length) return;
  try {
    await pool.query('ALTER TABLE project_keyword_settings ADD COLUMN kw_progress JSON NULL');
  } catch (error) {
    if (error?.code === 'ER_DUP_FIELDNAME' || error?.errno === 1060) return;
    throw error;
  }
}

export const GSC_INDEX_MAX_ROWS = 5000000;

// Indexes on gsc_history, created by the deploy step / the keywords sync source (never the request
// path). Without them the rollup pass is slow but still correct.
//  - project_date serves the date-window scans; project_query serves the per-query chunk reads
//    (project_id, query prefix, date). Key size: 1020 (project_id) + 150*4 (query) + 3 (date) = 1623 < 3072.
export const GSC_INDEXES = Object.freeze([
  { name: 'idx_gsc_history_project_date', cols: 'project_id, snapshot_date, query(100)' },
  { name: 'idx_gsc_history_project_query', cols: 'project_id, query(150), snapshot_date' }
]);

async function ensureOneIndex(q, spec, { maxRows, force }, tableInfo, state) {
  const [rows] = await q(
    `SELECT 1 AS n FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gsc_history' AND INDEX_NAME = ? LIMIT 1`,
    [spec.name]
  );
  if (rows && rows.length) return { created: false, reason: 'exists' };
  if (!force && Number(tableInfo.n) > maxRows) return { created: false, reason: 'too_large' };
  try {
    state.timeoutSet = true;
    await q('SET SESSION lock_wait_timeout = 5');
    await q(`CREATE INDEX ${spec.name} ON gsc_history (${spec.cols}) ALGORITHM=INPLACE, LOCK=NONE`);
    return { created: true };
  } catch (error) {
    const errno = error?.errno;
    if (errno === 1061 || error?.code === 'ER_DUP_KEYNAME') return { created: false, reason: 'exists' };
    if (errno === 1146 || error?.code === 'ER_NO_SUCH_TABLE') return { created: false, reason: 'no_table' };
    if (errno === 1071 || error?.code === 'ER_TOO_LONG_KEY') return { created: false, reason: 'key_too_long' };
    if (errno === 1205 || error?.code === 'ER_LOCK_WAIT_TIMEOUT' || errno === 1846 || errno === 1845
      || error?.code === 'ER_ALTER_OPERATION_NOT_SUPPORTED' || error?.code === 'ER_ALTER_OPERATION_NOT_SUPPORTED_REASON') {
      return { created: false, reason: 'busy' };
    }
    throw error;
  }
}

/**
 * Guarded, non-blocking CREATE INDEX on gsc_history (MySQL has no IF NOT EXISTS for indexes).
 * Uses a dedicated pool connection when the pool offers getConnection, else pool.query;
 * lock_wait_timeout is restored to DEFAULT afterwards; if the restore fails the connection is
 * destroyed, not pooled. Returns a per-index map { [indexName]: { created, reason? } } where reason
 * is exists | no_table | too_large | busy | key_too_long. Throws only for unexpected errors.
 */
async function runIndexes(pool, specs, { maxRows = GSC_INDEX_MAX_ROWS, force = false } = {}) {
  const out = {};
  if (!pool) { for (const sp of specs) out[sp.name] = { created: false, reason: 'no_table' }; return out; }
  const conn = typeof pool.getConnection === 'function' ? await pool.getConnection() : null;
  const q = (sql, params) => (conn || pool).query(sql, params);
  const state = { timeoutSet: false };
  try {
    const [tbl] = await q(
      `SELECT TABLE_ROWS AS n FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gsc_history' LIMIT 1`
    );
    if (!tbl || !tbl.length) { for (const sp of specs) out[sp.name] = { created: false, reason: 'no_table' }; return out; }
    for (const sp of specs) {
      out[sp.name] = await ensureOneIndex(q, sp, { maxRows, force }, tbl[0], state);
    }
    return out;
  } finally {
    let restored = true;
    if (state.timeoutSet) {
      try {
        await q('SET SESSION lock_wait_timeout = DEFAULT');
      } catch {
        restored = false;
      }
    }
    if (conn) {
      if (!restored && typeof conn.destroy === 'function') conn.destroy();
      else if (typeof conn.release === 'function') conn.release();
    }
  }
}

/** Ensures BOTH gsc_history indexes. Returns { [indexName]: { created, reason? } }. */
export function ensureGscHistoryIndexes(pool, options = {}) {
  return runIndexes(pool, GSC_INDEXES, options);
}

/** Back-compat alias: ensures only the first index and returns its single result. */
export async function ensureGscHistoryIndex(pool, options = {}) {
  const r = await runIndexes(pool, [GSC_INDEXES[0]], options);
  return r[GSC_INDEXES[0].name];
}
