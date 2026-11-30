/**
 * Server-side crawl page store for automated project sync (stage 2).
 *
 * Every function takes an optional LAST `db` argument ({ query, queryOne,
 * insert, update }) so tests can inject a fake. Every query is scoped by
 * user_id + project_id. All datetimes are UTC strings built in JS.
 * Pages are never deleted: a page that keeps failing becomes `removed`.
 */
import crypto from 'node:crypto';
import { normalizeCrawlUrl } from '../../src/lib/siteCrawler.js';
import { defaultDb, ready, toSqlUtc, fromSqlUtc } from './sync-store.js';

export const PAGE_STATES = ['new', 'updated', 'unchanged', 'removed', 'blocked', 'error'];
const BATCH = 200;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));
const nn = (v) => (v === undefined ? null : v);
const intOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function safeLimit(limit, max = 200) {
  const n = Number(limit) | 0;
  return Math.max(1, Math.min(n, max));
}

function safeOffset(offset) {
  return Math.max(0, Number(offset) | 0);
}

// ---------- pure helpers ----------

export function urlHash(url) {
  const raw = String(url ?? '').trim();
  const normalised = normalizeCrawlUrl(raw) || raw.replace(/#.*$/, '');
  return sha256(normalised);
}

export function contentHash({ title, metaDescription, canonical, h1, contentText } = {}) {
  return sha256([title, metaDescription, canonical, h1, contentText].map(squash).join('\n'));
}

/** Failed fetches (status >= 400) are handled by recordFailures, not here. */
export function classifyPage(existing, fetched) {
  if (fetched && Number(fetched.status) >= 400) return { state: 'error', changed: false };
  if (!existing || existing.content_hash == null) return { state: 'new', changed: true };
  if (existing.state === 'removed') return { state: 'updated', changed: true };
  if (existing.content_hash === fetched.contentHash) return { state: 'unchanged', changed: false };
  return { state: 'updated', changed: true };
}

// ---------- pages ----------

async function loadExisting(userId, projectId, hashes, columns, db) {
  const rows = await db.query(
    `SELECT url_hash, ${columns} FROM project_crawl_pages
      WHERE user_id = ? AND project_id = ? AND url_hash IN (${hashes.map(() => '?').join(', ')})`,
    [userId, projectId, ...hashes]
  );
  return new Map((rows || []).map((r) => [r.url_hash, r]));
}

// Pages with status >= 400 are skipped here and must be passed to recordFailures.
export async function upsertPages(userId, projectId, pages, now = new Date(), db = defaultDb) {
  await ready(db);
  const counts = { new: 0, updated: 0, unchanged: 0 };
  const nowSql = toSqlUtc(now);

  const byHash = new Map();
  for (const p of pages || []) {
    if (!p || !p.url || Number(p.status) >= 400) continue;
    byHash.set(urlHash(p.url), p);
  }
  const entries = [...byHash.entries()];

  for (let i = 0; i < entries.length; i += BATCH) {
    const batch = entries.slice(i, i + BATCH);
    const existing = await loadExisting(userId, projectId, batch.map(([h]) => h), 'content_hash, state', db);

    const unchangedByStatus = new Map();
    const writes = [];
    for (const [hash, p] of batch) {
      const cHash = p.contentHash || contentHash(p);
      const { state } = classifyPage(existing.get(hash) || null, { status: p.status, contentHash: cHash });
      if (state === 'unchanged') {
        counts.unchanged += 1;
        const st = intOrNull(p.status);
        if (!unchangedByStatus.has(st)) unchangedByStatus.set(st, []);
        unchangedByStatus.get(st).push(hash);
      } else {
        counts[state] += 1;
        writes.push([hash, p, cHash, state]);
      }
    }

    for (const [st, hashes] of unchangedByStatus) {
      for (let j = 0; j < hashes.length; j += BATCH) {
        const chunk = hashes.slice(j, j + BATCH);
        await db.update(
          `UPDATE project_crawl_pages SET last_crawled_at = ?, consecutive_failures = 0, state = 'unchanged', status_code = ?
            WHERE user_id = ? AND project_id = ? AND url_hash IN (${chunk.map(() => '?').join(', ')})`,
          [nowSql, st, userId, projectId, ...chunk]
        );
      }
    }

    if (writes.length) {
      const params = [];
      const tuples = writes.map(([hash, p, cHash, state]) => {
        params.push(
          userId, projectId, hash, clip(p.url, 1000), intOrNull(p.status), cHash, null,
          clip(p.title, 500), clip(p.metaDescription, 1000), clip(p.canonical, 1000), clip(p.h1, 500),
          clip(p.robotsMeta, 255), clip(p.contentType, 120), intOrNull(p.sizeKb), intOrNull(p.loadMs),
          intOrNull(p.depth) ?? 0, state, 0, nowSql, nowSql, nowSql
        );
        return '(' + new Array(21).fill('?').join(', ') + ')';
      });
      await db.insert(
        `INSERT INTO project_crawl_pages
           (user_id, project_id, url_hash, url, status_code, content_hash, prev_content_hash, title,
            meta_description, canonical, h1, robots_meta, content_type, size_kb, load_ms, depth, state,
            consecutive_failures, first_seen_at, last_crawled_at, last_changed_at)
         VALUES ${tuples.join(', ')}
         ON DUPLICATE KEY UPDATE
           prev_content_hash = content_hash, content_hash = VALUES(content_hash), url = VALUES(url),
           status_code = VALUES(status_code), title = VALUES(title), meta_description = VALUES(meta_description),
           canonical = VALUES(canonical), h1 = VALUES(h1), robots_meta = VALUES(robots_meta),
           content_type = VALUES(content_type), size_kb = VALUES(size_kb), load_ms = VALUES(load_ms),
           depth = VALUES(depth), state = VALUES(state), consecutive_failures = 0,
           last_crawled_at = VALUES(last_crawled_at), last_changed_at = VALUES(last_changed_at)`,
        params.map(nn)
      );
    }
  }
  return counts;
}

export async function recordFailures(userId, projectId, failures, now = new Date(), db = defaultDb, { removeAfter = 3 } = {}) {
  await ready(db);
  const nowSql = toSqlUtc(now);
  const byHash = new Map();
  for (const f of failures || []) {
    if (f && f.url) byHash.set(urlHash(f.url), f);
  }
  const entries = [...byHash.entries()];

  for (let i = 0; i < entries.length; i += BATCH) {
    const batch = entries.slice(i, i + BATCH);
    const existing = await loadExisting(userId, projectId, batch.map(([h]) => h), 'consecutive_failures', db);
    for (const [hash, f] of batch) {
      const row = existing.get(hash);
      const failCount = (row ? Number(row.consecutive_failures) || 0 : 0) + 1;
      const blocked = f.blocked === true || f.error === 'robots';
      const state = blocked ? 'blocked' : failCount >= removeAfter ? 'removed' : 'error';
      const status = intOrNull(f.status);
      if (row) {
        await db.update(
          `UPDATE project_crawl_pages
              SET status_code = ?, consecutive_failures = ?, state = ?, last_crawled_at = ?
            WHERE user_id = ? AND project_id = ? AND url_hash = ?`,
          [status, failCount, state, nowSql, userId, projectId, hash]
        );
      } else {
        await db.insert(
          `INSERT IGNORE INTO project_crawl_pages
             (user_id, project_id, url_hash, url, status_code, depth, state, consecutive_failures,
              first_seen_at, last_crawled_at, last_changed_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          [userId, projectId, hash, clip(f.url, 1000), status, state, failCount, nowSql, nowSql, nowSql].map(nn)
        );
      }
    }
  }
}

// ---------- crawl state ----------

function parseJson(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

export async function loadCrawlState(userId, projectId, db = defaultDb) {
  await ready(db);
  const row = await db.queryOne(
    `SELECT status, cycle_started_at, frontier, seen_count, sitemap_done, pages_this_cycle
       FROM project_crawl_state WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [userId, projectId]
  );
  if (!row) return null;
  return {
    status: row.status || 'idle',
    cycleStartedAt: fromSqlUtc(row.cycle_started_at),
    frontier: parseJson(row.frontier, null),
    seenCount: Number(row.seen_count) || 0,
    sitemapDone: !!row.sitemap_done,
    pagesThisCycle: Number(row.pages_this_cycle) || 0
  };
}

export async function saveCrawlState(userId, projectId, state = {}, db = defaultDb) {
  await ready(db);
  const frontier = state.frontier == null ? null : JSON.stringify(state.frontier);
  await db.insert(
    `INSERT INTO project_crawl_state
       (user_id, project_id, status, cycle_started_at, frontier, seen_count, sitemap_done, pages_this_cycle, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status), cycle_started_at = VALUES(cycle_started_at), frontier = VALUES(frontier),
       seen_count = VALUES(seen_count), sitemap_done = VALUES(sitemap_done),
       pages_this_cycle = VALUES(pages_this_cycle), updated_at = VALUES(updated_at)`,
    [
      userId, projectId, state.status || 'idle', toSqlUtc(state.cycleStartedAt), frontier,
      Number(state.seenCount) || 0, state.sitemapDone ? 1 : 0, Number(state.pagesThisCycle) || 0,
      toSqlUtc(new Date())
    ].map(nn)
  );
}

// ---------- reads ----------

export async function getKnownUrls(userId, projectId, limit = 1000, { includeRemoved = false } = {}, db = defaultDb) {
  await ready(db);
  return db.query(
    `SELECT url, url_hash, state FROM project_crawl_pages
      WHERE user_id = ? AND project_id = ?${includeRemoved ? '' : " AND state <> 'removed'"}
      ORDER BY id ASC LIMIT ${safeLimit(limit, 100000)}`,
    [userId, projectId]
  );
}

/** url_hash values of pages touched (crawled or failed) at/after `since`; used to derive the per-cycle seen-set. */
export async function getCrawledHashesSince(userId, projectId, since, limit = 100000, db = defaultDb) {
  await ready(db);
  const rows = await db.query(
    `SELECT url_hash FROM project_crawl_pages
      WHERE user_id = ? AND project_id = ? AND last_crawled_at >= ?
      LIMIT ${safeLimit(limit, 200000)}`,
    [userId, projectId, toSqlUtc(since)]
  );
  return (rows || []).map((r) => r.url_hash);
}

export async function crawlStats(userId, projectId, db = defaultDb) {
  await ready(db);
  const rows = await db.query(
    `SELECT state, COUNT(*) AS n, MAX(last_crawled_at) AS last_crawled_at
       FROM project_crawl_pages WHERE user_id = ? AND project_id = ? GROUP BY state`,
    [userId, projectId]
  );
  const byState = Object.fromEntries(PAGE_STATES.map((s) => [s, 0]));
  let total = 0;
  let last = null;
  for (const r of rows || []) {
    const n = Number(r.n) || 0;
    byState[r.state] = (byState[r.state] || 0) + n;
    total += n;
    const d = fromSqlUtc(r.last_crawled_at);
    if (d && (!last || d > last)) last = d;
  }
  return { total, byState, lastCrawledAt: last ? last.toISOString() : null };
}

const PAGE_COLUMNS = `id, url, url_hash, status_code, content_hash, prev_content_hash, title, meta_description,
  canonical, h1, robots_meta, content_type, size_kb, load_ms, depth, state, consecutive_failures,
  first_seen_at, last_crawled_at, last_changed_at`;
const DATE_COLUMNS = ['first_seen_at', 'last_crawled_at', 'last_changed_at'];

export async function listPages(userId, projectId, { state, limit = 50, offset = 0 } = {}, db = defaultDb) {
  if (state != null && state !== '' && !PAGE_STATES.includes(state)) {
    throw new Error(`Invalid state filter: ${state}`);
  }
  await ready(db);
  const where = ['user_id = ?', 'project_id = ?'];
  const params = [userId, projectId];
  if (state) {
    where.push('state = ?');
    params.push(state);
  }
  const rows = await db.query(
    `SELECT ${PAGE_COLUMNS} FROM project_crawl_pages
      WHERE ${where.join(' AND ')}
      ORDER BY id DESC LIMIT ${safeLimit(limit, 200)} OFFSET ${safeOffset(offset)}`,
    params
  );
  return (rows || []).map((r) => {
    const out = { ...r };
    for (const k of DATE_COLUMNS) out[k] = fromSqlUtc(r[k])?.toISOString() ?? null;
    return out;
  });
}
