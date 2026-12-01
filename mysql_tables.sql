-- --------------------------------------------------------
-- Host:                         127.0.0.1
-- Server version:               9.1.0 - MySQL Community Server - GPL
-- Server OS:                    Win64
-- HeidiSQL Version:             12.13.0.7147
-- --------------------------------------------------------

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET NAMES utf8 */;
/*!50503 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;


-- Dumping database structure for code-step-mysql
CREATE DATABASE IF NOT EXISTS `code-step-mysql` /*!40100 DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci */ /*!80016 DEFAULT ENCRYPTION='N' */;
USE `code-step-mysql`;

-- Dumping structure for table code-step-mysql.admin_affiliates
CREATE TABLE IF NOT EXISTS `admin_affiliates` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `email` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `code` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `referrals` int DEFAULT NULL,
  `earnings` decimal(12,2) DEFAULT NULL,
  `conversion_rate` decimal(6,4) DEFAULT NULL,
  `status` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `joined_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.admin_niches
CREATE TABLE IF NOT EXISTS `admin_niches` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned DEFAULT NULL,
  `user_name` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `email` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `niche` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `status` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `submitted_at` datetime DEFAULT NULL,
  `keywords` int DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.admin_payments
CREATE TABLE IF NOT EXISTS `admin_payments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned DEFAULT NULL,
  `user_name` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `email` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `plan` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `amount` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `payment_date` datetime DEFAULT NULL,
  `status` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.admin_settings
