/**
 * Persistence for automated project sync: settings, atomic project lease, runs.
 *
 * Every function takes an optional LAST `db` argument ({ query, queryOne,
 * insert, update }) so tests can inject a fake. All datetimes are stored and
 * compared as UTC strings built in JS (never NOW()), so the MySQL server
 * timezone is irrelevant.
 */
import * as mysql from './mysql.js';
import { ensureSyncTables, ensureSyncResumeColumns } from './sync-schema.js';
import { ensureSyncCrawlTables } from './sync-crawl-schema.js';
import { ensureKwTables, ensureKwProgressColumn } from './kw-schema.js';
import { validateSyncSettings, nextRunAt, backoffMinutes, DEFAULT_SYNC_SETTINGS } from './sync-schedule.js';
import { MODULE_KEYS, seedModules, validateModules, scheduleChanged } from './sync-modules.js';

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params)
};

export const LEASE_MINUTES = 15;
const MINUTE = 60000;

// ---------- UTC helpers ----------

const pad = (n) => String(n).padStart(2, '0');

export function toSqlUtc(date) {
  if (date == null) return null;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} `
    + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** Interpret a DATETIME string / Date from mysql2 as UTC. */
export function fromSqlUtc(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    // mysql2 builds Dates in the process-local zone from the stored UTC
    // wall-clock string, so read the LOCAL components back as UTC.
    return new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate(),
      value.getHours(), value.getMinutes(), value.getSeconds()));
  }
  const s = String(value).trim();
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(s);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function safeLimit(limit, max = 500) {
  const n = Number(limit) | 0;
  return Math.max(1, Math.min(n, max));
}

function safeOffset(offset) {
  return Math.max(0, Number(offset) | 0);
}

export { backoffMinutes };

// ---------- schema memo ----------

let schemaPromise = null;

export function __resetSyncSchemaMemoForTests() {
  schemaPromise = null;
}

let poolOverride = null;

/** Test hook: inject a fake pool for the default-db ensure path (pass null to clear). */
export function __setPoolForTests(pool) {
  poolOverride = pool;
}

export async function ready(db) {
  if (db !== defaultDb) return;
  if (!schemaPromise) {
    schemaPromise = Promise.resolve().then(async () => {
      const pool = poolOverride || mysql.getPool();
      try {
        await ensureSyncTables(pool);
      } catch (err) {
        err.syncSet = 'ensureSyncTables';
        throw err;
      }
      try {
        await ensureSyncResumeColumns(pool);
      } catch (err) {
        err.syncSet = 'ensureSyncResumeColumns';
        throw err;
      }
      try {
        await ensureSyncCrawlTables(pool);
      } catch (err) {
        err.syncSet = 'ensureSyncCrawlTables';
        throw err;
      }
      try {
        await ensureKwTables(pool);
      } catch (err) {
        err.syncSet = 'ensureKwTables';
        throw err;
      }
      try {
        await ensureKwProgressColumn(pool);
      } catch (err) {
        err.syncSet = 'ensureKwProgressColumn';
        throw err;
      }
    });
    schemaPromise.catch(() => { schemaPromise = null; });
  }
  try {
    await schemaPromise;
  } catch (err) {
    schemaPromise = null;
    console.error(`[sync-store] ${err?.syncSet || 'ensureSyncTables'} failed:`, err?.message || err);
  }
}

// ---------- row mapping ----------

function parseJson(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

function rowToSettings(row) {
  const opts = parseJson(row.options, {}) || {};
  const d = DEFAULT_SYNC_SETTINGS;
  const pick = (k) => (opts[k] !== undefined && opts[k] !== null ? opts[k] : d[k]);
  return {
    enabled: !!row.enabled,
    crawlEnabled: !!row.crawl_enabled,
    gscEnabled: !!row.gsc_enabled,
    integrations: parseJson(row.integrations_enabled, null),
    frequency: row.frequency || d.frequency,
    customIntervalMinutes: row.custom_interval_minutes ?? null,
    startAt: fromSqlUtc(row.start_at)?.toISOString() ?? null,
    timezone: row.timezone || d.timezone,
    mode: row.mode || d.mode,
    respectRobots: opts.respectRobots === undefined ? d.respectRobots : !!opts.respectRobots,
    maxUrls: pick('maxUrls'),
    maxDepth: pick('maxDepth'),
    concurrency: pick('concurrency'),
    delayMs: pick('delayMs'),
    timeoutMs: pick('timeoutMs'),
    includePatterns: Array.isArray(opts.includePatterns) ? opts.includePatterns : [],
    excludePatterns: Array.isArray(opts.excludePatterns) ? opts.excludePatterns : [],
    nextRunAt: fromSqlUtc(row.next_run_at)?.toISOString() ?? null,
    lastRunAt: fromSqlUtc(row.last_run_at)?.toISOString() ?? null,
    consecutiveFailures: Number(row.consecutive_failures) || 0,
    pausedReason: row.paused_reason ?? null,
    resumeScope: parseResumeScope(row.resume_scope),
    normalNextRunAt: fromSqlUtc(row.normal_next_run_at)?.toISOString() ?? null
  };
}

export function parseResumeScope(v) {
  if (v == null || v === '') return [];
  return String(v).split(',').map((x) => x.trim()).filter(Boolean);
}

const SETTINGS_COLUMNS = `user_id, project_id, enabled, crawl_enabled, gsc_enabled, integrations_enabled,
  mode, frequency, custom_interval_minutes, start_at, timezone, options, next_run_at, last_run_at,
  consecutive_failures, paused_reason, resume_scope, normal_next_run_at`;

const SCHEDULE_TO_FREQUENCY = { weekly: 'weekly', daily: 'daily', monthly: 'monthly' };

export function seedFromProject(project) {
  const limit = Number(project.url_limit);
  return {
    frequency: SCHEDULE_TO_FREQUENCY[String(project.schedule || '').toLowerCase()] || 'daily',
    maxUrls: Number.isInteger(limit) && limit >= 1 && limit <= 100000 ? limit : DEFAULT_SYNC_SETTINGS.maxUrls
  };
}

/**
 * Settings are saved with full-replace semantics (omitted fields revert to
 * defaults). To apply a partial update, validate the merged object:
 * validateSyncSettings(mergeSyncSettings(existing, patch)). Shallow merge;
 * arrays in the patch replace the saved ones.
 */
export function mergeSyncSettings(existing, patch) {
  const merged = { ...(existing || {}), ...(patch || {}) };
  // A patch without `modules` speaks in project-wide fields; resending the saved modules would override it.
  if (!patch?.modules) {
    delete merged.modules;
    return merged;
  }
  merged.modules = { ...(existing?.modules || {}) };
  for (const [key, change] of Object.entries(patch.modules)) merged.modules[key] = { ...merged.modules[key], ...change };
  return merged;
}

// ---------- settings ----------

export async function getSyncSettings(userId, projectId, db = defaultDb) {
  await ready(db);
  const row = await db.queryOne(
    `SELECT ${SETTINGS_COLUMNS} FROM project_sync_settings WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [userId, projectId]
  );
  if (row) return withModules(userId, projectId, rowToSettings(row), db);

  const project = await db.queryOne(
    'SELECT schedule, url_limit FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
  if (!project) return null;
  return withModules(userId, projectId, {
    ...DEFAULT_SYNC_SETTINGS,
    includePatterns: [],
    excludePatterns: [],
    integrations: [],
    ...seedFromProject(project),
    nextRunAt: null,
    lastRunAt: null,
    consecutiveFailures: 0,
    pausedReason: null,
    resumeScope: [],
    normalNextRunAt: null
  }, db);
}

