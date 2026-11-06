-- AI keyword research (Keyword Research page): saved analyses and the user's saved keyword list, per user and project.
-- Safe to run multiple times. The API also creates these tables on first use.

CREATE TABLE IF NOT EXISTS `keyword_ai_analyses` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` varchar(128) NOT NULL,
  `project_id` varchar(255) NOT NULL DEFAULT '',
  `seed` varchar(255) NOT NULL,
  `region` varchar(64) NOT NULL DEFAULT '',
  `keyword_count` int NOT NULL DEFAULT 0,
  `result` longtext NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_kw_ai_project` (`user_id`, `project_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS `keyword_saved` (
  `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` varchar(128) NOT NULL,
  `project_id` varchar(255) NOT NULL DEFAULT '',
  `keyword` varchar(255) NOT NULL,
  `seed` varchar(255) NOT NULL DEFAULT '',
  `intent` varchar(32) NOT NULL DEFAULT '',
  `priority` varchar(16) NOT NULL DEFAULT '',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_kw_saved` (`user_id`, `project_id`, `keyword`),
  KEY `idx_kw_saved_project` (`user_id`, `project_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
