/**
 * Pollers that turn existing signals into alert issues WITHOUT touching the modules that produce them.
 * Each source is isolated (one failing source never stops the others) and read-only against existing tables.
 */
import fs from 'node:fs';
import os from 'node:os';
import { toSqlUtc } from './page-urls-store.js';
import { reportIssue, sanitizeText } from './alerts-core.js';

async function getCursor(db, source) {
  const row = await db.queryOne('SELECT cursor_value FROM alert_poll_state WHERE source = ?', [source]);
  return row ? Number(row.cursor_value) : null;
}
async function saveState(db, source, cursor, status, now) {
  await db.query(
    `INSERT INTO alert_poll_state (source, cursor_value, last_run_at, last_status) VALUES (?,?,?,?)
     ON DUPLICATE KEY UPDATE cursor_value = VALUES(cursor_value), last_run_at = VALUES(last_run_at), last_status = VALUES(last_status)`,
    [source, cursor ?? 0, toSqlUtc(now), String(status).slice(0, 200)]);
}

const AI_SEVERITY = { quota: 'critical', billing: 'critical', auth: 'critical', rate_limit: 'high', unavailable: 'high', network: 'high', model: 'medium' };

/** AI provider failures from ai_usage_logs, grouped per provider + failure kind. The ACTIVE provider is more severe. */
export async function pollAiUsage({ db, env, now }) {
  const table = await db.queryOne("SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'ai_usage_logs'");
  if (!Number(table?.c)) return { skipped: 'no ai_usage_logs' };
  let cursor = await getCursor(db, 'ai_usage_logs');
  if (cursor == null) { // first run: start from "now" so historical failures do not page anyone on day one
    const max = await db.queryOne('SELECT COALESCE(MAX(id), 0) AS m FROM ai_usage_logs');
    await saveState(db, 'ai_usage_logs', Number(max?.m || 0), 'initialised', now);
    return { initialised: true };
  }
  const rows = await db.query(
    `SELECT provider, COALESCE(error_kind, 'unknown') AS kind, COUNT(*) AS n, MAX(id) AS maxid, MAX(error_message) AS sample
       FROM ai_usage_logs WHERE id > ? AND status <> 'ok' GROUP BY provider, COALESCE(error_kind, 'unknown')`, [cursor]);
  let active = 'deepseek';
  try { active = await (await import('./ai-provider.js')).getActiveProvider(env); } catch { /* keep default */ }
  let maxId = cursor;
  let reported = 0;
  for (const r of rows) {
    maxId = Math.max(maxId, Number(r.maxid));
    const kind = String(r.kind);
    const isActive = r.provider === active;
    let severity = AI_SEVERITY[kind] || 'medium';
    if (!isActive) severity = 'low'; // inactive provider failing: informational
    await reportIssue({
      module: 'ai.providers', errorClass: `${r.provider}:${kind}`, target: `${r.provider}:${kind}`, severity, source: 'poller', count: Number(r.n),
      title: `${r.provider} AI requests failing (${kind})${isActive ? '' : ' - not the active provider'}`,
      message: r.sample, context: { provider: r.provider, kind, failures: Number(r.n), activeProvider: active },
    }, { db, now });
    reported++;
  }
  const top = await db.queryOne('SELECT COALESCE(MAX(id), 0) AS m FROM ai_usage_logs');
  await saveState(db, 'ai_usage_logs', Math.max(maxId, cursor), `${reported} group(s)`, now);
  return { groups: reported, topId: Number(top?.m || 0) };
}

const WORKER_MODULE = (w) => (/gbp/i.test(w) ? 'gbp' : /jira/i.test(w) ? 'jira' : /sync/i.test(w) ? 'sync' : /studio|nlp/i.test(w) ? 'content' : 'infra');

