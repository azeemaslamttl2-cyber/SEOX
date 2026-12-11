// Brand Radar persistence: saved DataForSEO answers, the provider's current state, and a collection log.
// Additive tables only. Successful answers are kept; a failure or an empty answer never overwrites them.
import { createHash } from "node:crypto";
import * as mysql from "./mysql.js";
import { toSqlUtc, fromSqlUtc } from "./sync-store.js";

export const PROVIDER = "dataforseo";
// An answer this young is served from the database instead of paying for the same request again.
export const FRESH_MS = 6 * 60 * 60 * 1000;
// Temporary failures (rate limit, timeout, endpoint) wait this long before the next paid attempt.
export const RETRY_BACKOFF_MS = 5 * 60 * 1000;

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params),
};

const schema = new WeakMap();
export function ready(db) {
  if (!schema.has(db)) {
    const make = async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS brand_radar_snapshots (
        cache_key char(40) NOT NULL,
        action varchar(60) NOT NULL,
        platform varchar(30) DEFAULT NULL,
        brand varchar(255) DEFAULT NULL,
        request_json text,
        response_json mediumtext,
        cost decimal(12,5) NOT NULL DEFAULT 0,
        result_count int NOT NULL DEFAULT 0,
        collected_at datetime NOT NULL,
        PRIMARY KEY (cache_key)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      // Additive: which project last collected the answer. Existing rows keep NULL; the cache key is unchanged.
      const hasProject = await db.queryOne(
        "SELECT 1 AS present FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'brand_radar_snapshots' AND COLUMN_NAME = 'project_id'",
      );
      if (!hasProject) await db.query("ALTER TABLE brand_radar_snapshots ADD COLUMN project_id varchar(64) DEFAULT NULL");
      await db.query(`CREATE TABLE IF NOT EXISTS brand_radar_provider_state (
        provider varchar(30) NOT NULL,
        state varchar(20) NOT NULL DEFAULT 'unknown',
        error_kind varchar(30) DEFAULT NULL,
        error_code varchar(60) DEFAULT NULL,
        error_message text,
        provider_status_code int DEFAULT NULL,
        provider_message varchar(500) DEFAULT NULL,
        suspended tinyint(1) NOT NULL DEFAULT 0,
        next_retry_at datetime DEFAULT NULL,
        last_success_at datetime DEFAULT NULL,
        last_attempt_at datetime DEFAULT NULL,
        last_failure_at datetime DEFAULT NULL,
        balance decimal(14,4) DEFAULT NULL,
        balance_checked_at datetime DEFAULT NULL,
        PRIMARY KEY (provider)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      await db.query(`CREATE TABLE IF NOT EXISTS brand_radar_collection_log (
        id bigint NOT NULL AUTO_INCREMENT,
        action varchar(60) NOT NULL,
        cache_key char(40) DEFAULT NULL,
        outcome varchar(20) NOT NULL,
        error_kind varchar(30) DEFAULT NULL,
        error_code varchar(60) DEFAULT NULL,
        provider_status_code int DEFAULT NULL,
        provider_message varchar(500) DEFAULT NULL,
        http_status int DEFAULT NULL,
        cost decimal(12,5) NOT NULL DEFAULT 0,
        created_at datetime NOT NULL,
        PRIMARY KEY (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    };
    const created = make();
    created.catch(() => schema.delete(db));
    schema.set(db, created);
  }
  return schema.get(db);
}

const iso = (value) => (value ? new Date(fromSqlUtc(value)).toISOString() : null);

/** The same question always maps to the same key, so identical requests share one saved answer. */
export function cacheKeyFor(action, request) {
  const stable = {
    action,
    brand: String(request.brand || "").trim().toLowerCase(),
    domain: String(request.domain || "").trim().toLowerCase(),
    competitors: (request.competitors || []).map((item) => String(item).trim().toLowerCase()).filter(Boolean).sort(),
    targets: (request.targets || []).map((item) => `${String(item?.name || "").toLowerCase()}|${String(item?.domain || "").toLowerCase()}`),
    keywords: (request.keywords || []).map((item) => String(item).toLowerCase()),
    keyword: String(request.keyword || "").toLowerCase(),
    platform: request.platform || "",
    platforms: request.platforms || "",
    scope: request.scope || "",
    location_code: Number(request.location_code || 0),
    language_code: request.language_code || "",
    limit: Number(request.limit || 0),
    offset: Number(request.offset || 0),
    filters: request.filters || null,
    order_by: request.order_by || null,
  };
  return createHash("sha1").update(JSON.stringify(stable)).digest("hex");
}

export async function getSnapshot(db, cacheKey) {
  await ready(db);
  const row = await db.queryOne("SELECT response_json, collected_at, cost, result_count FROM brand_radar_snapshots WHERE cache_key = ?", [cacheKey]);
  if (!row) return null;
  let body = null;
  try { body = JSON.parse(row.response_json); } catch { return null; }
  return { body, collectedAt: iso(row.collected_at), cost: Number(row.cost || 0), resultCount: Number(row.result_count || 0) };
}

export async function saveSnapshot(db, { cacheKey, action, request, body, cost = 0, resultCount = 0, now = new Date(), projectId = null }) {
  await ready(db);
  await db.query(
    `INSERT INTO brand_radar_snapshots (cache_key, action, platform, brand, request_json, response_json, cost, result_count, collected_at, project_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE project_id = COALESCE(VALUES(project_id), project_id), response_json = VALUES(response_json), request_json = VALUES(request_json), cost = VALUES(cost), result_count = VALUES(result_count), collected_at = VALUES(collected_at)`,
    [cacheKey, action, String(request.platform || "").slice(0, 30) || null, String(request.brand || "").slice(0, 255) || null, JSON.stringify(request).slice(0, 60000), JSON.stringify(body), cost, resultCount, toSqlUtc(now), projectId ? String(projectId).slice(0, 64) : null],
  );
}

export async function getState(db) {
  await ready(db);
  const row = await db.queryOne("SELECT * FROM brand_radar_provider_state WHERE provider = ?", [PROVIDER]);
  return toState(row);
}

function toState(row) {
  if (!row) {
    return { provider: PROVIDER, state: "unknown", suspended: false, errorKind: null, errorCode: null, errorMessage: null, providerStatusCode: null, providerMessage: null, nextRetryAt: null, lastSuccessAt: null, lastAttemptAt: null, lastFailureAt: null, balance: null, balanceCheckedAt: null };
  }
  return {
    provider: row.provider,
    state: row.state,
    suspended: Boolean(row.suspended),
    errorKind: row.error_kind || null,
    errorCode: row.error_code || null,
    errorMessage: row.error_message || null,
    providerStatusCode: row.provider_status_code ?? null,
    providerMessage: row.provider_message || null,
    nextRetryAt: iso(row.next_retry_at),
    lastSuccessAt: iso(row.last_success_at),
    lastAttemptAt: iso(row.last_attempt_at),
    lastFailureAt: iso(row.last_failure_at),
    balance: row.balance === null || row.balance === undefined ? null : Number(row.balance),
    balanceCheckedAt: iso(row.balance_checked_at),
  };
}

async function upsertState(db, fields) {
  await ready(db);
  const columns = Object.keys(fields);
  const sql = `INSERT INTO brand_radar_provider_state (provider, ${columns.join(", ")}) VALUES (?, ${columns.map(() => "?").join(", ")})
    ON DUPLICATE KEY UPDATE ${columns.map((c) => `${c} = VALUES(${c})`).join(", ")}`;
  await db.query(sql, [PROVIDER, ...columns.map((c) => fields[c])]);
}

export function recordSuccess(db, now = new Date()) {
  const at = toSqlUtc(now);
  return upsertState(db, {
    state: "ok", error_kind: null, error_code: null, error_message: null, provider_status_code: null, provider_message: null,
    suspended: 0, next_retry_at: null, last_success_at: at, last_attempt_at: at,
  });
}

export function recordFailure(db, failure, now = new Date()) {
  const at = toSqlUtc(now);
  const next = failure.suspend ? null : failure.retryable ? toSqlUtc(new Date(now.getTime() + RETRY_BACKOFF_MS)) : null;
  return upsertState(db, {
    state: failure.suspend ? "suspended" : "error",
    error_kind: failure.kind, error_code: failure.code, error_message: failure.message,
    provider_status_code: failure.providerStatusCode, provider_message: failure.providerMessage || null,
    suspended: failure.suspend ? 1 : 0, next_retry_at: next, last_attempt_at: at, last_failure_at: at,
  });
}

/** A person asked to try again: lift the suspension so the next request reaches DataForSEO. */
export function clearSuspension(db) {
  return upsertState(db, { suspended: 0, state: "unknown", next_retry_at: null });
}

export function recordBalance(db, balance, now = new Date()) {
  return upsertState(db, { balance, balance_checked_at: toSqlUtc(now) });
}

export async function logCollection(db, entry, now = new Date()) {
  await ready(db);
  await db.insert(
    `INSERT INTO brand_radar_collection_log (action, cache_key, outcome, error_kind, error_code, provider_status_code, provider_message, http_status, cost, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [String(entry.action).slice(0, 60), entry.cacheKey || null, entry.outcome, entry.errorKind || null, entry.errorCode || null, entry.providerStatusCode ?? null, entry.providerMessage ? String(entry.providerMessage).slice(0, 500) : null, entry.httpStatus ?? null, Number(entry.cost || 0), toSqlUtc(now)],
  );
}

export async function recentLog(db, limit = 15) {
  await ready(db);
  // LIMIT is interpolated, not bound: prepared statements reject a numeric LIMIT parameter. The value is clamped to an integer.
  const size = Math.max(1, Math.min(Math.trunc(Number(limit)) || 15, 50));
  const rows = await db.query(
    `SELECT id, action, outcome, error_kind, error_code, provider_status_code, provider_message, http_status, cost, created_at FROM brand_radar_collection_log ORDER BY id DESC LIMIT ${size}`,
  );
  return rows.map((row) => ({
    id: Number(row.id), action: row.action, outcome: row.outcome, errorKind: row.error_kind, errorCode: row.error_code,
    providerStatusCode: row.provider_status_code, providerMessage: row.provider_message, httpStatus: row.http_status,
    cost: Number(row.cost || 0), at: iso(row.created_at),
  }));
}

/** True while paid requests must not be sent: credits/credentials need a person, temporary failures need the back-off to pass. */
export function shouldHold(state, now = new Date()) {
  if (state.suspended) return true;
  if (state.state === "error" && state.nextRetryAt && new Date(state.nextRetryAt).getTime() > now.getTime()) return true;
  return false;
}
