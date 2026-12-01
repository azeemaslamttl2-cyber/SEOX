// Real-MySQL checks for per-crawl Localization history. Skipped unless PROJECT_DATA_SCRATCH_MYSQL=1; it then creates and
// drops its own database `localization_scratch` on a LOCAL server only.
//
//   PROJECT_DATA_SCRATCH_MYSQL=1 node --test functions/_lib/localization-history.mysql.test.js
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import process from "node:process";
import { summarizeLocalization, compactLocalizationPages } from "../../src/lib/localizationReport.js";

const ENABLED = process.env.PROJECT_DATA_SCRATCH_MYSQL === "1";
const DB = "localization_scratch";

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

const page = (i, audit, status = 200) => ({ url: `https://one.example.com/p${i}`, status, contentType: "text/html", audit });
const full = { htmlLang: "en", hreflangs: [{ lang: "en", url: "https://one.example.com/" }, { lang: "ur", url: "https://one.example.com/ur" }] };
const rows = [page(1, full), page(2, { htmlLang: "", hreflangs: [] }), page(3, {}, 404), { url: "https://one.example.com/a.png", status: 200, contentType: "image/png" }];
const crawl = (day, latestUrls = rows, status = "complete") => ({
  status,
  stats: { startedAt: `2026-11-${day}T09:00:00.000Z`, finishedAt: `2026-11-${day}T10:00:00.000Z`, crawledCount: latestUrls.length, latestUrls },
});

describe("localization figures", () => {
  it("are the same for a saved crawl as for the live rows", () => {
    assert.deepEqual(summarizeLocalization(compactLocalizationPages(rows)), summarizeLocalization(rows.slice(0, 3)));
  });
});

describe("localization history (scratch MySQL)", { skip: !ENABLED && "set PROJECT_DATA_SCRATCH_MYSQL=1" }, () => {
  let connection;
  let history;
  let mysqlLib;

  before(async () => {
    const env = loadEnv();
    if (!["127.0.0.1", "localhost"].includes(env.MYSQL_HOST)) throw new Error("scratch test only runs against a local MySQL");
    const { default: mysql } = await import("mysql2/promise");
    connection = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT || 3306), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD });
    await connection.query(`CREATE DATABASE IF NOT EXISTS ${DB}`);
    await connection.query(`USE ${DB}`);
    await connection.query("DROP TABLE IF EXISTS user_projects, auditor_localization_snapshots");
    await connection.query(`CREATE TABLE user_projects (id bigint unsigned NOT NULL AUTO_INCREMENT, user_id bigint unsigned NOT NULL,
      project_id varchar(255) NOT NULL, full_url varchar(500) NOT NULL DEFAULT '', project_data json DEFAULT NULL, PRIMARY KEY (id))`);
    // p2 has a crawl finished before the history table existed, without language data; p3's crawl never finished.
    await connection.query("INSERT INTO user_projects (user_id, project_id, full_url, project_data) VALUES (1,'p1','https://one.example.com',NULL), (1,'p2','https://two.example.com',CAST(? AS JSON)), (1,'p3','https://three.example.com',CAST(? AS JSON))",
      [JSON.stringify({ crawlState: crawl("01", [page(1, { titleText: "t" })]) }), JSON.stringify({ crawlState: crawl("02", rows, "crawling") })]);
    mysqlLib = await import("./mysql.js");
    mysqlLib.configureMysqlConnection({ ...env, MYSQL_DATABASE: DB });
    history = await import("./localization-history.js");
  });

  after(async () => {
    await mysqlLib?.getPool().end?.();
    await connection?.query(`DROP DATABASE IF EXISTS ${DB}`);
    await connection?.end();
  });

  it("keeps every completed crawl separately, newest first", async () => {
    assert.equal(await history.recordCrawl(1, "p1", crawl("10")), true);
    assert.equal(await history.recordCrawl(1, "p1", crawl("20", [page(9, full)])), true);
    const list = await history.listCrawls(1, "p1");
    assert.deepEqual(list.map((c) => c.crawledAt), ["2026-11-20T10:00:00Z", "2026-11-10T10:00:00Z"]);
    assert.deepEqual([list[1].crawledCount, list[1].htmlPages, list[1].dataStatus, list[1].projectUrl], [4, 3, "complete", "https://one.example.com"]);
    const older = await history.loadCrawl(1, "p1", list[1].id);
    assert.equal(older.pages.length, 3);
    assert.deepEqual(summarizeLocalization(older.pages), summarizeLocalization(rows.slice(0, 3)));
    assert.equal((await history.loadCrawl(1, "p1", list[0].id)).pages[0].url, "https://one.example.com/p9");
  });

  it("does not duplicate a re-saved crawl, nor let a smaller copy replace it", async () => {
    await history.recordCrawl(1, "p1", crawl("10"));
    await history.recordCrawl(1, "p1", crawl("10", [page(1, full)]));
    const list = await history.listCrawls(1, "p1");
    assert.equal(list.length, 2);
    assert.equal(list[1].htmlPages, 3);
  });

  it("ignores unfinished, failed and empty crawls", async () => {
    for (const state of [crawl("25", rows, "crawling"), crawl("25", rows, "failed"), crawl("25", []), { status: "complete", stats: { latestUrls: rows } }, null]) {
      assert.equal(await history.recordCrawl(1, "p1", state), false);
    }
    assert.deepEqual(await history.listCrawls(1, "p3"), []);
  });

  it("records the already saved completed crawl once, marked as having no language data", async () => {
    assert.equal((await history.listCrawls(1, "p2"))[0].dataStatus, "none");
    assert.equal((await history.listCrawls(1, "p2")).length, 1);
  });

  it("separates projects and users, and rejects unknown crawl ids", async () => {
    const [first] = await history.listCrawls(1, "p1");
    for (const args of [[1, "p2", first.id], [2, "p1", first.id], [1, "p1", "999999"], [1, "p1", "1 OR 1=1"]]) {
      await assert.rejects(() => history.loadCrawl(...args), { status: 404 });
    }
    assert.deepEqual(await history.listCrawls(2, "p1"), []);
  });
});