// ---------- module schedules ----------

const MODULE_TABLE = 'project_sync_module_schedules';
const INTEGRATION_MODULES = ['pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix', 'malware'];

const rowToModule = (row) => ({
  enabled: !!row.enabled,
  frequency: row.frequency,
  customIntervalMinutes: row.custom_interval_minutes ?? null,
  startAt: fromSqlUtc(row.start_at)?.toISOString() ?? null,
  nextRunAt: fromSqlUtc(row.next_run_at)?.toISOString() ?? null,
  lastRunAt: fromSqlUtc(row.last_run_at)?.toISOString() ?? null,
  lastStatus: row.last_status ?? null,
  lastError: row.last_error ?? null,
  consecutiveFailures: Number(row.consecutive_failures) || 0,
  resumeSources: parseResumeScope(row.resume_sources),
  normalNextRunAt: fromSqlUtc(row.normal_next_run_at)?.toISOString() ?? null
});

async function storedModules(userId, projectId, db) {
  const rows = await db.query(`SELECT * FROM ${MODULE_TABLE} WHERE user_id = ? AND project_id = ?`, [userId, projectId]);
  return new Map((rows || []).filter((r) => MODULE_KEYS.includes(r.module_key)).map((r) => [r.module_key, rowToModule(r)]));
}

/** Stored module schedules; a module without a row shows the project-wide schedule. Never writes. */
export async function getModuleSchedules(userId, projectId, settings, db = defaultDb) {
  await ready(db);
  const stored = await storedModules(userId, projectId, db);
  const seeded = seedModules(settings);
  return Object.fromEntries(MODULE_KEYS.map((key) => [key, stored.get(key) || seeded[key]]));
}

async function withModules(userId, projectId, settings, db) {
  return { ...settings, modules: await getModuleSchedules(userId, projectId, settings, db) };
}

const MODULE_COLUMNS = `user_id, project_id, module_key, enabled, frequency, custom_interval_minutes, start_at, next_run_at,
  consecutive_failures, resume_sources, normal_next_run_at, created_at, updated_at`;

const moduleParams = (userId, projectId, key, m, nowSql) => [
  userId, projectId, key, m.enabled ? 1 : 0, m.frequency, m.customIntervalMinutes ?? null, toSqlUtc(m.startAt), toSqlUtc(m.nextRunAt),
  m.consecutiveFailures || 0, m.resumeSources?.length ? m.resumeSources.join(',') : null, toSqlUtc(m.normalNextRunAt), nowSql, nowSql
];
const MODULE_PLACEHOLDERS = MODULE_COLUMNS.split(',').map(() => '?').join(', ');

