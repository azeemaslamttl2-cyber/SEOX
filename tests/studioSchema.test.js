import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ensureStudioTables, STUDIO_TABLES, STUDIO_STATEMENTS } from '../functions/_lib/studio-schema.js';
import { ready, defaultDb, __resetStudioSchemaMemoForTests, __setStudioPoolForTests } from '../functions/_lib/studio-store.js';

async function collect() {
  const calls = [];
  await ensureStudioTables({ query: async (sql) => { calls.push(sql); return [{}, []]; } });
  return calls;
}

test('ensureStudioTables creates every studio table, additive and idempotent', async () => {
  const calls = await collect();
  assert.equal(calls.length, STUDIO_TABLES.length);
  assert.equal(STUDIO_TABLES.length, 17);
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
