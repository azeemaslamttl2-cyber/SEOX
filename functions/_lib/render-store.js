// The render queue and its results, in one new table. A waiting row is the queue; nothing else is needed.
// List queries never select the large text columns (production has a small sort buffer).
import { createHash } from 'node:crypto';
import * as mysql from './mysql.js';
import { toSqlUtc, isoFromSql } from './studio-store.js';
import { pickCandidates } from './render-page.js';

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params),
};

export const SCHEMA = `CREATE TABLE IF NOT EXISTS project_page_renders (
  user_id VARCHAR(191) NOT NULL, project_id VARCHAR(191) NOT NULL, url_hash CHAR(64) NOT NULL, url VARCHAR(2048) NOT NULL,
  source VARCHAR(10) NOT NULL, status VARCHAR(12) NOT NULL, reason VARCHAR(255) NULL, attempts INT NOT NULL DEFAULT 0,
  summary_json TEXT NULL, rendered_text MEDIUMTEXT NULL, links_json MEDIUMTEXT NULL,
  queued_at DATETIME NOT NULL, finished_at DATETIME NULL,
  PRIMARY KEY (user_id, project_id, url_hash),
  KEY idx_render_queue (status, queued_at)
)`;

const ready = new WeakMap();
export function ensureRenderTable(db = defaultDb) {
  if (!ready.has(db)) {
    const run = Promise.resolve(db.query(SCHEMA));
    ready.set(db, run);
    run.catch(() => ready.delete(db));
  }
  return ready.get(db);
}

export const hashUrl = (url) => createHash('sha256').update(url).digest('hex');

/** Queues pages. A page seen before is queued again but keeps its earlier result until the new one replaces it. */
export async function enqueue(db, { userId, projectId, source, urls, now = new Date() }) {
  await ensureRenderTable(db);
  for (const url of urls) {
    await db.insert(
      `INSERT INTO project_page_renders (user_id, project_id, url_hash, url, source, status, attempts, queued_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 0, ?)
       ON DUPLICATE KEY UPDATE source = VALUES(source), status = IF(status = 'rendering', status, 'queued'),
         attempts = 0, queued_at = VALUES(queued_at)`,
      [String(userId), projectId, hashUrl(url), url, source, toSqlUtc(now)]
    );
  }
  return urls.length;
}

/** After a finished scheduled crawl (or "check now" on a saved one): choose pages from what that crawl stored. */
export async function enqueueFromSavedCrawl(db, { userId, projectId, siteUrl, source = 'sync' }) {
  const rows = await db.query(
    `SELECT url, status_code, content_type, title, h1 FROM project_crawl_pages
      WHERE user_id = ? AND project_id = ? AND status_code = 200 AND state NOT IN ('removed', 'blocked') LIMIT 5000`,
    [userId, projectId]
  );
  const urls = pickCandidates(rows.map((r) => ({ url: r.url, status: r.status_code, contentType: r.content_type, title: r.title, h1: r.h1 })), siteUrl);
  return enqueue(db, { userId, projectId, source, urls });
}

export async function claimNext(db) {
  await ensureRenderTable(db);
  const row = await db.queryOne(
    "SELECT user_id, project_id, url_hash, url FROM project_page_renders WHERE status = 'queued' ORDER BY queued_at LIMIT 1", []);
  if (!row) return null;
  const result = await db.update(
    "UPDATE project_page_renders SET status = 'rendering', attempts = attempts + 1 WHERE user_id = ? AND project_id = ? AND url_hash = ? AND status = 'queued'",
    [row.user_id, row.project_id, row.url_hash]
  );
  return result?.affectedRows === 0 ? null : { userId: row.user_id, projectId: row.project_id, urlHash: row.url_hash, url: row.url };
}

export async function finish(db, job, { status, reason = null, summary = null, text = null, links = null }, now = new Date()) {
  await db.update(
    `UPDATE project_page_renders SET status = ?, reason = ?, summary_json = ?, rendered_text = ?, links_json = ?, finished_at = ?
      WHERE user_id = ? AND project_id = ? AND url_hash = ?`,
    [status, reason ? String(reason).slice(0, 255) : null, summary ? JSON.stringify(summary) : null, text,
      links ? JSON.stringify(links) : null, toSqlUtc(now), job.userId, job.projectId, job.urlHash]
  );
}

/** A page being rendered when the service stopped: try once more, then give up (it may be what stopped it). */
export async function recoverInterrupted(db) {
  await ensureRenderTable(db);
  await db.update("UPDATE project_page_renders SET status = 'queued' WHERE status = 'rendering' AND attempts < 2", []);
  await db.update("UPDATE project_page_renders SET status = 'failed', reason = 'The renderer stopped twice on this page' WHERE status = 'rendering'", []);
}

const parse = (json) => { try { return json ? JSON.parse(json) : null; } catch { return null; } };

export async function listRenders(db, userId, projectId) {
  await ensureRenderTable(db);
  const counted = await db.query(
    'SELECT status, COUNT(*) AS n FROM project_page_renders WHERE user_id = ? AND project_id = ? GROUP BY status', [String(userId), projectId]);
  const counts = { queued: 0, rendering: 0, done: 0, skipped: 0, failed: 0 };
  for (const row of counted) counts[row.status] = Number(row.n);
  const rows = await db.query(
    `SELECT url, source, status, reason, summary_json, finished_at FROM project_page_renders
      WHERE user_id = ? AND project_id = ? ORDER BY finished_at DESC LIMIT 200`,
    [String(userId), projectId]
  );
  return {
    counts,
    rows: rows.map((r) => ({ url: r.url, source: r.source, status: r.status, reason: r.reason, ...parse(r.summary_json), finishedAt: isoFromSql(r.finished_at) })),
  };
}

export async function getRender(db, userId, projectId, url) {
  await ensureRenderTable(db);
  const r = await db.queryOne(
    'SELECT url, rendered_text, links_json FROM project_page_renders WHERE user_id = ? AND project_id = ? AND url_hash = ? LIMIT 1',
    [String(userId), projectId, hashUrl(url)]
  );
  return r ? { url: r.url, text: r.rendered_text || '', links: parse(r.links_json) || [] } : null;
}
