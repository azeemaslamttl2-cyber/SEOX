import bcrypt from 'bcryptjs';
import process from 'node:process';
import { createPool } from 'mysql2/promise';
import { SignJWT, jwtVerify } from 'jose';
import { issueAccessToken, requireUser } from '../_lib/auth-token.js';
import { loadProfile, saveProfile } from '../_lib/profile-store.js';
import { getAdminSettings } from '../_lib/app-settings.js';
import { ensureProfileColumns, ensurePasskeysTable } from '../_lib/auth-schema.js';
import { appOrigin, googleRedirectUri } from '../_lib/google-redirects.js';
import { passkeyRp } from '../_lib/passkeys.js';
import { passkeyRegisterOptions, passkeyRegisterVerify, passkeyLoginOptions, passkeyLoginVerify } from '../_lib/passkey-routes.js';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

async function buildPasswordHash(password) {
  return await bcrypt.hash(password, 12);
}

async function verifyPasswordHash(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  return await bcrypt.compare(password, storedHash);
}

function getConnectionConfig(env = process.env) {
  const host = env.MYSQL_HOST || '127.0.0.1';
  const port = Number(env.MYSQL_PORT || 3306);
  const user = env.MYSQL_USER || 'root';
  const password = env.MYSQL_PASSWORD === '' ? undefined : env.MYSQL_PASSWORD || undefined;
  const database = env.MYSQL_DATABASE || 'code-step-mysql';

  try {
    const hasPassword = typeof env.MYSQL_PASSWORD === 'string' && env.MYSQL_PASSWORD.length > 0;
    console.debug('DB connection config', { host, user, database, hasPassword });
  } catch (e) {
    // ignore logging errors
  }

  return { host, port, user, password, database, charset: 'utf8mb4_general_ci', waitForConnections: true, connectionLimit: 10, queueLimit: 0 };
}

async function withPool(env, callback) {
  const config = getConnectionConfig(env);
  if (!config) {
    return callback(null);
  }

  const pool = createPool(config);
  try {
    return await callback(pool);
  } finally {
    await pool.end();
  }
}

