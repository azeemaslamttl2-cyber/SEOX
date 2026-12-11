// Admin API for the central service schedule.
//   GET                                   -> overview (controlled services + observed workers)
//   POST { action:'save', key, intervalSeconds?, paused?, nextRunAt? } | { action:'run-now', key } | { action:'reset', key }
// Administrators only (Super Admin), and the admin.schedule permission, checked regardless of the global ACL mode.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import * as realSchedule from '../_lib/service-schedule.js';
import * as realAcl from '../_lib/acl-store.js';

export async function handleScheduleRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const schedule = { ...realSchedule, ...(deps.schedule || {}) };
  const acl = { ...realAcl, ...(deps.acl || {}) };
  const requireUser = deps.requireUser || realRequireUser;
  const fail = (status, error) => jsonResponse({ error }, status, headers);

  try {
    const user = await requireUser(request, env);
    const actorId = user.id ?? user.uid;
    const access = await acl.resolveAccess({ id: actorId, admin: user.admin });
    const need = async (action) => {
      if (!user.admin && !acl.can(access, 'admin.schedule', action)) {
        await acl.recordAttempt(actorId, 'unauthorized_attempt', `admin.schedule:${action}`, `${request.method} /api/schedule`);
        throw Object.assign(new Error('You do not have permission to do that.'), { status: 403 });
      }
    };

    if (request.method === 'GET') {
      await need('view');
      return jsonResponse(await schedule.overview(), 200, headers);
    }
    if (request.method !== 'POST') return fail(405, 'Method not allowed');
    await need('manage');
    const body = (await readJson(request)) || {};
    const key = String(body.key || '');
    if (!schedule.serviceByKey(key)) return fail(400, 'Unknown service.');
    if (body.action === 'save') {
      await schedule.saveEdit(key, schedule.cleanEdit(key, body), { actor: actorId });
    } else if (body.action === 'run-now') {
      await schedule.saveEdit(key, schedule.cleanEdit(key, { runNow: true, paused: false }), { actor: actorId });
    } else if (body.action === 'reset') {
      await schedule.resetToDefault(key);
    } else {
      return fail(400, 'Unknown action.');
    }
    await acl.auditEvent?.(actorId, `schedule.${body.action}`, 'service_schedule', key, undefined, { intervalSeconds: body.intervalSeconds, paused: body.paused });
    return jsonResponse({ ok: true, ...(await schedule.overview()) }, 200, headers);
  } catch (error) {
    return fail(error?.status || 500, error?.status ? error.message : 'Schedule request failed.');
  }
}

export const onRequest = (context) => handleScheduleRequest(context);
