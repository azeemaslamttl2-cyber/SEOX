-- Dashboard Keyword Bucket (DeepSeek-generated keywords per user and project).
-- Safe to run multiple times. The API also creates this table on first use.

CREATE TABLE IF NOT EXISTS `keyword_bucket` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` varchar(128) NOT NULL,
  `project_id` varchar(255) NOT NULL DEFAULT '',
  `batch_id` bigint UNSIGNED NOT NULL,
  `position` int NOT NULL DEFAULT 0,
  `keyword` varchar(512) NOT NULL,
  `search_volume` bigint NOT NULL DEFAULT 0,
  `cpc` decimal(12,4) NOT NULL DEFAULT 0,
  `competition` varchar(32) DEFAULT NULL,
  `source_domain` varchar(512) NOT NULL DEFAULT '',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_kw_bucket_project` (`user_id`, `project_id`, `batch_id`, `position`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