async function ensureUsersTable(pool, env = process.env) {
  if (!pool) return;
  const targetDatabase = env.MYSQL_DATABASE || 'code-step-mysql';
  await pool.query(`CREATE DATABASE IF NOT EXISTS \`${targetDatabase}\``);
  await pool.query(`USE \`${targetDatabase}\``);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      email VARCHAR(255) NOT NULL,
      password_hash VARCHAR(255) DEFAULT NULL,
      display_name VARCHAR(255) DEFAULT NULL,
      provider VARCHAR(50) NOT NULL DEFAULT 'email',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      is_admin TINYINT(1) NOT NULL DEFAULT 0,
      role VARCHAR(50) DEFAULT NULL,
      plan VARCHAR(50) NOT NULL DEFAULT 'free',
      deleted_at DATETIME DEFAULT NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_users_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  `);
  await ensureProfileColumns(pool);
  // Only passkey routes need this table; never let it break password/Google login.
  try {
    await ensurePasskeysTable(pool);
  } catch (error) {
    console.error('ensurePasskeysTable failed:', error?.message);
  }
}

async function serializeUser(row, env) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name || row.displayName || null,
    provider: row.provider || 'email',
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null,
    profileCompleted: Boolean(row.profile_completed_at),
    uid: String(row.id),
    accessToken: await issueAccessToken(row, env),
  };
}

async function googleConfig(env = process.env) {
  const settings = await getAdminSettings(['google_client_id', 'google_client_secret'], env);
  return {
    clientId: String(settings.google_client_id || '').trim(),
    clientSecret: String(settings.google_client_secret || '').trim(),
  };
}

function authSecret(env = process.env) {
  const value = String(env.AUTH_JWT_SECRET || '');
  if (value.length < 32) throw new Error('AUTH_JWT_SECRET must be at least 32 characters.');
  return new TextEncoder().encode(value);
}

function safeReturnTo(value) {
  const target = String(value || '').trim();
  return target.startsWith('/') && !target.startsWith('//') ? target : '/dashboard';
}

async function createGoogleState(returnTo, env) {
  return new SignJWT({ returnTo: safeReturnTo(returnTo) })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(authSecret(env));
}

async function readGoogleState(state, env) {
  const { payload } = await jwtVerify(String(state || ''), authSecret(env));
  return safeReturnTo(payload.returnTo);
}

function loginErrorRedirect(request, message, env) {
  const target = new URL('/login', appOrigin(request, env));
  target.searchParams.set('google_error', message);
  return Response.redirect(target, 302);
}

// Resolution of the sign-in callback moved to `_lib/google-redirects.js`, which
// applies the same rule to all three Google flows. Behaviour here is unchanged:
// the `google_auth_redirect_uri` override wins, otherwise the URI is derived
// from the application origin.
async function googleCallbackUrl(request, env) {
  return googleRedirectUri('auth', request, env);
}

async function findOrCreateGoogleUser(pool, profile, env) {
  await ensureUsersTable(pool, env);
  const email = normalizeEmail(profile?.email);
  const displayName = String(profile?.name || profile?.given_name || '').trim() || null;
  if (!email || profile?.email_verified === false) {
    const error = new Error('Google did not return a verified email address.');
    error.status = 400;
    throw error;
  }

  const [existingRows] = await pool.query(
    'SELECT id, email, display_name, provider, profile_completed_at, created_at, updated_at FROM users WHERE email = ? LIMIT 1',
    [email]
  );
  let user = existingRows[0];
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

  if (user) {
    await pool.query(
      'UPDATE users SET display_name = COALESCE(display_name, ?), provider = CASE WHEN provider = \'email\' THEN \'google\' ELSE provider END, updated_at = ? WHERE id = ?',
      [displayName, now, user.id]
    );
  } else {
    const [inserted] = await pool.query(
      'INSERT INTO users (email, password_hash, display_name, provider, created_at, updated_at) VALUES (?, NULL, ?, \'google\', ?, ?)',
      [email, displayName, now, now]
    );
    const [rows] = await pool.query(
      'SELECT id, email, display_name, provider, profile_completed_at, created_at, updated_at FROM users WHERE id = ?',
      [inserted.insertId]
    );
    user = rows[0];
  }

  const [rows] = await pool.query(
    'SELECT id, email, display_name, provider, profile_completed_at, created_at, updated_at FROM users WHERE id = ?',
    [user.id]
  );
  return serializeUser(rows[0], env);
}

async function profileRoute(request, env, input) {
  try {
    const user = await requireUser(request, env);
    return await withPool(env, async (pool) => {
      if (!pool) return Response.json({ ok: false, error: 'Database is not configured.' }, { status: 500 });
      await ensureUsersTable(pool, env);
      if (input === undefined) {
        return Response.json({ ok: true, profile: await loadProfile(pool, user.id) });
      }
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
      const result = await saveProfile(pool, user.id, input, now);
      if (!result.ok) return Response.json({ ok: false, error: result.error }, { status: 400 });
      return Response.json({ ok: true, profile: result.profile });
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('Profile route failed:', error);
    const message = status < 500 ? error?.message || 'Profile request failed.' : 'Profile request failed.';
    return Response.json({ ok: false, error: message }, { status });
  }
}

// Passkey routes. `auth` routes require a signed-in user; `db` routes need the
// pool. Errors with a status below 500 are our own messages (e.g. requireUser's
// 401); anything else is logged and answered with a generic message so library
// or database error text never reaches the client.
async function passkeyRoute(request, env, body, handler, { auth = false, db = true } = {}) {
  try {
    const user = auth ? await requireUser(request, env) : null;
    const rp = passkeyRp(request, env);
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    if (!db) return await handler({ user, body, rp, env, now });
    return await withPool(env, async (pool) => {
      if (!pool) return Response.json({ ok: false, error: 'Database is not configured.' }, { status: 500 });
      await ensureUsersTable(pool, env);
      return handler({ pool, user, body, rp, env, now, serializeUser });
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('Passkey route failed:', error);
    const message = status < 500 ? error.message : 'Passkey request failed.';
    return Response.json({ ok: false, error: message }, { status });
  }
}

export async function onRequestGet({ request, env }) {
  if (new URL(request.url).pathname.endsWith('/profile')) {
    return profileRoute(request, env);
  }
  try {
    const url = new URL(request.url);
    const { clientId, clientSecret } = await googleConfig(env);

    if (url.pathname.endsWith('/google')) {
      if (!clientId || !clientSecret) {
        return loginErrorRedirect(request, 'Google sign-in is not configured. Add the Google Client ID and Client Secret in Settings > General.', env);
      }
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: await googleCallbackUrl(request, env),
        response_type: 'code',
        scope: 'openid email profile',
        state: await createGoogleState(url.searchParams.get('returnTo'), env),
        prompt: 'select_account',
      });
      return Response.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`, 302);
    }

    if (url.pathname.endsWith('/google/callback')) {
      if (!clientId || !clientSecret) {
        return loginErrorRedirect(request, 'Google sign-in is not configured. Add the Google Client ID and Client Secret in Settings > General.', env);
      }
      if (url.searchParams.get('error')) {
        return loginErrorRedirect(request, url.searchParams.get('error_description') || 'Google sign-in was cancelled.', env);
      }

      const returnTo = await readGoogleState(url.searchParams.get('state'), env);
      const code = String(url.searchParams.get('code') || '').trim();
      if (!code) return loginErrorRedirect(request, 'Google did not return an authorization code.', env);

      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: await googleCallbackUrl(request, env),
          grant_type: 'authorization_code',
        }),
      });
      const tokens = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok || !tokens.access_token) {
        return loginErrorRedirect(request, tokens.error_description || 'Google could not complete sign-in.', env);
      }

      const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const profile = await profileResponse.json().catch(() => ({}));
      if (!profileResponse.ok) return loginErrorRedirect(request, 'Google profile information could not be loaded.', env);

      const user = await withPool(env, (pool) => findOrCreateGoogleUser(pool, profile, env));
      const payload = Buffer.from(JSON.stringify({ user, returnTo })).toString('base64url');
      const target = new URL('/login', appOrigin(request, env));
      target.hash = new URLSearchParams({ google_auth: payload }).toString();
      return Response.redirect(target, 302);
    }

    return new Response(JSON.stringify({ ok: false, error: 'Unsupported auth route.' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    return loginErrorRedirect(request, error?.message || 'Google sign-in failed.', env);
  }
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json().catch(() => ({}));
    const path = new URL(request.url).pathname;

    if (path.endsWith('/profile')) {
      return profileRoute(request, env, body);
    }

    if (path.endsWith('/passkey/register/options')) {
      return passkeyRoute(request, env, body, passkeyRegisterOptions, { auth: true });
    }
    if (path.endsWith('/passkey/register/verify')) {
      return passkeyRoute(request, env, body, passkeyRegisterVerify, { auth: true });
    }
    if (path.endsWith('/passkey/login/options')) {
      return passkeyRoute(request, env, body, passkeyLoginOptions, { db: false });
    }
    if (path.endsWith('/passkey/login/verify')) {
      return passkeyRoute(request, env, body, passkeyLoginVerify);
    }

    if (path.endsWith('/register')) {
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      const displayName = String(body.displayName || '').trim();

      if (!email || !password) {
        return Response.json({ ok: false, error: 'Email and password are required.' }, { status: 400 });
      }

      return withPool(env, async (pool) => {
        if (pool) {
          await ensureUsersTable(pool, env);
          const [existingRows] = await pool.query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
          if (existingRows.length > 0) {
            return Response.json({ ok: false, error: 'User already exists.' }, { status: 409 });
          }

          const passwordHash = await buildPasswordHash(password);
          try {
            const masked = password ? `len:${password.length}` : 'empty';
            console.debug('Registering user', { email, password: masked, passwordHash: (passwordHash || '').slice(0, 12) + '...' });
          } catch (e) {
            // ignore logging errors
          }
          const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
          const [result] = await pool.query(
            'INSERT INTO users (email, password_hash, display_name, provider, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            [email, passwordHash, displayName || null, 'email', now, now]
          );
          const [rows] = await pool.query('SELECT id, email, display_name, provider, profile_completed_at, created_at, updated_at FROM users WHERE id = ?', [result.insertId]);
          const user = rows[0];
          return Response.json({ ok: true, user: await serializeUser(user, env) });
        }

        const fallbackUser = {
          id: `local-${Date.now()}`,
          email,
          displayName,
          provider: 'email',
          profileCompleted: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        return Response.json({ ok: true, user: await serializeUser(fallbackUser, env) });
      });
    }

    if (path.endsWith('/login')) {
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');

      if (!email || !password) {
        return Response.json({ ok: false, error: 'Email and password are required.' }, { status: 400 });
      }

      return withPool(env, async (pool) => {
        if (pool) {
          await ensureUsersTable(pool, env);
          const [rows] = await pool.query('SELECT id, email, display_name, password_hash, provider, profile_completed_at, created_at, updated_at FROM users WHERE email = ? LIMIT 1', [email]);
          const user = rows[0];
          try {
            const masked = password ? `len:${password.length}` : 'empty';
            console.debug('Login attempt', { email, password: masked, userFound: !!user });
          } catch (e) {
            // ignore
          }

          const storedHashPresent = !!(user && user.password_hash);
          try {
            console.debug('Stored hash present:', storedHashPresent);
            if (storedHashPresent) console.debug('Stored hash (truncated):', (user.password_hash || '').slice(0, 12) + '...');
          } catch (e) {
            // ignore
          }

          const isValid = await verifyPasswordHash(password, user?.password_hash);
          try {
            console.debug('Password verification result', { email, isValid });
          } catch (e) {
            // ignore
          }

          if (!user || !isValid) {
            return Response.json({ ok: false, error: 'Invalid credentials.' }, { status: 401 });
          }

          return Response.json({ ok: true, user: await serializeUser(user, env) });
        }

        return Response.json({ ok: false, error: 'Invalid credentials.' }, { status: 401 });
      });
    }

    if (path.endsWith('/logout')) {
      return Response.json({ ok: true });
    }

    if (path.endsWith('/password-reset')) {
      return Response.json({ ok: true, message: 'Password reset is not configured for the local MySQL auth bridge yet.' });
    }

    return Response.json({ ok: false, error: 'Unsupported auth route.' }, { status: 404 });
  } catch (error) {
    console.error('Auth handler exception:', error);
    return new Response(
      JSON.stringify({ ok: false, error: error?.message || 'Internal auth handler error' }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}
