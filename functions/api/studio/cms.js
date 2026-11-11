// WordPress connection for AI Content Studio (credentials are encrypted at rest and NEVER returned).
// GET    /api/studio/cms?projectId=     -> { connection: { connected, platform, siteUrl, username, status, lastError, updatedAt } | { connected:false }, encryptionConfigured }
// PUT    /api/studio/cms?projectId=     { siteUrl, username, applicationPassword } -> tests the connection first, then saves encrypted. Owner only.
// POST   /api/studio/cms?projectId=     { action: 'test' } -> re-tests the saved connection, updates its status
// DELETE /api/studio/cms?projectId=     -> disconnects (deletes the saved credentials). Owner only.
// Errors: 400 invalid input / WordPress rejected, 401, 403 owner_required, 404 foreign project, 503 encryption_not_configured.
// Session auth; ownership via user_projects; every query scoped by user + project; outbound calls are SSRF safe (studio-wp.js).

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert, StudioError } from '../../_lib/studio-access.js';
import { defaultDb, ready, toSqlUtc } from '../../_lib/studio-store.js';
import { parsePublicHttpUrl } from '../../_lib/url-security.js';
import { PublishError, encryptCredentials, decryptCredentials, encryptionConfigured, loadConnection } from '../../_lib/studio-publish.js';
import { testConnection as realTest, redactSecrets, normalizeAppPassword, WpError } from '../../_lib/studio-wp.js';

const iso = (v) => { if (!v) return null; const d = v instanceof Date ? v : new Date(String(v).includes('T') ? v : `${String(v).replace(' ', 'T')}Z`); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

async function present(env, row) {
  if (!row) return { connected: false };
  let username = null;
  try { username = (await decryptCredentials(env, row.credentials)).username; } catch { username = null; }
  return { connected: true, platform: row.cms || 'wordpress', siteUrl: row.site_url || null, username, status: row.status || 'pending', lastError: row.last_error || null, updatedAt: iso(row.updated_at) };
}

export async function handleStudioCmsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, PUT, POST, DELETE, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error, extra = {}) => jsonResponse({ error, ...extra }, status, headers);
  const db = deps.db || defaultDb;
  const wpTest = deps.testConnection || realTest;
  const wpOpts = { fetchImpl: deps.fetchImpl };

  try {
    if (!['GET', 'PUT', 'POST', 'DELETE'].includes(request.method)) return fail(405, 'Method not allowed');
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return fail(401, 'Unauthorized');
    const body = ['PUT', 'POST'].includes(request.method) ? (await readJson(request)) || {} : {};
    const projectId = new URL(request.url).searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return fail(400, 'projectId is required');
    await (deps.assertProjectAccess || realAssert)(db, userId, projectId);
    await ready(db);
    const ownerOnly = async () => {
      const owner = deps.isOwner ? await deps.isOwner(db, userId, projectId) : !!(await db.queryOne('SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]));
      if (!owner) throw new PublishError('Only the project owner can change the WordPress connection.', 403, 'owner_required');
    };
    const configured = encryptionConfigured(env);

    if (request.method === 'GET') {
      return jsonResponse({ connection: await present(env, await loadConnection(db, userId, projectId)), encryptionConfigured: configured }, 200, headers);
    }

    if (request.method === 'DELETE') {
      await ownerOnly();
      await db.update('DELETE FROM studio_cms_connections WHERE user_id = ? AND project_id = ?', [userId, projectId]);
      return jsonResponse({ connection: { connected: false }, encryptionConfigured: configured }, 200, headers);
    }

    if (request.method === 'POST') {
      if (body.action !== 'test') return fail(400, 'action must be "test"');
      const row = await loadConnection(db, userId, projectId);
      if (!row) return fail(404, 'No WordPress connection is saved for this project.');
      const creds = await decryptCredentials(env, row.credentials);
      const conn = { siteUrl: row.site_url, ...creds };
      const ts = toSqlUtc(new Date());
      try {
        const result = await wpTest(conn, wpOpts);
        await db.update("UPDATE studio_cms_connections SET status = 'active', last_error = NULL, updated_at = ? WHERE user_id = ? AND project_id = ?", [ts, userId, projectId]);
        return jsonResponse({ ok: true, user: result.user, connection: await present(env, await loadConnection(db, userId, projectId)), encryptionConfigured: configured }, 200, headers);
      } catch (error) {
        const message = redactSecrets(error?.message || 'Connection test failed.', conn).slice(0, 400);
        await db.update("UPDATE studio_cms_connections SET status = 'error', last_error = ?, updated_at = ? WHERE user_id = ? AND project_id = ?", [message, ts, userId, projectId]);
        return jsonResponse({ ok: false, error: message, code: error instanceof WpError ? error.code : 'wp_error', connection: await present(env, await loadConnection(db, userId, projectId)), encryptionConfigured: configured }, 200, headers);
      }
    }

    // PUT: connect
    await ownerOnly();
    if (!configured) throw new PublishError('Encryption key not configured. Set STUDIO_CMS_ENCRYPTION_KEY (or GBP_TOKEN_ENCRYPTION_KEY) on the server first; credentials are never stored unencrypted.', 503, 'encryption_not_configured');
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const applicationPassword = typeof body.applicationPassword === 'string' ? normalizeAppPassword(body.applicationPassword) : '';
    if (!username || username.length > 120) return fail(400, 'username is required (up to 120 characters)');
    if (applicationPassword.length < 8 || applicationPassword.length > 200) return fail(400, 'applicationPassword is required (create one in WordPress under Users > Profile > Application Passwords)');
    let siteUrl;
    try {
      const u = parsePublicHttpUrl(body.siteUrl, 'site URL');
      if (u.protocol !== 'https:') return fail(400, 'The WordPress site URL must use https://');
      siteUrl = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch (error) {
      return fail(400, String(error?.message || 'Invalid site URL'));
    }
    const conn = { siteUrl, username, applicationPassword };
    let result;
    try { result = await wpTest(conn, wpOpts); } catch (error) {
      return fail(400, redactSecrets(error?.message || 'Could not connect to WordPress.', conn).slice(0, 400), { code: error instanceof WpError ? error.code : 'wp_error' });
    }
    const credentials = await encryptCredentials(env, { username, applicationPassword });
    const ts = toSqlUtc(new Date());
    await db.insert(
      `INSERT INTO studio_cms_connections (user_id, project_id, cms, site_url, credentials, status, last_error, updated_at)
       VALUES (?, ?, 'wordpress', ?, ?, 'active', NULL, ?)
       ON DUPLICATE KEY UPDATE site_url = VALUES(site_url), credentials = VALUES(credentials), status = 'active', last_error = NULL, updated_at = VALUES(updated_at)`,
      [userId, projectId, siteUrl, credentials, ts]
    );
    return jsonResponse({ ok: true, user: result.user, connection: await present(env, await loadConnection(db, userId, projectId)), encryptionConfigured: true }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (error instanceof PublishError || error instanceof StudioError) return fail(status, error.message, error.code ? { code: error.code } : {});
    console.error('[studio-cms] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').replace(/Basic\s+\S+/gi, '[redacted]').slice(0, 300));
    return fail(status >= 500 ? 500 : status, status >= 500 ? 'Internal server error' : 'Request failed');
  }
}

export const onRequest = (context) => handleStudioCmsRequest(context);
