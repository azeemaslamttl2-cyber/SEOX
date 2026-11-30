// Additive schema for the SEO Intelligence data store. CREATE TABLE IF NOT EXISTS only, no foreign keys (rows are
// linked by id + index, like the studio_* tables), utf8mb4_general_ci. Mirrored in mysql_tables.sql.
// Never ORDER BY the JSON/TEXT columns (prod sort buffer is 256K): list queries sort on indexed numeric columns.

const TAIL = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci';
const table = (name, body) => `
    CREATE TABLE IF NOT EXISTS ${name} (
${body}
    ) ${TAIL}`;

export const SEO_INTEL_TABLES = Object.freeze(['seo_research_sessions', 'seo_nlp_analysis', 'seo_ngrams', 'seo_entities']);

export const SEO_INTEL_STATEMENTS = Object.freeze([
  table('seo_research_sessions', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      topic_id BIGINT NULL,
      article_id VARCHAR(64) NULL,
      target_keyword VARCHAR(255) NOT NULL,
      target_url VARCHAR(1000) NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      config JSON NULL,
      summary JSON NULL,
      error TEXT NULL,
      started_at DATETIME NULL,
      completed_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_seo_sessions_project (user_id, project_id, id)`),
  table('seo_nlp_analysis', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      session_id BIGINT NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) NOT NULL,
      source_type VARCHAR(24) NOT NULL,
      source_ref VARCHAR(500) NULL,
      content_hash CHAR(40) NOT NULL,
      word_count INT NOT NULL DEFAULT 0,
      library VARCHAR(64) NOT NULL,
      model VARCHAR(255) NULL,
      model_version VARCHAR(255) NULL,
      analysis_type VARCHAR(32) NOT NULL DEFAULT 'unified',
      config JSON NULL,
      results LONGTEXT NULL,
      duration_ms INT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'running',
      error TEXT NULL,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_seo_nlp_source (session_id, source_type, content_hash, analysis_type),
      KEY idx_seo_nlp_user (user_id, project_id, session_id)`),
  table('seo_ngrams', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      session_id BIGINT NOT NULL,
      analysis_id BIGINT NOT NULL,
      ngram_type VARCHAR(16) NOT NULL,
      n_size TINYINT NOT NULL DEFAULT 1,
      phrase VARCHAR(255) NOT NULL,
      frequency INT NOT NULL DEFAULT 1,
      percentage DECIMAL(7,3) NOT NULL DEFAULT 0,
      position_char INT NULL,
      context VARCHAR(500) NULL,
      PRIMARY KEY (id),
      KEY idx_seo_ngrams_analysis (analysis_id, ngram_type, frequency),
      KEY idx_seo_ngrams_session (session_id, ngram_type)`),
  table('seo_entities', `
      id BIGINT NOT NULL AUTO_INCREMENT,
      session_id BIGINT NOT NULL,
      analysis_id BIGINT NOT NULL,
      entity_text VARCHAR(255) NOT NULL,
      normalized_entity VARCHAR(255) NOT NULL,
      category VARCHAR(64) NOT NULL,
      frequency INT NOT NULL DEFAULT 1,
      importance DECIMAL(6,4) NOT NULL DEFAULT 0,
      confidence DECIMAL(6,4) NULL,
      PRIMARY KEY (id),
      KEY idx_seo_entities_analysis (analysis_id, frequency),
      KEY idx_seo_entities_session (session_id, normalized_entity)`),
].map((sql) => sql.replace(/\b((?:VAR)?CHAR\(\d+\)) (NOT NULL|NULL)/g, '$1 COLLATE utf8mb4_general_ci $2')));

export async function ensureSeoIntelTables(pool) {
  if (!pool) return;
  for (const sql of SEO_INTEL_STATEMENTS) await pool.query(sql);
}
