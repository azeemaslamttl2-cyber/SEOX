/**
 * Centralized alert / issue reporting core.
 *
 *  - Everything is additive: new alert_* tables only (create-if-missing), no existing table is touched.
 *  - Reporting is fire-and-forget: reportIssue() NEVER throws and never waits for mail. It is a no-op while the
 *    feature flag (admin_settings.alerts_config.enabled) is off, so shipping this code changes nothing by itself.
 *  - Issues are de-duplicated by fingerprint (module + error class + normalised target). A repeat only bumps the
 *    counter; a new email is queued only for: a new issue, a reopened issue, a severity increase, or an occurrence
 *    milestone (10, 100, 1000 ...).
 *  - Emails go through an outbox (alert_notifications) drained by processOutbox() with retry/backoff and a
 *    per-recipient hourly throttle. Secrets are scrubbed BEFORE anything is persisted or mailed.
 */
import crypto from 'node:crypto';
import * as mysql from './mysql.js';
import { defaultDb, toSqlUtc } from './page-urls-store.js';
import * as mailer from './mailer.js';

export { defaultDb };

export const SEVERITIES = ['low', 'medium', 'high', 'critical'];
export const STATUSES = ['New', 'Assigned', 'Notification Sent', 'In Progress', 'Resolved', 'Reopened', 'Ignored'];
const OPEN_STATUSES = ['New', 'Assigned', 'Notification Sent', 'In Progress', 'Reopened'];
const UNACKED = ['New', 'Assigned', 'Notification Sent', 'Reopened'];
export const ROLES = ['primary', 'backup', 'cc'];

/** Code-seeded module registry; unknown modules are auto-added on first report so no schema change is needed. */
export const ALERT_MODULES = [
  { key: 'ai.providers', name: 'AI Providers & Credits', severity: 'high' },
  { key: 'auth', name: 'Authentication & Sessions', severity: 'high', security: true },
  { key: 'sync', name: 'Project Sync / Crawler', severity: 'medium' },
  { key: 'monitoring', name: 'Website Monitoring', severity: 'high' },
  { key: 'malware', name: 'Malware & Virus Scanning', severity: 'high', security: true },
  { key: 'seo.tools', name: 'Site Auditor / On-Page / Technical SEO', severity: 'medium' },
  { key: 'content', name: 'Content Writer / Studio / NLP', severity: 'medium' },
  { key: 'keywords', name: 'Keywords / Search Console', severity: 'medium' },
  { key: 'gbp', name: 'Google Business Profile / Local SEO', severity: 'medium' },
  { key: 'jira', name: 'Jira Integration', severity: 'medium' },
  { key: 'payments', name: 'Payments (Stripe)', severity: 'high' },
  { key: 'backend', name: 'Backend / API Errors', severity: 'high' },
  { key: 'infra', name: 'Server, Database & Infrastructure', severity: 'high' },
  { key: 'frontend', name: 'Frontend / Client Errors', severity: 'low' },
  { key: 'system.alerts', name: 'Alert System (self-monitoring)', severity: 'medium' },
  // Project audit results: one module per audit so each can be routed to a different responsible person.
  { key: 'audit.site', name: 'Audit: Site Audit (crawl)', severity: 'medium' },
  { key: 'audit.eeat', name: 'Audit: EEAT', severity: 'medium' },
  { key: 'audit.semantic', name: 'Audit: Semantic', severity: 'medium' },
  { key: 'audit.speed', name: 'Audit: Speed Optimization', severity: 'medium' },
  { key: 'audit.robots', name: 'Audit: Robots.txt', severity: 'medium' },
  { key: 'audit.crawl', name: 'Audit: Crawl Optimization', severity: 'medium' },
  { key: 'audit.w3c', name: 'Audit: W3C Validation', severity: 'medium' },
  { key: 'audit.duplicate', name: 'Audit: Duplicate Content', severity: 'medium' },
  { key: 'audit.plagiarism', name: 'Audit: Plagiarism', severity: 'medium' },
];

const CONFIG_KEY = 'alerts_config';
export const DEFAULT_CONFIG = {
  enabled: false,
  adminFallback: true, // unassigned issues go to active admins
  immediateMin: 'high', // severities at/above this are mailed immediately; lower ones go to the digest
  reminderHours: { critical: 4, high: 24 },
  escalateAfterHours: { critical: 1, high: 4 },
  throttlePerHour: 20, // max emails per recipient per hour
  digestHours: 24,
  autoResolveHours: 24, // poller-sourced issues resolve after this long without a new occurrence
  disabledModules: [],
  lastDigestAt: null,
};

const clip = (v, n) => (v == null ? '' : String(v).slice(0, n));
const err = (status, message) => Object.assign(new Error(message), { status });
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sevRank = (s) => Math.max(0, SEVERITIES.indexOf(s));
// mysql2 returns DATETIME as a Date built from LOCAL components; the stored value is UTC, so rebuild it as UTC.
const utcMs = (v) => {
  if (!v) return null;
  if (v instanceof Date) return Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds());
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(String(v));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : new Date(v).getTime();
};
const iso = (v) => { const ms = utcMs(v); return ms == null || Number.isNaN(ms) ? null : new Date(ms).toISOString(); };

// ------------------------------------------------------------------ schema

let schemaReady = null;
export function __resetAlertsMemoForTests() { schemaReady = null; cfgCache = null; breaker.fails = 0; breaker.openUntil = 0; recent.clear(); }

