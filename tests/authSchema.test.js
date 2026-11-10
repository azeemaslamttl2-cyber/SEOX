import test from "node:test";
import assert from "node:assert/strict";
import { ensureProfileColumns, ensurePasskeysTable } from "../functions/_lib/auth-schema.js";

const COLUMNS = ["company_size", "job_role", "referral_source", "newsletter_opt_in", "profile_completed_at"];

function fakePool(existing) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/information_schema\.COLUMNS/i.test(sql)) {
        return [existing.map((name) => ({ COLUMN_NAME: name })), []];
      }
      return [{}, []];
    },
  };
}

test("ensureProfileColumns adds all five columns when missing", async () => {
  const pool = fakePool([]);
  await ensureProfileColumns(pool);
  const alters = pool.calls.filter((c) => /^\s*ALTER TABLE users ADD COLUMN/i.test(c.sql));
  assert.equal(alters.length, 5);
  for (const col of COLUMNS) assert.ok(alters.some((a) => a.sql.includes(col)), col);
  assert.ok(pool.calls.some((c) => /DATABASE\(\)/.test(c.sql)));
});

test("ensureProfileColumns issues no ALTER when all columns exist", async () => {
  const pool = fakePool(COLUMNS);
  await ensureProfileColumns(pool);
  assert.equal(pool.calls.filter((c) => /ALTER TABLE/i.test(c.sql)).length, 0);
});

test("ensureProfileColumns only adds the missing ones", async () => {
  const pool = fakePool(COLUMNS.slice(0, 3));
  await ensureProfileColumns(pool);
  assert.equal(pool.calls.filter((c) => /ALTER TABLE/i.test(c.sql)).length, 2);
});

test("ensurePasskeysTable issues one CREATE TABLE statement", async () => {
  const pool = fakePool([]);
  await ensurePasskeysTable(pool);
  assert.equal(pool.calls.length, 1);
  const sql = pool.calls[0].sql;
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_passkeys/);
  assert.match(sql, /ON DELETE CASCADE/);
  assert.match(sql, /credential_id/);
  assert.match(sql, /user_id BIGINT UNSIGNED NOT NULL/);
});
