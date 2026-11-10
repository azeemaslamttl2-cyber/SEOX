import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSyncTables } from "../functions/_lib/sync-schema.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MYSQL_TABLES = fs.readFileSync(path.join(ROOT, "mysql_tables.sql"), "utf8");

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      return [{}, []];
    },
  };
}

function statementFor(calls, table) {
  return calls.find((c) => new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`).test(c.sql))?.sql;
}

test("ensureSyncTables issues exactly three CREATE TABLE IF NOT EXISTS statements", async () => {
  const pool = fakePool();
  await ensureSyncTables(pool);
  assert.equal(pool.calls.length, 3);
  for (const c of pool.calls) assert.match(c.sql, /^\s*CREATE TABLE IF NOT EXISTS /);
  assert.ok(statementFor(pool.calls, "project_sync_settings"));
  assert.ok(statementFor(pool.calls, "project_sync_runs"));
  assert.ok(statementFor(pool.calls, "project_sync_source_runs"));
});

test("ensureSyncTables is additive only (no DROP or ALTER)", async () => {
  const pool = fakePool();
  await ensureSyncTables(pool);
  for (const c of pool.calls) {
    assert.doesNotMatch(c.sql, /\bDROP\b/i);
    assert.doesNotMatch(c.sql, /\bALTER\b/i);
  }
});

test("ensureSyncTables is a no-op without a pool", async () => {
  await assert.doesNotReject(ensureSyncTables(null));
});

test("project_sync_settings has unique (user_id, project_id) and lease columns", async () => {
  const pool = fakePool();
  await ensureSyncTables(pool);
  const sql = statementFor(pool.calls, "project_sync_settings");
  assert.match(sql, /user_id BIGINT UNSIGNED NOT NULL/);
  assert.match(sql, /project_id VARCHAR\(255\)/);
  assert.match(sql, /UNIQUE KEY \w+ \(user_id, project_id\)/);
  assert.match(sql, /lease_token VARCHAR\(64\) NULL/);
  assert.match(sql, /lease_expires_at DATETIME NULL/);
  assert.match(sql, /KEY \w+ \(next_run_at, enabled\)|KEY \w+ \(enabled, next_run_at\)/);
  assert.doesNotMatch(sql, /REFERENCES\s+user_projects/i);
});

test("project_sync_settings defaults match app defaults (mode incremental, timezone Asia/Karachi) in JS and mysql_tables.sql", async () => {
  const pool = fakePool();
  await ensureSyncTables(pool);
  const js = statementFor(pool.calls, "project_sync_settings");
  assert.match(js, /mode VARCHAR\(20\) NOT NULL DEFAULT 'incremental'/);
  assert.match(js, /timezone VARCHAR\(64\) NOT NULL DEFAULT 'Asia\/Karachi'/);

  const start = MYSQL_TABLES.indexOf("CREATE TABLE IF NOT EXISTS `project_sync_settings`");
  assert.ok(start >= 0, "mysql_tables.sql has project_sync_settings");
  const end = MYSQL_TABLES.indexOf(";", start);
  const block = MYSQL_TABLES.slice(start, end);
  assert.match(block, /`mode`\s+varchar\(20\)[^\n]*DEFAULT 'incremental'/);
  assert.match(block, /`timezone`\s+varchar\(64\)[^\n]*DEFAULT 'Asia\/Karachi'/);
});

test("project_sync_runs indexes (user_id, project_id, started_at) and has no FK to user_projects", async () => {
  const pool = fakePool();
  await ensureSyncTables(pool);
  const sql = statementFor(pool.calls, "project_sync_runs");
  assert.match(sql, /KEY \w+ \(user_id, project_id, started_at\)/);
  assert.match(sql, /summary JSON NULL/);
  assert.doesNotMatch(sql, /REFERENCES\s+user_projects/i);
});

test("project_sync_source_runs cascades from project_sync_runs", async () => {
  const pool = fakePool();
  await ensureSyncTables(pool);
  const sql = statementFor(pool.calls, "project_sync_source_runs");
  assert.match(sql, /run_id BIGINT NOT NULL/);
  assert.match(sql, /FOREIGN KEY \(run_id\) REFERENCES project_sync_runs \(id\) ON DELETE CASCADE/);
  assert.doesNotMatch(sql, /REFERENCES\s+user_projects/i);
});
