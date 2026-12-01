// Scratch-MySQL checks for KD history. Skipped unless PROJECT_DATA_SCRATCH_MYSQL=1; it creates and drops its own
// database `writer_kd_scratch` on a LOCAL server only.
//
//   PROJECT_DATA_SCRATCH_MYSQL=1 node --test functions/_lib/kd-store.mysql.test.js
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import process from "node:process";

const ENABLED = process.env.PROJECT_DATA_SCRATCH_MYSQL === "1";
const DB = "writer_kd_scratch";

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

describe("KD history (scratch MySQL)", { skip: !ENABLED && "set PROJECT_DATA_SCRATCH_MYSQL=1" }, () => {
  let connection;
  let store;
  let mysqlLib;
  const key = { userId: 1, projectId: "p1", articleId: "article_1" };
  const meta = { keyword: "solar", country: "Pakistan" };

  before(async () => {
    const env = loadEnv();
    if (!["127.0.0.1", "localhost"].includes(env.MYSQL_HOST)) throw new Error("scratch test only runs against a local MySQL");
    const { default: mysql } = await import("mysql2/promise");
    connection = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT || 3306), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD });
    await connection.query(`CREATE DATABASE IF NOT EXISTS ${DB}`);
    await connection.query(`DROP TABLE IF EXISTS ${DB}.writer_kd_analyses`);
    mysqlLib = await import("./mysql.js");
    mysqlLib.configureMysqlConnection({ ...env, MYSQL_DATABASE: DB });
    store = await import("./kd-store.js");
  });

  after(async () => {
    await mysqlLib?.getPool().end?.();
    await connection?.query(`DROP DATABASE IF EXISTS ${DB}`);
    await connection?.end();
  });

  it("does not start a second run while one is going, then keeps each result as history", async () => {
    const db = store.defaultDb;
    const [a, b] = await Promise.all([store.startRun(db, key, meta), store.startRun(db, key, meta)]);
    assert.equal(a.id, b.id);
    assert.equal([a, b].filter((r) => r.alreadyRunning).length, 1);
    await store.finishRun(db, a.id, { version: "kd-1", scores: { overall: 44 } });
    const second = await store.startRun(db, key, meta);
    assert.notEqual(second.id, a.id);
    await store.failRun(db, second.id, "boom");
    const runs = await store.listRuns(db, key);
    assert.deepEqual(runs.map((r) => [r.status, r.overall]), [["failed", null], ["done", 44]]);
    assert.equal(runs[1].country, "Pakistan");
    const latest = await store.latestRun(db, key);
    assert.deepEqual([latest.status, latest.error], ["failed", "boom"]);
    assert.equal((await store.getRun(db, key, a.id)).result.scores.overall, 44);
  });

  it("separates users, projects and articles", async () => {
    const db = store.defaultDb;
    const done = (await store.listRuns(db, key)).find((r) => r.status === "done");
    for (const other of [{ ...key, userId: 2 }, { ...key, projectId: "p2" }, { ...key, articleId: "article_2" }]) {
      assert.equal(await store.latestRun(db, other), null);
      assert.equal(await store.getRun(db, other, done.id), null);
    }
    assert.equal(await store.getRun(db, key, "1 OR 1=1"), null);
  });

  it("a run left running by a restart reads as failed and can be restarted", async () => {
    const db = store.defaultDb;
    const other = { ...key, articleId: "article_stale" };
    const run = await store.startRun(db, other, meta);
    await connection.query(`UPDATE ${DB}.writer_kd_analyses SET created_at = created_at - INTERVAL 11 MINUTE WHERE id = ?`, [run.id]);
    const latest = await store.latestRun(db, other);
    assert.equal(latest.status, "failed");
    assert.match(latest.error, /did not finish/);
    assert.equal((await store.startRun(db, other, meta)).alreadyRunning, false);
  });
});
