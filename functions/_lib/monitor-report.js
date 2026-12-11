// What the dashboard, the monitor detail, the widget, the report and the AI review are built from, plus the AI review.
import { createHash } from 'node:crypto';
import * as realStore from './monitor-store.js';
import { RANGES, summarize, series, downtime, certificate, monitorStatus, findings } from './monitor-metrics.js';
import { resolveAiCredentials as realResolveAi } from './ai-provider.js';
import { callAi as realCallAi } from './ai-client.js';

const DAY = 86_400_000;
const WORST = ['down', 'degraded', 'pending', 'unknown', 'operational', 'paused'];

/** The chosen period. A custom one needs both dates; anything unusable falls back to the last 24 hours. */
export function period(range, from, to, now = Date.now()) {
  if (range === 'custom') {
    const start = Date.parse(`${from}T00:00:00Z`);
    const end = Math.min(now, Date.parse(`${to}T00:00:00Z`) + DAY);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && end - start <= 400 * DAY) return { range, from: start, to: end };
  }
  const key = RANGES[range] ? range : '24h';
  return { range: key, from: now - RANGES[key], to: now };
}

export async function overview({ userId, projectId, chosen }, { db = realStore.defaultDb, store = realStore, now = Date.now() } = {}) {
  const settings = await store.getSettings(db);
  const monitors = await store.listMonitors(db, userId, projectId);
  const ids = monitors.map((m) => m.id);
  const length = chosen.to - chosen.from;
  const hours = await store.hoursBetween(db, ids, Math.min(now - 30 * DAY, chosen.from - length), now + DAY);
  const all = (await store.incidents(db, userId, projectId, { from: Math.min(now - 30 * DAY, chosen.from), limit: 2000 })).rows;

  const rows = monitors.map((m) => {
    const mine = hours.get(m.id);
    const between = (from, to) => mine.filter((h) => h.at + 3_600_000 > from && h.at < to);
    const incidents = all.filter((i) => i.monitorId === m.id && i.startedAt < chosen.to && (i.endedAt === null || i.endedAt >= chosen.from));
    return {
      id: m.id, name: m.name, type: m.type, target: m.target, port: m.port, dnsType: m.dnsType, interval: m.interval, retries: m.retries,
      responseLimit: m.responseLimit, notify: m.notify, enabled: m.enabled, contactEmail: m.contactEmail, notifyMode: m.notifyMode,
      status: monitorStatus(m, now, settings.syncSeconds),
      lastPing: m.lastPing, lastMessage: m.lastMessage, lastCheckAt: m.lastCheckAt, lastOkAt: m.lastOkAt, lastFailAt: m.lastFailAt,
      uptime24h: summarize(between(now - DAY, now)).uptime,
      uptime7d: summarize(between(now - 7 * DAY, now)).uptime,
      uptime30d: summarize(between(now - 30 * DAY, now)).uptime,
      current: summarize(between(chosen.from, chosen.to)),
      previous: summarize(between(chosen.from - length, chosen.from)),
      incidents,
      downtimeMs: downtime(incidents, chosen.from, chosen.to, m.lastCheckAt),
      ssl: m.type === 'http' && m.target.startsWith('https:') ? certificate(m.cert, now) : null,
    };
  });

  // Project totals come from all checks together, not from averaging each monitor's percentage.
  const over = (from, to) => summarize(ids.flatMap((id) => hours.get(id).filter((h) => h.at + 3_600_000 > from && h.at < to)));
  const total = over(chosen.from, chosen.to);
  const inPeriod = rows.flatMap((r) => r.incidents).sort((a, b) => b.startedAt - a.startedAt);
  const certificates = rows.map((r) => r.ssl && { monitor: r.name, ...r.ssl }).filter(Boolean);
  const nearest = certificates.filter((c) => c.expiresAt).sort((a, b) => a.expiresAt - b.expiresAt)[0] || certificates[0] || null;
  const latest = (key) => rows.reduce((max, r) => (r[key] > max ? r[key] : max), 0) || null;
  return {
    range: chosen.range, from: chosen.from, to: chosen.to, lastSyncAt: settings.lastSyncAt, connection: settings.status, enabled: settings.enabled,
    summary: {
      status: rows.length ? WORST.find((s) => rows.some((r) => r.status === s)) : null,
      uptime24h: over(now - DAY, now).uptime, uptime7d: over(now - 7 * DAY, now).uptime, uptime30d: over(now - 30 * DAY, now).uptime,
      uptime: total.uptime, checks: total.checks, avgPing: total.avgPing, minPing: total.minPing, maxPing: total.maxPing,
      downtimeMs: rows.reduce((sum, r) => sum + r.downtimeMs, 0), incidents: inPeriod.length, lastIncident: inPeriod[0] || null,
      ssl: nearest, lastOkAt: latest('lastOkAt'), lastFailAt: latest('lastFailAt'),
    },
    monitors: rows,
  };
}

