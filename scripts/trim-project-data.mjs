#!/usr/bin/env node
/**
 * trim-project-data.mjs - shrink one project's user_projects.project_data.
 *
 * DRY RUN BY DEFAULT: prints the size of every top-level key and what would
 * change. Nothing is written unless --apply is given.
 *
 * With --apply it first writes a backup of the project's complete
 * project_data to a JSON file (and verifies it), then:
 *   - reduces each crawlState.stats.latestUrls row's `outlinks` LIST to its
 *     count (the same rule API saves follow; nothing reads the URLs - link
 *     reports use the row's `links`/`resources`, which are kept);
 *   - removes `w3_validation` when it is an exact duplicate of
 *     `w3c-validation` (the current key; the save path already drops the
 *     legacy copy on every W3C save);
 *   - ONLY with --cap-rows N: keeps the newest N crawl rows.
 *     WARNING: --cap-rows DELETES the older crawl rows. Auditor reports
 *     (Page Explorer, links, duplicates, ...) then cover only those N pages
 *     until the next crawl. The backup is the only way back.
 * No other key is touched. The UPDATE only applies if the row has not changed
 * since it was read (updated_at check).
 *
 * Usage:
 *   node scripts/trim-project-data.mjs --project <project_id> [--user <user_id>]
 *        [--env-file .env] [--backup-dir backups] [--cap-rows N] [--apply]
 *
 * Connection: MYSQL_HOST/PORT/USER/PASSWORD/DATABASE from the environment or
 * the --env-file (default: .env.local if present, else .env).
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  jsonByteSize,
  normalizeCrawlValueForStorage,
} from "../functions/_lib/project-data-guard.js";

export { canonicalJson };

export function keySizes(projectData) {
  return Object.entries(projectData || {})
    .map(([key, value]) => ({ key, bytes: jsonByteSize(value) }))
    .sort((a, b) => b.bytes - a.bytes);
}

/**
 * Pure planning step. Returns { sizes, totalBytes, actions, set, remove,
 * nextTotalBytes } where `set` maps keys to their new values and `remove`
 * lists keys to delete. The input is not modified.
 */
export function planTrim(projectData, { capRows = null } = {}) {
  const data = projectData && typeof projectData === "object" && !Array.isArray(projectData) ? projectData : {};
  const sizes = keySizes(data);
  const totalBytes = jsonByteSize(data);
  const actions = [];
  const set = {};
  const remove = [];

  const crawlState = data.crawlState;
  const rows = crawlState?.stats?.latestUrls;
  if (Array.isArray(rows)) {
    const rowCap = capRows ? Number(capRows) : Infinity;
    const { value, changed } = normalizeCrawlValueForStorage(crawlState, { log: null, rowCap });
    if (changed) {
      set.crawlState = value;
      const dropped = rows.length - value.stats.latestUrls.length;
      actions.push(
        `crawlState.stats.latestUrls: outlinks lists -> counts` +
          (dropped > 0 ? `; DROPS ${dropped} of ${rows.length} rows (--cap-rows ${rowCap})` : `; all ${rows.length} rows kept`) +
          `; ${jsonByteSize(crawlState)} -> ${jsonByteSize(value)} bytes`
      );
    }
  }

  if (
    data.w3_validation !== undefined &&
    data["w3c-validation"] !== undefined &&
    canonicalJson(data.w3_validation) === canonicalJson(data["w3c-validation"])
  ) {
    remove.push("w3_validation");
    actions.push(`w3_validation: exact duplicate of w3c-validation, removed (${jsonByteSize(data.w3_validation)} bytes)`);
  }

  const next = { ...data, ...set };
  remove.forEach((key) => delete next[key]);
  return { sizes, totalBytes, actions, set, remove, nextTotalBytes: jsonByteSize(next) };
}