CREATE TABLE IF NOT EXISTS `admin_settings` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `setting_key` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `setting_value` json DEFAULT NULL,
  `updated_at` datetime NOT NULL,
  `updated_by` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_admin_settings_key` (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.api_rate_limits
CREATE TABLE IF NOT EXISTS `api_rate_limits` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `bucket` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `window_start` datetime NOT NULL,
  `hits` int unsigned NOT NULL DEFAULT '0',
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rate_limit_window` (`user_id`,`bucket`,`window_start`),
  KEY `idx_rate_limit_cleanup` (`window_start`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.article_generations
CREATE TABLE IF NOT EXISTS `article_generations` (
  `id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `article_id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `generation_type` varchar(40) COLLATE utf8mb4_general_ci NOT NULL,
  `prompt_version` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `provider` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `result` json NOT NULL,
  `selected_value` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `selected_value_id` varchar(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_generations_article_type` (`article_id`,`generation_type`),
  KEY `idx_generations_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.article_seo_reviews
CREATE TABLE IF NOT EXISTS `article_seo_reviews` (
  `id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `article_id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `provider` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `request_hash` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `review_type` enum('seo','helpful_content','readability','comprehensive') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'seo',
  `score` int NOT NULL DEFAULT '0',
  `normalized_result` json NOT NULL,
  `raw_response` json DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_reviews_article` (`article_id`),
  KEY `idx_reviews_user` (`user_id`),
  KEY `idx_reviews_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.articles
CREATE TABLE IF NOT EXISTS `articles` (
  `id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `title` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `topic` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `body` longtext COLLATE utf8mb4_general_ci,
  `status` enum('draft','review','published','archived') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'draft',
  `focus_keyword` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `selected_keyword` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `meta_description` varchar(300) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `word_count` int NOT NULL DEFAULT '0',
  `reading_time` int NOT NULL DEFAULT '0',
  `seo_score` int NOT NULL DEFAULT '0',
  `helpful_score` int NOT NULL DEFAULT '0',
  `publish_status` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `published_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_articles_user_project` (`user_id`,`project_id`),
  KEY `idx_articles_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.content_writer_profiles
CREATE TABLE IF NOT EXISTS `content_writer_profiles` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `profile_data` json NOT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_content_writer_profiles_user` (`user_id`),
  CONSTRAINT `fk_content_writer_profiles_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=54 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.deepseek_api_settings
CREATE TABLE IF NOT EXISTS `deepseek_api_settings` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `api_key` text COLLATE utf8mb4_general_ci,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_deepseek_user` (`user_id`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.gsc_connections
CREATE TABLE IF NOT EXISTS `gsc_connections` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `access_token` text COLLATE utf8mb4_general_ci,
  `refresh_token` text COLLATE utf8mb4_general_ci,
  `expires_at` datetime DEFAULT NULL,
  `google_email` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_gsc_connections_user_project` (`user_id`,`project_id`),
  CONSTRAINT `fk_gsc_connections_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.gsc_history
CREATE TABLE IF NOT EXISTS `gsc_history` (
  `id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `site_url` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `query` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `page_url` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `clicks` int NOT NULL DEFAULT '0',
  `impressions` int NOT NULL DEFAULT '0',
  `position` decimal(6,2) NOT NULL DEFAULT '0.00',
  `ctr` decimal(5,2) NOT NULL DEFAULT '0.00',
  `snapshot_date` date NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_gsc_history_user_project` (`user_id`,`project_id`),
  KEY `idx_gsc_history_site_date` (`site_url`,`snapshot_date`),
  KEY `idx_gsc_history_query` (`query`(191)),
  KEY `idx_gsc_history_snapshot` (`site_url`(120),`query`(120),`page_url`(120),`snapshot_date`),
  KEY `idx_gsc_history_project_date` (`project_id`,`snapshot_date`,`query`(100))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.screaming_frog_url_reports
CREATE TABLE IF NOT EXISTS `screaming_frog_url_reports` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `scan_id` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `url` varchar(2048) COLLATE utf8mb4_general_ci NOT NULL,
  `url_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `source_file_ids` json DEFAULT NULL,
  `report_data` json NOT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sf_report_scan_url` (`user_id`,`project_id`,`scan_id`,`url_hash`),
  KEY `idx_sf_project_scan` (`project_id`,`scan_id`),
  KEY `idx_sf_user_scan` (`user_id`,`scan_id`),
  KEY `idx_sf_url` (`url`(512))
) ENGINE=InnoDB AUTO_INCREMENT=6 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.stripe_connections
CREATE TABLE IF NOT EXISTS `stripe_connections` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `stripe_account_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `email` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  `last_onboarding_link_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stripe_connections_user` (`user_id`),
  CONSTRAINT `fk_stripe_connections_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.tool_results
CREATE TABLE IF NOT EXISTS `tool_results` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `tool_key` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `project_url` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `result` json NOT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tool_result` (`user_id`,`project_id`,`tool_key`),
  CONSTRAINT `fk_tool_results_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=3045 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.usage_ledger
CREATE TABLE IF NOT EXISTS `usage_ledger` (
  `id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `feature` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `units` int NOT NULL DEFAULT '1',
  `provider` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `request_id` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `metadata` json DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_usage_user_feature` (`user_id`,`feature`),
  KEY `idx_usage_project` (`project_id`),
  KEY `idx_usage_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.user_meta
CREATE TABLE IF NOT EXISTS `user_meta` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `selected_project_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `deleted_project_ids` json DEFAULT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_user_meta_user` (`user_id`),
  CONSTRAINT `fk_user_meta_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.user_projects
CREATE TABLE IF NOT EXISTS `user_projects` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `project_name` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `domain` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `full_url` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `protocol` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'https-http',
  `scope` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'subdomains',
  `folder` varchar(255) COLLATE utf8mb4_general_ci DEFAULT 'none',
  `schedule` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'weekly',
  `user_agent` varchar(100) COLLATE utf8mb4_general_ci DEFAULT 'seox-desktop',
  `url_limit` bigint DEFAULT '10000',
  `total_urls` bigint DEFAULT '0',
  `compare_to` date DEFAULT NULL,
  `crawled_on` date DEFAULT NULL,
  `render_js` tinyint(1) DEFAULT '0',
  `respect_robots` tinyint(1) DEFAULT '1',
  `notify_email` tinyint(1) DEFAULT '1',
  `owner` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `owner_email` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `owner_uid` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `project_data` json DEFAULT NULL,
  `selected_project_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `deleted_project_ids` json DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_user_project` (`user_id`,`project_id`),
  UNIQUE KEY `uq_user_project_name` (`user_id`,`project_name`),
  KEY `idx_project_domain` (`domain`),
  KEY `idx_project_owner` (`owner_uid`),
  KEY `idx_user_created` (`user_id`,`created_at` DESC),
  CONSTRAINT `fk_user_projects_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=9 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.user_quotas
CREATE TABLE IF NOT EXISTS `user_quotas` (
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `features` json NOT NULL,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.users
CREATE TABLE IF NOT EXISTS `users` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `email` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `password_hash` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL COMMENT 'Stored as bcrypt/Argon2 hash',
  `display_name` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `username` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `first_name` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `last_name` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `profile_image` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL COMMENT 'URL to profile image',
  `profile_image_public_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL COMMENT 'Cloudinary public ID for image management',
  `bio` text COLLATE utf8mb4_general_ci,
  `phone_number` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `country` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `city` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `timezone` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'UTC',
  `language` varchar(10) COLLATE utf8mb4_general_ci DEFAULT 'en',
  `provider` varchar(50) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'email' COMMENT 'email, google, github, facebook, etc.',
  `provider_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL COMMENT 'ID from OAuth provider',
  `email_verified` tinyint(1) DEFAULT '0',
  `email_verified_at` datetime DEFAULT NULL,
  `is_active` tinyint(1) DEFAULT '1',
  `is_admin` tinyint(1) DEFAULT '0',
  `role` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'user' COMMENT 'user, admin, moderator, etc.',
  `plan` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'free' COMMENT 'free, pro, enterprise, etc.',
  `subscription_status` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'inactive' COMMENT 'active, inactive, trial, expired, cancelled',
  `trial_ends_at` datetime DEFAULT NULL,
  `subscription_ends_at` datetime DEFAULT NULL,
  `two_factor_enabled` tinyint(1) DEFAULT '0',
  `two_factor_secret` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `remember_token` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `last_login_at` datetime DEFAULT NULL,
  `last_login_ip` varchar(45) COLLATE utf8mb4_general_ci DEFAULT NULL COMMENT 'Supports IPv6',
  `failed_login_attempts` int DEFAULT '0',
  `locked_until` datetime DEFAULT NULL,
  `notification_preferences` json DEFAULT NULL COMMENT 'Email, push, SMS preferences',
  `theme_preference` varchar(50) COLLATE utf8mb4_general_ci DEFAULT 'light',
  `dashboard_preferences` json DEFAULT NULL,
  `google_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `github_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `facebook_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `twitter_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `metadata` json DEFAULT NULL COMMENT 'Additional user metadata',
  `admin_token` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  `deleted_at` datetime DEFAULT NULL COMMENT 'Soft delete',
  `company_size` varchar(30) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `job_role` varchar(60) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `referral_source` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `newsletter_opt_in` tinyint(1) NOT NULL DEFAULT '0',
  `profile_completed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  KEY `idx_users_admin_token` (`admin_token`)
) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.user_passkeys
CREATE TABLE IF NOT EXISTS `user_passkeys` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `credential_id` varchar(512) COLLATE utf8mb4_general_ci NOT NULL,
  `public_key` blob NOT NULL,
  `counter` bigint unsigned NOT NULL DEFAULT '0',
  `transports` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `label` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `last_used_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_user_passkeys_credential` (`credential_id`(255)),
  KEY `idx_user_passkeys_user` (`user_id`),
  CONSTRAINT `fk_user_passkeys_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.wordpress_connections
CREATE TABLE IF NOT EXISTS `wordpress_connections` (
  `id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `site_url` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `encrypted_credentials` blob NOT NULL,
  `status` enum('active','error','disabled') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active',
  `last_error` text COLLATE utf8mb4_general_ci,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wp_connections_user_project` (`user_id`,`project_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.wordpress_publications
CREATE TABLE IF NOT EXISTS `wordpress_publications` (
  `id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `article_id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `connection_id` varchar(36) COLLATE utf8mb4_general_ci NOT NULL,
  `remote_post_id` bigint DEFAULT NULL,
  `status` enum('pending','published','updated','deleted','error') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  `remote_url` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `request_hash` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `error_json` json DEFAULT NULL,
  `action` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `published_at` datetime DEFAULT NULL,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wp_publications_article` (`article_id`),
  KEY `idx_wp_publications_connection` (`connection_id`),
  KEY `idx_wp_publications_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.wp_security_findings
CREATE TABLE IF NOT EXISTS `wp_security_findings` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `scan_id` bigint unsigned NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `kind` varchar(24) COLLATE utf8mb4_general_ci NOT NULL,
  `component_slug` varchar(191) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `component_name` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `installed_version` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `fixed_in` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `severity` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'info',
  `confirmed` tinyint(1) NOT NULL DEFAULT '0',
  `title` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `detail` text COLLATE utf8mb4_general_ci,
  `cve` varchar(120) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `cvss_score` decimal(3,1) DEFAULT NULL,
  `references_json` json DEFAULT NULL,
  `evidence` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_wp_findings_scan` (`scan_id`,`severity`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.wp_security_scans
CREATE TABLE IF NOT EXISTS `wp_security_scans` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `target_url` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `is_wordpress` tinyint(1) NOT NULL DEFAULT '0',
  `detection_confidence` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `core_version` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `core_version_source` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `plugins_found` smallint unsigned NOT NULL DEFAULT '0',
  `themes_found` smallint unsigned NOT NULL DEFAULT '0',
  `critical_count` smallint unsigned NOT NULL DEFAULT '0',
  `high_count` smallint unsigned NOT NULL DEFAULT '0',
  `medium_count` smallint unsigned NOT NULL DEFAULT '0',
  `low_count` smallint unsigned NOT NULL DEFAULT '0',
  `info_count` smallint unsigned NOT NULL DEFAULT '0',
  `fingerprint` json DEFAULT NULL,
  `vuln_db_status` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `vuln_db_remaining` int DEFAULT NULL,
  `warnings` json DEFAULT NULL,
  `duration_ms` int unsigned DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_wp_scans_project` (`user_id`,`project_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

-- Dumping structure for table code-step-mysql.yandex_connections
CREATE TABLE IF NOT EXISTS `yandex_connections` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `access_token` text COLLATE utf8mb4_general_ci,
  `refresh_token` text COLLATE utf8mb4_general_ci,
  `expires_at` datetime DEFAULT NULL,
  `yandex_email` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `yandex_user_id` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_yandex_connections_user` (`user_id`),
  CONSTRAINT `fk_yandex_connections_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Data exporting was unselected.

/*!40103 SET TIME_ZONE=IFNULL(@OLD_TIME_ZONE, 'system') */;
/*!40101 SET SQL_MODE=IFNULL(@OLD_SQL_MODE, '') */;
/*!40014 SET FOREIGN_KEY_CHECKS=IFNULL(@OLD_FOREIGN_KEY_CHECKS, 1) */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40111 SET SQL_NOTES=IFNULL(@OLD_SQL_NOTES, 1) */;
-- Dumping structure for table code-step-mysql.project_sync_settings
CREATE TABLE IF NOT EXISTS `project_sync_settings` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '0',
  `crawl_enabled` tinyint(1) NOT NULL DEFAULT '0',
  `gsc_enabled` tinyint(1) NOT NULL DEFAULT '0',
  `integrations_enabled` json DEFAULT NULL,
  `mode` varchar(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'incremental',
  `frequency` varchar(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'daily',
  `custom_interval_minutes` int DEFAULT NULL,
  `start_at` datetime DEFAULT NULL,
  `timezone` varchar(64) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'Asia/Karachi',
  `options` json DEFAULT NULL,
  `next_run_at` datetime DEFAULT NULL,
  `last_run_at` datetime DEFAULT NULL,
  `consecutive_failures` int NOT NULL DEFAULT '0',
  `lease_token` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `lease_expires_at` datetime DEFAULT NULL,
  `paused_reason` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `resume_scope` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `normal_next_run_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_sync_settings_project` (`user_id`,`project_id`),
  KEY `idx_project_sync_settings_due` (`enabled`,`next_run_at`),
  CONSTRAINT `fk_project_sync_settings_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_sync_module_schedules
CREATE TABLE IF NOT EXISTS `project_sync_module_schedules` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `module_key` varchar(40) COLLATE utf8mb4_general_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '0',
  `frequency` varchar(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'daily',
  `custom_interval_minutes` int DEFAULT NULL,
  `start_at` datetime DEFAULT NULL,
  `next_run_at` datetime DEFAULT NULL,
  `last_run_at` datetime DEFAULT NULL,
  `last_status` varchar(30) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `last_error` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `consecutive_failures` int NOT NULL DEFAULT '0',
  `resume_sources` varchar(100) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `normal_next_run_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_sync_module_schedules` (`user_id`,`project_id`,`module_key`),
  CONSTRAINT `fk_project_sync_module_schedules_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_sync_runs
CREATE TABLE IF NOT EXISTS `project_sync_runs` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `trigger_type` varchar(20) COLLATE utf8mb4_general_ci NOT NULL,
  `mode` varchar(20) COLLATE utf8mb4_general_ci NOT NULL,
  `scope` varchar(50) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `status` varchar(30) COLLATE utf8mb4_general_ci NOT NULL,
  `started_at` datetime NOT NULL,
  `finished_at` datetime DEFAULT NULL,
  `summary` json DEFAULT NULL,
  `error` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_project_sync_runs_project` (`user_id`,`project_id`,`started_at`),
  CONSTRAINT `fk_project_sync_runs_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_sync_source_runs
CREATE TABLE IF NOT EXISTS `project_sync_source_runs` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `run_id` bigint NOT NULL,
  `source` varchar(50) COLLATE utf8mb4_general_ci NOT NULL,
  `status` varchar(30) COLLATE utf8mb4_general_ci NOT NULL,
  `records_processed` int NOT NULL DEFAULT '0',
  `records_changed` int NOT NULL DEFAULT '0',
  `error` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `summary` json DEFAULT NULL,
  `started_at` datetime NOT NULL,
  `finished_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_project_sync_source_runs_run` (`run_id`),
  CONSTRAINT `fk_project_sync_source_runs_run` FOREIGN KEY (`run_id`) REFERENCES `project_sync_runs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_crawl_pages
CREATE TABLE IF NOT EXISTS `project_crawl_pages` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `url_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `url` varchar(1000) COLLATE utf8mb4_general_ci NOT NULL,
  `status_code` smallint DEFAULT NULL,
  `content_hash` char(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `prev_content_hash` char(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `title` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `meta_description` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `canonical` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `h1` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `robots_meta` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `content_type` varchar(120) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `size_kb` int DEFAULT NULL,
  `load_ms` int DEFAULT NULL,
  `depth` smallint NOT NULL DEFAULT '0',
  `state` varchar(20) COLLATE utf8mb4_general_ci NOT NULL,
  `consecutive_failures` smallint NOT NULL DEFAULT '0',
  `first_seen_at` datetime NOT NULL,
  `last_crawled_at` datetime NOT NULL,
  `last_changed_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_crawl_pages_url` (`user_id`,`project_id`,`url_hash`),
  KEY `idx_project_crawl_pages_state` (`user_id`,`project_id`,`state`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.auditor_localization_snapshots
-- Created on demand by functions/_lib/localization-history.js.
CREATE TABLE IF NOT EXISTS `auditor_localization_snapshots` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `crawl_key` varchar(40) COLLATE utf8mb4_general_ci NOT NULL,
  `project_url` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `finished_at` datetime NOT NULL,
  `crawled_count` int NOT NULL DEFAULT '0',
  `html_pages` int NOT NULL DEFAULT '0',
  `data_status` varchar(10) COLLATE utf8mb4_general_ci NOT NULL,
  `pages` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_localization_snapshot` (`user_id`,`project_id`,`crawl_key`),
  KEY `idx_localization_snapshot_date` (`user_id`,`project_id`,`finished_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_crawl_state
CREATE TABLE IF NOT EXISTS `project_crawl_state` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `status` varchar(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'idle',
  `cycle_started_at` datetime DEFAULT NULL,
  `frontier` json DEFAULT NULL,
  `seen_count` int NOT NULL DEFAULT '0',
  `sitemap_done` tinyint(1) NOT NULL DEFAULT '0',
  `pages_this_cycle` int NOT NULL DEFAULT '0',
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_crawl_state_project` (`user_id`,`project_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_keywords
CREATE TABLE IF NOT EXISTS `project_keywords` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `keyword_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `keyword` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `normalized_keyword` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `first_observed_at` date NOT NULL,
  `last_observed_at` date NOT NULL,
  `is_branded` tinyint(1) NOT NULL DEFAULT '0',
  `relevance_score` smallint DEFAULT NULL,
  `relevance_category` varchar(24) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `relevance_reason` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `relevance_method` varchar(20) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `relevance_version` smallint NOT NULL DEFAULT '0',
  `classified_at` datetime DEFAULT NULL,
  `override_state` varchar(12) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `override_by` bigint DEFAULT NULL,
  `override_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_keywords_hash` (`user_id`,`project_id`,`keyword_hash`),
  KEY `idx_project_keywords_category` (`user_id`,`project_id`,`relevance_category`),
  KEY `idx_project_keywords_first` (`user_id`,`project_id`,`first_observed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_keyword_rollups
CREATE TABLE IF NOT EXISTS `project_keyword_rollups` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `keyword_id` bigint NOT NULL,
  `window_days` smallint NOT NULL,
  `window_end` date NOT NULL,
  `clicks` int NOT NULL DEFAULT '0',
  `impressions` int NOT NULL DEFAULT '0',
  `prev_clicks` int NOT NULL DEFAULT '0',
  `prev_impressions` int NOT NULL DEFAULT '0',
  `position` decimal(6,2) NOT NULL DEFAULT '0',
  `prev_position` decimal(6,2) NOT NULL DEFAULT '0',
  `ctr` decimal(6,2) NOT NULL DEFAULT '0',
  `prev_ctr` decimal(6,2) NOT NULL DEFAULT '0',
  `top_page` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `prev_top_page` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `last_seen_date` date DEFAULT NULL,
  `is_new` tinyint(1) NOT NULL DEFAULT '0',
  `is_lost` tinyint(1) NOT NULL DEFAULT '0',
  `is_declining` tinyint(1) NOT NULL DEFAULT '0',
  `is_low_hanging` tinyint(1) NOT NULL DEFAULT '0',
  `visible` tinyint(1) NOT NULL DEFAULT '0',
  `rank_score` double NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_keyword_rollups_kw` (`keyword_id`,`window_days`),
  KEY `idx_pkr_new` (`user_id`,`project_id`,`window_days`,`is_new`,`visible`,`rank_score`),
  KEY `idx_pkr_low_hanging` (`user_id`,`project_id`,`window_days`,`is_low_hanging`,`visible`,`rank_score`),
  KEY `idx_pkr_lost` (`user_id`,`project_id`,`window_days`,`is_lost`,`visible`,`rank_score`),
  KEY `idx_pkr_declining` (`user_id`,`project_id`,`window_days`,`is_declining`,`visible`,`rank_score`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_business_context
CREATE TABLE IF NOT EXISTS `project_business_context` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `context` json NOT NULL,
  `content_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `version` smallint NOT NULL DEFAULT '1',
  `built_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_business_context_project` (`user_id`,`project_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_keyword_settings
CREATE TABLE IF NOT EXISTS `project_keyword_settings` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `brand_variations` json DEFAULT NULL,
  `low_hanging_min_position` smallint NOT NULL DEFAULT '4',
  `low_hanging_max_position` smallint NOT NULL DEFAULT '20',
  `min_impressions` int NOT NULL DEFAULT '50',
  `lost_min_prev_impressions` int NOT NULL DEFAULT '50',
  `lost_confirm_checks` smallint NOT NULL DEFAULT '2',
  `decline_pct` smallint NOT NULL DEFAULT '50',
  `visible_min_score` smallint NOT NULL DEFAULT '60',
  `partial_min_score` smallint NOT NULL DEFAULT '40',
  `default_limit` smallint NOT NULL DEFAULT '10',
  `ai_batches_per_run` smallint NOT NULL DEFAULT '3',
  `description` text COLLATE utf8mb4_general_ci DEFAULT NULL,
  `kw_progress` json DEFAULT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_keyword_settings_project` (`user_id`,`project_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.project_keyword_relevance_log
CREATE TABLE IF NOT EXISTS `project_keyword_relevance_log` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `project_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `keyword_id` bigint NOT NULL,
  `old_category` varchar(24) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `new_category` varchar(24) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `old_score` smallint DEFAULT NULL,
  `new_score` smallint DEFAULT NULL,
  `old_state` varchar(12) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `new_state` varchar(12) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `method` varchar(20) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `actor` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_pkrl_keyword` (`keyword_id`,`id`),
  KEY `idx_pkrl_project` (`user_id`,`project_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- AI Content Studio tables (mirrors functions/_lib/studio-schema.js)

-- Dumping structure for table code-step-mysql.studio_settings
CREATE TABLE IF NOT EXISTS `studio_settings` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  settings JSON NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_settings_project (user_id, project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_runs
CREATE TABLE IF NOT EXISTS `studio_runs` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  status ENUM('queued','running','paused','awaiting','completed','failed','cancelled') NOT NULL DEFAULT 'queued',
  trigger_source VARCHAR(32) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'manual',
  active_key VARCHAR(300) COLLATE utf8mb4_general_ci NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  last_error TEXT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_runs_active (active_key),
  KEY idx_studio_runs_project (user_id, project_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_run_stages
CREATE TABLE IF NOT EXISTS `studio_run_stages` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  run_id BIGINT NOT NULL,
  stage VARCHAR(40) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NULL,
  topic_key BIGINT NOT NULL DEFAULT 0,
  status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  result_ref VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
  error TEXT NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_run_stages (run_id, stage, topic_key),
  KEY idx_studio_run_stages_status (run_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_run_logs
CREATE TABLE IF NOT EXISTS `studio_run_logs` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  run_id BIGINT NOT NULL,
  level VARCHAR(10) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'info',
  stage VARCHAR(40) COLLATE utf8mb4_general_ci NULL,
  message VARCHAR(1000) COLLATE utf8mb4_general_ci NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_studio_run_logs_run (run_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_jobs
CREATE TABLE IF NOT EXISTS `studio_jobs` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  run_id BIGINT NULL,
  topic_id BIGINT NULL,
  article_id CHAR(36) COLLATE utf8mb4_general_ci NULL,
  job_type VARCHAR(48) COLLATE utf8mb4_general_ci NOT NULL,
  payload JSON NULL,
  status ENUM('pending','running','done','failed','dead','cancelled') NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  run_after DATETIME NOT NULL,
  lock_token CHAR(36) COLLATE utf8mb4_general_ci NULL,
  locked_at DATETIME NULL,
  last_error TEXT NULL,
  idempotency_key VARCHAR(190) COLLATE utf8mb4_general_ci NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_jobs_idem (idempotency_key),
  KEY idx_studio_jobs_due (status, run_after),
  KEY idx_studio_jobs_project (user_id, project_id, status),
  KEY idx_studio_jobs_run (run_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_business_profiles
CREATE TABLE IF NOT EXISTS `studio_business_profiles` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  profile JSON NOT NULL,
  source_hash CHAR(64) COLLATE utf8mb4_general_ci NULL,
  version SMALLINT NOT NULL DEFAULT 1,
  status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'ready',
  built_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_business_profiles_project (user_id, project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_keyword_context
CREATE TABLE IF NOT EXISTS `studio_keyword_context` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  context JSON NOT NULL,
  source VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'gsc',
  built_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_keyword_context_project (user_id, project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_topics
CREATE TABLE IF NOT EXISTS `studio_topics` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  parent_id BIGINT NULL,
  kind ENUM('main','supporting') NOT NULL DEFAULT 'main',
  name VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  slug VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
  description TEXT NULL,
  primary_keyword VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  secondary_keywords JSON NULL,
  related_queries JSON NULL,
  intent VARCHAR(32) COLLATE utf8mb4_general_ci NULL,
  audience VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
  business_relevance VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  opportunity JSON NULL,
  coverage JSON NULL,
  content_type VARCHAR(48) COLLATE utf8mb4_general_ci NULL,
  priority INT NOT NULL DEFAULT 0,
  recommended_action ENUM('create','optimize','refresh','consolidate','review_cannibalization') NOT NULL DEFAULT 'create',
  approval ENUM('proposed','approved','rejected') NOT NULL DEFAULT 'proposed',
  dedupe_key VARCHAR(190) COLLATE utf8mb4_general_ci NOT NULL,
  planned_date DATE NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_topics_dedupe (user_id, project_id, dedupe_key),
  KEY idx_studio_topics_project (user_id, project_id, approval),
  KEY idx_studio_topics_parent (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_competitor_pages
CREATE TABLE IF NOT EXISTS `studio_competitor_pages` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NOT NULL,
  domain VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  url VARCHAR(2000) COLLATE utf8mb4_general_ci NOT NULL,
  url_hash CHAR(64) COLLATE utf8mb4_general_ci NOT NULL,
  title VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  meta_description VARCHAR(1000) COLLATE utf8mb4_general_ci NULL,
  headings JSON NULL,
  content_text MEDIUMTEXT NULL,
  word_count INT NOT NULL DEFAULT 0,
  entities JSON NULL,
  nlp_terms JSON NULL,
  ngrams JSON NULL,
  faqs JSON NULL,
  serp_rank SMALLINT NULL,
  source JSON NULL,
  researched_at DATETIME NULL,
  status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  error TEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_competitor_pages (topic_id, url_hash),
  KEY idx_studio_competitor_pages_project (user_id, project_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_topic_research
CREATE TABLE IF NOT EXISTS `studio_topic_research` (
  topic_id BIGINT NOT NULL,
  serp JSON NULL,
  summary JSON NULL,
  gaps JSON NULL,
  status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  error TEXT NULL,
  researched_at DATETIME NULL,
  PRIMARY KEY (topic_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_semantic_results
CREATE TABLE IF NOT EXISTS `studio_semantic_results` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  topic_id BIGINT NOT NULL,
  tool ENUM('entities_extractor','entities_generator','ngrams','nlp','grammar','unique_ngrams','skip_gram') NOT NULL,
  status ENUM('pending','done','failed') NOT NULL DEFAULT 'pending',
  result JSON NULL,
  error TEXT NULL,
  tool_version VARCHAR(24) COLLATE utf8mb4_general_ci NULL,
  analyzed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_semantic_results (topic_id, tool)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_keyword_analysis
CREATE TABLE IF NOT EXISTS `studio_keyword_analysis` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NOT NULL,
  keyword VARCHAR(500) COLLATE utf8mb4_general_ci NOT NULL,
  keyword_hash CHAR(64) COLLATE utf8mb4_general_ci NOT NULL,
  source ENUM('gsc','topic','suggestion') NOT NULL DEFAULT 'gsc',
  landing_page_url VARCHAR(2000) COLLATE utf8mb4_general_ci NULL,
  module ENUM('entities_extractor','entities_generator','ngrams','nlp','grammar','unique_ngrams','skip_gram') NOT NULL,
  status ENUM('pending','done','failed','awaiting') NOT NULL DEFAULT 'pending',
  result JSON NULL,
  error TEXT NULL,
  analyzed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_keyword_analysis (user_id, project_id, keyword_hash, module),
  KEY idx_studio_keyword_analysis_topic (user_id, project_id, topic_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_competitor_analysis
CREATE TABLE IF NOT EXISTS `studio_competitor_analysis` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NOT NULL,
  keyword_hash CHAR(64) COLLATE utf8mb4_general_ci NOT NULL,
  competitor_page_id BIGINT NOT NULL,
  url VARCHAR(2000) COLLATE utf8mb4_general_ci NOT NULL,
  module ENUM('entities_extractor','ngrams','nlp') NOT NULL,
  status ENUM('pending','done','failed','awaiting') NOT NULL DEFAULT 'pending',
  result JSON NULL,
  error TEXT NULL,
  analyzed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_competitor_analysis (competitor_page_id, module),
  KEY idx_studio_competitor_analysis_topic (user_id, project_id, topic_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_keyword_sources
CREATE TABLE IF NOT EXISTS `studio_keyword_sources` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NOT NULL,
  source VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL,
  seed VARCHAR(300) COLLATE utf8mb4_general_ci NOT NULL,
  region VARCHAR(8) COLLATE utf8mb4_general_ci NOT NULL,
  status ENUM('done','unavailable') NOT NULL DEFAULT 'done',
  found INT NOT NULL DEFAULT 0,
  suggestions JSON NULL,
  error VARCHAR(400) COLLATE utf8mb4_general_ci NULL,
  fetched_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_keyword_sources (topic_id, source),
  KEY idx_studio_keyword_sources_project (user_id, project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_topic_keywords
CREATE TABLE IF NOT EXISTS `studio_topic_keywords` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NOT NULL,
  keyword VARCHAR(300) COLLATE utf8mb4_general_ci NOT NULL,
  keyword_key VARCHAR(200) COLLATE utf8mb4_general_ci NOT NULL,
  primary_source VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL,
  in_project TINYINT(1) NOT NULL DEFAULT 0,
  in_topic TINYINT(1) NOT NULL DEFAULT 0,
  in_ubersuggest TINYINT(1) NOT NULL DEFAULT 0,
  in_autocomplete TINYINT(1) NOT NULL DEFAULT 0,
  sources JSON NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_topic_keywords (topic_id, keyword_key),
  KEY idx_studio_topic_keywords_project (user_id, project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_prompts
CREATE TABLE IF NOT EXISTS `studio_prompts` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NOT NULL,
  version INT NOT NULL DEFAULT 1,
  prompt_text MEDIUMTEXT NOT NULL,
  structured JSON NULL,
  research_hash CHAR(64) COLLATE utf8mb4_general_ci NULL,
  status ENUM('generated','approved','superseded') NOT NULL DEFAULT 'generated',
  approval_by BIGINT UNSIGNED NULL,
  approved_at DATETIME NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_prompts_topic_version (topic_id, version),
  KEY idx_studio_prompts_project (user_id, project_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_articles
CREATE TABLE IF NOT EXISTS `studio_articles` (
  id CHAR(36) COLLATE utf8mb4_general_ci NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  topic_id BIGINT NOT NULL,
  prompt_id BIGINT NULL,
  status ENUM('pending','researching','analyzing','prompt_generated','generating','optimizing','needs_review','draft','ready_to_publish','publishing','published','failed') NOT NULL DEFAULT 'pending',
  current_version_id BIGINT NULL,
  title VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  seo_title VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  meta_description VARCHAR(1000) COLLATE utf8mb4_general_ci NULL,
  slug VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
  h1 VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  primary_keyword VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  article_type VARCHAR(48) COLLATE utf8mb4_general_ci NULL,
  score DECIMAL(5,2) NULL,
  score_json JSON NULL,
  validation JSON NULL,
  internal_links JSON NULL,
  editor_article_id VARCHAR(80) COLLATE utf8mb4_general_ci NULL,
  last_error TEXT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_articles_topic (topic_id),
  KEY idx_studio_articles_project (user_id, project_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_article_versions
CREATE TABLE IF NOT EXISTS `studio_article_versions` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  article_id CHAR(36) COLLATE utf8mb4_general_ci NOT NULL,
  version INT NOT NULL,
  source ENUM('generated','optimized','manual','editor') NOT NULL DEFAULT 'generated',
  content_html MEDIUMTEXT NULL,
  meta JSON NULL,
  score DECIMAL(5,2) NULL,
  score_json JSON NULL,
  change_summary VARCHAR(1000) COLLATE utf8mb4_general_ci NULL,
  prompt_id BIGINT NULL,
  tokens_in INT NULL,
  tokens_out INT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_article_versions (article_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_publications
CREATE TABLE IF NOT EXISTS `studio_publications` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  article_id CHAR(36) COLLATE utf8mb4_general_ci NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  connection_id BIGINT NULL,
  cms ENUM('wordpress') NOT NULL DEFAULT 'wordpress',
  action VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL,
  status ENUM('pending','draft_saved','published','error') NOT NULL DEFAULT 'pending',
  cms_post_id VARCHAR(80) COLLATE utf8mb4_general_ci NULL,
  remote_url VARCHAR(2000) COLLATE utf8mb4_general_ci NULL,
  cms_response JSON NULL,
  error_json JSON NULL,
  attempt INT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_studio_publications_article (article_id, id),
  KEY idx_studio_publications_project (user_id, project_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_article_performance
CREATE TABLE IF NOT EXISTS `studio_article_performance` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  article_id CHAR(36) COLLATE utf8mb4_general_ci NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  clicks INT NOT NULL DEFAULT 0,
  impressions INT NOT NULL DEFAULT 0,
  ctr DECIMAL(6,2) NOT NULL DEFAULT 0,
  position DECIMAL(6,2) NOT NULL DEFAULT 0,
  queries JSON NULL,
  synced_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_article_performance (article_id, period_start, period_end)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_cms_connections
CREATE TABLE IF NOT EXISTS `studio_cms_connections` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  cms VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'wordpress',
  site_url VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  credentials TEXT NULL,
  status VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  last_error TEXT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_cms_connections_project (user_id, project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Dumping structure for table code-step-mysql.studio_page_snapshots
CREATE TABLE IF NOT EXISTS `studio_page_snapshots` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
  url_hash CHAR(40) COLLATE utf8mb4_general_ci NOT NULL,
  url VARCHAR(1000) COLLATE utf8mb4_general_ci NOT NULL,
  title VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  h1 VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
  headings JSON NULL,
  text MEDIUMTEXT NULL,
  fetched_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_studio_page_snapshots (user_id, project_id, url_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- SEO Intelligence data store (additive; see functions/_lib/seo-intel-schema.js)
CREATE TABLE IF NOT EXISTS seo_research_sessions (

      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      topic_id BIGINT NULL,
      article_id VARCHAR(64) COLLATE utf8mb4_general_ci NULL,
      target_keyword VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      target_url VARCHAR(1000) COLLATE utf8mb4_general_ci NULL,
      status VARCHAR(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
      config JSON NULL,
      summary JSON NULL,
      error TEXT NULL,
      started_at DATETIME NULL,
      completed_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_seo_sessions_project (user_id, project_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS seo_nlp_analysis (

      id BIGINT NOT NULL AUTO_INCREMENT,
      session_id BIGINT NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      source_type VARCHAR(24) COLLATE utf8mb4_general_ci NOT NULL,
      source_ref VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
      content_hash CHAR(40) COLLATE utf8mb4_general_ci NOT NULL,
      word_count INT NOT NULL DEFAULT 0,
      library VARCHAR(64) COLLATE utf8mb4_general_ci NOT NULL,
      model VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
      model_version VARCHAR(255) COLLATE utf8mb4_general_ci NULL,
      analysis_type VARCHAR(32) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'unified',
      config JSON NULL,
      results LONGTEXT NULL,
      duration_ms INT NULL,
      status VARCHAR(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'running',
      error TEXT NULL,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_seo_nlp_source (session_id, source_type, content_hash, analysis_type),
      KEY idx_seo_nlp_user (user_id, project_id, session_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS seo_ngrams (

      id BIGINT NOT NULL AUTO_INCREMENT,
      session_id BIGINT NOT NULL,
      analysis_id BIGINT NOT NULL,
      ngram_type VARCHAR(16) COLLATE utf8mb4_general_ci NOT NULL,
      n_size TINYINT NOT NULL DEFAULT 1,
      phrase VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      frequency INT NOT NULL DEFAULT 1,
      percentage DECIMAL(7,3) NOT NULL DEFAULT 0,
      position_char INT NULL,
      context VARCHAR(500) COLLATE utf8mb4_general_ci NULL,
      PRIMARY KEY (id),
      KEY idx_seo_ngrams_analysis (analysis_id, ngram_type, frequency),
      KEY idx_seo_ngrams_session (session_id, ngram_type)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS seo_entities (

      id BIGINT NOT NULL AUTO_INCREMENT,
      session_id BIGINT NOT NULL,
      analysis_id BIGINT NOT NULL,
      entity_text VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      normalized_entity VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
      category VARCHAR(64) COLLATE utf8mb4_general_ci NOT NULL,
      frequency INT NOT NULL DEFAULT 1,
      importance DECIMAL(6,4) NOT NULL DEFAULT 0,
      confidence DECIMAL(6,4) NULL,
      PRIMARY KEY (id),
      KEY idx_seo_entities_analysis (analysis_id, frequency),
      KEY idx_seo_entities_session (session_id, normalized_entity)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;


-- Discovered-page registry (Site Audit -> On-Page Analyzer). Additive.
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;



-- Access control (ACL / RBAC). Additive.
CREATE TABLE IF NOT EXISTS acl_modules (
  id BIGINT NOT NULL AUTO_INCREMENT,
  module_key VARCHAR(80) NOT NULL,
  name VARCHAR(200) NOT NULL,
  module_group VARCHAR(80) NOT NULL,
  actions JSON NULL,
  super_only TINYINT(1) NOT NULL DEFAULT 0,
  registered_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_acl_modules_key (module_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS acl_roles (
  id BIGINT NOT NULL AUTO_INCREMENT,
  role_key VARCHAR(80) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(500) NULL,
  is_system TINYINT(1) NOT NULL DEFAULT 0,
  is_super TINYINT(1) NOT NULL DEFAULT 0,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_acl_roles_key (role_key),
  UNIQUE KEY uq_acl_roles_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS acl_role_permissions (
  id BIGINT NOT NULL AUTO_INCREMENT,
  role_id BIGINT NOT NULL,
  module_key VARCHAR(80) NOT NULL,
  action VARCHAR(40) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_acl_role_perm (role_id, module_key, action),
  KEY idx_acl_role_perm_module (module_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS acl_user_roles (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  role_id BIGINT NOT NULL,
  assigned_by BIGINT UNSIGNED NULL,
  assigned_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_acl_user_roles_user (user_id),
  KEY idx_acl_user_roles_role (role_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS acl_settings (
  setting_key VARCHAR(80) NOT NULL,
  setting_value JSON NULL,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS acl_audit_log (
  id BIGINT NOT NULL AUTO_INCREMENT,
  actor_user_id BIGINT UNSIGNED NULL,
  action VARCHAR(60) NOT NULL,
  target_type VARCHAR(40) NULL,
  target_id VARCHAR(80) NULL,
  before_value JSON NULL,
  after_value JSON NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_acl_audit_created (created_at),
  KEY idx_acl_audit_actor (actor_user_id, created_at),
  KEY idx_acl_audit_target (target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS acl_denials (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  module_key VARCHAR(80) NOT NULL,
  action VARCHAR(40) NOT NULL,
  day DATE NOT NULL,
  mode VARCHAR(10) NOT NULL,
  hits INT NOT NULL DEFAULT 1,
  last_path VARCHAR(255) NULL,
  last_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_acl_denials (user_id, module_key, action, day, mode),
  KEY idx_acl_denials_day (day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;


-- Email (SMTP) send log. Additive.
CREATE TABLE IF NOT EXISTS email_log (
  id BIGINT NOT NULL AUTO_INCREMENT,
  kind VARCHAR(40) NOT NULL,
  to_email VARCHAR(255) NOT NULL,
  subject VARCHAR(200) NULL,
  status VARCHAR(12) NOT NULL,
  error VARCHAR(500) NULL,
  message_id VARCHAR(255) NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  KEY idx_email_log_created (created_at),
  KEY idx_email_log_kind (kind, actor_user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
