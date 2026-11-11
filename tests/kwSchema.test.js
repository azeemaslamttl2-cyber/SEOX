import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ensureKwTables, ensureGscHistoryIndex } from '../functions/_lib/kw-schema.js';
import { __resetSyncSchemaMemoForTests, __setPoolForTests, ready, defaultDb } from '../functions/_lib/sync-store.js';

async function collect() {
  const calls = [];
  await ensureKwTables({ query: async (sql) => { calls.push(sql); return [{}, []]; } });
  return calls;
}

test('ensureKwTables creates five additive general_ci tables', async () => {
  const calls = await collect();
  assert.equal(calls.length, 5);
  for (const sql of calls) {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS/);
    assert.match(sql, /COLLATE=utf8mb4_general_ci/);
    assert.doesNotMatch(sql, /DROP|ALTER|FOREIGN KEY/i);
  }
  const all = calls.join('\n');
  for (const t of ['project_keywords', 'project_keyword_rollups', 'project_business_context',
    'project_keyword_settings', 'project_keyword_relevance_log']) {
    assert.match(all, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`));
  }
  assert.match(all, /UNIQUE KEY \w+ \(user_id, project_id, keyword_hash\)/);
  assert.match(all, /UNIQUE KEY \w+ \(keyword_id, window_days\)/);
  assert.match(all, /user_id BIGINT UNSIGNED NOT NULL/);
  assert.match(all, /project_id VARCHAR\(255\) NOT NULL/);
});

test('ensureKwTables tolerates a missing pool', async () => {
  await assert.doesNotReject(ensureKwTables(null));
  await assert.doesNotReject(ensureGscHistoryIndex(null));
});

test('ensureGscHistoryIndex creates the index only when absent', async () => {
  const calls = [];
  await ensureGscHistoryIndex({ query: async (sql) => { calls.push(sql); return [[], []]; } });
  assert.equal(calls.length, 2);
  assert.match(calls[0], /information_schema\.STATISTICS/);
  assert.match(calls[1], /CREATE INDEX idx_gsc_history_project_date ON gsc_history \(project_id, snapshot_date, query\(100\)\)/);

  const calls2 = [];
  await ensureGscHistoryIndex({ query: async (sql) => { calls2.push(sql); return [[{ n: 1 }], []]; } });
  assert.equal(calls2.length, 1);
});

test('ensureGscHistoryIndex ignores a duplicate-key race but rethrows others', async () => {
  const mk = (err) => ({
    query: async (sql) => { if (/CREATE INDEX/.test(sql)) throw err; return [[], []]; }
  });
  await assert.doesNotReject(ensureGscHistoryIndex(mk(Object.assign(new Error('dup'), { code: 'ER_DUP_KEYNAME', errno: 1061 }))));
  await assert.rejects(ensureGscHistoryIndex(mk(Object.assign(new Error('boom'), { code: 'ER_X', errno: 1 }))), /boom/);
});

test('mysql_tables.sql mirrors the new tables', () => {
  const sql = fs.readFileSync('mysql_tables.sql', 'utf8');
  for (const t of ['project_keywords', 'project_keyword_rollups', 'project_business_context',
    'project_keyword_settings', 'project_keyword_relevance_log']) {
    assert.match(sql, new RegExp('CREATE TABLE IF NOT EXISTS `' + t + '`'));
  }
});

test('ready() runs ensureKwTables + gsc_history index and resets memo on rejection', async () => {
  const logs = [];
  const origErr = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  const seen = [];
  try {
    __resetSyncSchemaMemoForTests();
    __setPoolForTests({ query: async (sql) => { seen.push(sql); return [[{ n: 1 }], []]; } });
    await ready(defaultDb);
    assert.ok(seen.some((s) => /project_keyword_rollups/.test(s)));
    assert.ok(seen.some((s) => /information_schema\.STATISTICS/.test(s)));

    __resetSyncSchemaMemoForTests();
    __setPoolForTests({ query: async (sql) => { if (/project_keywords\b/.test(sql)) throw new Error('nope'); return [[{ n: 1 }], []]; } });
    await ready(defaultDb);
    assert.ok(logs.some((l) => /ensureKwTables failed/.test(l)));
    // memo reset: a later call retries
    const before = seen.length;
    __setPoolForTests({ query: async (sql) => { seen.push(sql); return [[{ n: 1 }], []]; } });
    await ready(defaultDb);
    assert.ok(seen.length > before);
  } finally {
    console.error = origErr;
    __setPoolForTests(null);
    __resetSyncSchemaMemoForTests();
  }
});

test('source scan: kw-*.js never joins user_projects/users on a string column without COLLATE', () => {
  const dir = path.resolve('functions/_lib');
  for (const f of fs.readdirSync(dir).filter((x) => /^kw-.*\.js$/.test(x))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of text.matchAll(/JOIN\s+(user_projects|users)\b[^`'"]*/gi)) {
      const clause = m[0].split(/\bWHERE\b|\bLEFT\s+JOIN\b|\bORDER\b/i)[0];
      if (/\.(project_id|domain|project_name|email)\s*=|=\s*\w+\.(project_id|domain|project_name|email)\b/.test(clause)) {
        assert.match(clause, /COLLATE\s+utf8mb4_general_ci/, `${f}: ${clause.trim()}`);
      }
    }
    // Column-to-column comparisons against user_projects aliases are also forbidden unless collated.
    for (const m of text.matchAll(/\bup\.(project_id|domain|project_name)\s*=\s*(?!\?)[^\s]+(?:\s+COLLATE\s+\S+)?/gi)) {
      assert.match(m[0], /COLLATE/, `${f}: ${m[0]}`);
    }
  }
});
