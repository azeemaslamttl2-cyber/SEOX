import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ensureStudioTables, STUDIO_TABLES, STUDIO_STATEMENTS } from '../functions/_lib/studio-schema.js';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { ready, defaultDb, __resetStudioSchemaMemoForTests, __setStudioPoolForTests } from '../functions/_lib/studio-store.js';

async function collect() {
  const calls = [];
  await ensureStudioTables({ query: async (sql) => { calls.push(sql); return [{}, []]; } });
  return calls;
}

test('ensureStudioTables creates every studio table, additive and idempotent', async () => {
  const calls = await collect();
  assert.equal(calls.length, STUDIO_TABLES.length);
  assert.equal(STUDIO_TABLES.length, 22);
  for (const sql of calls) {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS studio_\w+/);
    assert.match(sql, /\) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci/);
    assert.doesNotMatch(sql, /DROP|ALTER|FOREIGN KEY|REFERENCES/i);
  }
  const all = calls.join('\n');
  for (const t of STUDIO_TABLES) assert.match(all, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`));
  assert.doesNotMatch(all, /ENGIN[^E]|ENGINE(?!=InnoDB)|ENGNE|INNODB/);
  assert.match(all, /studio_page_snapshots[\s\S]*UNIQUE KEY uq_studio_page_snapshots \(user_id, project_id, url_hash\)/);
  assert.equal((await collect()).join(), calls.join()); // second run: same statements, nothing stateful
});

test('ensureStudioTables tolerates a missing pool', async () => {
  await assert.doesNotReject(ensureStudioTables(null));
});

test('key constraints: active-run guard, idempotency, dedupe, uniques', () => {
  const all = STUDIO_STATEMENTS.join('\n');
  assert.match(all, /active_key VARCHAR\(300\) COLLATE utf8mb4_general_ci NULL/);
  assert.match(all, /uq_studio_business_profiles_project \(user_id, project_id\)/);
  assert.match(all, /uq_studio_cms_connections_project \(user_id, project_id\)/);
  assert.doesNotMatch(all, /UNIQUE KEY \w+ \(project_id/);
  assert.match(all, /UNIQUE KEY \w+ \(active_key\)/);
  assert.match(all, /UNIQUE KEY \w+ \(run_id, stage, topic_key\)/);
  assert.match(all, /topic_key BIGINT NOT NULL DEFAULT 0/);
  assert.match(all, /UNIQUE KEY \w+ \(idempotency_key\)/);
  assert.match(all, /UNIQUE KEY \w+ \(user_id, project_id, dedupe_key\)/);
  assert.match(all, /UNIQUE KEY \w+ \(topic_id, url_hash\)/);
  assert.match(all, /UNIQUE KEY \w+ \(topic_id, tool\)/);
  assert.match(all, /UNIQUE KEY \w+ \(topic_id, version\)/);
  assert.match(all, /UNIQUE KEY \w+ \(article_id, version\)/);
  assert.match(all, /UNIQUE KEY \w+ \(article_id, period_start, period_end\)/);
  assert.match(all, /UNIQUE KEY \w+ \(topic_id\)/);
  assert.match(all, /id CHAR\(36\) COLLATE utf8mb4_general_ci NOT NULL/);
  assert.match(all, /user_id BIGINT UNSIGNED NOT NULL/);
  assert.match(all, /status ENUM\('queued','running','paused','awaiting','completed','failed','cancelled'\)/);
  assert.match(all, /ENUM\('pending','running','done','failed','dead','cancelled'\)/);
  assert.match(all, /ENUM\('create','optimize','refresh','consolidate','review_cannibalization'\)/);
  assert.match(all, /ENUM\('entities_extractor','entities_generator','ngrams','nlp','grammar','unique_ngrams','skip_gram'\)/);
  assert.match(all, /MEDIUMTEXT/);
});

test('every string column carries an explicit general_ci collation', () => {
  const all = STUDIO_STATEMENTS.join('\n');
  assert.doesNotMatch(all, /\b(?:VAR)?CHAR\(\d+\) (?:NOT NULL|NULL)/);
  assert.match(all, /project_id VARCHAR\(255\) COLLATE utf8mb4_general_ci NOT NULL/);
});

test('mysql_tables.sql mirrors every studio table', () => {
  const sql = fs.readFileSync('mysql_tables.sql', 'utf8');
  for (const t of STUDIO_TABLES) {
    assert.match(sql, new RegExp('CREATE TABLE IF NOT EXISTS `' + t + '`'));
  }
});

test('ready() ensures studio tables once for the default db; failures reset the memo; fakes are untouched', async () => {
  const logs = [];
  const origErr = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  const seen = [];
  try {
    __resetStudioSchemaMemoForTests();
    __setStudioPoolForTests({ query: async (sql) => { seen.push(sql); return [[], []]; } });
    await ready({ query() {} }); // injected fake: no-op
    assert.equal(seen.length, 0);
    await ready(defaultDb);
    await ready(defaultDb);
    assert.equal(seen.length, STUDIO_TABLES.length); // memoised
    assert.equal(logs.length, 0);

    __resetStudioSchemaMemoForTests();
    __setStudioPoolForTests({ query: async () => { throw new Error('nope'); } });
    await ready(defaultDb);
    assert.ok(logs.some((l) => /ensureStudioTables failed/.test(l)));
    const before = seen.length;
    __setStudioPoolForTests({ query: async (sql) => { seen.push(sql); return [[], []]; } });
    await ready(defaultDb);
    assert.ok(seen.length > before); // retried after failure
  } finally {
    console.error = origErr;
    __setStudioPoolForTests(null);
    __resetStudioSchemaMemoForTests();
  }
});

test('ensureStudioTables creates studio_keyword_analysis and studio_competitor_analysis idempotently', async () => {
  const calls = await collect();
  const all = calls.join('\n');
  assert.match(all, /CREATE TABLE IF NOT EXISTS studio_keyword_analysis[\s\S]*UNIQUE KEY uq_studio_keyword_analysis \(user_id, project_id, keyword_hash, module\)/);
  assert.match(all, /CREATE TABLE IF NOT EXISTS studio_competitor_analysis[\s\S]*UNIQUE KEY uq_studio_competitor_analysis \(competitor_page_id, module\)/);
  assert.match(all, /studio_keyword_analysis[\s\S]*source ENUM\('gsc','topic','suggestion'\)/);
  assert.match(all, /studio_competitor_analysis[\s\S]*module ENUM\('entities_extractor','ngrams','nlp'\)/);
  assert.equal((await collect()).join(), calls.join());
});

test('the new tables are mirrored in mysql_tables.sql', () => {
  const sql = fs.readFileSync(new URL('../mysql_tables.sql', import.meta.url), 'utf8');
  for (const name of ['studio_keyword_analysis', 'studio_competitor_analysis']) {
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS `' + name + '`'), name);
  }
});

const KW_INSERT = `INSERT INTO studio_keyword_analysis (user_id, project_id, topic_id, keyword, keyword_hash, source, landing_page_url, module, status, result, error, analyzed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE topic_id = VALUES(topic_id), status = VALUES(status), result = VALUES(result), error = VALUES(error), analyzed_at = VALUES(analyzed_at)`;
const CA_INSERT = `INSERT INTO studio_competitor_analysis (user_id, project_id, topic_id, keyword_hash, competitor_page_id, url, module, status, result, error, analyzed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE status = VALUES(status), result = VALUES(result), error = VALUES(error), analyzed_at = VALUES(analyzed_at)`;

test('fake db upserts keyword analysis on (user, project, keyword_hash, module) and lists by topic', async () => {
  const db = createFakeStudioDb();
  await db.insert(KW_INSERT, [1, 'p1', 7, 'best school', 'h1', 'gsc', null, 'ngrams', 'failed', null, 'boom', '2026-01-01 00:00:00']);
  await db.insert(KW_INSERT, [1, 'p1', 7, 'best school', 'h1', 'gsc', null, 'ngrams', 'done', '{"a":1}', null, '2026-01-02 00:00:00']);
  await db.insert(KW_INSERT, [1, 'p1', 7, 'best school', 'h1', 'gsc', null, 'nlp', 'done', '{}', null, '2026-01-02 00:00:00']);
  await db.insert(KW_INSERT, [1, 'p1', 8, 'other', 'h2', 'topic', null, 'ngrams', 'done', '{}', null, '2026-01-02 00:00:00']);
  assert.equal(db.t.kwAnalysis.length, 3);
  const rows = await db.query('SELECT * FROM studio_keyword_analysis WHERE user_id = ? AND project_id = ? AND topic_id = ?', [1, 'p1', 7]);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.module === 'ngrams').status, 'done');
});

test('fake db upserts competitor analysis on (competitor_page_id, module) and lists by topic', async () => {
  const db = createFakeStudioDb();
  await db.insert(CA_INSERT, [1, 'p1', 7, 'h1', 11, 'https://a.com/x', 'nlp', 'failed', null, 'x', '2026-01-01 00:00:00']);
  await db.insert(CA_INSERT, [1, 'p1', 7, 'h1', 11, 'https://a.com/x', 'nlp', 'done', '{}', null, '2026-01-02 00:00:00']);
  await db.insert(CA_INSERT, [1, 'p1', 7, 'h1', 12, 'https://b.com/x', 'nlp', 'done', '{}', null, '2026-01-02 00:00:00']);
  assert.equal(db.t.compAnalysis.length, 2);
  const rows = await db.query('SELECT * FROM studio_competitor_analysis WHERE user_id = ? AND project_id = ? AND topic_id = ?', [1, 'p1', 7]);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.competitor_page_id === 11).status, 'done');
});
