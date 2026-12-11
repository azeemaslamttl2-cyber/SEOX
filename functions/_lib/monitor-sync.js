// Copies new check results from Uptime Kuma into our tables, keeps the incident history, and raises alerts through
// the application's alert system. Run by the monitor worker; also by the "Refresh" button.
import { createHash } from 'node:crypto';
import * as realStore from './monitor-store.js';
import * as realKuma from './kuma-client.js';
import * as realAlerts from './alerts-core.js';
import { autoEmailIncident } from './monitor-notify.js';
import { toChecks, walkIncidents, certificate, UP, DOWN } from './monitor-metrics.js';

const HOUR = 3_600_000;
const SSL_STEPS = [3, 7, 15, 30];
const REPEAT_COUNT = 3;
const fingerprint = (...parts) => createHash('sha1').update(['monitoring', ...parts].join('|')).digest('hex');

async function alert(alerts, monitor, input) {
  if (monitor && !monitor.notify) return null;
  const result = await alerts.reportIssue({
    module: 'monitoring', immediate: true, url: monitor?.target, projectId: monitor?.projectId, userId: monitor?.userId, ...input,
  });
  return result?.issueId || null;
}

const resolve = (alerts, issueId, reason) => (issueId ? alerts.setStatus(issueId, 'Resolved', { reason }).catch(() => {}) : null);

/** Stores what Kuma reports for one monitor since the last sync. Returns the number of new checks. */
export async function syncMonitor(monitor, kuma, { db, store, alerts, now = Date.now(), notify = autoEmailIncident, env = process.env }) {
  const hours = monitor.lastCheckAt ? Math.min(store.CHECK_KEEP_DAYS * 24, Math.ceil((now - monitor.lastCheckAt) / HOUR) + 1) : 24;
  const checks = toChecks(await kuma.beats(monitor.externalId, hours), monitor.lastCheckAt || 0, now);

  const info = kuma.certificates.get(monitor.externalId);
  let cert = null;
  if (info?.certInfo) {
    const ssl = certificate(info, now);
    const step = SSL_STEPS.find((days) => ssl.daysLeft !== null && ssl.daysLeft <= days) ?? null;
    const previous = monitor.cert?.alerted;
    const alerted = previous && previous.expiresAt === ssl.expiresAt ? previous : null;
    let next = alerted;
    if (step !== null && (!alerted || step < alerted.step)) {
      const expired = ssl.status === 'expired';
      await alert(alerts, monitor, {
        errorClass: 'ssl-expiry', fingerprint: fingerprint('ssl', monitor.id, ssl.expiresAt, step), severity: expired || step <= 7 ? 'high' : 'medium',
        title: expired ? `SSL certificate expired: ${monitor.name}` : `SSL certificate expires in ${ssl.daysLeft} day(s): ${monitor.name}`,
        message: `Certificate for ${monitor.target} is dated to ${new Date(ssl.expiresAt).toISOString().slice(0, 10)}.`,
      });
      next = { step, expiresAt: ssl.expiresAt };
    }
    cert = JSON.stringify({ valid: info.valid, certInfo: { valid_to: info.certInfo.valid_to, issuer: info.certInfo.issuer, subject: info.certInfo.subject }, alerted: next });
  }

  if (!checks.length) {
    if (cert) await store.saveCert(db, monitor.id, cert);
    return 0;
  }

  await store.saveChecks(db, monitor.id, checks);

  const before = await store.openIncident(db, monitor.id);
  const { opened, closed } = walkIncidents(before, checks);
  for (const incident of opened) {
    incident.id = await store.insertIncident(db, monitor.id, incident);
    // History read after a long gap is recorded but does not send old news.
    if (incident.id && !incident.endedAt && now - incident.startedAt < 6 * HOUR) {
      const issueId = await alert(alerts, monitor, {
        errorClass: 'website-down', fingerprint: fingerprint('down', monitor.id), severity: 'high',
        title: `Website down: ${monitor.name}`, message: `${monitor.target} failed: ${incident.reason || 'no reason reported'}.`,
      });
      if (issueId) await store.setIncidentAlert(db, incident.id, issueId);
      await notify({ db, monitor, incident, kind: 'down', env }).catch(() => {}); // e-mail to the monitor person (auto mode only)
    }
  }
  for (const incident of closed.filter((i) => i === before)) {
    await store.closeIncident(db, incident.id, incident.endedAt);
    await resolve(alerts, incident.alertIssueId, 'The website is responding again.');
    const minutes = Math.max(1, Math.round((incident.endedAt - incident.startedAt) / 60_000));
    const issueId = await alert(alerts, monitor, {
      errorClass: 'website-recovered', fingerprint: fingerprint('recovered', incident.id), severity: 'low',
      title: `Website recovered: ${monitor.name}`, message: `${monitor.target} is responding again after about ${minutes} minute(s).`,
    });
    await resolve(alerts, issueId, 'Recovery notice.');
    if (incident.emailedAt) await notify({ db, monitor, incident, kind: 'recovered', env }).catch(() => {}); // only if they were told it was down
  }

  if (opened.length) {
    const lastDay = await store.incidents(db, monitor.userId, monitor.projectId, { monitorId: monitor.id, from: now - 24 * HOUR, limit: 1 });
    if (lastDay.total >= REPEAT_COUNT) {
      await alert(alerts, monitor, {
        errorClass: 'repeated-downtime', fingerprint: fingerprint('repeat', monitor.id, new Date(now).toISOString().slice(0, 10)), severity: 'high',
        title: `Repeated downtime: ${monitor.name}`, message: `${lastDay.total} incidents in the last 24 hours for ${monitor.target}.`,
      });
    }
  }

  const last = checks[checks.length - 1];
  const ups = checks.filter((c) => c.status === UP && c.ping !== null);
  // Alert when it becomes slow, not on every later sync that is still slow.
  const slow = (c) => Boolean(monitor.responseLimit) && c.ping > monitor.responseLimit;
  if (ups.length && slow(ups[ups.length - 1]) && !(monitor.lastPing > monitor.responseLimit)) {
    await alert(alerts, monitor, {
      errorClass: 'slow-response', fingerprint: fingerprint('slow', monitor.id), severity: 'medium', source: 'poller',
      title: `Slow response: ${monitor.name}`, message: `${monitor.target} answered in ${ups[ups.length - 1].ping} ms; the limit is ${monitor.responseLimit} ms.`,
    });
  }

  // Written last: if anything above fails, the next sync reads the same checks again.
  await store.saveState(db, monitor.id, {
    status: last.status, ping: last.ping, message: last.message, at: last.at, cert,
    okAt: checks.findLast((c) => c.status === UP)?.at, failAt: checks.findLast((c) => c.status === DOWN)?.at,
  });
  return checks.length;
}

