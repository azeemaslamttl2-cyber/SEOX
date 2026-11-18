-- AI suggestions: stored analyses and per-recommendation status.
CREATE TABLE IF NOT EXISTS ai_analyses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) NOT NULL,
  category VARCHAR(50) NOT NULL,
  module VARCHAR(50) NOT NULL,
  data_fingerprint CHAR(64) NOT NULL,
  response_json JSON NOT NULL,
  model VARCHAR(50) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ai_analyses_lookup (user_id, project_id, module, created_at),
  CONSTRAINT fk_ai_analyses_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_recommendation_status (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  analysis_id BIGINT UNSIGNED NOT NULL,
  recommendation_id VARCHAR(100) NOT NULL,
  status ENUM('Pending','In Progress','Resolved','Ignored') NOT NULL DEFAULT 'Pending',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ai_status (analysis_id, recommendation_id),
  KEY idx_ai_status_user (user_id),
  CONSTRAINT fk_ai_status_analysis FOREIGN KEY (analysis_id) REFERENCES ai_analyses (id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_status_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
