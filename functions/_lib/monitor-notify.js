// E-mails the person who watches a site when a monitor has a new issue. Per monitor: contact address(es) and a mode,
// "auto" (sent as soon as the issue is found) or "manual" (sent when someone presses the button on the incident).
import * as realMailer from './mailer.js';
import * as realStore from './monitor-store.js';

const when = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
const minutes = (ms) => Math.max(1, Math.round(ms / 60_000));

export function buildMessage({ monitor, incident, kind = 'down', appUrl = '' }) {
  const recovered = kind === 'recovered';
  const subject = recovered ? `Recovered: ${monitor.name} is responding again` : `Website issue: ${monitor.name} is down`;
  const lines = recovered
    ? [`${monitor.target} is responding again.`, `It was down from ${when(incident.startedAt)} for about ${minutes((incident.endedAt || Date.now()) - incident.startedAt)} minute(s).`]
    : [`${monitor.target} is not responding.`, `Started: ${when(incident.startedAt)}`, `Reason: ${incident.reason || 'not reported'}`, incident.endedAt ? `Recovered: ${when(incident.endedAt)}` : 'Status: still down'];
  return { subject, heading: subject, lines, ctaUrl: appUrl ? `${appUrl.replace(/\/$/, '')}/tech-seo/monitoring` : undefined, ctaLabel: 'Open Website Monitoring', footer: `Monitor: ${monitor.name}` };
}

/** Sends one incident's e-mail to every contact. Returns { ok, sent, failed[] }; never throws. */
export async function emailContacts({ monitor, incident, kind = 'down', env = process.env, actorUserId }, deps = {}) {
  const mailer = deps.mailer || realMailer;
  const list = String(monitor?.contactEmail || '').split(/[\s,;]+/).filter(Boolean);
  if (!list.length) return { ok: false, sent: [], failed: [], error: 'No e-mail address is set for this monitor.' };
  const message = buildMessage({ monitor, incident, kind, appUrl: env.APP_PUBLIC_URL || env.PUBLIC_APP_URL || '' });
  const sent = [];
  const failed = [];
  for (const to of list) {
    try {
      const out = await mailer.sendNotification({ to, ...message, kind: 'monitoring', actorUserId }, env, deps.mailDeps);
      (out?.ok ? sent : failed).push(out?.ok ? to : { to, error: out?.error || 'failed' });
    } catch (error) { failed.push({ to, error: String(error?.message || error).slice(0, 120) }); }
  }
  return { ok: sent.length > 0, sent, failed, error: sent.length ? null : failed[0]?.error || 'The e-mail could not be sent.' };
}

/** Automatic sending when a new incident is found (monitors in manual mode are skipped). */
export async function autoEmailIncident({ db, monitor, incident, kind = 'down', env }, deps = {}) {
  if (!monitor?.notify || monitor.notifyMode !== 'auto' || !monitor.contactEmail) return { skipped: true };
  const store = deps.store || realStore;
  const out = await emailContacts({ monitor, incident, kind, env }, deps);
  if (out.ok && kind === 'down') await store.markIncidentEmailed(db, incident.id, out.sent.join(', ')).catch(() => {});
  return out;
}