function parseArgs(argv) {
  const args = { apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--project") args.project = argv[++i];
    else if (arg === "--user") args.user = argv[++i];
    else if (arg === "--env-file") args.envFile = argv[++i];
    else if (arg === "--backup-dir") args.backupDir = argv[++i];
    else if (arg === "--cap-rows") {
      args.capRows = Number(argv[++i]);
      if (!Number.isInteger(args.capRows) || args.capRows < 1) throw new Error("--cap-rows needs a positive whole number");
    }
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function loadEnv(file) {
  const env = { ...process.env };
  const candidates = file ? [file] : [".env.local", ".env"];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) return env;
  for (const line of fs.readFileSync(found, "utf8").split(/\r?\n/)) {
    const match = /^\s*(MYSQL_[A-Z_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match && env[match[1]] === undefined) env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.project) {
    console.log("Usage: node scripts/trim-project-data.mjs --project <project_id> [--user <user_id>] [--env-file .env] [--backup-dir backups] [--cap-rows N (DELETES older crawl rows)] [--apply]");
    process.exit(args.help ? 0 : 1);
  }
  const env = loadEnv(args.envFile);
  const { default: mysql } = await import("mysql2/promise");
  const connection = await mysql.createConnection({
    host: env.MYSQL_HOST,
    port: Number(env.MYSQL_PORT || 3306),
    user: env.MYSQL_USER,
    password: env.MYSQL_PASSWORD,
    database: env.MYSQL_DATABASE,
  });
  try {
    const where = args.user ? "project_id = ? AND user_id = ?" : "project_id = ?";
    const params = args.user ? [args.project, args.user] : [args.project];
    const [rows] = await connection.execute(
      `SELECT id, user_id, project_id, updated_at, project_data FROM user_projects WHERE ${where}`,
      params
    );
    if (rows.length !== 1) {
      throw new Error(`Expected exactly one row for ${args.project}${args.user ? ` / user ${args.user}` : ""}, found ${rows.length}. Pass --user to disambiguate.`);
    }
    const row = rows[0];
    const projectData = typeof row.project_data === "string" ? JSON.parse(row.project_data) : row.project_data || {};
    const plan = planTrim(projectData, { capRows: args.capRows });

    console.log(`Project ${row.project_id} (id ${row.id}, user ${row.user_id}) - project_data ${mb(plan.totalBytes)}`);
    plan.sizes.forEach(({ key, bytes }) => console.log(`  ${key.padEnd(32)} ${mb(bytes)}`));
    if (!plan.actions.length) {
      console.log("Nothing to trim.");
      return;
    }
    console.log(`Planned (${args.apply ? "APPLY" : "dry run"}):`);
    plan.actions.forEach((action) => console.log(`  - ${action}`));
    console.log(`project_data ${mb(plan.totalBytes)} -> ${mb(plan.nextTotalBytes)}`);
    if (!args.apply) {
      console.log("Dry run only. Re-run with --apply to write (a backup is taken first).");
      return;
    }

    const backupDir = path.resolve(args.backupDir || "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupFile = path.join(backupDir, `project-data-${row.project_id}-${row.id}-${stamp}.json`);
    const backupJson = JSON.stringify({ id: row.id, user_id: row.user_id, project_id: row.project_id, updated_at: row.updated_at, project_data: projectData });
    fs.writeFileSync(backupFile, backupJson);
    if (fs.readFileSync(backupFile, "utf8") !== backupJson) throw new Error(`Backup verification failed: ${backupFile}`);
    console.log(`Backup written: ${backupFile} (${mb(Buffer.byteLength(backupJson))})`);

    const setParts = [];
    const setParams = [];
    for (const [key, value] of Object.entries(plan.set)) {
      setParts.push(`?, CAST(? AS JSON)`);
      setParams.push(`$."${key}"`, JSON.stringify(value));
    }
    let expr = "project_data";
    const exprParams = [];
    if (plan.remove.length) {
      expr = `JSON_REMOVE(${expr}, ${plan.remove.map(() => "?").join(", ")})`;
      exprParams.push(...plan.remove.map((key) => `$."${key}"`));
    }
    if (setParts.length) {
      expr = `JSON_SET(${expr}, ${setParts.join(", ")})`;
      exprParams.push(...setParams);
    }
    const [result] = await connection.execute(
      `UPDATE user_projects SET project_data = ${expr} WHERE id = ? AND updated_at <=> ?`,
      [...exprParams, row.id, row.updated_at]
    );
    if (result.affectedRows !== 1) {
      throw new Error("Row changed since it was read (or was not found); nothing written. Re-run to retry.");
    }
    console.log("Applied. updated_at was left unchanged.");
  } finally {
    await connection.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  });
}
