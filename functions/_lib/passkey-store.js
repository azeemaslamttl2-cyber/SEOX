// Persistence for WebAuthn passkeys (table `user_passkeys`, see auth-schema.js).
// Credential ids are stored as the base64url strings @simplewebauthn/server v13
// produces; public keys are stored as raw COSE bytes in a BLOB.

const KNOWN_TRANSPORTS = new Set(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);
const MAX_CREDENTIAL_ID_LENGTH = 512; // user_passkeys.credential_id VARCHAR(512)
const MAX_LABEL_LENGTH = 100; // user_passkeys.label VARCHAR(100)

function statusError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** Comma-joined list of known transports for the VARCHAR column, or null when empty. */
export function encodeTransports(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const value = item.trim();
    if (KNOWN_TRANSPORTS.has(value) && !out.includes(value)) out.push(value);
  }
  return out.length ? out.join(',') : null;
}

export function decodeTransports(value) {
  if (typeof value !== 'string' || !value) return [];
  return value.split(',').map((item) => item.trim()).filter((item) => KNOWN_TRANSPORTS.has(item));
}

/** WebAuthn user handle (user.id in the creation options) for one of our users. */
export function userHandleFor(userId) {
  return new TextEncoder().encode(String(userId));
}

/** True only when a base64url userHandle from an assertion encodes exactly `userId`. */
export function userHandleMatches(userHandle, userId) {
  if (typeof userHandle !== 'string' || !userHandle) return false;
  const expected = Buffer.from(String(userId), 'utf8').toString('base64url');
  return userHandle.replace(/=+$/, '') === expected;
}

function cleanLabel(label) {
  const value = String(label ?? '').trim().slice(0, MAX_LABEL_LENGTH);
  return value || null;
}

export async function listCredentials(pool, userId) {
  const [rows] = await pool.query(
    'SELECT credential_id, transports FROM user_passkeys WHERE user_id = ? ORDER BY id',
    [userId],
  );
  return (rows || []).map((row) => ({
    credentialId: String(row.credential_id),
    transports: decodeTransports(row.transports),
  }));
}

export async function saveCredential(pool, userId, { id, publicKey, counter, transports, label }, now) {
  const credentialId = typeof id === 'string' ? id : '';
  if (!credentialId || credentialId.length > MAX_CREDENTIAL_ID_LENGTH) {
    throw statusError('Passkey credential id is invalid.', 400);
  }
  if (!(publicKey instanceof Uint8Array) || publicKey.length === 0) {
    throw statusError('Passkey public key is invalid.', 400);
  }
  try {
    await pool.query(
      'INSERT INTO user_passkeys (user_id, credential_id, public_key, counter, transports, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, credentialId, Buffer.from(publicKey), Number(counter) || 0, encodeTransports(transports), cleanLabel(label), now],
    );
  } catch (cause) {
    if (cause?.code === 'ER_DUP_ENTRY') throw statusError('This passkey is already registered.', 409);
    throw cause;
  }
}

export async function findCredential(pool, credentialId) {
  if (typeof credentialId !== 'string' || !credentialId || credentialId.length > MAX_CREDENTIAL_ID_LENGTH) return null;
  const [rows] = await pool.query(
    'SELECT user_id, credential_id, public_key, counter, transports FROM user_passkeys WHERE credential_id = ? LIMIT 1',
    [credentialId],
  );
  const row = rows?.[0];
  // The column collation is case-insensitive; base64url ids are case-sensitive.
  if (!row || String(row.credential_id) !== credentialId) return null;
  return {
    userId: row.user_id,
    credentialId: String(row.credential_id),
    publicKey: new Uint8Array(row.public_key),
    counter: Number(row.counter) || 0,
    transports: decodeTransports(row.transports),
  };
}

// Same columns the password login reads (minus password_hash), so serializeUser
// issues an equivalent access token.
const USER_COLUMNS = 'id, email, display_name, provider, profile_completed_at, created_at, updated_at';

export async function findActiveUserById(pool, userId) {
  try {
    const [rows] = await pool.query(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = ? AND is_active = 1 AND deleted_at IS NULL LIMIT 1`,
      [userId],
    );
    return rows?.[0] || null;
  } catch (cause) {
    // Older installations have no account-status columns (mirrors requireUser).
    if (cause?.code !== 'ER_BAD_FIELD_ERROR') throw cause;
    const [rows] = await pool.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = ? LIMIT 1`, [userId]);
    return rows?.[0] || null;
  }
}

export async function touchCredential(pool, credentialId, newCounter, now) {
  await pool.query(
    'UPDATE user_passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?',
    [Number(newCounter) || 0, now, credentialId],
  );
}
