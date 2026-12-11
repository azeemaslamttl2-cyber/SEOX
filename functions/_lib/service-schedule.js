// Central schedule for the recurring services. A service that is "controlled" asks gate() before each tick and calls
// markRan() afterwards, so the Schedule page really changes when it next runs. Defaults equal the cadence each service
// had before this table existed, and every failure path lets the service run (never stalls on a schedule problem).
// All DATETIME values are UTC and read back as text.
import * as mysql from './mysql.js';

export const defaultDb = mysql;

/** Controlled services. `minSeconds` is how often the driver (cron / loop) can fire, so it is the lowest useful interval. */
export const SERVICES = [
  { key: 'sync-jobs', label: 'Project sync', group: 'Scheduled jobs', defaultSeconds: 300, minSeconds: 300, driver: 'cron, every 5 min',
    description: 'Picks the next due project and runs its automatic sync (GSC, speed, E-E-A-T, crawl, W3C...).' },
  { key: 'studio-jobs', label: 'Content Studio jobs', group: 'Scheduled jobs', defaultSeconds: 60, minSeconds: 60, driver: 'cron, every minute',
    description: 'Runs queued Content Studio generation stages.' },
  { key: 'alerts-ticker', label: 'Alert checks', group: 'Scheduled jobs', defaultSeconds: 60, minSeconds: 60, driver: 'web server timer, every minute',
    description: 'Polls the alert sources and sends due notifications (only while alerts are enabled).' },
  { key: 'malware-schedule', label: 'Malware scan scheduler', group: 'Background workers', defaultSeconds: 60, minSeconds: 60, driver: 'malware worker, every minute',
    description: 'Looks for projects whose malware scan is due and queues them.' },
];

/** Services we can only observe (their own loop or queue sets the pace). `worker` is the worker_heartbeats name. */
export const STATUS_ONLY = [
  { key: 'monitoring', label: 'Uptime monitoring', worker: 'monitoring', note: 'Loop interval is set in the Uptime monitoring settings.' },
  { key: 'malware-scan', label: 'Malware scan worker', worker: 'malware-scan', note: 'Runs queued scans as they arrive.' },
  { key: 'gbp-scheduler', label: 'Business Profile sync', worker: 'gbp-scheduler', note: 'Driven by its own cron call.' },
  { key: 'grammar', label: 'Grammar queue worker', worker: 'grammar', note: 'Processes the queue continuously.' },
  { key: 'minhash', label: 'Page similarity worker', worker: 'minhash', note: 'Processes the queue continuously.' },
  { key: 'render', label: 'JavaScript rendering worker', worker: 'render', note: 'Processes the queue continuously.' },
];

export const MAX_SECONDS = 30 * 86400;
const byKey = new Map(SERVICES.map((s) => [s.key, s]));
export const serviceByKey = (key) => byKey.get(key) || null;

export const SCHEMA = `CREATE TABLE IF NOT EXISTS service_schedules (
  service_key VARCHAR(60) NOT NULL PRIMARY KEY,
  interval_seconds INT NOT NULL, paused TINYINT NOT NULL DEFAULT 0,
  next_run_at DATETIME NULL, last_run_at DATETIME NULL, last_status VARCHAR(16) NULL, last_message VARCHAR(300) NULL,
  last_duration_ms INT NULL, run_count INT NOT NULL DEFAULT 0, updated_by VARCHAR(191) NULL, updated_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

// The pool returns DATETIME as Date objects in the server's local zone, so read them back as UTC text.
const F = (c) => `DATE_FORMAT(${c}, '%Y-%m-%d %H:%i:%s') AS ${c}`;
export const COLS = `service_key, interval_seconds, paused, ${F('next_run_at')}, ${F('last_run_at')}, last_status, last_message, last_duration_ms, run_count, updated_by, ${F('updated_at')}`;

let ready = null;
export function ensureTable(db = defaultDb) {
  if (db !== defaultDb) return db.query(SCHEMA);
  ready ||= db.query(SCHEMA).catch((e) => { ready = null; throw e; });
  return ready;
}

const pad = (n) => String(n).padStart(2, '0');
export const toSql = (d) => { const x = new Date(d); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())} ${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}:${pad(x.getUTCSeconds())}`; };
export const fromSql = (s) => (s ? new Date(`${String(s).replace(' ', 'T').replace(/Z$/, '')}Z`) : null);
export const iso = (s) => (s ? fromSql(s).toISOString() : null);

