// Every number the monitoring screens show is worked out here from stored checks. Times are epoch milliseconds, UTC.

export const DOWN = 0;
export const UP = 1;
export const PENDING = 2;
export const MAINTENANCE = 3;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const RANGES = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY, '90d': 90 * DAY };

/** Heartbeats Kuma returned, as our rows, oldest first, only those newer than `since`. Anything unreadable is dropped. */
export function toChecks(beats, since = 0, now = Date.now()) {
  const checks = [];
  for (const beat of Array.isArray(beats) ? beats : []) {
    const at = Date.parse(`${String(beat?.time || '').replace(' ', 'T')}Z`);
    const status = Number(beat?.status);
    if (!Number.isFinite(at) || at <= since || at > now + HOUR || ![DOWN, UP, PENDING, MAINTENANCE].includes(status)) continue;
    const ping = beat.ping === null || beat.ping === undefined || beat.ping === '' ? null : Number(beat.ping);
    checks.push({ at, status, ping: Number.isFinite(ping) && ping >= 0 ? Math.round(ping) : null, message: String(beat.msg || '').slice(0, 300) });
  }
  return checks.sort((a, b) => a.at - b.at);
}

/**
 * Uptime Kuma's own incident rule: an incident starts at the first DOWN check and ends at the next UP check.
 * Retries (PENDING) and maintenance neither open nor close one, and repeated failures stay one incident.
 */
export function walkIncidents(open, checks) {
  const opened = [];
  const closed = [];
  let current = open || null;
  for (const check of checks) {
    if (check.status === DOWN && !current) {
      current = { startedAt: check.at, endedAt: null, reason: check.message };
      opened.push(current);
    } else if (check.status === UP && current) {
      current.endedAt = check.at;
      closed.push(current);
      current = null;
    }
  }
  return { opened, closed, open: current };
}

/** Totals per clock hour, from that hour's checks. */
export function hourTotals(checks) {
  const hours = new Map();
  for (const c of checks) {
    const at = Math.floor(c.at / HOUR) * HOUR;
    const h = hours.get(at) || { at, up: 0, down: 0, pending: 0, maintenance: 0, pingSum: 0, pingCount: 0, pingMin: null, pingMax: null };
    h[['down', 'up', 'pending', 'maintenance'][c.status]] += 1;
    if (c.status === UP && c.ping !== null) {
      h.pingSum += c.ping;
      h.pingCount += 1;
      h.pingMin = h.pingMin === null ? c.ping : Math.min(h.pingMin, c.ping);
      h.pingMax = h.pingMax === null ? c.ping : Math.max(h.pingMax, c.ping);
    }
    hours.set(at, h);
  }
  return [...hours.values()].sort((a, b) => a.at - b.at);
}

const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

/** Uptime counts as Kuma does: maintenance is up, a retry is down. Null when there were no checks. */
export function summarize(hours) {
  let good = 0;
  let total = 0;
  let sum = 0;
  let count = 0;
  let min = null;
  let max = null;
  for (const h of hours) {
    good += h.up + h.maintenance;
    total += h.up + h.maintenance + h.down + h.pending;
    sum += h.pingSum;
    count += h.pingCount;
    if (h.pingMin !== null) min = min === null ? h.pingMin : Math.min(min, h.pingMin);
    if (h.pingMax !== null) max = max === null ? h.pingMax : Math.max(max, h.pingMax);
  }
  return {
    checks: total,
    // Rounded down, so one failed check never shows as 100%.
    uptime: total ? Math.floor((good / total) * 10_000) / 100 : null,
    avgPing: count ? round(sum / count, 0) : null,
    minPing: min,
    maxPing: max,
  };
}

/** Chart points of one size across the range. A period without checks is a point with nulls, so gaps stay visible. */
export function series(hours, from, to) {
  const step = to - from <= 2 * DAY ? HOUR : to - from <= 8 * DAY ? 6 * HOUR : DAY;
  const points = [];
  for (let at = Math.floor(from / step) * step; at < to; at += step) {
    const inside = hours.filter((h) => h.at >= at && h.at < at + step);
    const s = summarize(inside);
    points.push({ at, avgPing: s.avgPing, minPing: s.minPing, maxPing: s.maxPing, uptime: s.uptime, checks: s.checks, down: inside.reduce((n, h) => n + h.down, 0) });
  }
  return { step, points };
}

/** Downtime inside the range. An incident still open is counted only up to the last check we actually have. */
export function downtime(incidents, from, to, lastCheckAt) {
  let ms = 0;
  for (const i of incidents) {
    const end = i.endedAt ?? Math.max(i.startedAt, lastCheckAt || i.startedAt);
    ms += Math.max(0, Math.min(end, to) - Math.max(i.startedAt, from));
  }
  return ms;
}

/** The certificate as Kuma read it. "unavailable" is never the same as "expired". */
export function certificate(info, now = Date.now(), warnDays = 30) {
  const cert = info?.certInfo;
  const expires = Date.parse(cert?.valid_to || '');
  if (!cert || !Number.isFinite(expires)) return { status: 'unavailable', expiresAt: null, daysLeft: null, issuer: '', subject: '' };
  const daysLeft = Math.floor((expires - now) / DAY);
  const status = expires <= now ? 'expired' : info.valid === false ? 'invalid' : daysLeft <= warnDays ? 'expiring' : 'valid';
  return { status, expiresAt: expires, daysLeft, issuer: cert.issuer?.O || cert.issuer?.CN || '', subject: cert.subject?.CN || '' };
}

