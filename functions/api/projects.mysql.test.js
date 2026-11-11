// Real-MySQL checks for the project list size guard and the save paths.
//
// Skipped unless PROJECT_DATA_SCRATCH_MYSQL=1. It then uses a throw-away
// database named `proj_list_scratch` on a LOCAL server only (MYSQL_* from the
// environment or .env.local/.env), creates its own tables there and drops the
// database at the end. It never touches any other database.
//
//   PROJECT_DATA_SCRATCH_MYSQL=1 node --test functions/api/projects.mysql.test.js
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import process from "node:process";

const ENABLED = process.env.PROJECT_DATA_SCRATCH_MYSQL === "1";
const DB = "proj_list_scratch";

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

function row(i, outlinks) {
  return {
    id: `r${i}`, url: `https://example.com/p${i}`, time: "2026-10-01T00:00:00.000Z", status: 200, loadTime: 50,
    sizeKb: 9, contentType: "text/html",
    outlinks: Array.from({ length: outlinks }, (_, j) => ({ url: `https://example.com/o${j}`, anchor: `anchor ${j}` })),
  };
}
const crawl = (rows, outlinks) => ({
  status: "complete",
  stats: { crawledCount: rows, byStatus: { "2xx": rows }, auditIssues: {}, latestUrls: Array.from({ length: rows }, (_, i) => row(i, outlinks)) },
});
const keywords = (n) => ({ kind: "new", currentRows: Array.from({ length: n }, (_, i) => ({ keys: [`keyword number ${i}`], clicks: i })) });
const w3 = { results: [{ url: "https://example.com/", errors: 2 }] };

const SEED = {
  crawlState: crawl(1500, 60),
  auditor: { status: "complete", stats: crawl(1500, 60).stats, totalUrls: 1500 },
  "new-keywords": keywords(8000),
  gsc: { status: "complete", metrics: { clicks: 3 }, fetchedAt: "2026-10-01" },
  schedule: "weekly",
  w3_validation: w3,
  "w3c-validation": w3,
  toolResults: { legacy: true },
};