/** Gives a website its module rows (copied from the project schedule) before a run reads or records them. */
export async function ensureModuleSchedules(userId, projectId, settings, db = defaultDb) {
  await ready(db);
  const seeded = seedModules(settings);
  const nowSql = toSqlUtc(new Date());
  for (const key of MODULE_KEYS) {
    await db.insert(
      `INSERT IGNORE INTO ${MODULE_TABLE} (${MODULE_COLUMNS}) VALUES (${MODULE_PLACEHOLDERS})`,
      moduleParams(userId, projectId, key, seeded[key], nowSql)
    );
  }
  return getModuleSchedules(userId, projectId, settings, db);
}

/**
 * Stores one module's run. The new next time only replaces one that was due when the run was claimed, so a time
 * saved while the run was in progress wins. keepSchedule (manual runs) records the result only.
 */
export async function recordModuleRun(userId, projectId, key, patch, { claimedAt = new Date(), keepSchedule = false } = {}, db = defaultDb) {
  await ready(db);
  const nowSql = toSqlUtc(new Date());
  const result = [toSqlUtc(patch.lastRunAt), patch.lastStatus ?? null, clip(patch.lastError)];
  const where = 'WHERE user_id = ? AND project_id = ? AND module_key = ?';
  if (keepSchedule) {
    await db.update(
      `UPDATE ${MODULE_TABLE} SET last_run_at = ?, last_status = ?, last_error = ?, updated_at = ? ${where}`,
      [...result, nowSql, userId, projectId, key]
    );
    return;
  }
  const claimed = toSqlUtc(claimedAt);
  // MySQL evaluates SET left to right, so next_run_at is assigned last.
  await db.update(
    `UPDATE ${MODULE_TABLE} SET last_run_at = ?, last_status = ?, last_error = ?, consecutive_failures = ?,
        resume_sources = IF(next_run_at <= ?, ?, resume_sources),
        normal_next_run_at = IF(next_run_at <= ?, ?, normal_next_run_at),
        next_run_at = IF(next_run_at <= ?, ?, next_run_at), updated_at = ?
      ${where}`,
    [...result, patch.consecutiveFailures || 0,
      claimed, patch.resumeSources?.length ? patch.resumeSources.join(',') : null,
      claimed, toSqlUtc(patch.normalNextRunAt),
      claimed, toSqlUtc(patch.nextRunAt), nowSql, userId, projectId, key]
  );
}

/** Ends a scheduled run: the project becomes due when its earliest switched-on module is. */
export async function releaseModuleLease(userId, projectId, token, now = new Date(), db = defaultDb) {
  await ready(db);
  const nowSql = toSqlUtc(now);
  const mine = `FROM ${MODULE_TABLE} m WHERE m.user_id = s.user_id AND m.project_id = s.project_id AND m.enabled = 1`;
  await db.update(
    `UPDATE project_sync_settings s
        SET s.resume_scope = (SELECT NULLIF(GROUP_CONCAT(m.resume_sources), '') ${mine}),
            s.normal_next_run_at = (SELECT MIN(m.normal_next_run_at) ${mine}),
            s.consecutive_failures = COALESCE((SELECT MAX(m.consecutive_failures) ${mine}), 0),
            s.next_run_at = CASE WHEN s.enabled = 0 THEN NULL ELSE (
              SELECT CASE WHEN MIN(m.next_run_at) IS NULL THEN NULL ELSE GREATEST(MIN(m.next_run_at), ?) END ${mine}) END,
            s.lease_token = NULL, s.lease_expires_at = NULL, s.last_run_at = ?, s.updated_at = ?
      WHERE s.user_id = ? AND s.project_id = ? AND s.lease_token = ?`,
    [toSqlUtc(new Date(now.getTime() + MINUTE)), nowSql, nowSql, userId, projectId, token]
  );
}

const isPast = (iso, now) => Boolean(iso) && Date.parse(iso) <= now.getTime();
const pick = ({ enabled, frequency, customIntervalMinutes, startAt }) => ({ enabled, frequency, customIntervalMinutes, startAt });

/** The module schedules a save asks for. Callers that send no `modules` change the project-wide fields instead. */
function requestedModules(input, s, current) {
  const out = {};
  const legacy = !input.modules;
  const legacyCopy = legacy ? seedModules({ ...s, nextRunAt: null, resumeScope: [] }) : null;
  const scheduleMoved = legacy && (s.frequency !== current.frequency
    || (s.customIntervalMinutes ?? null) !== (current.customIntervalMinutes ?? null)
    || Date.parse(s.startAt || '') !== Date.parse(current.startAt || '') && Boolean(s.startAt || current.startAt));
  const flagsGiven = legacy && ['crawlEnabled', 'gscEnabled', 'integrations'].some((k) => input[k] !== undefined);
  for (const key of MODULE_KEYS) {
    const base = pick(current.modules[key]);
    if (!legacy) {
      out[key] = { ...base, ...(input.modules[key] ? pick({ ...base, ...input.modules[key] }) : {}) };
      continue;
    }
    out[key] = {
      ...base,
      ...(flagsGiven ? { enabled: legacyCopy[key].enabled } : {}),
      ...(scheduleMoved ? { frequency: legacyCopy[key].frequency, customIntervalMinutes: legacyCopy[key].customIntervalMinutes, startAt: s.startAt } : {})
    };
  }
  return out;
}