/** Cron jitter allowance: a tick that fires slightly early still counts as due. */
export const tolerance = (seconds) => Math.min(30, Math.floor(seconds * 0.25)) * 1000;

/** Pure decision. `row` may be undefined (never configured -> run as before). */
export function decide(row, now = new Date()) {
  if (!row) return { run: true, reason: 'unconfigured' };
  if (Number(row.paused)) return { run: false, reason: 'paused' };
  const next = fromSql(row.next_run_at);
  if (!next) return { run: true, reason: 'no-next' };
  const wait = next.getTime() - now.getTime();
  if (wait <= tolerance(Number(row.interval_seconds))) return { run: true, reason: 'due' };
  return { run: false, reason: 'not-due', waitMs: wait };
}

/** Should the service run now? Fails open: any database problem means "run". */
export async function gate(key, { db = defaultDb, now = new Date() } = {}) {
  try {
    if (!byKey.has(key)) return { run: true, reason: 'unknown-service' };
    await ensureTable(db);
    const row = await db.queryOne(`SELECT ${COLS} FROM service_schedules WHERE service_key = ? LIMIT 1`, [key]);
    return decide(row, now);
  } catch (error) {
    return { run: true, reason: 'gate-error', error: String(error?.message || error).slice(0, 120) };
  }
}

/** Records a run and schedules the next one. Never throws. */
export async function markRan(key, { db = defaultDb, now = new Date(), status = 'ok', message = null, durationMs = null } = {}) {
  try {
    const svc = byKey.get(key);
    if (!svc) return;
    await ensureTable(db);
    const row = await db.queryOne('SELECT interval_seconds FROM service_schedules WHERE service_key = ? LIMIT 1', [key]);
    const seconds = Number(row?.interval_seconds) || svc.defaultSeconds;
    const stamp = toSql(now);
    await db.insert(
      `INSERT INTO service_schedules (service_key, interval_seconds, paused, next_run_at, last_run_at, last_status, last_message, last_duration_ms, run_count, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, 1, ?)
       ON DUPLICATE KEY UPDATE next_run_at = VALUES(next_run_at), last_run_at = VALUES(last_run_at), last_status = VALUES(last_status),
         last_message = VALUES(last_message), last_duration_ms = VALUES(last_duration_ms), run_count = run_count + 1`,
      [key, seconds, toSql(new Date(now.getTime() + seconds * 1000)), stamp, status, message ? String(message).slice(0, 300) : null, durationMs, stamp]
    );
  } catch { /* a bookkeeping failure must never stop the service */ }
}

/** Validates and normalises an edit. Throws an Error with .status = 400 on bad input. */
export function cleanEdit(key, input = {}, now = new Date()) {
  const svc = byKey.get(key);
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  if (!svc) throw bad('Unknown service.');
  const out = {};
  if (input.intervalSeconds !== undefined) {
    const n = Math.floor(Number(input.intervalSeconds));
    if (!Number.isFinite(n) || n < svc.minSeconds) throw bad(`${svc.label} can run at most every ${Math.round(svc.minSeconds / 60) || 1} minute(s).`);
    if (n > MAX_SECONDS) throw bad('The interval cannot be longer than 30 days.');
    out.intervalSeconds = n;
  }
  if (input.paused !== undefined) out.paused = input.paused ? 1 : 0;
  if (input.nextRunAt !== undefined && input.nextRunAt !== null && input.nextRunAt !== '') {
    const d = new Date(input.nextRunAt);
    if (Number.isNaN(d.getTime())) throw bad('Next run is not a valid date.');
    if (d.getTime() > now.getTime() + MAX_SECONDS * 1000) throw bad('Next run cannot be more than 30 days away.');
    out.nextRunAt = d;
  }
  if (input.runNow) out.nextRunAt = now;
  return out;
}