const TABLES = [
  `CREATE TABLE IF NOT EXISTS alert_modules (
    module_key VARCHAR(64) NOT NULL, name VARCHAR(160) NOT NULL, enabled TINYINT(1) NOT NULL DEFAULT 1,
    default_severity VARCHAR(10) NOT NULL DEFAULT 'medium', created_at DATETIME NOT NULL,
    PRIMARY KEY (module_key)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_people (
    id INT NOT NULL AUTO_INCREMENT, name VARCHAR(160) NOT NULL, email VARCHAR(254) NOT NULL,
    user_id BIGINT UNSIGNED NULL, active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME NOT NULL,
    PRIMARY KEY (id), UNIQUE KEY uq_alert_people_email (email)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_assignments (
    id INT NOT NULL AUTO_INCREMENT, module_key VARCHAR(64) NOT NULL, person_id INT NOT NULL, role VARCHAR(10) NOT NULL DEFAULT 'primary',
    PRIMARY KEY (id), UNIQUE KEY uq_alert_assign (module_key, person_id, role), KEY idx_alert_assign_person (person_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_issues (
    id BIGINT NOT NULL AUTO_INCREMENT, public_id VARCHAR(24) NOT NULL, fingerprint CHAR(64) NOT NULL,
    module_key VARCHAR(64) NOT NULL, severity VARCHAR(10) NOT NULL, status VARCHAR(24) NOT NULL DEFAULT 'New',
    title VARCHAR(255) NOT NULL, summary TEXT NULL, url VARCHAR(500) NULL, source VARCHAR(20) NOT NULL DEFAULT 'event',
    first_seen_at DATETIME NOT NULL, last_seen_at DATETIME NOT NULL, occurrences INT NOT NULL DEFAULT 1,
    last_notified_at DATETIME NULL, notify_count INT NOT NULL DEFAULT 0, escalated_at DATETIME NULL,
    assignee_person_id INT NULL, project_id VARCHAR(255) NULL, user_id BIGINT UNSIGNED NULL,
    resolved_at DATETIME NULL, ignored_reason VARCHAR(500) NULL,
    PRIMARY KEY (id), UNIQUE KEY uq_alert_public (public_id), UNIQUE KEY uq_alert_fp (fingerprint),
    KEY idx_alert_status (status, severity), KEY idx_alert_module (module_key, status), KEY idx_alert_seen (last_seen_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_events (
    id BIGINT NOT NULL AUTO_INCREMENT, issue_id BIGINT NOT NULL, occurred_at DATETIME NOT NULL,
    message VARCHAR(1000) NULL, context TEXT NULL, request_id VARCHAR(64) NULL,
    PRIMARY KEY (id), KEY idx_alert_events_issue (issue_id, occurred_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_comments (
    id BIGINT NOT NULL AUTO_INCREMENT, issue_id BIGINT NOT NULL, author_user_id BIGINT UNSIGNED NULL,
    body VARCHAR(2000) NOT NULL, created_at DATETIME NOT NULL,
    PRIMARY KEY (id), KEY idx_alert_comments_issue (issue_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_status_history (
    id BIGINT NOT NULL AUTO_INCREMENT, issue_id BIGINT NOT NULL, from_status VARCHAR(24) NULL, to_status VARCHAR(24) NOT NULL,
    actor VARCHAR(64) NOT NULL, reason VARCHAR(500) NULL, created_at DATETIME NOT NULL,
    PRIMARY KEY (id), KEY idx_alert_hist_issue (issue_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_notifications (
    id BIGINT NOT NULL AUTO_INCREMENT, issue_id BIGINT NULL, person_id INT NULL, to_email VARCHAR(254) NOT NULL,
    kind VARCHAR(16) NOT NULL, status VARCHAR(10) NOT NULL DEFAULT 'queued', attempts INT NOT NULL DEFAULT 0,
    next_attempt_at DATETIME NOT NULL, sent_at DATETIME NULL, error VARCHAR(500) NULL, payload TEXT NULL, created_at DATETIME NOT NULL,
    PRIMARY KEY (id), KEY idx_alert_notif_queue (status, next_attempt_at), KEY idx_alert_notif_issue (issue_id),
    KEY idx_alert_notif_to (to_email, sent_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS alert_poll_state (
    source VARCHAR(40) NOT NULL, cursor_value BIGINT NOT NULL DEFAULT 0, last_run_at DATETIME NULL, last_status VARCHAR(200) NULL,
    PRIMARY KEY (source)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
];

export async function ensureAlertTables(db = defaultDb) {
  if (db !== defaultDb) return;
  if (!schemaReady) {
    schemaReady = (async () => {
      const pool = mysql.getPool();
      for (const sql of TABLES) await pool.query(sql);
      const now = toSqlUtc(new Date());
      for (const m of ALERT_MODULES) {
        await pool.query('INSERT IGNORE INTO alert_modules (module_key, name, enabled, default_severity, created_at) VALUES (?,?,1,?,?)', [m.key, m.name, m.severity, now]);
      }
    })().catch((e) => { schemaReady = null; throw e; });
  }
  await schemaReady;
}
const ready = (db) => ensureAlertTables(db);

// ------------------------------------------------------------------ config

let cfgCache = null;
export async function getConfig(db = defaultDb, { fresh = false } = {}) {
  if (!fresh && cfgCache && cfgCache.db === db && Date.now() - cfgCache.at < 30000) return cfgCache.value;
  let stored = {};
  try {
    const row = await db.queryOne('SELECT setting_value FROM admin_settings WHERE setting_key = ?', [CONFIG_KEY]);
    if (row?.setting_value) stored = typeof row.setting_value === 'string' ? JSON.parse(row.setting_value) : row.setting_value;
  } catch { /* not configured yet */ }
  const value = { ...DEFAULT_CONFIG, ...stored, reminderHours: { ...DEFAULT_CONFIG.reminderHours, ...(stored.reminderHours || {}) }, escalateAfterHours: { ...DEFAULT_CONFIG.escalateAfterHours, ...(stored.escalateAfterHours || {}) } };
  cfgCache = { db, at: Date.now(), value };
  return value;
}

const num = (v, min, max, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt; };

export function validateConfig(input = {}, current = DEFAULT_CONFIG) {
  const out = { ...current };
  if ('enabled' in input) out.enabled = Boolean(input.enabled);
  if ('adminFallback' in input) out.adminFallback = Boolean(input.adminFallback);
  if ('immediateMin' in input) {
    if (!SEVERITIES.includes(input.immediateMin)) throw err(400, 'Invalid severity threshold.');
    out.immediateMin = input.immediateMin;
  }
  const hours = (src, cur, min, max) => ({ critical: num(src?.critical, min, max, cur.critical), high: num(src?.high, min, max, cur.high) });
  if (input.reminderHours) out.reminderHours = hours(input.reminderHours, current.reminderHours, 1, 720);
  if (input.escalateAfterHours) out.escalateAfterHours = hours(input.escalateAfterHours, current.escalateAfterHours, 1, 720);
  if ('throttlePerHour' in input) out.throttlePerHour = num(input.throttlePerHour, 1, 500, current.throttlePerHour);
  if ('digestHours' in input) out.digestHours = num(input.digestHours, 1, 168, current.digestHours);
  if ('autoResolveHours' in input) out.autoResolveHours = num(input.autoResolveHours, 1, 720, current.autoResolveHours);
  if (Array.isArray(input.disabledModules)) out.disabledModules = input.disabledModules.map((m) => clip(m, 64)).filter(Boolean).slice(0, 100);
  return out;
}

export async function saveConfig(actorId, input, db = defaultDb) {
  const before = await getConfig(db, { fresh: true });
  const next = validateConfig(input, before);
  await db.query(
    `INSERT INTO admin_settings (setting_key, setting_value, updated_at, updated_by) VALUES (?,?,?,?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = VALUES(updated_at), updated_by = VALUES(updated_by)`,
    [CONFIG_KEY, JSON.stringify(next), toSqlUtc(new Date()), clip(String(actorId ?? ''), 64)]
  );
  cfgCache = null;
  return { before, after: next };
}

// ------------------------------------------------------------------ sanitising + fingerprint

const SCRUBBERS = [
  [/Bearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, 'Bearer [redacted]'],
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[jwt]'],
  [/\b(sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, '[key]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[key]'],
  [/\benc1:[A-Za-z0-9+\/=:._-]+/g, '[sealed]'],
  [/((?:password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*)["']?[^\s"',;&]{3,}/gi, '$1[redacted]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[hex]'],
  [/\b[A-Za-z0-9+\/]{40,}={0,2}/g, '[blob]'],
];

/** Scrubs credentials / tokens / personal data from free text and bounds its length. */
export function sanitizeText(value, max = 1000) {
  let s = value == null ? '' : typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return String(value); } })();
  for (const [re, rep] of SCRUBBERS) s = s.replace(re, rep);
  return s.slice(0, max);
}

/** Context is reduced to a flat, size-capped, scrubbed object; request bodies / headers are never accepted. */
export function sanitizeContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(ctx).slice(0, 20)) {
    if (/body|header|cookie|password|token|secret|authorization|key/i.test(k)) continue;
    out[clip(k, 40)] = typeof v === 'number' || typeof v === 'boolean' ? v : sanitizeText(v, 300);
  }
  return Object.keys(out).length ? out : null;
}

const normTarget = (t) => String(t || '').toLowerCase().replace(/\?.*$/, '').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>').replace(/\d+/g, '#').slice(0, 200);

export function fingerprintFor({ module, errorClass, target, scope }) {
  return sha([module, errorClass, normTarget(target), scope || ''].join('|'));
}

// ------------------------------------------------------------------ reporting

const breaker = { fails: 0, openUntil: 0 };
const recent = new Map(); // fingerprint -> ts, coalesces bursts inside a process
const windowCount = { start: 0, n: 0 };

/**
 * Report an issue. Never throws, never waits for mail. Returns { ok, issueId?, skipped?, reason? }.
 * `count` lets a poller report N occurrences at once. `notify:false` records without mailing (used by self-monitoring).
 */
export async function reportIssue(input = {}, deps = {}) {
  const db = deps.db || defaultDb;
  try {
    if (Date.now() < breaker.openUntil) return { ok: false, skipped: true, reason: 'breaker' };
    const nowMs = deps.now ? deps.now.getTime() : Date.now();
    if (nowMs - windowCount.start > 60000) { windowCount.start = nowMs; windowCount.n = 0; }
    if (++windowCount.n > 300) return { ok: false, skipped: true, reason: 'flood' };

    const module = clip(input.module || 'backend', 64);
    const errorClass = clip(input.errorClass || 'error', 80);
    const fingerprint = input.fingerprint || fingerprintFor({ module, errorClass, target: input.target || input.url || input.title, scope: input.scope });
    const last = recent.get(fingerprint);
    if (last && nowMs - last < 1500 && !input.count) return { ok: false, skipped: true, reason: 'coalesced' };
    recent.set(fingerprint, nowMs);
    if (recent.size > 500) recent.clear();

    await ready(db);
    const cfg = await getConfig(db);
    if (!cfg.enabled && !deps.force) return { ok: false, skipped: true, reason: 'disabled' };
    if (cfg.disabledModules.includes(module)) return { ok: false, skipped: true, reason: 'module-disabled' };

    const severity = SEVERITIES.includes(input.severity) ? input.severity : 'medium';
    const count = Math.max(1, Math.min(100000, Number(input.count) || 1));
    const title = sanitizeText(input.title || errorClass, 255) || 'Unknown issue';
    const message = sanitizeText(input.message, input.longMessage ? 3000 : 1000);
    const stack = input.stack ? sanitizeText(input.stack, 3000) : '';
    const context = sanitizeContext(input.context);
    const fullContext = JSON.stringify({ ...(context || {}), ...(stack ? { stack } : {}) });
    const now = toSqlUtc(deps.now || new Date());
    const url = input.url ? clip(sanitizeText(input.url, 500), 500) : null;

    await db.query('INSERT IGNORE INTO alert_modules (module_key, name, enabled, default_severity, created_at) VALUES (?,?,1,?,?)', [module, module, 'medium', now]);
    const modRow = await db.queryOne('SELECT enabled FROM alert_modules WHERE module_key = ?', [module]);
    if (modRow && Number(modRow.enabled) === 0) return { ok: false, skipped: true, reason: 'module-disabled' };

    let issue = await db.queryOne('SELECT * FROM alert_issues WHERE fingerprint = ?', [fingerprint]);
    let notifyKind = null;
    if (!issue) {
      try {
        const res = await db.insert(
          `INSERT INTO alert_issues (public_id, fingerprint, module_key, severity, status, title, summary, url, source, first_seen_at, last_seen_at, occurrences, project_id, user_id)
           VALUES (?,?,?,?, 'New', ?,?,?,?,?,?,?,?,?)`,
          ['T' + crypto.randomUUID().slice(0, 20), fingerprint, module, severity, title, message || null, url, clip(input.source || 'event', 20), now, now, count, input.projectId ? clip(input.projectId, 255) : null, input.userId ?? null]
        );
        const id = Number(res.insertId);
        await db.update('UPDATE alert_issues SET public_id = ? WHERE id = ?', [`ALR-${String(id).padStart(5, '0')}`, id]);
        await db.insert('INSERT INTO alert_status_history (issue_id, from_status, to_status, actor, reason, created_at) VALUES (?,?,?,?,?,?)', [id, null, 'New', 'system', 'Issue detected', now]);
        issue = await db.queryOne('SELECT * FROM alert_issues WHERE id = ?', [id]);
        notifyKind = 'immediate';
      } catch (e) {
        if (e?.code !== 'ER_DUP_ENTRY') throw e;
        issue = await db.queryOne('SELECT * FROM alert_issues WHERE fingerprint = ?', [fingerprint]);
      }
    }
    if (issue && !notifyKind) {
      const occ = Number(issue.occurrences) + count;
      const sets = ['last_seen_at = ?', 'occurrences = ?'];
      const params = [now, occ];
      let nextStatus = issue.status;
      if (input.refresh) { // audit-style issues: keep the title/summary current with the latest run
        sets.push('title = ?', 'summary = ?');
        params.push(title, message || null);
        issue = { ...issue, title, summary: message || null };
      }
      if (input.forceNotify && issue.status !== 'Ignored') notifyKind = 'immediate';
      if (sevRank(severity) > sevRank(issue.severity)) { sets.push('severity = ?'); params.push(severity); if (issue.status !== 'Ignored') notifyKind = 'immediate'; }
      if (issue.status === 'Resolved') {
        nextStatus = 'Reopened';
        sets.push("status = 'Reopened'", 'resolved_at = NULL', 'escalated_at = NULL');
        notifyKind = 'immediate';
        await db.insert('INSERT INTO alert_status_history (issue_id, from_status, to_status, actor, reason, created_at) VALUES (?,?,?,?,?,?)', [issue.id, 'Resolved', 'Reopened', 'system', 'Issue occurred again', now]);
      }
      if (!notifyKind && issue.status !== 'Ignored') {
        for (const step of [10, 100, 1000, 10000]) if (Number(issue.occurrences) < step && occ >= step) notifyKind = 'immediate';
      }
      await db.update(`UPDATE alert_issues SET ${sets.join(', ')} WHERE id = ?`, [...params, issue.id]);
      issue = { ...issue, occurrences: occ, status: nextStatus, severity: sevRank(severity) > sevRank(issue.severity) ? severity : issue.severity };
    }
    // Bounded occurrence log: first 50 occurrences, then every 25th.
    if (Number(issue.occurrences) <= 50 || Number(issue.occurrences) % 25 === 0) {
      await db.insert('INSERT INTO alert_events (issue_id, occurred_at, message, context, request_id) VALUES (?,?,?,?,?)', [issue.id, now, message ? message.slice(0, 1000) : null, fullContext.length > 2 ? fullContext.slice(0, 4000) : null, clip(input.requestId, 64) || null]);
    }
    if (notifyKind && input.notify !== false) await queueNotifications(issue, notifyKind, db, cfg, { ...deps, bypassFloor: Boolean(input.immediate) });
    breaker.fails = 0;
    return { ok: true, issueId: Number(issue.id), publicId: issue.public_id, notified: Boolean(notifyKind) };
  } catch (error) {
    if (++breaker.fails >= 3) breaker.openUntil = Date.now() + 60000;
    if (!deps.quiet) console.error('[alerts] report failed:', clip(sanitizeText(error?.message), 200));
    return { ok: false, error: 'report_failed' };
  }
}

/** For the server-side 5xx choke points. Bounded, scrubbed and fully fire-and-forget. */
export function reportServerError(error, { module = 'backend', target, url } = {}) {
  if (process.env.NODE_TEST_CONTEXT || process.env.ALERTS_DISABLED === '1') return;
  const status = Number(error?.status) || 500;
  if (status < 500) return;
  const klass = clip(error?.code || error?.name || 'Error', 60);
  void reportIssue({
    module, errorClass: `5xx:${klass}`, severity: /ECONNREFUSED|ER_ACCESS_DENIED|PROTOCOL_CONNECTION_LOST|ETIMEDOUT/.test(String(error?.code)) ? 'critical' : 'high',
    title: `Server error (${klass}): ${sanitizeText(error?.message, 120)}`, message: error?.message, stack: error?.stack, target: target || error?.message, url, source: 'event',
  }).catch(() => {});
}

// ------------------------------------------------------------------ people, assignments, recipients

export async function listPeople(db = defaultDb) {
  await ready(db);
  const rows = await db.query('SELECT id, name, email, user_id, active FROM alert_people ORDER BY name ASC');
  return rows.map((r) => ({ id: Number(r.id), name: r.name, email: r.email, userId: r.user_id == null ? null : String(r.user_id), active: Boolean(r.active) }));
}

export async function savePerson(input = {}, db = defaultDb) {
  await ready(db);
  const name = clip(input.name, 160).trim();
  const email = clip(input.email, 254).trim().toLowerCase();
  if (!name) throw err(400, 'A name is required.');
  if (!mailer.isEmail(email)) throw err(400, 'A valid email address is required.');
  const active = input.active === false ? 0 : 1;
  const now = toSqlUtc(new Date());
  if (input.id) {
    const dup = await db.queryOne('SELECT id FROM alert_people WHERE email = ? AND id <> ?', [email, Number(input.id)]);
    if (dup) throw err(409, 'Another person already uses that email address.');
    const res = await db.update('UPDATE alert_people SET name = ?, email = ?, active = ?, user_id = ? WHERE id = ?', [name, email, active, input.userId || null, Number(input.id)]);
    if (!Number(res?.affectedRows ?? 1)) throw err(404, 'Person not found.');
    return Number(input.id);
  }
  const dup = await db.queryOne('SELECT id FROM alert_people WHERE email = ?', [email]);
  if (dup) throw err(409, 'A person with that email address already exists.');
  const res = await db.insert('INSERT INTO alert_people (name, email, user_id, active, created_at) VALUES (?,?,?,?,?)', [name, email, input.userId || null, active, now]);
  return Number(res.insertId);
}

export async function listAssignments(db = defaultDb) {
  await ready(db);
  const rows = await db.query('SELECT module_key, person_id, role FROM alert_assignments');
  return rows.map((r) => ({ moduleKey: r.module_key, personId: Number(r.person_id), role: r.role }));
}

export async function setAssignments(moduleKey, assignments, db = defaultDb) {
  await ready(db);
  const mod = await db.queryOne('SELECT module_key FROM alert_modules WHERE module_key = ?', [clip(moduleKey, 64)]);
  if (!mod) throw err(404, 'Unknown module.');
  const clean = [];
  const seen = new Set();
  for (const a of Array.isArray(assignments) ? assignments : []) {
    const personId = Number(a?.personId);
    const role = ROLES.includes(a?.role) ? a.role : 'primary';
    if (!personId || seen.has(`${personId}:${role}`)) continue;
    const p = await db.queryOne('SELECT id FROM alert_people WHERE id = ?', [personId]);
    if (!p) throw err(400, 'Unknown person in assignments.');
    seen.add(`${personId}:${role}`);
    clean.push([moduleKey, personId, role]);
  }
  await db.update('DELETE FROM alert_assignments WHERE module_key = ?', [moduleKey]);
  for (const row of clean) await db.insert('INSERT INTO alert_assignments (module_key, person_id, role) VALUES (?,?,?)', row);
  return clean.length;
}

/** Recipients for an issue. kind 'escalation' adds backups and all admins; otherwise primary + cc. Falls back to admins. */
export async function resolveRecipients(moduleKey, kind, db, cfg) {
  const roles = kind === 'escalation' ? ['primary', 'backup', 'cc'] : ['primary', 'cc'];
  const rows = await db.query(
    `SELECT p.id, p.name, p.email, a.role FROM alert_assignments a JOIN alert_people p ON p.id = a.person_id
     WHERE a.module_key = ? AND p.active = 1`, [moduleKey]);
  const out = new Map();
  for (const r of rows) if (roles.includes(r.role)) out.set(String(r.email).toLowerCase(), { personId: Number(r.id), email: r.email, name: r.name });
  const assigned = out.size > 0;
  if ((!assigned && cfg.adminFallback) || kind === 'escalation') {
    const admins = await db.query("SELECT id, email, name FROM users WHERE (is_admin = 1 OR role = 'admin') AND email IS NOT NULL AND email <> ''");
    for (const a of admins) if (mailer.isEmail(a.email)) out.set(String(a.email).toLowerCase(), { personId: null, email: a.email, name: a.name || a.email });
  }
  return { recipients: [...out.values()], assigned };
}

async function queueNotifications(issue, kind, db, cfg, deps = {}) {
  const sev = issue.severity;
  if (kind === 'immediate' && !deps.bypassFloor && sevRank(sev) < sevRank(cfg.immediateMin)) return 0; // digest picks it up
  const { recipients, assigned } = await resolveRecipients(issue.module_key, kind, db, cfg);
  const now = toSqlUtc(deps.now || new Date());
  let n = 0;
  for (const r of recipients) {
    await db.insert(
      'INSERT INTO alert_notifications (issue_id, person_id, to_email, kind, status, attempts, next_attempt_at, created_at) VALUES (?,?,?,?,?,0,?,?)',
      [issue.id, r.personId, r.email, kind, 'queued', now, now]);
    n++;
  }
  if (n && assigned && issue.status === 'New') {
    await db.update("UPDATE alert_issues SET status = 'Assigned' WHERE id = ? AND status = 'New'", [issue.id]);
    await db.insert('INSERT INTO alert_status_history (issue_id, from_status, to_status, actor, reason, created_at) VALUES (?,?,?,?,?,?)', [issue.id, 'New', 'Assigned', 'system', 'Assigned to the responsible person for this section', now]);
  }
  return n;
}

// ------------------------------------------------------------------ email rendering + outbox

const appUrl = (env = process.env) => String(env.APP_BASE_URL || env.PUBLIC_APP_URL || 'https://aismart.thetowertech.com').replace(/\/+$/, '');
const KIND_LABEL = { immediate: 'New issue', reminder: 'Reminder', escalation: 'ESCALATION', digest: 'Digest' };

export function buildIssueEmail(issue, events, kind, { env = process.env, moduleName, securityClass = false } = {}) {
  const sev = String(issue.severity || '').toUpperCase();
  const lines = [
    `Section: ${moduleName || issue.module_key}`,
    `Severity: ${sev}`,
    `Status: ${issue.status}`,
    `Detected: ${iso(issue.first_seen_at)} UTC (last seen ${iso(issue.last_seen_at)} UTC, ${issue.occurrences} occurrence${Number(issue.occurrences) === 1 ? '' : 's'})`,
  ];
  if (issue.url) lines.push(`Affected page / endpoint: ${issue.url}`);
  if (issue.summary) {
    if (issue.source === 'audit') lines.push(...String(issue.summary).split(/\r?\n/).filter(Boolean));
    else lines.push(`Details: ${issue.summary}`);
  }
  if (!securityClass && ['high', 'critical'].includes(issue.severity)) {
    const ctx = events?.[0]?.context;
    if (ctx) { try { const c = JSON.parse(ctx); if (c.stack) lines.push(`Technical log:\n${String(c.stack).slice(0, 1500)}`); } catch { /* ignore */ } }
  } else if (securityClass) lines.push('Security-related issue: technical detail is available only in the dashboard.');
  if (kind === 'escalation') lines.unshift('This issue has not been acknowledged in time and is being escalated.');
  lines.push('Open the issue, set it to "In Progress" when you start, and "Resolved" when fixed.');
  return {
    subject: `[AI Smart ${KIND_LABEL[kind] || 'Alert'}] ${sev}: ${issue.title}`.slice(0, 200),
    heading: `${issue.public_id}: ${issue.title}`,
    lines,
    ctaUrl: `${appUrl(env)}/admin/alerts?issue=${encodeURIComponent(issue.public_id)}`,
    ctaLabel: 'View issue in AI Smart',
    footer: 'You receive this because you are assigned to this section in AI Smart alerts. Secrets and tokens are never included in these reports.',
  };
}

const BACKOFF_MIN = [1, 5, 30, 120, 360];

export async function processOutbox({ limit = 20, env = process.env, deps = {} } = {}) {
  const db = deps.db || defaultDb;
  await ready(db);
  const cfg = await getConfig(db, { fresh: true });
  const nowDate = deps.now || new Date();
  const rows = await db.query(
    "SELECT * FROM alert_notifications WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY id ASC LIMIT ?", [toSqlUtc(nowDate), limit]);
  const stats = { sent: 0, failed: 0, deferred: 0 };
  const send = deps.sendNotification || mailer.sendNotification;
  for (const n of rows) {
    const sentLastHour = await db.queryOne("SELECT COUNT(*) AS c FROM alert_notifications WHERE to_email = ? AND status = 'sent' AND sent_at > ?", [n.to_email, toSqlUtc(new Date(nowDate.getTime() - 3600000))]);
    if (Number(sentLastHour?.c || 0) >= cfg.throttlePerHour) {
      await db.update('UPDATE alert_notifications SET next_attempt_at = ? WHERE id = ?', [toSqlUtc(new Date(nowDate.getTime() + 600000)), n.id]);
      stats.deferred++; continue;
    }
    let mail;
    if (n.kind === 'digest') {
      mail = JSON.parse(n.payload || '{}');
    } else {
      const issue = await db.queryOne('SELECT * FROM alert_issues WHERE id = ?', [n.issue_id]);
      if (!issue || ['Resolved', 'Ignored'].includes(issue.status) && n.kind !== 'immediate') {
        await db.update("UPDATE alert_notifications SET status = 'skipped', error = 'issue closed' WHERE id = ?", [n.id]);
        continue;
      }
      const events = await db.query('SELECT context FROM alert_events WHERE issue_id = ? ORDER BY id DESC LIMIT 1', [issue.id]);
      const mod = ALERT_MODULES.find((m) => m.key === issue.module_key);
      mail = buildIssueEmail(issue, events, n.kind, { env, moduleName: mod?.name, securityClass: Boolean(mod?.security) });
    }
    const res = await send({ to: n.to_email, subject: mail.subject, heading: mail.heading, lines: mail.lines, ctaUrl: mail.ctaUrl, ctaLabel: mail.ctaLabel, footer: mail.footer, kind: 'alert' }, env, deps.mailDeps);
    const attempts = Number(n.attempts) + 1;
    if (res?.ok) {
      await db.update("UPDATE alert_notifications SET status = 'sent', attempts = ?, sent_at = ?, error = NULL WHERE id = ?", [attempts, toSqlUtc(nowDate), n.id]);
      if (n.issue_id) {
        await db.update("UPDATE alert_issues SET last_notified_at = ?, notify_count = notify_count + 1, status = CASE WHEN status IN ('New','Assigned') THEN 'Notification Sent' ELSE status END WHERE id = ?", [toSqlUtc(nowDate), n.issue_id]);
      }
      stats.sent++;
    } else if (attempts >= BACKOFF_MIN.length) {
      await db.update("UPDATE alert_notifications SET status = 'failed', attempts = ?, error = ? WHERE id = ?", [attempts, clip(sanitizeText(res?.error), 500), n.id]);
      stats.failed++;
      void reportIssue({ module: 'system.alerts', errorClass: 'mail-delivery-failed', severity: 'high', title: 'Alert emails cannot be delivered', message: res?.error, target: 'mail', notify: false, source: 'poller' }, { db });
    } else {
      await db.update('UPDATE alert_notifications SET attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?', [attempts, clip(sanitizeText(res?.error), 500), toSqlUtc(new Date(nowDate.getTime() + BACKOFF_MIN[attempts] * 60000)), n.id]);
      stats.deferred++;
    }
  }
  return stats;
}

// ------------------------------------------------------------------ reminders, escalation, digest, auto-resolve

export async function runEscalations({ db = defaultDb, now = new Date() } = {}) {
  await ready(db);
  const cfg = await getConfig(db, { fresh: true });
  const out = { reminders: 0, escalations: 0 };
  for (const sev of ['critical', 'high']) {
    const open = await db.query(
      `SELECT * FROM alert_issues WHERE severity = ? AND status IN ('New','Assigned','Notification Sent','Reopened') LIMIT 200`, [sev]);
    for (const issue of open) {
      const base = utcMs(issue.last_notified_at);
      const ageH = (now - utcMs(issue.first_seen_at)) / 3600000;
      if (!issue.escalated_at && ageH >= cfg.escalateAfterHours[sev] && Number(issue.notify_count) > 0) {
        await queueNotifications({ ...issue, severity: 'critical' }, 'escalation', db, cfg, { now });
        await db.update('UPDATE alert_issues SET escalated_at = ? WHERE id = ?', [toSqlUtc(now), issue.id]);
        out.escalations++;
        continue;
      }
      if (base) {
        const sinceH = (now - base) / 3600000;
        if (sinceH >= cfg.reminderHours[sev]) {
          await queueNotifications(issue, 'reminder', db, cfg, { now });
          await db.update('UPDATE alert_issues SET last_notified_at = ? WHERE id = ?', [toSqlUtc(now), issue.id]);
          out.reminders++;
        }
      }
    }
  }
  return out;
}

export async function runDigest({ db = defaultDb, now = new Date(), env = process.env } = {}) {
  await ready(db);
  const cfg = await getConfig(db, { fresh: true });
  const last = cfg.lastDigestAt ? new Date(cfg.lastDigestAt) : null;
  if (last && now - last < cfg.digestHours * 3600000) return { queued: 0 };
  const since = toSqlUtc(last || new Date(now.getTime() - cfg.digestHours * 3600000));
  const issues = await db.query(
    `SELECT * FROM alert_issues WHERE status IN ('New','Assigned','Notification Sent','Reopened','In Progress') AND last_seen_at > ? AND severity IN ('low','medium') LIMIT 300`, [since]);
  const byEmail = new Map();
  for (const issue of issues) {
    const { recipients } = await resolveRecipients(issue.module_key, 'digest', db, cfg);
    for (const r of recipients) {
      if (!byEmail.has(r.email)) byEmail.set(r.email, { r, items: [] });
      byEmail.get(r.email).items.push(issue);
    }
  }
  let queued = 0;
  const t = toSqlUtc(now);
  for (const { r, items } of byEmail.values()) {
    const lines = items.slice(0, 40).map((i) => `${i.public_id} [${i.severity}] ${i.module_key}: ${i.title} (${i.occurrences}x)`);
    const payload = { subject: `[AI Smart Digest] ${items.length} open issue${items.length === 1 ? '' : 's'}`, heading: 'AI Smart issue digest', lines, ctaUrl: `${appUrl(env)}/admin/alerts`, ctaLabel: 'Open alerts dashboard', footer: 'Medium and Low issues are summarised here instead of being mailed one by one.' };
    await db.insert('INSERT INTO alert_notifications (issue_id, person_id, to_email, kind, status, attempts, next_attempt_at, payload, created_at) VALUES (NULL,?,?,?,?,0,?,?,?)', [r.personId, r.email, 'digest', 'queued', t, JSON.stringify(payload), t]);
    queued++;
  }
  await db.query(
    `INSERT INTO admin_settings (setting_key, setting_value, updated_at, updated_by) VALUES (?,?,?,?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = VALUES(updated_at)`,
    [CONFIG_KEY, JSON.stringify({ ...cfg, lastDigestAt: now.toISOString() }), t, 'system']);
  cfgCache = null;
  return { queued };
}

export async function autoResolvePolled({ db = defaultDb, now = new Date() } = {}) {
  await ready(db);
  const cfg = await getConfig(db);
  const cutoff = toSqlUtc(new Date(now.getTime() - cfg.autoResolveHours * 3600000));
  const stale = await db.query(
    "SELECT id, status FROM alert_issues WHERE source = 'poller' AND status IN ('New','Assigned','Notification Sent','In Progress','Reopened') AND last_seen_at < ? LIMIT 50", [cutoff]);
  const t = toSqlUtc(now);
  for (const i of stale) {
    await db.update("UPDATE alert_issues SET status = 'Resolved', resolved_at = ? WHERE id = ?", [t, i.id]);
    await db.insert('INSERT INTO alert_status_history (issue_id, from_status, to_status, actor, reason, created_at) VALUES (?,?,?,?,?,?)', [i.id, i.status, 'Resolved', 'system', `No new occurrence for ${cfg.autoResolveHours}h (auto-resolved)`, t]);
  }
  return stale.length;
}

// ------------------------------------------------------------------ issue queries + actions

const mapIssue = (r) => ({
  id: Number(r.id), publicId: r.public_id, module: r.module_key, severity: r.severity, status: r.status, title: r.title, summary: r.summary,
  url: r.url, source: r.source, firstSeenAt: iso(r.first_seen_at), lastSeenAt: iso(r.last_seen_at), occurrences: Number(r.occurrences),
  lastNotifiedAt: iso(r.last_notified_at), notifyCount: Number(r.notify_count), escalatedAt: iso(r.escalated_at), assigneePersonId: r.assignee_person_id == null ? null : Number(r.assignee_person_id),
  resolvedAt: iso(r.resolved_at), ignoredReason: r.ignored_reason,
});

export async function listIssues({ module, severity, status, q, recurring, page = 1, pageSize = 25 } = {}, db = defaultDb) {
  await ready(db);
  const where = [];
  const params = [];
  if (module) { where.push('module_key = ?'); params.push(String(module)); }
  if (SEVERITIES.includes(severity)) { where.push('severity = ?'); params.push(severity); }
  if (STATUSES.includes(status)) { where.push('status = ?'); params.push(status); }
  else if (status === 'open') where.push(`status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(',')})`);
  if (recurring) where.push('occurrences > 1');
  if (q) { where.push('(public_id LIKE ? OR title LIKE ?)'); const like = `%${String(q).replace(/[%_]/g, '')}%`; params.push(like, like); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const size = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const offset = (Math.max(1, Number(page) || 1) - 1) * size;
  const total = await db.queryOne(`SELECT COUNT(*) AS c FROM alert_issues ${w}`, params);
  const rows = await db.query(`SELECT * FROM alert_issues ${w} ORDER BY last_seen_at DESC LIMIT ${size} OFFSET ${offset}`, params);
  return { items: rows.map(mapIssue), total: Number(total?.c || 0), page: Math.max(1, Number(page) || 1), pageSize: size };
}

export async function getIssue(idOrPublic, db = defaultDb) {
  await ready(db);
  const row = /^ALR-/i.test(String(idOrPublic))
    ? await db.queryOne('SELECT * FROM alert_issues WHERE public_id = ?', [String(idOrPublic).toUpperCase()])
    : await db.queryOne('SELECT * FROM alert_issues WHERE id = ?', [Number(idOrPublic) || 0]);
  if (!row) throw err(404, 'Issue not found.');
  const [events, comments, history, notifications] = await Promise.all([
    db.query('SELECT id, occurred_at, message, context FROM alert_events WHERE issue_id = ? ORDER BY id DESC LIMIT 30', [row.id]),
    db.query('SELECT id, author_user_id, body, created_at FROM alert_comments WHERE issue_id = ? ORDER BY id ASC LIMIT 100', [row.id]),
    db.query('SELECT from_status, to_status, actor, reason, created_at FROM alert_status_history WHERE issue_id = ? ORDER BY id ASC LIMIT 100', [row.id]),
    db.query('SELECT id, to_email, kind, status, attempts, sent_at, error, created_at FROM alert_notifications WHERE issue_id = ? ORDER BY id DESC LIMIT 50', [row.id]),
  ]);
  return {
    issue: mapIssue(row),
    events: events.map((e) => ({ id: Number(e.id), at: iso(e.occurred_at), message: e.message, context: e.context ? (() => { try { return JSON.parse(e.context); } catch { return null; } })() : null })),
    comments: comments.map((c) => ({ id: Number(c.id), authorUserId: c.author_user_id == null ? null : String(c.author_user_id), body: c.body, at: iso(c.created_at) })),
    history: history.map((h) => ({ from: h.from_status, to: h.to_status, actor: h.actor, reason: h.reason, at: iso(h.created_at) })),
    notifications: notifications.map((n) => ({ id: Number(n.id), to: n.to_email, kind: n.kind, status: n.status, attempts: Number(n.attempts), sentAt: iso(n.sent_at), error: n.error, at: iso(n.created_at) })),
  };
}

export async function setStatus(issueId, to, { actor, reason } = {}, db = defaultDb) {
  await ready(db);
  if (!STATUSES.includes(to)) throw err(400, 'Invalid status.');
  const issue = await db.queryOne('SELECT id, status FROM alert_issues WHERE id = ?', [Number(issueId) || 0]);
  if (!issue) throw err(404, 'Issue not found.');
  if (to === 'Ignored' && !String(reason || '').trim()) throw err(400, 'A reason is required to ignore an issue.');
  if (issue.status === to) return issue.status;
  const now = toSqlUtc(new Date());
  await db.update(`UPDATE alert_issues SET status = ?, resolved_at = ?, ignored_reason = ?${to === 'Reopened' ? ', escalated_at = NULL' : ''} WHERE id = ?`, [to, to === 'Resolved' ? now : null, to === 'Ignored' ? clip(reason, 500) : null, issue.id]);
  await db.insert('INSERT INTO alert_status_history (issue_id, from_status, to_status, actor, reason, created_at) VALUES (?,?,?,?,?,?)', [issue.id, issue.status, to, clip(String(actor ?? 'system'), 64), clip(reason, 500) || null, now]);
  return to;
}

export async function addComment(issueId, authorId, body, db = defaultDb) {
  await ready(db);
  const text = clip(body, 2000).trim();
  if (!text) throw err(400, 'Write a comment first.');
  const issue = await db.queryOne('SELECT id FROM alert_issues WHERE id = ?', [Number(issueId) || 0]);
  if (!issue) throw err(404, 'Issue not found.');
  await db.insert('INSERT INTO alert_comments (issue_id, author_user_id, body, created_at) VALUES (?,?,?,?)', [issue.id, authorId ?? null, sanitizeText(text, 2000), toSqlUtc(new Date())]);
}

export async function assignIssue(issueId, personId, db = defaultDb) {
  await ready(db);
  if (personId) {
    const p = await db.queryOne('SELECT id FROM alert_people WHERE id = ?', [Number(personId)]);
    if (!p) throw err(400, 'Unknown person.');
  }
  const res = await db.update('UPDATE alert_issues SET assignee_person_id = ? WHERE id = ?', [personId ? Number(personId) : null, Number(issueId) || 0]);
  if (!Number(res?.affectedRows ?? 1)) throw err(404, 'Issue not found.');
}

export async function resendIssue(issueId, db = defaultDb) {
  await ready(db);
  const issue = await db.queryOne('SELECT * FROM alert_issues WHERE id = ?', [Number(issueId) || 0]);
  if (!issue) throw err(404, 'Issue not found.');
  const cfg = await getConfig(db, { fresh: true });
  const n = await queueNotifications({ ...issue, severity: 'critical' }, 'reminder', db, cfg);
  return n;
}

export async function overview(db = defaultDb) {
  await ready(db);
  const [bySev, byStatus, byModule, unassigned, queue, failed, polls, cfg] = await Promise.all([
    db.query("SELECT severity, COUNT(*) AS c FROM alert_issues WHERE status NOT IN ('Resolved','Ignored') GROUP BY severity"),
    db.query('SELECT status, COUNT(*) AS c FROM alert_issues GROUP BY status'),
    db.query("SELECT module_key, COUNT(*) AS c FROM alert_issues WHERE status NOT IN ('Resolved','Ignored') GROUP BY module_key"),
    db.queryOne("SELECT COUNT(*) AS c FROM alert_issues i WHERE i.status NOT IN ('Resolved','Ignored') AND NOT EXISTS (SELECT 1 FROM alert_assignments a WHERE a.module_key = i.module_key)"),
    db.queryOne("SELECT COUNT(*) AS c FROM alert_notifications WHERE status = 'queued'"),
    db.queryOne("SELECT COUNT(*) AS c FROM alert_notifications WHERE status = 'failed'"),
    db.query('SELECT source, last_run_at, last_status FROM alert_poll_state'),
    getConfig(db, { fresh: true }),
  ]);
  const smtp = await mailer.getSmtpPublicConfig().catch(() => ({ configured: false }));
  return {
    enabled: cfg.enabled,
    smtpConfigured: Boolean(smtp?.configured),
    severity: Object.fromEntries(SEVERITIES.map((s) => [s, Number(bySev.find((r) => r.severity === s)?.c || 0)])),
    status: Object.fromEntries(STATUSES.map((s) => [s, Number(byStatus.find((r) => r.status === s)?.c || 0)])),
    byModule: Object.fromEntries(byModule.map((r) => [r.module_key, Number(r.c)])),
    unassigned: Number(unassigned?.c || 0), queued: Number(queue?.c || 0), failedNotifications: Number(failed?.c || 0),
    pollers: polls.map((p) => ({ source: p.source, lastRunAt: iso(p.last_run_at), status: p.last_status })),
  };
}

export async function listModules(db = defaultDb) {
  await ready(db);
  const rows = await db.query('SELECT module_key, name, enabled, default_severity FROM alert_modules ORDER BY name ASC');
  return rows.map((r) => ({ key: r.module_key, name: r.name, enabled: Boolean(r.enabled), defaultSeverity: r.default_severity }));
}

export async function setModuleEnabled(key, enabled, db = defaultDb) {
  await ready(db);
  const res = await db.update('UPDATE alert_modules SET enabled = ? WHERE module_key = ?', [enabled ? 1 : 0, clip(key, 64)]);
  if (!Number(res?.affectedRows ?? 1)) throw err(404, 'Unknown module.');
}

export async function listNotifications({ page = 1, pageSize = 25 } = {}, db = defaultDb) {
  await ready(db);
  const size = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const offset = (Math.max(1, Number(page) || 1) - 1) * size;
  const total = await db.queryOne('SELECT COUNT(*) AS c FROM alert_notifications');
  const rows = await db.query(`SELECT n.id, n.issue_id, n.to_email, n.kind, n.status, n.attempts, n.sent_at, n.error, n.created_at, i.public_id FROM alert_notifications n LEFT JOIN alert_issues i ON i.id = n.issue_id ORDER BY n.id DESC LIMIT ${size} OFFSET ${offset}`);
  return { items: rows.map((n) => ({ id: Number(n.id), issue: n.public_id, to: n.to_email, kind: n.kind, status: n.status, attempts: Number(n.attempts), sentAt: iso(n.sent_at), error: n.error, at: iso(n.created_at) })), total: Number(total?.c || 0) };
}

// ------------------------------------------------------------------ one scheduler tick + in-process ticker

let ticking = false;
export async function runTick({ db = defaultDb, env = process.env, now = new Date(), poll } = {}) {
  if (ticking) return { skipped: 'busy' };
  ticking = true;
  try {
    await ready(db);
    const cfg = await getConfig(db, { fresh: true });
    if (!cfg.enabled) return { skipped: 'disabled' };
    const result = {};
    try { result.poll = await (poll || (await import('./alerts-poller.js')).runPollers)({ db, env, now }); } catch (e) { result.poll = { error: sanitizeText(e?.message, 200) }; }
    try { result.escalations = await runEscalations({ db, now }); } catch (e) { result.escalations = { error: sanitizeText(e?.message, 200) }; }
    try { result.digest = await runDigest({ db, now, env }); } catch (e) { result.digest = { error: sanitizeText(e?.message, 200) }; }
    try { result.autoResolved = await autoResolvePolled({ db, now }); } catch (e) { result.autoResolved = { error: sanitizeText(e?.message, 200) }; }
    try { result.outbox = await processOutbox({ env, deps: { db, now } }); } catch (e) { result.outbox = { error: sanitizeText(e?.message, 200) }; }
    return result;
  } finally {
    ticking = false;
  }
}

let timer = null;
/** Starts the in-process scheduler (production preview server). Safe to call repeatedly; does nothing while the flag is off. */
export function startAlertTicker({ intervalMs = 60000, env = process.env } = {}) {
  if (timer || env.ALERTS_DISABLED === '1' || env.NODE_TEST_CONTEXT) return false;
  timer = setInterval(async () => {
    try {
      const schedule = await import('./service-schedule.js'); // central schedule: pausable on the Schedule page
      if (!(await schedule.gate('alerts-ticker')).run) return;
      const started = Date.now();
      const result = await runTick({ env });
      if (!result?.skipped) await schedule.markRan('alerts-ticker', { durationMs: Date.now() - started });
    } catch { /* next tick retries */ }
  }, intervalMs);
  timer.unref?.();
  return true;
}
