import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { __resetSyncSchemaMemoForTests, __setPoolForTests, ready, defaultDb } from '../functions/_lib/sync-store.js';
import { ensureSyncCrawlTables } from '../functions/_lib/sync-crawl-schema.js';
import {
  classifyPage, urlHash, contentHash, upsertPages, recordFailures, loadCrawlState,
  saveCrawlState, getKnownUrls, crawlStats, listPages
} from '../functions/_lib/sync-crawl-store.js';

function fakeDb(handlers = {}) {
  const calls = [];
  const mk = (kind, dflt) => async (sql, params = []) => {
    calls.push({ kind, sql: sql.replace(/\s+/g, ' ').trim(), params });
    const h = handlers[kind];
    return h ? h(sql, params, calls) : dflt;
  };
  return {
    calls,
    query: mk('query', []),
    queryOne: mk('queryOne', null),
    insert: mk('insert', { insertId: 1, affectedRows: 1 }),
    update: mk('update', { affectedRows: 1 })
  };
}

const NOW = new Date('2026-03-04T05:06:07Z');

test('classifyPage: new / unchanged / updated / removed-returns', () => {
  assert.deepEqual(classifyPage(null, { status: 200, contentHash: 'a' }), { state: 'new', changed: true });
  assert.deepEqual(classifyPage({ content_hash: 'a', state: 'unchanged' }, { status: 200, contentHash: 'a' }), { state: 'unchanged', changed: false });
  assert.deepEqual(classifyPage({ content_hash: 'a', state: 'unchanged' }, { status: 200, contentHash: 'b' }), { state: 'updated', changed: true });
  assert.equal(classifyPage({ content_hash: 'a', state: 'removed' }, { status: 200, contentHash: 'b' }).state, 'updated');
  assert.equal(classifyPage({ content_hash: 'a', state: 'removed' }, { status: 200, contentHash: 'a' }).state, 'updated');
});

test('contentHash is whitespace-stable and title-sensitive', () => {
  const base = { title: 'T', metaDescription: 'm', canonical: 'c', h1: 'h', contentText: 'hello world' };
  const h = contentHash(base);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(contentHash({ ...base, contentText: '  hello \n\n world ' }), h);
  assert.notEqual(contentHash({ ...base, title: 'T2' }), h);
  assert.equal(contentHash({}).length, 64);
});

test('urlHash ignores fragments', () => {
  assert.equal(urlHash('https://a.com/x'), urlHash('https://a.com/x#frag'));
  assert.match(urlHash('https://a.com/x'), /^[0-9a-f]{64}$/);
});

const page = (url, hash, extra = {}) => ({ url, status: 200, contentHash: hash, title: 't', depth: 1, ...extra });

test('upsertPages: all-unchanged batch only touches, no INSERT', async () => {
  const h = urlHash('https://a.com/x');
  const db = fakeDb({
    query: () => [{ url_hash: h, content_hash: 'a', state: 'unchanged' }]
  });
  const r = await upsertPages(1, 'p1', [page('https://a.com/x', 'a')], NOW, db);
  assert.deepEqual(r, { new: 0, updated: 0, unchanged: 1 });
  assert.equal(db.calls.filter((c) => c.kind === 'insert').length, 0);
  const upd = db.calls.filter((c) => c.kind === 'update');
  assert.equal(upd.length, 1);
  assert.match(upd[0].sql, /UPDATE project_crawl_pages SET last_crawled_at = \?, consecutive_failures = 0/);
  assert.match(upd[0].sql, /user_id = \? AND project_id = \? AND url_hash IN \(\?\)/);
});

test('upsertPages: new and updated use ON DUPLICATE KEY UPDATE with prev hash and no undefined params', async () => {
  const h2 = urlHash('https://a.com/2');
  const db = fakeDb({ query: () => [{ url_hash: h2, content_hash: 'old', state: 'removed' }] });
  const r = await upsertPages(1, 'p1', [page('https://a.com/1', 'n'), page('https://a.com/2', 'new2')], NOW, db);
  assert.deepEqual(r, { new: 1, updated: 1, unchanged: 0 });
  const ins = db.calls.filter((c) => c.kind === 'insert');
  assert.equal(ins.length, 1);
  assert.match(ins[0].sql, /ON DUPLICATE KEY UPDATE/);
  assert.match(ins[0].sql, /prev_content_hash = content_hash/);
  assert.ok(ins[0].params.every((p) => p !== undefined));
  assert.equal(db.calls.filter((c) => c.kind === 'update').length, 0);
});