/** Background workers that stopped calling in (heartbeat stale). */
export async function pollHeartbeats({ db, now }) {
  const table = await db.queryOne("SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'worker_heartbeats'");
  if (!Number(table?.c)) return { skipped: 'no worker_heartbeats' };
  const rows = await db.query('SELECT worker, last_seen_at FROM worker_heartbeats');
  let stale = 0;
  for (const r of rows) {
    const d = r.last_seen_at instanceof Date
      ? Date.UTC(r.last_seen_at.getFullYear(), r.last_seen_at.getMonth(), r.last_seen_at.getDate(), r.last_seen_at.getHours(), r.last_seen_at.getMinutes(), r.last_seen_at.getSeconds())
      : new Date(`${String(r.last_seen_at).replace(' ', 'T')}Z`).getTime();
    const minutes = Math.floor((now.getTime() - d) / 60000);
    if (minutes > 40) {
      stale++;
      await reportIssue({
        module: WORKER_MODULE(r.worker), errorClass: 'worker-stale', target: r.worker, severity: minutes > 180 ? 'critical' : 'high', source: 'poller',
        title: `Background worker "${r.worker}" has stopped running`, message: `Last heartbeat ${minutes} minutes ago (expected every 5 minutes).`, context: { worker: r.worker, minutesSince: minutes },
      }, { db, now });
    }
  }
  await saveState(db, 'worker_heartbeats', 0, `${stale} stale`, now);
  return { workers: rows.length, stale };
}

/** Project syncs stuck in "running" for over 30 minutes. */
export async function pollStuckSyncs({ db, now }) {
  const table = await db.queryOne("SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'project_sync_runs'");
  if (!Number(table?.c)) return { skipped: 'no project_sync_runs' };
  const row = await db.queryOne("SELECT COUNT(*) AS c FROM project_sync_runs WHERE status = 'running' AND started_at < ? AND started_at > ?", [toSqlUtc(new Date(now.getTime() - 30 * 60000)), toSqlUtc(new Date(now.getTime() - 7 * 86400000))]);
  const n = Number(row?.c || 0);
  if (n > 0) {
    await reportIssue({ module: 'sync', errorClass: 'stuck-runs', target: 'project_sync_runs', severity: 'medium', source: 'poller', title: 'Project syncs appear stuck', message: `${n} sync run(s) have been "running" for more than 30 minutes.`, context: { stuck: n } }, { db, now });
  }
  await saveState(db, 'sync_runs', 0, `${n} stuck`, now);
  return { stuck: n };
}

/** Server resources: disk usage on the app volume and memory pressure. */
export async function pollSystem({ db, now }) {
  const out = {};
  try {
    const st = fs.statfsSync(process.cwd());
    const used = 1 - Number(st.bavail) / Number(st.blocks);
    out.diskPct = Math.round(used * 100);
    if (used >= 0.8) {
      await reportIssue({ module: 'infra', errorClass: 'disk-usage', target: 'disk', severity: used >= 0.9 ? 'critical' : 'high', source: 'poller', title: `Server disk is ${out.diskPct}% full`, message: 'Free up space or extend the volume before backups and builds start failing.', context: { diskPct: out.diskPct } }, { db, now });
    }
  } catch { /* statfs unavailable */ }
  const memUsed = 1 - os.freemem() / os.totalmem();
  out.memPct = Math.round(memUsed * 100);
  if (memUsed >= 0.95 && os.platform() === 'linux') {
    await reportIssue({ module: 'infra', errorClass: 'memory-pressure', target: 'memory', severity: 'high', source: 'poller', title: `Server memory is ${out.memPct}% used`, context: { memPct: out.memPct } }, { db, now });
  }
  await saveState(db, 'system', 0, `disk ${out.diskPct ?? '?'}% mem ${out.memPct}%`, now);
  return out;
}

export async function runPollers({ db, env = process.env, now = new Date() } = {}) {
  const result = {};
  const sources = { ai: pollAiUsage, heartbeats: pollHeartbeats, syncs: pollStuckSyncs, system: pollSystem };
  for (const [name, fn] of Object.entries(sources)) {
    try { result[name] = await fn({ db, env, now }); } catch (e) { result[name] = { error: sanitizeText(e?.message, 160) }; }
  }
  return result;
}