export async function saveEdit(key, edit, { db = defaultDb, now = new Date(), actor = null } = {}) {
  const svc = byKey.get(key);
  await ensureTable(db);
  const row = await db.queryOne(`SELECT ${COLS} FROM service_schedules WHERE service_key = ? LIMIT 1`, [key]);
  const seconds = edit.intervalSeconds ?? (Number(row?.interval_seconds) || svc.defaultSeconds);
  let next = edit.nextRunAt;
  if (!next && edit.intervalSeconds !== undefined) {
    const last = fromSql(row?.last_run_at);
    next = new Date(Math.max(now.getTime(), (last ? last.getTime() : now.getTime()) + seconds * 1000)); // interval change reschedules from the last run
  }
  const nextSql = next ? toSql(next) : (row?.next_run_at || null);
  const paused = edit.paused ?? (Number(row?.paused) || 0);
  await db.insert(
    `INSERT INTO service_schedules (service_key, interval_seconds, paused, next_run_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE interval_seconds = VALUES(interval_seconds), paused = VALUES(paused), next_run_at = VALUES(next_run_at),
       updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [key, seconds, paused, nextSql, actor ? String(actor).slice(0, 191) : null, toSql(now)]
  );
}

export async function resetToDefault(key, { db = defaultDb } = {}) {
  await ensureTable(db);
  await db.deleteQuery('DELETE FROM service_schedules WHERE service_key = ?', [key]);
}

const ago = (d, now) => (d ? Math.max(0, Math.round((now.getTime() - d.getTime()) / 60000)) : null);

/** Everything the Schedule page shows. */
export async function overview({ db = defaultDb, now = new Date(), heartbeats } = {}) {
  await ensureTable(db);
  const rows = new Map((await db.query(`SELECT ${COLS} FROM service_schedules`)).map((r) => [r.service_key, r]));
  const beats = new Map((heartbeats || await db.query("SELECT worker, DATE_FORMAT(last_seen_at, '%Y-%m-%d %H:%i:%s') AS last_seen_at, last_status, runs_total FROM worker_heartbeats").catch(() => [])).map((r) => [r.worker, r]));
  const controlled = SERVICES.map((svc) => {
    const row = rows.get(svc.key);
    const interval = Number(row?.interval_seconds) || svc.defaultSeconds;
    const next = fromSql(row?.next_run_at);
    const paused = Boolean(Number(row?.paused));
    return {
      key: svc.key, label: svc.label, group: svc.group, description: svc.description, driver: svc.driver,
      intervalSeconds: interval, defaultSeconds: svc.defaultSeconds, minSeconds: svc.minSeconds, customised: interval !== svc.defaultSeconds,
      paused, lastRunAt: iso(row?.last_run_at), nextRunAt: paused ? null : next ? next.toISOString() : null,
      lastStatus: row?.last_status || null, lastMessage: row?.last_message || null, lastDurationMs: row?.last_duration_ms ?? null,
      runCount: Number(row?.run_count) || 0, updatedAt: iso(row?.updated_at), updatedBy: row?.updated_by || null,
      state: paused ? 'paused' : !row?.last_run_at ? 'waiting' : next && next.getTime() < now.getTime() - Math.max(interval * 2000, 120000) ? 'overdue' : 'on-schedule',
    };
  });
  const observed = STATUS_ONLY.map((svc) => {
    const beat = beats.get(svc.worker);
    const seen = beat?.last_seen_at ? fromSql(beat.last_seen_at) : null;
    const minutes = ago(seen, now);
    return { key: svc.key, label: svc.label, note: svc.note, lastSeenAt: seen ? seen.toISOString() : null, minutesSince: minutes,
      lastStatus: beat?.last_status || null, runsTotal: Number(beat?.runs_total) || 0, state: !seen ? 'never' : minutes > 20 ? 'stale' : 'running' };
  });
  return { now: now.toISOString(), controlled, observed };
}