export async function detail({ userId, projectId, id, chosen }, { db = realStore.defaultDb, store = realStore } = {}) {
  const monitor = await store.getMonitor(db, userId, projectId, id);
  if (!monitor) return null;
  const hours = (await store.hoursBetween(db, [monitor.id], chosen.from, chosen.to)).get(monitor.id);
  return {
    series: series(hours, chosen.from, chosen.to),
    summary: summarize(hours),
    checks: await store.recentChecks(db, monitor.id, 90),
    incidents: (await store.incidents(db, userId, projectId, { monitorId: monitor.id, from: chosen.from, to: chosen.to, limit: 100 })).rows,
  };
}

// ── AI review ────────────────────────────────────────────────────────────────────

const SYSTEM = `You explain website monitoring findings to a website owner.
You are given findings that were measured by a monitoring system. Do not add findings, incidents, numbers or causes that are not in them.
Do not claim any effect on search rankings. When a cause is unknown, say what to check rather than naming a cause.
Reply with JSON only: {"items":[{"key":"<the finding's key>","impact":"<one sentence>","action":"<one or two concrete steps>"}]}`;

const fingerprintOf = (list) => createHash('sha1').update(list.map((f) => `${f.key}|${f.severity}`).sort().join(';')).digest('hex');

/**
 * Findings always come from current data. AI wording is attached to a finding of the same kind and severity,
 * and `outdated` says there are findings the last AI review has not seen.
 */
export function withAdvice(list, saved) {
  const advice = new Map((saved?.findings || []).map((a) => [a.key, a]));
  return {
    findings: list.map((f) => {
      const a = advice.get(f.key);
      return a && a.severity === f.severity ? { ...f, aiImpact: a.impact, aiAction: a.action } : f;
    }),
    ai: saved ? { provider: saved.provider, model: saved.model, generatedAt: saved.generatedAt, outdated: saved.fingerprint !== fingerprintOf(list) } : null,
  };
}

export async function insights({ userId, projectId, chosen }, deps = {}) {
  const { db = realStore.defaultDb, store = realStore } = deps;
  const data = await overview({ userId, projectId, chosen }, deps);
  return withAdvice(findings(data.monitors), await store.latestInsight(db, userId, projectId));
}

export async function reviewWithAi({ user, projectId, chosen, env }, deps = {}) {
  const { db = realStore.defaultDb, store = realStore, resolveAiCredentials = realResolveAi, callAi = realCallAi } = deps;
  const data = await overview({ userId: user.uid, projectId, chosen }, deps);
  const list = findings(data.monitors);
  const worth = list.filter((f) => f.severity !== 'informational').slice(0, 25);
  if (!worth.length) throw Object.assign(new Error('There is nothing to explain: the monitoring data shows no problems in this period.'), { status: 409 });
  const ai = await resolveAiCredentials(user, env);
  if (!ai.apiKey) throw Object.assign(new Error('The active AI provider has no API key. Set one in Settings > AI Integrations.'), { status: 409 });
  let items;
  try {
    const reply = await callAi({
      ...ai, system: SYSTEM, json: true, temperature: 0.2, maxTokens: 2000, module: 'website-monitoring',
      prompt: `FINDINGS (JSON):\n${JSON.stringify(worth.map(({ key, monitor, severity, finding, evidence }) => ({ key, monitor, severity, finding, evidence })))}`,
    });
    items = JSON.parse(String(reply.text).replace(/^```(?:json)?\s*|\s*```$/g, '')).items;
    if (!Array.isArray(items)) throw new Error('no items');
  } catch (error) {
    throw Object.assign(new Error(`The AI review could not be made: ${error?.message || 'unreadable reply'}`), { status: 502 });
  }
  const severity = new Map(worth.map((f) => [f.key, f.severity]));
  const saved = items.filter((i) => severity.has(i?.key)).map((i) => ({ key: i.key, severity: severity.get(i.key), impact: String(i.impact || '').slice(0, 500), action: String(i.action || '').slice(0, 800) }));
  await store.saveInsight(db, user.uid, projectId, { fingerprint: fingerprintOf(list), findings: saved, provider: ai.provider, model: ai.model });
  return withAdvice(list, await store.latestInsight(db, user.uid, projectId));
}
