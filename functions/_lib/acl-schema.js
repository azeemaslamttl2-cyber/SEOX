// Additive schema for the ACL / RBAC system. Every statement is CREATE TABLE IF NOT EXISTS; no
// existing table is altered. No foreign keys (house convention; rows are linked by indexed ids).
// Mirrored in mysql_tables.sql.

const STATEMENTS = [
  `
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS acl_role_permissions (
      id BIGINT NOT NULL AUTO_INCREMENT,
      role_id BIGINT NOT NULL,
      module_key VARCHAR(80) NOT NULL,
      action VARCHAR(40) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_acl_role_perm (role_id, module_key, action),
      KEY idx_acl_role_perm_module (module_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS acl_user_roles (
      id BIGINT NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      role_id BIGINT NOT NULL,
      assigned_by BIGINT UNSIGNED NULL,
      assigned_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_acl_user_roles_user (user_id),
      KEY idx_acl_user_roles_role (role_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  `
    CREATE TABLE IF NOT EXISTS acl_settings (
      setting_key VARCHAR(80) NOT NULL,
      setting_value JSON NULL,
      updated_by BIGINT UNSIGNED NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (setting_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  // Append-only: the application exposes no update/delete path for this table.
  `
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
  // One row per user/module/action/day: bounded size even when a blocked client retries in a loop.
  `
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `,
];

export async function ensureAclTables(pool) {
  if (!pool) return;
  for (const sql of STATEMENTS) await pool.query(sql);
}
