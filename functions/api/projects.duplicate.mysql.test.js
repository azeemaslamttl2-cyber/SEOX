// Real-MySQL checks for the Duplicate Checker load/save paths. Skipped unless PROJECT_DATA_SCRATCH_MYSQL=1; it then
// creates and drops its own database `proj_dup_scratch` on a LOCAL server only.
//
//   PROJECT_DATA_SCRATCH_MYSQL=1 node --test functions/api/projects.duplicate.mysql.test.js
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import process from "node:process";

const ENABLED = process.env.PROJECT_DATA_SCRATCH_MYSQL === "1";
const DB = "proj_dup_scratch";

function loadEnv() {
  const env = { ...process.env };
  for (const file of [".env.local", ".env"]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = /^\s*(MYSQL_[A-Z_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match && env[match[1]] === undefined) env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
  return env;
}

const page = (i) => ({ url: `https://one.example.com/p${i}`, title: "T", matchPercent: 10, matches: [{ text: "m" }], rawHtml: "<html>".repeat(2000), text: "words ".repeat(200) });
const completed = (syncedAt) => ({ status: "completed", syncedAt, scannedAt: syncedAt, summary: { pagesScanned: 3 }, duplicatePages: [page(1), page(2), page(3)], skippedPages: [] });

describe("duplicate result load and save (scratch MySQL)", { skip: !ENABLED && "set PROJECT_DATA_SCRATCH_MYSQL=1" }, () => {
  let connection;
  let api;
  let mysqlLib;
  const one = async (sql) => (await connection.query(sql))[0][0];
  const mirror = () => one("SELECT JSON_EXTRACT(project_data, '$.duplicate') AS d, JSON_EXTRACT(project_data, '$.keep') AS k FROM user_projects WHERE project_id = 'p1'");

  before(async () => {
    const env = loadEnv();
    if (!["127.0.0.1", "localhost"].includes(env.MYSQL_HOST)) throw new Error("scratch test only runs against a local MySQL");
    const { default: mysql } = await import("mysql2/promise");
    connection = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT || 3306), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD });
    await connection.query(`CREATE DATABASE IF NOT EXISTS ${DB}`);
    await connection.query(`USE ${DB}`);
    await connection.query("DROP TABLE IF EXISTS user_projects, tool_results");
    await connection.query(`CREATE TABLE user_projects (
      id bigint unsigned NOT NULL AUTO_INCREMENT, user_id bigint unsigned NOT NULL, project_id varchar(255) NOT NULL,
      project_name varchar(255) NOT NULL DEFAULT '', domain varchar(255) NOT NULL DEFAULT '', full_url varchar(500) NOT NULL DEFAULT '',
      owner_uid varchar(255) DEFAULT NULL, owner_email varchar(255) DEFAULT NULL, project_data json DEFAULT NULL,
      created_at datetime NOT NULL, updated_at datetime NOT NULL, PRIMARY KEY (id), UNIQUE KEY uq_user_project (user_id, project_id))`);
    await connection.query(`CREATE TABLE tool_results (
      id bigint unsigned NOT NULL AUTO_INCREMENT, user_id bigint unsigned NOT NULL, project_id varchar(255) NOT NULL,
      tool_key varchar(100) NOT NULL, project_url varchar(500) DEFAULT NULL, result json DEFAULT NULL,
      created_at datetime NOT NULL, updated_at datetime NOT NULL, PRIMARY KEY (id), UNIQUE KEY uq (user_id, project_id, tool_key))`);
    await connection.query("INSERT INTO user_projects (user_id, project_id, owner_uid, project_data, created_at, updated_at) VALUES (1, 'p1', '1', JSON_OBJECT('keep', 7), NOW(), NOW())");
    // A row written by an older build, crawl source included.
    await connection.query("INSERT INTO tool_results (user_id, project_id, tool_key, project_url, result, created_at, updated_at) VALUES (1, 'p1', 'duplicate', 'https://one.example.com', CAST(? AS JSON), NOW(), NOW())", [JSON.stringify(completed("2026-11-01T00:00:00.000Z"))]);
    mysqlLib = await import("../_lib/mysql.js");
    mysqlLib.configureMysqlConnection({ ...env, MYSQL_DATABASE: DB });
    api = await import("./projects.js");
  });

  after(async () => {
    await mysqlLib?.getPool().end?.();
    await connection?.query(`DROP DATABASE IF EXISTS ${DB}`);
    await connection?.end();
  });

  it("serves an old row without crawl source and leaves that row untouched", async () => {
    const loaded = await api.loadToolResult(1, "p1", "duplicate");
    assert.equal(loaded.result.duplicatePages.length, 3);
    assert.equal(loaded.result.duplicatePages[0].rawHtml, undefined);
    assert.equal(loaded.result.duplicatePages[0].text, undefined);
    assert.deepEqual(loaded.result.duplicatePages[0].matches, [{ text: "m" }]);
    assert.ok(loaded.version);
    const row = await one("SELECT JSON_CONTAINS_PATH(result, 'one', '$.duplicatePages[0].rawHtml') AS has FROM tool_results");
    assert.equal(row.has, 1);
    const copy = await mirror();
    assert.equal(copy.d.duplicatePages[0].rawHtml, undefined);
    assert.equal(copy.k, 7, "other project data is preserved");
  });

  it("does not rewrite an unchanged project_data copy", async () => {
    await connection.query("UPDATE user_projects SET project_data = JSON_SET(project_data, '$.duplicate.marker', 1) WHERE project_id = 'p1'");
    await api.loadToolResult(1, "p1", "duplicate");
    assert.equal((await mirror()).d.marker, 1);
  });

  it("answers notModified for the version the browser holds, and sends data otherwise", async () => {
    const first = await api.loadToolResult(1, "p1", "duplicate");
    const again = await api.loadToolResult(1, "p1", "duplicate", { knownVersion: first.version });
    assert.deepEqual(again, { result: null, notModified: true, version: first.version });
    assert.equal((await api.loadToolResult(1, "p1", "duplicate", { knownVersion: "1" })).result.duplicatePages.length, 3);
    assert.equal(await api.loadToolResult(2, "p1", "duplicate", { knownVersion: first.version }), null, "another user gets nothing");
  });

  it("saves compactly into the one existing row, and a bare failed scan cannot replace it", async () => {
    const data = (result) => ({ project_url: "https://one.example.com", result, updated_at: "x", owner_uid: "1" });
    await api.saveToolResult(1, "p1", "duplicate", data(completed("2026-12-01T00:00:00.000Z")));
    const row = await one("SELECT COUNT(*) AS n, MAX(JSON_CONTAINS_PATH(result, 'one', '$.duplicatePages[0].rawHtml')) AS has FROM tool_results");
    assert.deepEqual([Number(row.n), Number(row.has)], [1, 0]);
    assert.equal((await mirror()).d.syncedAt, "2026-12-01T00:00:00.000Z");

    const failed = await api.saveToolResult(1, "p1", "duplicate", data({ status: "failed", duplicatePages: [], error: "boom" }));
    assert.equal(failed.ignored, true);
    assert.equal((await api.loadToolResult(1, "p1", "duplicate")).result.status, "completed");
  });
});