export async function saveSyncSettings(userId, projectId, input, db = defaultDb) {
  const v = validateSyncSettings(input);
  if (!v.ok) return { ok: false, errors: v.errors };
  const unknown = Object.keys(input?.modules || {}).find((key) => !MODULE_KEYS.includes(key));
  if (unknown !== undefined) return { ok: false, errors: [`Unknown module: ${unknown.slice(0, 40)}`] };
  await ready(db);

  const owned = await db.queryOne(
    'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
  if (!owned) return { ok: false, errors: ['Project not found'] };

  const s = v.value;
  const now = new Date();
  const current = await getSyncSettings(userId, projectId, db);
  const stored = await storedModules(userId, projectId, db);
  const asked = validateModules(requestedModules(input || {}, s, current));
  if (!asked.ok) return { ok: false, errors: asked.errors };

  // Only a module that changed (or has no row yet) is written: editing one never moves another.
  const timezoneMoved = s.timezone !== current.timezone;
  const resuming = s.enabled && !current.enabled;
  const modules = {};
  const writes = [];
  for (const key of MODULE_KEYS) {
    const before = current.modules[key];
    const after = { ...before, ...asked.value[key] };
    const changed = scheduleChanged(before, after);
    const recompute = after.enabled && (changed || timezoneMoved || !after.nextRunAt || (resuming && isPast(after.nextRunAt, now)));
    if (recompute) {
      Object.assign(after, {
        nextRunAt: nextRunAt({ ...after, timezone: s.timezone }, now).toISOString(),
        resumeSources: [], normalNextRunAt: null, consecutiveFailures: 0
      });
    } else if (!after.enabled) {
      Object.assign(after, { nextRunAt: null, resumeSources: [], normalNextRunAt: null });
    }
    modules[key] = after;
    if (!stored.has(key) || changed || recompute) writes.push(key);
  }
  s.crawlEnabled = modules.crawl.enabled;
  s.gscEnabled = modules.gsc.enabled;
  s.integrations = [
    ...s.integrations.filter((k) => !INTEGRATION_MODULES.includes(k)),
    ...INTEGRATION_MODULES.filter((k) => modules[k].enabled)
  ];
  const times = MODULE_KEYS.filter((k) => modules[k].enabled && modules[k].nextRunAt).map((k) => Date.parse(modules[k].nextRunAt));
  const next = s.enabled && times.length ? new Date(Math.min(...times)) : null;
  const options = JSON.stringify({
    respectRobots: s.respectRobots,
    maxUrls: s.maxUrls,
    maxDepth: s.maxDepth,
    concurrency: s.concurrency,
    delayMs: s.delayMs,
    timeoutMs: s.timeoutMs,
    includePatterns: s.includePatterns,
    excludePatterns: s.excludePatterns
  });
  const crawl = s.crawlEnabled ? 1 : 0;
  const gsc = s.gscEnabled ? 1 : 0;
  const integrations = JSON.stringify(s.integrations);
  const nowSql = toSqlUtc(now);

  await db.insert(
    `INSERT INTO project_sync_settings
       (user_id, project_id, enabled, crawl_enabled, gsc_enabled, integrations_enabled, mode, frequency,
        custom_interval_minutes, start_at, timezone, options, next_run_at, consecutive_failures,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON DUPLICATE KEY UPDATE
       enabled = VALUES(enabled), crawl_enabled = VALUES(crawl_enabled), gsc_enabled = VALUES(gsc_enabled),
       integrations_enabled = VALUES(integrations_enabled), mode = VALUES(mode),
       frequency = VALUES(frequency), custom_interval_minutes = VALUES(custom_interval_minutes),
       start_at = VALUES(start_at), timezone = VALUES(timezone), options = VALUES(options),
       next_run_at = VALUES(next_run_at), paused_reason = NULL, resume_scope = NULL, normal_next_run_at = NULL, updated_at = VALUES(updated_at)`,
    [
      userId, projectId, s.enabled ? 1 : 0, crawl, gsc, integrations, s.mode, s.frequency,
      s.customIntervalMinutes, toSqlUtc(s.startAt), s.timezone, options, toSqlUtc(next), nowSql, nowSql
    ]
  );

  for (const key of writes) {
    await db.insert(
      `INSERT INTO ${MODULE_TABLE} (${MODULE_COLUMNS}) VALUES (${MODULE_PLACEHOLDERS})
       ON DUPLICATE KEY UPDATE
         enabled = VALUES(enabled), frequency = VALUES(frequency), custom_interval_minutes = VALUES(custom_interval_minutes),
         start_at = VALUES(start_at), next_run_at = VALUES(next_run_at), consecutive_failures = VALUES(consecutive_failures),
         resume_sources = VALUES(resume_sources), normal_next_run_at = VALUES(normal_next_run_at), updated_at = VALUES(updated_at)`,
      moduleParams(userId, projectId, key, modules[key], nowSql)
    );
  }

  return {
    ok: true,
    settings: { ...s, crawlEnabled: !!crawl, gscEnabled: !!gsc, nextRunAt: next ? next.toISOString() : null, modules }
  };
}

// ---------- lease ----------

export async function claimDueProjects(token, limit, now = new Date(), db = defaultDb) {
  if (!(Number(limit) >= 1)) return [];
  await ready(db);
  const n = safeLimit(limit);
  const nowSql = toSqlUtc(now);
  const leaseUntil = toSqlUtc(new Date(now.getTime() + LEASE_MINUTES * MINUTE));
  const res = await db.update(
    `UPDATE project_sync_settings
        SET lease_token = ?, lease_expires_at = ?
      WHERE enabled = 1 AND next_run_at <= ? AND (lease_expires_at IS NULL OR lease_expires_at < ?)
      ORDER BY next_run_at ASC
      LIMIT ${n}`,
    [token, leaseUntil, nowSql, nowSql]
  );
  if (!res || !res.affectedRows) return [];
  const rows = await db.query(
    `SELECT ${SETTINGS_COLUMNS} FROM project_sync_settings WHERE lease_token = ?`,
    [token]
  );
  return rows.map((r) => ({ userId: r.user_id, projectId: r.project_id, settings: rowToSettings(r) }));
}

export async function claimProjectNow(userId, projectId, token, now = new Date(), db = defaultDb) {
  await ready(db);
  const nowSql = toSqlUtc(now);
  const leaseUntil = toSqlUtc(new Date(now.getTime() + LEASE_MINUTES * MINUTE));
  // Make sure a (disabled) row exists so a manual run can lease it. The row is
  // seeded from user_projects and only created for a project the user owns.
  const project = await db.queryOne(
    'SELECT schedule, url_limit FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
  if (project) {
    const seed = seedFromProject(project);
    await db.insert(
      `INSERT IGNORE INTO project_sync_settings
         (user_id, project_id, enabled, crawl_enabled, gsc_enabled, frequency, options, created_at, updated_at)
       SELECT user_id, project_id, 0, 0, ?, ?, ?, ?, ?
         FROM user_projects WHERE user_id = ? AND project_id = ?`,
      [DEFAULT_SYNC_SETTINGS.gscEnabled ? 1 : 0, seed.frequency, JSON.stringify({ maxUrls: seed.maxUrls }), nowSql, nowSql, userId, projectId]
    );
  }
  const res = await db.update(
    `UPDATE project_sync_settings
        SET lease_token = ?, lease_expires_at = ?
      WHERE user_id = ? AND project_id = ? AND (lease_expires_at IS NULL OR lease_expires_at < ?)`,
    [token, leaseUntil, userId, projectId, nowSql]
  );
  return !!(res && res.affectedRows === 1);
}

/**
 * Push the lease expiry out by LEASE_MINUTES while this token still owns it.
 * Returns false when the lease was lost (expired or taken over).
 */
export async function extendLease(userId, projectId, token, now = new Date(), db = defaultDb) {
  await ready(db);
  const nowSql = toSqlUtc(now);
  const leaseUntil = toSqlUtc(new Date(now.getTime() + LEASE_MINUTES * MINUTE));
  const res = await db.update(
    `UPDATE project_sync_settings SET lease_expires_at = ?
      WHERE user_id = ? AND project_id = ? AND lease_token = ? AND lease_expires_at > ?`,
    [leaseUntil, userId, projectId, token, nowSql]
  );
  return !!(res && res.affectedRows === 1);
}

/**
 * Clear the lease only if the token matches. `nextRunAt` (the normal next slot)
 * is required: an invalid/missing value throws before any SQL. In SQL, a
 * disabled project always gets NULL; a slot re-computed by saveSyncSettings
 * during the run (stored next_run_at > now) is preserved; otherwise the new
 * slot is GREATEST(computed, now + 1 minute). On failure computed =
 * LEAST(slot, now + min(5 * 2^n, 360) minutes), n = current consecutive_failures.
 */
export async function releaseLease(userId, projectId, token, { nextRunAt: next, failed, resume, keepSchedule, keepFailures } = {}, now = new Date(), db = defaultDb) {
  // keepSchedule (manual runs): never touch next_run_at / resume state (a disabled
  // project still gets NULL), so a manual run can neither drift the grid nor
  // clobber a resume chain. nextRunAt is required only for scheduled releases.
  const nextSql = toSqlUtc(next);
  if (!keepSchedule && !nextSql) throw new Error('releaseLease requires a valid nextRunAt');
  await ready(db);
  const nowSql = toSqlUtc(now);
  const minSql = toSqlUtc(new Date(now.getTime() + MINUTE));
  const keep = 'WHEN next_run_at IS NOT NULL AND next_run_at > ? THEN next_run_at';
  // resume: undefined leaves the saved resume state alone; null clears it;
  // { scope: [keys], normalNextRunAt } stores it. Disabled projects, or a slot
  // re-saved during the run (stored next_run_at > now), always clear it. These
  // assignments come FIRST: MySQL evaluates SET left to right and would see the
  // already-updated next_run_at otherwise.
  let resumeSql = '';
  let resumeParams = [];
  if (!keepSchedule && resume === null) {
    resumeSql = 'resume_scope = NULL, normal_next_run_at = NULL,';
  } else if (!keepSchedule && resume) {
    const scope = (resume.scope || []).join(',').slice(0, 100) || null;
    const normalSql = toSqlUtc(resume.normalNextRunAt);
    if (!scope || !normalSql) throw new Error('releaseLease resume requires scope and normalNextRunAt');
    const clear = '(enabled = 0 OR (next_run_at IS NOT NULL AND next_run_at > ?))';
    resumeSql = `resume_scope = CASE WHEN ${clear} THEN NULL ELSE ? END,
              normal_next_run_at = CASE WHEN ${clear} THEN NULL ELSE ? END,`;
    resumeParams = [nowSql, scope, nowSql, normalSql];
  }
  let nextExpr;
  let nextParams;
  if (keepSchedule) {
    nextExpr = 'CASE WHEN enabled = 0 THEN NULL ELSE next_run_at END';
    nextParams = [];
  } else if (failed) {
    nextExpr = `CASE WHEN enabled = 0 THEN NULL ${keep}
                ELSE GREATEST(LEAST(?,
                  DATE_ADD(?, INTERVAL LEAST(5 * POW(2, LEAST(consecutive_failures, 20)), 360) MINUTE)), ?) END`;
    nextParams = [nowSql, nextSql, nowSql, minSql];
  } else {
    nextExpr = `CASE WHEN enabled = 0 THEN NULL ${keep}
                ELSE GREATEST(?, ?) END`;
    nextParams = [nowSql, nextSql, minSql];
  }
  // Resume slices (keepFailures) must not hide an earlier failure by resetting the counter.
  const failuresExpr = failed ? 'consecutive_failures + 1' : (keepFailures ? 'consecutive_failures' : '0');
  await db.update(
    `UPDATE project_sync_settings
        SET ${resumeSql} lease_token = NULL, lease_expires_at = NULL, last_run_at = ?,
            next_run_at = ${nextExpr},
            consecutive_failures = ${failuresExpr}, updated_at = ?
      WHERE user_id = ? AND project_id = ? AND lease_token = ?`,
    [...resumeParams, nowSql, ...nextParams, nowSql, userId, projectId, token]
  );
}

// ---------- runs ----------

const clip = (s, n = 1000) => (s == null ? null : String(s).slice(0, n));
const json = (v) => (v == null ? null : JSON.stringify(v));

export async function createRun({ userId, projectId, trigger, mode, scope }, db = defaultDb) {
  await ready(db);
  const res = await db.insert(
    `INSERT INTO project_sync_runs (user_id, project_id, trigger_type, mode, scope, status, started_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?)`,
    [userId, projectId, trigger, mode, scope ?? null, toSqlUtc(new Date())]
  );
  return res.insertId;
}

export async function finishRun(runId, { status, summary, error } = {}, db = defaultDb) {
  await ready(db);
  await db.update(
    'UPDATE project_sync_runs SET status = ?, finished_at = ?, summary = ?, error = ? WHERE id = ?',
    [status, toSqlUtc(new Date()), json(summary), clip(error), runId]
  );
}

export async function createSourceRun(runId, source, db = defaultDb) {
  await ready(db);
  const res = await db.insert(
    `INSERT INTO project_sync_source_runs (run_id, source, status, started_at) VALUES (?, ?, 'running', ?)`,
    [runId, source, toSqlUtc(new Date())]
  );
  return res.insertId;
}

export async function finishSourceRun(id, { status, recordsProcessed, recordsChanged, error, summary } = {}, db = defaultDb) {
  await ready(db);
  await db.update(
    `UPDATE project_sync_source_runs
        SET status = ?, records_processed = ?, records_changed = ?, error = ?, summary = ?, finished_at = ?
      WHERE id = ?`,
    [status, Number(recordsProcessed) || 0, Number(recordsChanged) || 0, clip(error), json(summary),
      toSqlUtc(new Date()), id]
  );
}

const isoOrNull = (v) => fromSqlUtc(v)?.toISOString() ?? null;
const withIso = (row, keys) => {
  const out = { ...row };
  for (const k of keys) if (k in out) out[k] = isoOrNull(out[k]);
  return out;
};

const RUN_COLUMNS = 'id, user_id, project_id, trigger_type, mode, scope, status, started_at, finished_at, summary, error';
const SOURCE_COLUMNS = 'id, run_id, source, status, records_processed, records_changed, error, summary, started_at, finished_at';

export async function listRuns(userId, projectId, { limit = 20, offset = 0 } = {}, db = defaultDb) {
  await ready(db);
  const runs = await db.query(
    `SELECT ${RUN_COLUMNS} FROM project_sync_runs
      WHERE user_id = ? AND project_id = ?
      ORDER BY started_at DESC, id DESC LIMIT ${safeLimit(limit, 200)} OFFSET ${safeOffset(offset)}`,
    [userId, projectId]
  );
  let sources = [];
  if (runs.length) {
    const ids = runs.map((r) => r.id);
    sources = await db.query(
      `SELECT ${SOURCE_COLUMNS} FROM project_sync_source_runs
        WHERE run_id IN (${ids.map(() => '?').join(', ')}) ORDER BY id ASC`,
      ids
    );
  }
  return {
    runs: runs.map((r) => withIso(r, ['started_at', 'finished_at'])),
    sources: sources.map((r) => withIso(r, ['started_at', 'finished_at']))
  };
}

/**
 * Most recent source-run row for each (project, source) among the given projects,
 * scoped by user. One grouped query, bounded by the page-sized IN list.
 */
export async function latestSourceRows(userId, projectIds, db = defaultDb) {
  const ids = [...new Set((projectIds || []).filter((x) => x != null))];
  if (!ids.length) return [];
  await ready(db);
  const rows = await db.query(
    `SELECT m.project_id, sr.id, sr.run_id, sr.source, sr.status, sr.records_processed, sr.records_changed,
            sr.error, sr.summary, sr.started_at, sr.finished_at
       FROM project_sync_source_runs sr
       JOIN (SELECT r.project_id, sr2.source, MAX(sr2.id) AS max_id
               FROM project_sync_source_runs sr2
               JOIN project_sync_runs r ON r.id = sr2.run_id
              WHERE r.user_id = ? AND r.project_id IN (${ids.map(() => '?').join(', ')})
              GROUP BY r.project_id, sr2.source) m ON m.max_id = sr.id`,
    [userId, ...ids]
  );
  return (rows || []).map((r) => ({
    ...r,
    summary: parseJson(r.summary, null),
    started_at: isoOrNull(r.started_at),
    finished_at: isoOrNull(r.finished_at)
  }));
}

export async function listLatestSources(userId, projectId, db = defaultDb) {
  const rows = await latestSourceRows(userId, [projectId], db);
  return rows.map(({ project_id, ...rest }) => rest);
}

export const RUN_STATUSES = ['running', 'completed', 'completed_with_errors', 'failed'];
const CRAWL_STATES = ['new', 'updated', 'unchanged', 'removed', 'blocked', 'error'];

function badFilter(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/** WHERE clause shared by listOverview and countOverview. */
function overviewFilter(userId, { status, automation, mode, failed } = {}) {
  const where = ['s.user_id = ?'];
  const params = [userId];
  if (status != null && status !== '') {
    if (!RUN_STATUSES.includes(status)) throw badFilter(`status must be one of: ${RUN_STATUSES.join(', ')}`);
    where.push('r.status = ?');
    params.push(status);
  }
  if (automation != null && automation !== '') {
    if (!['on', 'off'].includes(automation)) throw badFilter('automation must be one of: on, off');
    where.push('s.enabled = ?');
    params.push(automation === 'on' ? 1 : 0);
  }
  if (mode != null && mode !== '') {
    if (!['full', 'incremental'].includes(mode)) throw badFilter('mode must be one of: full, incremental');
    where.push('s.mode = ?');
    params.push(mode);
  }
  if (failed === true || failed === 1 || failed === '1' || failed === 'true') {
    where.push("(r.status IN ('failed', 'completed_with_errors') OR s.consecutive_failures > 0)");
  }
  return { where, params };
}

/**
 * Projects overview for one user. Filters are whitelisted (anything else
 * throws a 400-tagged error): status (last run status), automation (on|off),
 * mode (full|incremental), failed (last run failed/with errors or backing off).
 * Crawl stats for the page of projects come from ONE grouped query. Never
 * ORDER BY a JSON column.
 */
export async function listOverview(userId, { limit = 50, offset = 0, status, automation, mode, failed } = {}, db = defaultDb) {
  const { where, params } = overviewFilter(userId, { status, automation, mode, failed });
  await ready(db);
  const rows = await db.query(
    `SELECT s.project_id, s.enabled, s.crawl_enabled, s.gsc_enabled, s.integrations_enabled, s.frequency,
            s.custom_interval_minutes, s.timezone, s.mode, s.next_run_at, s.last_run_at,
            s.consecutive_failures, s.paused_reason, s.resume_scope, s.normal_next_run_at, p.project_name, p.domain,
            r.id AS last_run_id, r.status AS last_run_status, r.started_at AS last_run_started_at,
            r.finished_at AS last_run_finished_at, r.error AS last_run_error
       FROM project_sync_settings s
       LEFT JOIN user_projects p ON p.user_id = s.user_id AND p.project_id = s.project_id COLLATE utf8mb4_general_ci
       LEFT JOIN project_sync_runs r ON r.id = (
              SELECT MAX(r2.id) FROM project_sync_runs r2
               WHERE r2.user_id = s.user_id AND r2.project_id = s.project_id)
      WHERE ${where.join(' AND ')}
      ORDER BY s.project_id ASC LIMIT ${safeLimit(limit, 200)} OFFSET ${safeOffset(offset)}`,
    params
  );
  const list = rows || [];
  const stats = new Map();
  if (list.length) {
    const ids = list.map((r) => r.project_id);
    const grouped = await db.query(
      `SELECT project_id, state, COUNT(*) AS n FROM project_crawl_pages
        WHERE user_id = ? AND project_id IN (${ids.map(() => '?').join(', ')})
        GROUP BY project_id, state`,
      [userId, ...ids]
    );
    for (const g of grouped || []) {
      if (!stats.has(g.project_id)) stats.set(g.project_id, { total: 0, byState: Object.fromEntries(CRAWL_STATES.map((k) => [k, 0])) });
      if (g.state === undefined) continue;
      const st = stats.get(g.project_id);
      const n = Number(g.n) || 0;
      st.byState[g.state] = (st.byState[g.state] || 0) + n;
      st.total += n;
    }
  }
  // Latest source row per (project, source): resume slices are crawl-only, so the last
  // run alone would hide GSC / PageSpeed results for most of a day.
  const latest = await latestSourceRows(userId, list.map((r) => r.project_id), db);
  const bySources = new Map();
  for (const sr of latest) {
    if (!bySources.has(sr.project_id)) bySources.set(sr.project_id, []);
    bySources.get(sr.project_id).push({
      source: sr.source,
      status: sr.status,
      recordsProcessed: Number(sr.records_processed) || 0,
      summary: sr.summary,
      error: sr.error ?? null,
      started_at: sr.started_at,
      finished_at: sr.finished_at
    });
  }
  const frequencies = new Map();
  if (list.length) {
    const ids = list.map((r) => r.project_id);
    const rows = await db.query(
      `SELECT project_id, frequency, custom_interval_minutes FROM ${MODULE_TABLE}
        WHERE user_id = ? AND enabled = 1 AND project_id IN (${ids.map(() => '?').join(', ')})`,
      [userId, ...ids]
    );
    for (const row of rows || []) {
      if (!frequencies.has(row.project_id)) frequencies.set(row.project_id, []);
      frequencies.get(row.project_id).push({ enabled: true, frequency: row.frequency, customIntervalMinutes: row.custom_interval_minutes ?? null });
    }
  }
  return list.map((r) => ({
    modules: frequencies.get(r.project_id) || [],
    last_run_sources: bySources.get(r.project_id) || [],
    ...withIso(r, ['next_run_at', 'last_run_at', 'last_run_started_at', 'last_run_finished_at', 'normal_next_run_at']),
    resume_scope: parseResumeScope(r.resume_scope),
    resuming: parseResumeScope(r.resume_scope).length > 0,
    integrations_enabled: parseJson(r.integrations_enabled, null),
    crawl_stats: stats.get(r.project_id) || { total: 0, byState: Object.fromEntries(CRAWL_STATES.map((k) => [k, 0])) }
  }));
}

/** Number of projects matching the same filters as listOverview (for the pager). */
export async function countOverview(userId, filters = {}, db = defaultDb) {
  const { where, params } = overviewFilter(userId, filters);
  await ready(db);
  const row = await db.queryOne(
    `SELECT COUNT(*) AS n
       FROM project_sync_settings s
       LEFT JOIN project_sync_runs r ON r.id = (
              SELECT MAX(r2.id) FROM project_sync_runs r2
               WHERE r2.user_id = s.user_id AND r2.project_id = s.project_id)
      WHERE ${where.join(' AND ')}`,
    params
  );
  return Number(row?.n) || 0;
}

/**
 * Pause or resume automation. Resume re-saves the settings with enabled=1 (this
 * recomputes next_run_at and clears paused_reason); pause disables, clears
 * next_run_at and records the reason. Scoped by user_id + project_id.
 */
export async function setPaused(userId, projectId, paused, reason = 'Paused by user', db = defaultDb) {
  const existing = await getSyncSettings(userId, projectId, db);
  if (!existing) return { ok: false, errors: ['Project not found'] };
  if (!paused) {
    const saved = await saveSyncSettings(userId, projectId, { ...existing, enabled: true }, db);
    if (!saved.ok) return saved;
    // Resuming gives a clean slate: forget past failures and any half-finished resume chain.
    await db.update(
      `UPDATE project_sync_settings SET consecutive_failures = 0, resume_scope = NULL, normal_next_run_at = NULL, updated_at = ?
        WHERE user_id = ? AND project_id = ?`,
      [toSqlUtc(new Date()), userId, projectId]
    );
    return { ok: true, settings: { ...saved.settings, consecutiveFailures: 0, pausedReason: null, resumeScope: [], normalNextRunAt: null } };
  }
  const saved = await saveSyncSettings(userId, projectId, { ...existing, enabled: false }, db);
  if (!saved.ok && saved.errors?.includes('Project not found')) return saved;
  const why = String(reason || 'Paused by user').slice(0, 255);
  await db.update(
    `UPDATE project_sync_settings SET enabled = 0, next_run_at = NULL, paused_reason = ?, resume_scope = NULL, normal_next_run_at = NULL, updated_at = ?
      WHERE user_id = ? AND project_id = ?`,
    [why, toSqlUtc(new Date()), userId, projectId]
  );
  return { ok: true, settings: { ...(saved.ok ? saved.settings : existing), enabled: false, nextRunAt: null, pausedReason: why } };
}
