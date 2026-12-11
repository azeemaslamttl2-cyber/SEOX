-- Website monitoring tables. The application also creates them on first use. Adds tables only.

CREATE TABLE IF NOT EXISTS site_monitor_settings (
    id TINYINT NOT NULL PRIMARY KEY, enabled TINYINT NOT NULL DEFAULT 0, server_url VARCHAR(300) NOT NULL DEFAULT '',
    username VARCHAR(100) NOT NULL DEFAULT '', password_cipher TEXT NULL, sync_seconds INT NOT NULL DEFAULT 60,
    history_days INT NOT NULL DEFAULT 400, connection_status VARCHAR(20) NOT NULL DEFAULT 'not_configured',
    last_error VARCHAR(300) NULL, kuma_version VARCHAR(20) NULL, last_connected_at DATETIME NULL, last_sync_at DATETIME NULL,
    updated_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_monitors (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, external_id INT NULL,
    name VARCHAR(150) NOT NULL, type VARCHAR(10) NOT NULL, target VARCHAR(500) NOT NULL, port INT NULL, dns_type VARCHAR(6) NULL,
    interval_seconds INT NOT NULL DEFAULT 60, retries INT NOT NULL DEFAULT 1, response_limit_ms INT NULL, notify TINYINT NOT NULL DEFAULT 1,
    enabled TINYINT NOT NULL DEFAULT 1, dedupe_key CHAR(40) NULL,
    last_status TINYINT NULL, last_ping INT NULL, last_message VARCHAR(300) NULL,
    last_check_at DATETIME(3) NULL, last_ok_at DATETIME(3) NULL, last_fail_at DATETIME(3) NULL,
    cert_json TEXT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, removed_at DATETIME NULL,
    UNIQUE KEY uq_monitor_target (dedupe_key), KEY idx_monitor_owner (user_id(100), project_id(100)), KEY idx_monitor_external (external_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_monitor_checks (
    monitor_id BIGINT UNSIGNED NOT NULL, checked_at DATETIME(3) NOT NULL, status TINYINT NOT NULL,
    ping_ms INT NULL, message VARCHAR(300) NULL, PRIMARY KEY (monitor_id, checked_at), KEY idx_check_age (checked_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_monitor_hours (
    monitor_id BIGINT UNSIGNED NOT NULL, hour_at DATETIME NOT NULL,
    up_count INT NOT NULL, down_count INT NOT NULL, pending_count INT NOT NULL, maintenance_count INT NOT NULL,
    ping_sum BIGINT NOT NULL, ping_count INT NOT NULL, ping_min INT NULL, ping_max INT NULL,
    PRIMARY KEY (monitor_id, hour_at), KEY idx_hour_age (hour_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_monitor_incidents (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, monitor_id BIGINT UNSIGNED NOT NULL,
    started_at DATETIME(3) NOT NULL, ended_at DATETIME(3) NULL, reason VARCHAR(300) NULL, alert_issue_id BIGINT NULL,
    UNIQUE KEY uq_incident (monitor_id, started_at), KEY idx_incident_time (started_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_monitor_insights (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL,
    data_fingerprint CHAR(40) NOT NULL, findings_json MEDIUMTEXT NOT NULL, provider VARCHAR(30) NOT NULL, model VARCHAR(80) NULL,
    generated_at DATETIME NOT NULL, KEY idx_insight_owner (user_id(100), project_id(100), id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
