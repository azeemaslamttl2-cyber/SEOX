// Additive schema helpers for the profile popup and passkey login.
// MySQL has no `ADD COLUMN IF NOT EXISTS`, so columns are checked in
// information_schema before each ALTER.

const PROFILE_COLUMNS = [
  ['company_size', 'VARCHAR(30) NULL'],
  ['job_role', 'VARCHAR(60) NULL'],
  ['referral_source', 'VARCHAR(500) NULL'],
  ['newsletter_opt_in', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['profile_completed_at', 'DATETIME NULL'],
];

export async function ensureProfileColumns(pool) {
  if (!pool) return;
  const names = PROFILE_COLUMNS.map(([name]) => name);
  const [rows] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME IN (${names.map(() => '?').join(', ')})`,
    names
  );
  const existing = new Set((rows || []).map((row) => String(row.COLUMN_NAME || row.column_name).toLowerCase()));
  for (const [name, definition] of PROFILE_COLUMNS) {
    if (existing.has(name)) continue;
    try {
      await pool.query(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
    } catch (error) {
      // A concurrent first request already added the column.
      if (error?.code === 'ER_DUP_FIELDNAME' || error?.errno === 1060) continue;
      throw error;
    }
  }
}

export async function ensurePasskeysTable(pool) {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_passkeys (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      credential_id VARCHAR(512) NOT NULL,
      public_key BLOB NOT NULL,
      counter BIGINT UNSIGNED NOT NULL DEFAULT 0,
      transports VARCHAR(255) DEFAULT NULL,
      label VARCHAR(100) DEFAULT NULL,
      created_at DATETIME NOT NULL,
      last_used_at DATETIME DEFAULT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_user_passkeys_credential (credential_id(255)),
      KEY idx_user_passkeys_user (user_id),
      CONSTRAINT fk_user_passkeys_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `);
}
