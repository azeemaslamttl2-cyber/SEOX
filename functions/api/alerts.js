// Admin API for the centralized alert system.
//   GET  ?view=overview | issues | issue&id= | config | notifications
//   POST { action: 'status'|'comment'|'assign'|'resend' }                                    -> admin.alerts:edit
//        { action: 'save-person'|'set-assignments'|'save-config'|'set-module'|'test'|'tick' } -> admin.alerts:manage
// Requires a session AND the admin.alerts permission (Super Admin always passes), checked here regardless of the
// global ACL enforcement mode because alert data can contain operational details.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import * as realCore from '../_lib/alerts-core.js';
import * as realMailer from '../_lib/mailer.js';
import * as realAcl from '../_lib/acl-store.js';

export async function handleAlertsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const core = { ...realCore, ...(deps.core || {}) };
  const mailer = { ...realMailer, ...(deps.mailer || {}) };
  const acl = { ...realAcl, ...(deps.acl || {}) };
  const requireUser = deps.requireUser || realRequireUser;
  const fail = (status, error) => jsonResponse({ error }, status, headers);

  try {
    const user = await requireUser(request, env);
    const actorId = user.id ?? user.uid;
    const access = await acl.resolveAccess({ id: actorId, admin: user.admin });
    const need = async (action) => {
      if (!acl.can(access, 'admin.alerts', action)) {
        await acl.recordAttempt(actorId, 'unauthorized_attempt', `admin.alerts:${action}`, `${request.method} /api/alerts`);
        throw Object.assign(new Error('You do not have permission to do that.'), { status: 403 });
      }
    };
    const q = new URL(request.url).searchParams;

    if (request.method === 'GET') {
      await need('view');
      const view = q.get('view') || 'overview';
      if (view === 'overview') return jsonResponse(await core.overview(), 200, headers);
      if (view === 'issues') {
        return jsonResponse(await core.listIssues({ module: q.get('module'), severity: q.get('severity'), status: q.get('status'), q: q.get('q'), recurring: q.get('recurring') === '1', page: q.get('page'), pageSize: q.get('pageSize') }), 200, headers);
      }
      if (view === 'issue') return jsonResponse(await core.getIssue(q.get('id')), 200, headers);
      if (view === 'notifications') return jsonResponse(await core.listNotifications({ page: q.get('page'), pageSize: q.get('pageSize') }), 200, headers);
      if (view === 'config') {
        const [config, modules, people, assignments, smtp] = await Promise.all([
          core.getConfig(undefined, { fresh: true }), core.listModules(), core.listPeople(), core.listAssignments(),
          mailer.getSmtpPublicConfig().catch(() => ({ configured: false })),
        ]);
        return jsonResponse({ config, modules, people, assignments, smtpConfigured: Boolean(smtp?.configured), severities: core.SEVERITIES, statuses: core.STATUSES, roles: core.ROLES }, 200, headers);
      }
      return fail(400, 'Unknown view.');
    }
    if (request.method !== 'POST') return fail(405, 'Method not allowed');

    const body = (await readJson(request)) || {};
    const audit = (type, entity, id, after) => acl.auditEvent(actorId, type, entity, String(id ?? ''), undefined, after);
    switch (body.action) {
      case 'status': {
        await need('edit');
        const to = await core.setStatus(body.id, String(body.status || ''), { actor: String(actorId), reason: body.reason });
        return jsonResponse({ ok: true, status: to }, 200, headers);
      }
      case 'comment':
        await need('edit');
        await core.addComment(body.id, actorId, body.body);
        return jsonResponse({ ok: true }, 200, headers);
      case 'assign':
        await need('edit');
        await core.assignIssue(body.id, body.personId);
        return jsonResponse({ ok: true }, 200, headers);
      case 'resend':
        await need('edit');
        return jsonResponse({ ok: true, queued: await core.resendIssue(body.id) }, 200, headers);
      case 'save-person': {
        await need('manage');
        const id = await core.savePerson(body);
        await audit('alerts.person.save', 'alert_person', id, { name: body.name, active: body.active !== false });
        return jsonResponse({ ok: true, id }, 200, headers);
      }
      case 'set-assignments': {
        await need('manage');
        const n = await core.setAssignments(String(body.moduleKey || ''), body.assignments);
        await audit('alerts.assignments.set', 'alert_module', body.moduleKey, { count: n });
        return jsonResponse({ ok: true, count: n }, 200, headers);
      }
      case 'save-config': {
        await need('manage');
        const saved = await core.saveConfig(actorId, body.config || {});
        await acl.auditEvent(actorId, 'alerts.config.save', 'setting', 'alerts_config', saved.before, saved.after);
        return jsonResponse({ ok: true, config: saved.after }, 200, headers);
      }
      case 'set-module':
        await need('manage');
        await core.setModuleEnabled(String(body.key || ''), Boolean(body.enabled));
        await audit('alerts.module.toggle', 'alert_module', body.key, { enabled: Boolean(body.enabled) });
        return jsonResponse({ ok: true }, 200, headers);
      case 'test': {
        await need('manage');
        if (!mailer.isEmail(String(body.to || ''))) return fail(400, 'Enter a valid recipient address for the test.');
        const r = await mailer.sendTestEmail(actorId, String(body.to), env);
        return jsonResponse(r.ok ? { ok: true } : { ok: false, error: r.error }, 200, headers);
      }
      case 'tick':
        await need('manage');
        return jsonResponse({ ok: true, result: await core.runTick({ env }) }, 200, headers);
      default:
        return fail(400, 'Unknown action.');
    }
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('[alerts] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
    return jsonResponse({ error: status >= 500 ? 'Alerts request failed' : error.message }, status, headers);
  }
}

export const onRequest = (ctx, deps) => handleAlertsRequest(ctx, deps);