/** One sync of every monitor, or only those in `only` (monitor ids). Never throws. */
export async function runSync({ env = process.env, only = null } = {}, deps = {}) {
  const { db = realStore.defaultDb, store = realStore, kuma = realKuma, alerts = realAlerts, now = Date.now() } = deps;
  const settings = await store.getSettings(db);
  if (!settings.enabled || !settings.serverUrl || !settings.passwordCipher) return { skipped: true };
  try {
    const login = await store.credentials(settings, env);
    const monitors = (await store.syncableMonitors(db)).filter((m) => !only || only.includes(m.id));
    const outcome = await kuma.withKuma(login, async (client) => {
      let checks = 0;
      let failed = 0;
      for (const monitor of monitors) {
        try {
          checks += await syncMonitor(monitor, client, { db, store, alerts, now });
        } catch (error) {
          failed += 1;
          console.error(`Monitor ${monitor.id} sync failed:`, error?.message || error);
        }
      }
      return { monitors: monitors.length, checks, failed, version: client.version() };
    });
    await store.recordConnection(db, { ok: true, version: outcome.version, synced: true });
    if (!only) await store.prune(db, settings.historyDays, now);
    return outcome;
  } catch (error) {
    await store.recordConnection(db, { ok: false, error: error?.message });
    if (settings.status === 'connected') {
      await alert(alerts, null, {
        errorClass: 'monitor-disconnected', fingerprint: fingerprint('disconnected'), severity: 'high', source: 'poller',
        title: 'Website monitoring is disconnected', message: 'The application cannot reach Uptime Kuma, so monitoring results are not being updated.',
      });
    }
    return { error: error?.message || 'Sync failed' };
  }
}
