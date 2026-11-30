/**
 * DB helpers for AI Content Studio. Every Studio module takes an optional `db`
 * ({ query, queryOne, insert, update }) so tests can inject a fake; `ready(db)` lazily ensures the
 * studio_* tables once per process (memoised, reset on failure) and is a no-op for injected fakes.
 */
import * as mysql from './mysql.js';
import { ensureStudioTables } from './studio-schema.js';

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params)
};

let schemaPromise = null;
let poolOverride = null;

export function __resetStudioSchemaMemoForTests() {
  schemaPromise = null;
}

/** Test hook: inject a fake pool for the default-db ensure path (pass null to clear). */
export function __setStudioPoolForTests(pool) {
  poolOverride = pool;
}

export async function ready(db) {
  if (db !== defaultDb) return;
  if (!schemaPromise) {
    schemaPromise = Promise.resolve().then(() => ensureStudioTables(poolOverride || mysql.getPool()));
    schemaPromise.catch(() => { schemaPromise = null; });
  }
  try {
    await schemaPromise;
  } catch (err) {
    schemaPromise = null;
    console.error('[studio-store] ensureStudioTables failed:', err?.message || err);
  }
}

import { fromSqlUtc } from './sync-store.js';
export { toSqlUtc, fromSqlUtc } from './sync-store.js';

/** DATETIME (stored as UTC wall-clock) -> ISO string. mysql2 Dates are local-time; fromSqlUtc reads local components as UTC. */
export function isoFromSql(value) {
  const d = value == null || value === '' ? null : fromSqlUtc(value);
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

/** DATE column -> 'YYYY-MM-DD'. mysql2 builds DATE as a local-midnight Date, so use LOCAL components (never toISOString). */
export function dateOnlyFromSql(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const p = (n) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