test('upsertPages: batches of 200 and ignores >=400 pages', async () => {
  const pages = Array.from({ length: 250 }, (_, i) => page(`https://a.com/${i}`, 'x'));
  pages.push({ url: 'https://a.com/bad', status: 404 });
  const db = fakeDb();
  const r = await upsertPages(1, 'p1', pages, NOW, db);
  assert.equal(r.new, 250);
  assert.equal(db.calls.filter((c) => c.kind === 'insert').length, 2);
});

test('recordFailures: removed only on third consecutive failure; never DELETE', async () => {
  const h = urlHash('https://a.com/x');
  for (const [prior, expected] of [[0, 'error'], [1, 'error'], [2, 'removed']]) {
    const db = fakeDb({ query: () => [{ url_hash: h, consecutive_failures: prior }] });
    await recordFailures(1, 'p1', [{ url: 'https://a.com/x', status: 500, error: 'x' }], NOW, db);
    const upd = db.calls.find((c) => c.kind === 'update');
    assert.ok(upd.params.includes(expected), `prior ${prior}`);
    assert.ok(upd.params.includes(prior + 1));
    assert.ok(db.calls.every((c) => !/DELETE/i.test(c.sql)));
  }
});

test('recordFailures: robots failure is blocked; unknown URL gets inserted', async () => {
  const h = urlHash('https://a.com/x');
  const db = fakeDb({ query: () => [{ url_hash: h, consecutive_failures: 5 }] });
  await recordFailures(1, 'p1', [{ url: 'https://a.com/x', error: 'robots', blocked: true }], NOW, db);
  assert.ok(db.calls.find((c) => c.kind === 'update').params.includes('blocked'));

  const db2 = fakeDb();
  await recordFailures(1, 'p1', [{ url: 'https://a.com/new', status: 404 }], NOW, db2);
  assert.equal(db2.calls.filter((c) => c.kind === 'insert').length, 1);
  assert.ok(db2.calls.find((c) => c.kind === 'insert').params.every((p) => p !== undefined));
});

test('listPages rejects unknown state and clamps limit', async () => {
  const db = fakeDb();
  await assert.rejects(listPages(1, 'p1', { state: 'bogus' }, db), /state/i);
  await listPages(1, 'p1', { state: 'new', limit: 9999, offset: 5 }, db);
  const c = db.calls[0];
  assert.match(c.sql, /ORDER BY id DESC LIMIT 200 OFFSET 5/);
  assert.match(c.sql, /user_id = \? AND project_id = \?/);
  assert.doesNotMatch(c.sql, /SELECT \*/);
});

test('crawl state load/save, known urls and stats are scoped', async () => {
  const db = fakeDb({
    queryOne: () => ({ status: 'running', cycle_started_at: '2026-03-04 05:06:07', frontier: '[{"url":"u","depth":1}]', seen_count: 3, sitemap_done: 1, pages_this_cycle: 2 }),
    query: (sql) => (/GROUP BY/.test(sql) ? [{ state: 'new', n: 2 }, { state: 'removed', n: 1, last_crawled_at: null }] : [{ url: 'u', url_hash: 'h' }])
  });
  const s = await loadCrawlState(1, 'p1', db);
  assert.deepEqual(s.frontier, [{ url: 'u', depth: 1 }]);
  assert.equal(s.sitemapDone, true);
  assert.equal(s.cycleStartedAt.toISOString(), '2026-03-04T05:06:07.000Z');
  assert.equal(await loadCrawlState(1, 'p1', fakeDb()), null);

  await saveCrawlState(1, 'p1', { status: 'idle', frontier: undefined }, db);
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.match(ins.sql, /ON DUPLICATE KEY UPDATE/);
  assert.ok(ins.params.every((p) => p !== undefined));

  assert.deepEqual(await getKnownUrls(1, 'p1', 10, {}, db), [{ url: 'u', url_hash: 'h' }]);
  assert.match(db.calls.at(-1).sql, /state <> 'removed'/);
  await getKnownUrls(1, 'p1', 10, { includeRemoved: true }, db);
  assert.doesNotMatch(db.calls.at(-1).sql, /removed/);
  assert.match(db.calls.at(-1).sql, /SELECT url, url_hash, state/);
  const st = await crawlStats(1, 'p1', db);
  assert.equal(st.total, 3);
  assert.equal(st.byState.new, 2);
  for (const c of db.calls.filter((x) => x.kind !== 'insert')) assert.match(c.sql, /user_id = \?/);
});

