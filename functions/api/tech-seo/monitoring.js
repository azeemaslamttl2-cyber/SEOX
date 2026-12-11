// /api/tech-seo/monitoring/* — website monitoring. Uptime Kuma is only ever reached from the server; its address and
// sign-in are for administrators and the password is never sent back.
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssertProjectAccess } from '../../_lib/studio-access.js';
import { consumeRateLimit as realRateLimit } from '../../_lib/rate-limit.js';
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import * as realStore from '../../_lib/monitor-store.js';
import * as realManage from '../../_lib/monitor-manage.js';
import * as realReport from '../../_lib/monitor-report.js';
import * as realKuma from '../../_lib/kuma-client.js';
import { runSync as realRunSync } from '../../_lib/monitor-sync.js';
import { emailContacts as realEmailContacts } from '../../_lib/monitor-notify.js';

const fail = (message, status) => Object.assign(new Error(message), { status });

/** What the browser may know about the connection. Never the password, in any form. */
function publicSettings(s, admin) {
  const base = { enabled: s.enabled, configured: Boolean(s.passwordCipher && s.serverUrl), status: s.status, lastSyncAt: s.lastSyncAt, admin, types: realKuma.MONITOR_TYPES, dnsRecordTypes: realKuma.DNS_RECORD_TYPES, intervals: realManage.INTERVALS };
  if (!admin) return base;
  return { ...base, serverUrl: s.serverUrl, username: s.username, hasPassword: Boolean(s.passwordCipher), syncSeconds: s.syncSeconds, historyDays: s.historyDays, lastError: s.lastError, version: s.version, supportedVersion: realKuma.KUMA_VERSION, lastConnectedAt: s.lastConnectedAt };
}

function cleanServerUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { throw fail('Enter the Uptime Kuma address, for example http://127.0.0.1:3001.', 400); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw fail('The address must start with http or https and contain no sign-in.', 400);
  return url.origin;
}

