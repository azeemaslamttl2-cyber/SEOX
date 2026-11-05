-- Keyword Research saved searches (/keywords/research).
-- Safe to run multiple times. The API also creates these tables on first use.

CREATE TABLE IF NOT EXISTS `keyword_research_searches` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` varchar(128) NOT NULL,
  `project_id` varchar(255) NOT NULL DEFAULT '',
  `mode` varchar(16) NOT NULL,
  `query` varchar(512) NOT NULL,
  `location_code` int NOT NULL,
  `language_code` varchar(10) NOT NULL,
  `source` varchar(16) NOT NULL,
  `estimated` tinyint(1) NOT NULL DEFAULT 0,
  `cost` decimal(12,6) NOT NULL DEFAULT 0,
  `result_count` int NOT NULL DEFAULT 0,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_kw_search_user_time` (`user_id`, `created_at`),
  KEY `idx_kw_search_user_project` (`user_id`, `project_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `keyword_research_results` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `search_id` bigint UNSIGNED NOT NULL,
  `position` int NOT NULL DEFAULT 0,
  `keyword` varchar(512) NOT NULL,
  `search_volume` bigint NOT NULL DEFAULT 0,
  `cpc` decimal(12,4) NOT NULL DEFAULT 0,
  `competition` varchar(32) DEFAULT NULL,
  `competition_index` int DEFAULT NULL,
  `low_top_of_page_bid` decimal(12,4) NOT NULL DEFAULT 0,
  `high_top_of_page_bid` decimal(12,4) NOT NULL DEFAULT 0,
  `monthly_searches` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_kw_result_search` (`search_id`, `position`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Only for a keyword_research_searches table created before project scoping
-- (the API does this automatically on first use):
-- ALTER TABLE `keyword_research_searches` ADD COLUMN `project_id` varchar(255) NOT NULL DEFAULT '' AFTER `user_id`;
-- ALTER TABLE `keyword_research_searches` ADD KEY `idx_kw_search_user_project` (`user_id`, `project_id`, `id`);