test('ensureSyncCrawlTables is additive and has unique keys', async () => {
  const calls = [];
  await ensureSyncCrawlTables({ query: async (sql) => { calls.push(sql); return [{}, []]; } });
  assert.equal(calls.length, 2);
  for (const sql of calls) {
    assert.match(sql, /^\s*CREATE TABLE IF NOT EXISTS (project_crawl_pages|project_crawl_state)\b/);
    assert.doesNotMatch(sql, /\bDROP\b|\bALTER\b/i);
    assert.match(sql, /UNIQUE KEY \w+ \(user_id, project_id/);
  }
  assert.match(calls[0], /UNIQUE KEY \w+ \(user_id, project_id, url_hash\)/);
  await assert.doesNotReject(ensureSyncCrawlTables(null));
  const sql = fs.readFileSync(new URL('../mysql_tables.sql', import.meta.url), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `project_crawl_pages`/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS `project_crawl_state`/);
});

test('classifyPage: existing row with null content_hash is new', () => {
  assert.deepEqual(classifyPage({ content_hash: null, state: 'error' }, { status: 200, contentHash: 'a' }), { state: 'new', changed: true });
});

test('upsertPages: unchanged touches are grouped by status and chunked at 200', async () => {
  const mk = (i, status) => page(`https://a.com/${i}`, 'a', { status });
  const pages = [...Array.from({ length: 250 }, (_, i) => mk(i, 200)), mk('x', 204)];
  const db = fakeDb({
    query: (sql, params) => params.slice(2).map((h) => ({ url_hash: h, content_hash: 'a', state: 'error' }))
  });
  const r = await upsertPages(1, 'p1', pages, NOW, db);
  assert.equal(r.unchanged, 251);
  const upd = db.calls.filter((c) => c.kind === 'update');
  assert.equal(upd.length, 3);
  assert.ok(upd.every((c) => /status_code = \?/.test(c.sql)));
  assert.deepEqual(upd.map((c) => c.params[1]).sort(), [200, 200, 204]);
});

test('combined ensure creates both table sets once and retries after rejection', async () => {
  const seen = [];
  let fail = true;
  const pool = {
    async query(sql) {
      if (/information_schema/.test(sql)) return [[{ COLUMN_NAME: 'resume_scope' }, { COLUMN_NAME: 'normal_next_run_at' }], []];
      const t = /EXISTS (\w+)/.exec(sql)[1];
      seen.push(t);
      if (fail && t === 'project_crawl_pages') throw new Error('boom');
      return [{}, []];
    }
  };
  const origErr = console.error;
  const logs = [];
  console.error = (...a) => logs.push(a.join(' '));
  try {
    __setPoolForTests(pool);
    __resetSyncSchemaMemoForTests();
    await ready(defaultDb);
    assert.match(logs[0], /ensureSyncCrawlTables failed/);
    fail = false;
    seen.length = 0;
    await ready(defaultDb);
    await ready(defaultDb);
    assert.equal(seen.filter((t) => t === 'project_sync_settings').length, 1);
    assert.equal(seen.filter((t) => t === 'project_crawl_pages').length, 1);
    assert.equal(seen.filter((t) => t === 'project_crawl_state').length, 1);
  } finally {
    console.error = origErr;
    __setPoolForTests(null);
    __resetSyncSchemaMemoForTests();
  }
});