export async function handleMonitoring(context, deps = {}) {
  const { request, env } = context;
  const {
    requireUser = realRequireUser, assertProjectAccess = realAssertProjectAccess, consumeRateLimit = realRateLimit,
    store = realStore, manage = realManage, report = realReport, kuma = realKuma, runSync = realRunSync, emailContacts = realEmailContacts, db = realStore.defaultDb,
  } = deps;
  const headers = corsHeaders('GET, POST, PUT, DELETE, OPTIONS');
  const reply = (body, status = 200) => jsonResponse(body, status, headers);
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);

  try {
    const user = await requireUser(request, env);
    if (!user) return reply({ error: 'Sign in to continue.' }, 401);
    const url = new URL(request.url);
    const parts = url.pathname.replace(/^.*?\/monitoring\/?/, '').split('/').filter(Boolean);
    const [head = 'status', second, third] = parts;
    const method = request.method;
    const body = method === 'POST' || method === 'PUT' ? await readJson(request).catch(() => ({})) : {};
    await store.ensureTables(db);

    if (head === 'status' && method === 'GET') return reply(publicSettings(await store.getSettings(db), user.admin));

    if (head === 'settings') {
      if (!user.admin) throw fail('Only an administrator can change the connection.', 403);
      const current = await store.getSettings(db);
      if (second === 'test' && method === 'POST') {
        await consumeRateLimit(user.uid, 'monitoring:manage');
        const serverUrl = body.serverUrl ? cleanServerUrl(body.serverUrl) : current.serverUrl;
        const username = String(body.username || current.username).trim();
        // A saved password is only ever used with the address and account it was saved for.
        const reuse = serverUrl === current.serverUrl && username === current.username && current.passwordCipher;
        const password = body.password || (reuse ? (await store.credentials(current, env)).password : '');
        if (!password) throw fail('Enter the password.', 400);
        const result = await kuma.withKuma({ url: serverUrl, username, password }, async (client) => ({ version: client.version(), monitors: Object.keys(client.monitors).length }));
        return reply({ ok: true, ...result, supportedVersion: kuma.KUMA_VERSION });
      }
      if (second === 'credentials' && method === 'DELETE') return reply(publicSettings(await store.saveSettings(db, { removeCredentials: true }, env), true));
      if (method === 'GET') return reply(publicSettings(current, true));
      if (method === 'PUT') {
        const serverUrl = cleanServerUrl(body.serverUrl);
        const username = String(body.username || '').trim().slice(0, 100);
        if (!username) throw fail('Enter the username.', 400);
        const moved = serverUrl !== current.serverUrl || username !== current.username;
        if (!body.password && (moved || !current.passwordCipher)) throw fail('Enter the password for this address and account.', 400);
        const values = {
          serverUrl, username, enabled: body.enabled !== false, password: body.password ? String(body.password) : '',
          syncSeconds: Math.min(900, Math.max(30, Math.round(Number(body.syncSeconds)) || 60)),
          historyDays: Math.min(1100, Math.max(90, Math.round(Number(body.historyDays)) || 400)),
        };
        await store.saveSettings(db, values, env);
        return reply(publicSettings(await store.getSettings(db), true));
      }
      return reply({ error: 'Method not allowed' }, 405);
    }

    const projectId = String((method === 'POST' || method === 'PUT' ? body.projectId : url.searchParams.get('projectId')) || '');
    if (!projectId) throw fail('Select a project first.', 400);
    await assertProjectAccess(db, user.uid, projectId);
    const q = (name) => url.searchParams.get(name) || body[name] || '';
    const chosen = report.period(q('range'), q('from'), q('to'));
    const args = { userId: user.uid, projectId, chosen };

    if (head === 'overview' && method === 'GET') return reply(await report.overview(args));
    if (head === 'monitors') {
      if (!second && method === 'POST') {
        await consumeRateLimit(user.uid, 'monitoring:manage');
        return reply({ id: await manage.createMonitor({ user, projectId, input: body, env }) }, 201);
      }
      const id = Number(second);
      if (!id) return reply({ error: 'Not found' }, 404);
      if (method === 'GET') {
        const data = await report.detail({ ...args, id });
        return data ? reply(data) : reply({ error: 'Monitor not found' }, 404);
      }
      await consumeRateLimit(user.uid, 'monitoring:manage');
      if (method === 'PUT' && !third) { await manage.changeMonitor({ user, projectId, id, input: body, env }); return reply({ ok: true }); }
      if (method === 'POST' && (third === 'pause' || third === 'resume')) { await manage.changeMonitor({ user, projectId, id, input: { enabled: third === 'resume' }, env }); return reply({ ok: true }); }
      if (method === 'DELETE' && !third) { await manage.deleteMonitor({ user, projectId, id, env }); return reply({ ok: true }); }
      return reply({ error: 'Method not allowed' }, 405);
    }
    if (head === 'incidents' && method === 'GET') {
      const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize')) || 10));
      const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
      return reply(await store.incidents(db, user.uid, projectId, {
        monitorId: Number(url.searchParams.get('monitorId')) || 0, state: url.searchParams.get('state') || '',
        from: chosen.from, to: chosen.to, limit: pageSize, offset: (page - 1) * pageSize,
      }));
    }
    // Manual mode: send (or re-send) the issue e-mail to the monitor person.
    if (head === 'incidents' && method === 'POST' && Number(second) && third === 'email') {
      await consumeRateLimit(user.uid, 'monitoring:manage');
      const incident = await store.getIncident(db, user.uid, projectId, Number(second));
      if (!incident) throw fail('Incident not found.', 404);
      const monitor = await store.getMonitor(db, user.uid, projectId, incident.monitorId);
      if (!monitor) throw fail('The monitor for this incident was removed.', 409);
      if (!monitor.contactEmail) throw fail('Add an e-mail address to this monitor first.', 400);
      const out = await emailContacts({ monitor, incident, kind: incident.endedAt ? 'recovered' : 'down', env, actorUserId: user.uid });
      if (!out.ok) throw fail(`The e-mail could not be sent: ${out.error}`, 502);
      await store.markIncidentEmailed(db, incident.id, out.sent.join(', '));
      return reply({ ok: true, sent: out.sent, failed: out.failed });
    }
    if (head === 'refresh' && method === 'POST') {
      await consumeRateLimit(user.uid, 'monitoring:refresh');
      const only = (await store.listMonitors(db, user.uid, projectId)).map((m) => m.id);
      const result = only.length ? await runSync({ env, only }) : { skipped: true };
      if (result.error) throw fail(`Could not refresh: ${result.error}`, 503);
      return reply({ ok: true, checks: result.checks || 0 });
    }
    if (head === 'insights') {
      if (method === 'GET') return reply(await report.insights(args));
      if (method === 'POST') {
        await consumeRateLimit(user.uid, 'ai:generate');
        return reply(await report.reviewWithAi({ user, projectId, chosen, env }));
      }
    }
    if (head === 'report' && method === 'GET') {
      const data = await report.overview(args);
      const trends = [];
      for (const monitor of data.monitors) trends.push({ id: monitor.id, name: monitor.name, ...(await report.detail({ ...args, id: monitor.id })).series });
      return reply({ ...data, trends, findings: (await report.insights(args)).findings });
    }
    return reply({ error: 'Not found' }, 404);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status === 500) console.error('Monitoring request failed:', error?.message || error);
    return reply({ error: status === 500 ? 'Website monitoring could not complete that request.' : error.message }, status);
  }
}

export const onRequest = (context) => handleMonitoring(context);