describe("project_data list shaping and save safety (scratch MySQL)", { skip: !ENABLED && "set PROJECT_DATA_SCRATCH_MYSQL=1" }, () => {
  let connection;
  let api;
  let guard;
  let mysqlLib;

  const stored = async () => {
    const [rows] = await connection.query(`SELECT project_data FROM user_projects WHERE project_id = 'p1'`);
    return rows[0].project_data;
  };
  const listProject = async () => (await api.loadProjects(1)).projects.find((item) => item.id === "p1");

  before(async () => {
    const env = loadEnv();
    if (!["127.0.0.1", "localhost"].includes(env.MYSQL_HOST)) throw new Error("scratch test only runs against a local MySQL");
    const { default: mysql } = await import("mysql2/promise");
    connection = await mysql.createConnection({
      host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT || 3306), user: env.MYSQL_USER, password: env.MYSQL_PASSWORD,
    });
    await connection.query(`CREATE DATABASE IF NOT EXISTS ${DB}`);
    await connection.query(`USE ${DB}`);
    await connection.query(`DROP TABLE IF EXISTS user_projects`);
    await connection.query(`DROP TABLE IF EXISTS tool_results`);
    await connection.query(`CREATE TABLE user_projects (
      id bigint unsigned NOT NULL AUTO_INCREMENT, user_id bigint unsigned NOT NULL, project_id varchar(255) NOT NULL,
      project_name varchar(255) NOT NULL, domain varchar(255) NOT NULL, full_url varchar(500) NOT NULL,
      protocol varchar(50) DEFAULT 'https-http', scope varchar(50) DEFAULT 'subdomains', folder varchar(255) DEFAULT 'none',
      schedule varchar(50) DEFAULT 'weekly', user_agent varchar(100) DEFAULT 'seox-desktop', url_limit bigint DEFAULT '10000',
      total_urls bigint DEFAULT '0', compare_to date DEFAULT NULL, crawled_on date DEFAULT NULL, render_js tinyint(1) DEFAULT '0',
      respect_robots tinyint(1) DEFAULT '1', notify_email tinyint(1) DEFAULT '1', owner varchar(255) DEFAULT NULL,
      owner_email varchar(255) DEFAULT NULL, owner_uid varchar(255) DEFAULT NULL, project_data json DEFAULT NULL,
      selected_project_id varchar(255) DEFAULT NULL, deleted_project_ids json DEFAULT NULL,
      created_at datetime NOT NULL, updated_at datetime NOT NULL,
      PRIMARY KEY (id), UNIQUE KEY uq_user_project (user_id, project_id)
    )`);
    await connection.query(`CREATE TABLE tool_results (
      id bigint unsigned NOT NULL AUTO_INCREMENT, user_id bigint unsigned NOT NULL, project_id varchar(255) NOT NULL,
      tool_key varchar(100) NOT NULL, project_url varchar(500) DEFAULT NULL, result json DEFAULT NULL,
      created_at datetime NOT NULL, updated_at datetime NOT NULL, PRIMARY KEY (id), UNIQUE KEY uq (user_id, project_id, tool_key)
    )`);
    await connection.query(
      `INSERT INTO user_projects (user_id, project_id, project_name, domain, full_url, owner_uid, project_data, deleted_project_ids, created_at, updated_at)
       VALUES (1, 'p1', 'One', 'one.example.com', 'https://one.example.com', '1', CAST(? AS JSON), JSON_ARRAY(), NOW(), NOW()),
              (1, 'p2', 'Two', 'two.example.com', 'https://two.example.com', '1', JSON_OBJECT('gsc', JSON_OBJECT('a', 1)), JSON_ARRAY(), NOW() - INTERVAL 1 DAY, NOW())`,
      [JSON.stringify(SEED)]
    );

    mysqlLib = await import("../_lib/mysql.js");
    mysqlLib.configureMysqlConnection({ ...env, MYSQL_DATABASE: DB });
    // Prod-like session: 256 KB sort buffer, ONLY_FULL_GROUP_BY.
    mysqlLib.getPool().pool.on("connection", (conn) => {
      conn.query("SET SESSION sort_buffer_size = 262144, SESSION sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES'");
    });
    api = await import("./projects.js");
    guard = await import("../_lib/project-data-guard.js");
  });

  after(async () => {
    await mysqlLib?.getPool()?.end().catch(() => {});
    if (connection) {
      await connection.query(`DROP DATABASE IF EXISTS ${DB}`);
      await connection.end();
    }
  });

  it("list omits large keys, lightens crawl keys, keeps small keys, and matches the Node shaping", async () => {
    const project = await listProject();
    assert.deepEqual(Object.keys(project.project_data_omitted).sort(), ["auditor", "crawlState", "new-keywords"]);
    assert.ok(project.project_data_omitted_total > 1024 * 1024);
    assert.equal(project.project_data["new-keywords"], undefined);
    assert.deepEqual(project.project_data.gsc, SEED.gsc);
    assert.equal(project.project_data.crawlState.stats.latestUrls.length, guard.LIGHT_LATEST_URLS);
    assert.equal(project.project_data.crawlState.stats.latestUrlsTotal, 1500);
    assert.equal(project.project_data.crawlState.stats.latestUrls[0].outlinks, 60);
    assert.ok(Buffer.byteLength(JSON.stringify(project)) < 256 * 1024);

    const node = guard.shapeProjectDataForList(await stored());
    assert.deepEqual(Object.keys(project.project_data).sort(), Object.keys(node.projectData).sort());
    assert.deepEqual(project.project_data.crawlState, node.projectData.crawlState);
    assert.deepEqual(project.project_data.auditor, node.projectData.auditor);
    assert.deepEqual(await listProject(), project, "deterministic");

    const other = (await api.loadProjects(1)).projects.find((item) => item.id === "p2");
    assert.deepEqual(other.project_data_omitted, {});
    assert.deepEqual(other.project_data, { gsc: { a: 1 } });
  });

  it("saving the list copy back (select, flush, merge) never shrinks stored data", async () => {
    const before = await stored();
    const project = await listProject();
    await api.saveProjectWithMeta(project, 1, { selectedProjectId: "p1", deletedProjectIds: [] });
    await api.saveProjectData(1, { projectId: "p1", key: "crawlState", value: project.project_data.crawlState });
    await api.saveProjectData(1, {
      projectId: "p1",
      key: "auditor",
      value: { status: "complete", stats: project.project_data.crawlState.stats, totalUrls: 1500, updatedAt: "2026-11-11" },
    });
    await api.saveProjectData(1, { projectId: "p1", projectData: { crawlState: project.project_data.crawlState } });
    await api.saveProjectWithMeta({ ...project, project_data: {} }, 1, { selectedProjectId: "p1", deletedProjectIds: [] });

    const after = await stored();
    assert.deepEqual(after.crawlState.stats.latestUrls, before.crawlState.stats.latestUrls, "full crawl rows kept");
    assert.deepEqual(after.auditor.stats.latestUrls, before.auditor.stats.latestUrls);
    assert.deepEqual(after["new-keywords"], before["new-keywords"], "omitted key untouched");
    assert.deepEqual(after.w3_validation, before.w3_validation);
    assert.deepEqual(after.toolResults, before.toolResults);
    assert.equal(after.auditor.updatedAt, "2026-11-11", "non-list fields of a light write are applied");
    assert.equal(after.auditor.totalUrls, 1500);
    assert.ok(!JSON.stringify(after).includes("latestUrlsTruncated"), "light flags are never stored");
    assert.ok(!JSON.stringify(after).includes("latestUrlsTotal"));
  });

  it("projectDataKey returns the complete stored value", async () => {
    const before = await stored();
    const full = await api.loadProjectDataKey(1, "p1", "crawlState");
    assert.equal(full.exists, true);
    assert.deepEqual(full.value, before.crawlState);
    assert.deepEqual((await api.loadProjectDataKey(1, "p1", "new-keywords")).value, before["new-keywords"]);
    assert.deepEqual(await api.loadProjectDataKey(1, "p1", "missing"), { key: "missing", exists: false, value: null });
    await assert.rejects(api.loadProjectDataKey(2, "p1", "gsc"), (error) => error.status === 404);
  });

  it("a new crawl save is capped at 500 rows with outlinks counted; other keys untouched", async () => {
    const before = await stored();
    await api.saveProjectData(1, { projectId: "p1", key: "crawlState", value: crawl(800, 5) });
    const after = await stored();
    assert.equal(after.crawlState.stats.latestUrls.length, 500);
    assert.equal(after.crawlState.stats.latestUrls[0].outlinks, 5);
    assert.equal(after.crawlState.stats.crawledCount, 800);
    assert.deepEqual(after.auditor, before.auditor);
    assert.deepEqual(after["new-keywords"], before["new-keywords"]);
  });

  it("a key write on a NULL project_data starts a fresh object", async () => {
    await connection.query(
      `INSERT INTO user_projects (user_id, project_id, project_name, domain, full_url, owner_uid, project_data, created_at, updated_at)
       VALUES (1, 'p3', 'Three', 'three.example.com', 'https://three.example.com', '1', NULL, NOW() - INTERVAL 2 DAY, NOW())`
    );
    await api.saveProjectData(1, { projectId: "p3", key: "onPageAnalysis", value: { pagePath: "/" } });
    await api.saveProjectData(1, { projectId: "p3", key: "gsc", value: { a: 2 } });
    const [rows] = await connection.query(`SELECT project_data FROM user_projects WHERE project_id = 'p3'`);
    assert.deepEqual(rows[0].project_data, { onPageAnalysis: { pagePath: "/" }, gsc: { a: 2 } });
  });

  it("saveToolResult writes one key, drops legacy copies, and ignores light crawl copies", async () => {
    const before = await stored();
    const report = { results: [{ url: "https://example.com/", errors: 0 }] };
    await api.saveToolResult(1, "p1", "w3c-validation", { project_url: "https://one.example.com", result: report, updated_at: "now" });
    let after = await stored();
    assert.deepEqual(after["w3c-validation"], report);
    assert.equal(after.w3_validation, undefined);
    assert.equal(after.toolResults, undefined);
    assert.deepEqual(after.crawlState, before.crawlState);

    const light = (await listProject()).project_data.auditor;
    const result = await api.saveToolResult(1, "p1", "auditor", { project_url: "", result: light, updated_at: "now" });
    assert.equal(result.ignored, true);
    after = await stored();
    assert.deepEqual(after.auditor, before.auditor);
    const [rows] = await connection.query(`SELECT COUNT(*) AS n FROM tool_results WHERE tool_key = 'auditor'`);
    assert.equal(Number(rows[0].n), 0);
  });
});
