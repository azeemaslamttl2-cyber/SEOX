// SMTP settings + test email + send log.
//   GET  ?view=config                 -> saved config (never the password; passwordSet flag only)
//   GET  ?view=log[&page&pageSize]    -> recent send attempts (recipient, subject, status, error; never bodies)
//   POST { action: 'save', host, port, security, user, password, fromEmail, fromName, replyTo, enabled }
//   POST { action: 'test', to }       -> sends a test email through the saved settings
// Requires a session AND the admin.email permission (Super Admin always passes). Checked here regardless of
// the global ACL enforcement mode, because these are credentials.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import * as realMailer from '../_lib/mailer.js';
import * as realAcl from '../_lib/acl-store.js';

export async function handleEmailSettingsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const mailer = { ...realMailer, ...(deps.mailer || {}) };
  const acl = { ...realAcl, ...(deps.acl || {}) };
  const requireUser = deps.requireUser || realRequireUser;
  const fail = (status, error) => jsonResponse({ error }, status, headers);

  try {
    const user = await requireUser(request, env);
    const actorId = user.id ?? user.uid;
    const access = await acl.resolveAccess({ id: actorId, admin: user.admin });
    const need = async (action) => {
      if (!acl.can(access, 'admin.email', action)) {
        await acl.recordAttempt(actorId, 'unauthorized_attempt', `admin.email:${action}`, `${request.method} /api/email-settings`);
        throw Object.assign(new Error('You do not have permission to do that.'), { status: 403 });
      }
    };
    const q = new URL(request.url).searchParams;

    if (request.method === 'GET') {
      const view = q.get('view') || 'config';
      await need('view');
      if (view === 'config') return jsonResponse({ config: await mailer.getSmtpPublicConfig() }, 200, headers);
      if (view === 'log') return jsonResponse(await mailer.listEmailLog({ page: q.get('page'), pageSize: q.get('pageSize') }), 200, headers);
      return fail(400, 'Unknown view.');
    }
    if (request.method !== 'POST') return fail(405, 'Method not allowed');

    const body = (await readJson(request)) || {};
    if (body.action === 'save') {
      await need('edit');
      const saved = await mailer.saveSmtpConfig(actorId, body, env);
      await acl.auditEvent(actorId, 'email.settings.update', 'setting', 'smtp_config', saved.before, { ...saved.after, passwordChanged: saved.passwordChanged });
      return jsonResponse({ config: saved.config }, 200, headers);
    }
    if (body.action === 'test') {
      await need('manage');
      if (!mailer.isEmail(String(body.to || ''))) return fail(400, 'Enter a valid recipient address for the test email.');
      const result = await mailer.sendTestEmail(actorId, String(body.to), env);
      await acl.auditEvent(actorId, 'email.test', 'setting', 'smtp_config', undefined, { ok: result.ok });
      return jsonResponse(result.ok ? { ok: true } : { ok: false, error: result.error }, 200, headers);
    }
    return fail(400, 'Unknown action.');
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('[email-settings] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
    return jsonResponse({ error: status >= 500 ? 'Email settings request failed' : error.message }, status, headers);
  }
}

export const onRequest = (ctx, deps) => handleEmailSettingsRequest(ctx, deps);
