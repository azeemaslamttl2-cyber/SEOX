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

export { toSqlUtc, fromSqlUtc } from './sync-store.js';