/** Operational, degraded, down, pending, paused or unknown. Old data is "unknown", never "operational". */
export function monitorStatus(monitor, now = Date.now(), syncSeconds = 60) {
  if (!monitor.enabled) return 'paused';
  if (!monitor.lastCheckAt) return monitor.createdAt && now - monitor.createdAt < 3 * Math.max(monitor.interval, syncSeconds) * 1000 ? 'pending' : 'unknown';
  if (now - monitor.lastCheckAt > Math.max(3 * monitor.interval, 5 * syncSeconds) * 1000) return 'unknown';
  if (monitor.lastStatus === DOWN) return 'down';
  if (monitor.lastStatus === PENDING) return 'pending';
  if (monitor.lastStatus === MAINTENANCE) return 'paused';
  return monitor.responseLimit && monitor.lastPing > monitor.responseLimit ? 'degraded' : 'operational';
}

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'informational'];
const minutes = (ms) => (ms < HOUR ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${round(ms / HOUR, 1)} h`);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const stampUtc = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * Findings that the stored data itself proves. The AI may explain them but cannot add to them.
 * Each monitor carries: status, current/previous summaries for the range, incidents in the range, ssl.
 */
export function findings(monitors, now = Date.now()) {
  const out = [];
  const add = (monitor, key, severity, finding, evidence, impact, action, detectedAt = now) =>
    out.push({ key: `${monitor.id}:${key}`, monitorId: monitor.id, monitor: monitor.name, severity, finding, evidence, impact, action, detectedAt });
  for (const m of monitors) {
    const { current, previous, incidents, ssl } = m;
    if (m.status === 'down') {
      const open = incidents.find((i) => !i.endedAt);
      add(m, 'down', 'critical', `${m.name} is down.`, `${open ? `Failing since ${stampUtc(open.startedAt)}. ` : ''}Last error: ${m.lastMessage || 'not reported'}.`,
        'Visitors and search engine crawlers cannot use this address while it fails.', 'Check the web server, hosting provider, DNS and any recent deployment.', open?.startedAt || now);
    }
    if (ssl && ssl.status === 'expired') add(m, 'ssl-expired', 'critical', `The SSL certificate for ${m.name} has expired.`, `Expired on ${day(ssl.expiresAt)} (issuer: ${ssl.issuer || 'unknown'}).`, 'Browsers show a security warning and most visitors will leave.', 'Renew and install the certificate now.');
    else if (ssl && ssl.status === 'invalid') add(m, 'ssl-invalid', 'high', `The SSL certificate for ${m.name} is not trusted.`, `Uptime Kuma could not validate the certificate; it is dated to ${day(ssl.expiresAt)}.`, 'Browsers may show a security warning.', 'Check the certificate chain and that it covers this host name.');
    else if (ssl && ssl.status === 'expiring') add(m, 'ssl-expiring', ssl.daysLeft <= 7 ? 'high' : 'medium', `The SSL certificate for ${m.name} expires soon.`, `${ssl.daysLeft} day(s) left; it expires on ${day(ssl.expiresAt)}.`, 'After expiry browsers show a security warning.', 'Renew the certificate, or check that automatic renewal is working.');
    if (incidents.length >= 3) add(m, 'repeat', 'high', `${m.name} has failed repeatedly.`, `${incidents.length} separate incidents in this period; most recent started ${stampUtc(incidents[0].startedAt)}.`, 'Intermittent failures usually point to a recurring cause that will return.', 'Compare the incident times with server load, scheduled jobs and deployments.');
    else if (incidents.length && m.status !== 'down') {
      const last = incidents[0];
      add(m, 'recovered', 'low', `${m.name} recovered after downtime.`, `Down for ${minutes((last.endedAt || now) - last.startedAt)} from ${stampUtc(last.startedAt)}. Error: ${last.reason || 'not reported'}.`, 'The outage is over.', 'Note the cause so it can be prevented.', last.startedAt);
    }
    if (current.uptime !== null && previous.uptime !== null && previous.checks >= 20 && previous.uptime - current.uptime >= 0.5) {
      add(m, 'availability', previous.uptime - current.uptime >= 5 ? 'high' : 'medium', `Availability of ${m.name} has fallen.`, `${current.uptime}% in this period against ${previous.uptime}% in the period before.`, 'More visits are meeting an unavailable site.', 'Review the incidents in this period.');
    }
    if (current.avgPing !== null && previous.avgPing !== null && previous.checks >= 20 && current.avgPing > previous.avgPing * 1.3 && current.avgPing - previous.avgPing >= 100) {
      add(m, 'slower', current.avgPing > previous.avgPing * 2 ? 'high' : 'medium', `${m.name} has become slower.`, `Average response ${current.avgPing} ms against ${previous.avgPing} ms in the period before.`, 'Pages take longer to start loading for visitors.', 'Check server load, database queries, caching and recent changes.');
    }
    if (m.status === 'degraded') add(m, 'slow-now', 'medium', `${m.name} is responding above its limit.`, `Last response ${m.lastPing} ms; limit ${m.responseLimit} ms.`, 'The site feels slow right now.', 'Check server load and slow requests.');
    if (current.checks && !out.some((f) => f.monitorId === m.id)) add(m, 'healthy', 'informational', `No problems found for ${m.name}.`, `${current.uptime}% uptime over ${current.checks} checks${current.avgPing !== null ? `, average response ${current.avgPing} ms` : ''}.`, 'None.', 'No action needed.');
  }
  return out.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
}
