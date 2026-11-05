-- Suggest Keywords saved searches (/keywords/suggest), per user and project.
-- Safe to run multiple times. The API also creates these tables on first use.

CREATE TABLE IF NOT EXISTS `keyword_suggest_searches` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` varchar(128) NOT NULL,
  `project_id` varchar(255) NOT NULL DEFAULT '',
  `keyword` varchar(512) NOT NULL,
  `region_code` varchar(8) NOT NULL,
  `result_count` int NOT NULL DEFAULT 0,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_kw_suggest_user_project` (`user_id`, `project_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `keyword_suggest_items` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `search_id` bigint UNSIGNED NOT NULL,
  `group_type` varchar(8) NOT NULL,
  `group_key` varchar(8) NOT NULL DEFAULT '',
  `position` int NOT NULL DEFAULT 0,
  `keyword` varchar(512) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_kw_suggest_item_search` (`search_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
