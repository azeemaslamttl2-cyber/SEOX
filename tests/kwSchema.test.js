import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ensureKwTables, ensureGscHistoryIndex, ensureGscHistoryIndexes } from '../functions/_lib/kw-schema.js';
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
  assert.equal((await ensureGscHistoryIndex(null)).created, false);
});

function idxPool({ tableRows = 10, hasTable = true, hasIndex = false, createErr = null } = {}) {
  const calls = [];
  return {
    calls,
    query: async (sql) => {
      calls.push(sql);
      if (/information_schema\.TABLES/.test(sql)) return [hasTable ? [{ n: tableRows }] : [], []];
      if (/information_schema\.STATISTICS/.test(sql)) return [hasIndex ? [{ n: 1 }] : [], []];
      if (/CREATE INDEX/.test(sql) && createErr) throw createErr;
      return [[], []];
    }
  };
}
const err = (errno, code) => Object.assign(new Error(code || 'e'), { errno, code });

test('ensureGscHistoryIndex creates online with a short lock wait', async () => {
  const p = idxPool();
  assert.deepEqual(await ensureGscHistoryIndex(p), { created: true });
  assert.ok(p.calls.some((c) => /SET SESSION lock_wait_timeout = 5/.test(c)));
  const create = p.calls.find((c) => /CREATE INDEX/.test(c));
  assert.match(create, /idx_gsc_history_project_date ON gsc_history \(project_id, snapshot_date, query\(100\)\) ALGORITHM=INPLACE LOCK=NONE/);
});

test('ensureGscHistoryIndex skips: exists / no_table / too_large (force overrides) / busy', async () => {
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ hasIndex: true })), { created: false, reason: 'exists' });
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ hasTable: false })), { created: false, reason: 'no_table' });
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ tableRows: 6e6 })), { created: false, reason: 'too_large' });
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ tableRows: 100 }), { maxRows: 50 }), { created: false, reason: 'too_large' });
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ tableRows: 6e6 }), { force: true }), { created: true });
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ createErr: err(1205, 'ER_LOCK_WAIT_TIMEOUT') })), { created: false, reason: 'busy' });
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ createErr: err(1146, 'ER_NO_SUCH_TABLE') })), { created: false, reason: 'no_table' });
  assert.deepEqual(await ensureGscHistoryIndex(idxPool({ createErr: err(1061, 'ER_DUP_KEYNAME') })), { created: false, reason: 'exists' });
  await assert.rejects(ensureGscHistoryIndex(idxPool({ createErr: err(1, 'boom') })), /boom/);
});

test('ensureGscHistoryIndex uses a dedicated connection and releases it', async () => {
  const inner = idxPool();
  let released = 0;
  const pool = { getConnection: async () => ({ query: inner.query, release: () => { released++; } }) };
  assert.deepEqual(await ensureGscHistoryIndex(pool), { created: true });
  assert.equal(released, 1);
});

test('mysql_tables.sql mirrors the new tables', () => {
  const sql = fs.readFileSync('mysql_tables.sql', 'utf8');
  for (const t of ['project_keywords', 'project_keyword_rollups', 'project_business_context',
    'project_keyword_settings', 'project_keyword_relevance_log']) {
    assert.match(sql, new RegExp('CREATE TABLE IF NOT EXISTS `' + t + '`'));
  }
});

test('ready() creates kw tables only, never touches gsc_history; failures reset the memo', async () => {
  const logs = [];
  const origErr = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  const seen = [];
  try {
    __resetSyncSchemaMemoForTests();
    __setPoolForTests({ query: async (sql) => { seen.push(sql); return [[], []]; } });
    await ready(defaultDb);
    assert.ok(seen.some((s) => /project_keyword_rollups/.test(s)));
    assert.ok(!seen.some((s) => /INDEX .*gsc_history|information_schema.STATISTICS/.test(s)));
    assert.equal(logs.length, 0);

    __resetSyncSchemaMemoForTests();
    __setPoolForTests({ query: async (sql) => { if (/project_keywords\b/.test(sql)) throw new Error('nope'); return [[], []]; } });
    await ready(defaultDb);
    assert.ok(logs.some((l) => /ensureKwTables failed/.test(l)));
    const before = seen.length;
    __setPoolForTests({ query: async (sql) => { seen.push(sql); return [[], []]; } });
    await ready(defaultDb);
    assert.ok(seen.length > before); // memo was reset, so it retried
  } finally {
    console.error = origErr;
    __setPoolForTests(null);
    __resetSyncSchemaMemoForTests();
  }
});

/**
 * Collation scanner. Flags a quoted SQL string that mentions user_projects/users
 * AND has a column-to-column comparison (alias.col = alias.col on a string column,
 * incl. comma joins and subselects) without COLLATE utf8mb4_general_ci.
 * Bound-parameter (?) comparisons are allowed.
 */
const STR_COLS = '(?:project_id|domain|project_name|email|site_url|name)';
const COL_COL = new RegExp(`\\b\\w+\\.${STR_COLS}\\s*=\\s*\\w+\\.${STR_COLS}\\b`, 'i');
function scanCollation(text) {
  const bad = [];
  for (const m of text.matchAll(/[`'"]([^`'"]*\b(?:user_projects|users)\b[^`'"]*)[`'"]/gi)) {
    const sql = m[1];
    const hit = COL_COL.exec(sql);
    if (hit && !/COLLATE\s+utf8mb4_general_ci/i.test(sql)) bad.push(hit[0]);
  }
  return bad;
}

test('collation scanner flags known-bad SQL and passes good SQL (self-test)', () => {
  assert.equal(scanCollation("'SELECT 1 FROM project_keywords k JOIN user_projects p ON p.project_id = k.project_id'").length, 1);
  assert.equal(scanCollation("'SELECT 1 FROM project_keywords k, user_projects p WHERE k.project_id = p.project_id'").length, 1);
  assert.equal(scanCollation("'SELECT 1 FROM k WHERE EXISTS (SELECT 1 FROM user_projects p WHERE p.project_id = k.project_id)'").length, 1);
  assert.equal(scanCollation("'SELECT 1 FROM k JOIN user_projects p ON p.project_id = k.project_id COLLATE utf8mb4_general_ci'").length, 0);
  assert.equal(scanCollation("'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ?'").length, 0);
});

test('source scan: kw*/keyword-intelligence* sources compare string columns against user_projects/users only with COLLATE', () => {
  const roots = [path.resolve('functions/_lib'), path.resolve('functions/api/keywords')];
  let scanned = 0;
  for (const dir of roots) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const isKw = dir.endsWith('keywords') ? /\.js$/.test(f) : /^(kw|keyword-intelligence).*\.js$/.test(f);
      if (!isKw || f.endsWith('.test.js')) continue;
      scanned++;
      assert.deepEqual(scanCollation(fs.readFileSync(path.join(dir, f), 'utf8')), [], f);
    }
  }
  assert.ok(scanned >= 2);
});

test('lock_wait_timeout is restored on success, on a busy skip, and on throw', async () => {
  const restores = (p) => p.calls.filter((c) => /lock_wait_timeout = DEFAULT/.test(c)).length;
  const ok = idxPool();
  await ensureGscHistoryIndex(ok);
  assert.equal(restores(ok), 1);
  const busy = idxPool({ createErr: err(1205, 'ER_LOCK_WAIT_TIMEOUT') });
  await ensureGscHistoryIndex(busy);
  assert.equal(restores(busy), 1);
  const boom = idxPool({ createErr: err(1, 'boom') });
  await assert.rejects(ensureGscHistoryIndex(boom), /boom/);
  assert.equal(restores(boom), 1);
  // No SET issued on early skips -> nothing to restore.
  const exists = idxPool({ hasIndex: true });
  await ensureGscHistoryIndex(exists);
  assert.equal(restores(exists), 0);
});

test('failed restore destroys the dedicated connection; otherwise it is released', async () => {
  const mk = (failRestore) => {
    const inner = idxPool();
    const st = { released: 0, destroyed: 0 };
    const conn = {
      query: async (sql, p) => {
        if (failRestore && /DEFAULT/.test(sql)) throw new Error('restore failed');
        return inner.query(sql, p);
      },
      release: () => { st.released++; },
      destroy: () => { st.destroyed++; }
    };
    return { st, pool: { getConnection: async () => conn } };
  };
  const bad = mk(true);
  assert.deepEqual(await ensureGscHistoryIndex(bad.pool), { created: true });
  assert.deepEqual(bad.st, { released: 0, destroyed: 1 });
  const good = mk(false);
  await ensureGscHistoryIndex(good.pool);
  assert.deepEqual(good.st, { released: 1, destroyed: 0 });

  // No destroy available: still released.
  const inner = idxPool();
  let released = 0;
  const pool = { getConnection: async () => ({
    query: async (sql, p) => { if (/DEFAULT/.test(sql)) throw new Error('x'); return inner.query(sql, p); },
    release: () => { released++; }
  }) };
  await ensureGscHistoryIndex(pool);
  assert.equal(released, 1);
});

test('ensureGscHistoryIndexes ensures both indexes with a per-index result map', async () => {
  const p = idxPool();
  const r = await ensureGscHistoryIndexes(p);
  assert.deepEqual(r, { idx_gsc_history_project_date: { created: true }, idx_gsc_history_project_query: { created: true } });
  const creates = p.calls.filter((c) => /CREATE INDEX/.test(c));
  assert.equal(creates.length, 2);
  assert.match(creates[1], /idx_gsc_history_project_query ON gsc_history \(project_id, query\(150\), snapshot_date\) ALGORITHM=INPLACE LOCK=NONE/);
  assert.equal(p.calls.filter((c) => /lock_wait_timeout = DEFAULT/.test(c)).length, 1);
  const ex = await ensureGscHistoryIndexes(idxPool({ hasIndex: true }));
  assert.equal(ex.idx_gsc_history_project_query.reason, 'exists');
  const big = await ensureGscHistoryIndexes(idxPool({ tableRows: 6e6 }));
  assert.equal(big.idx_gsc_history_project_date.reason, 'too_large');
  const nt = await ensureGscHistoryIndexes(idxPool({ hasTable: false }));
  assert.equal(nt.idx_gsc_history_project_query.reason, 'no_table');
  const busy = await ensureGscHistoryIndexes(idxPool({ createErr: err(1205, 'ER_LOCK_WAIT_TIMEOUT') }));
  assert.equal(busy.idx_gsc_history_project_date.reason, 'busy');
  const long = await ensureGscHistoryIndexes(idxPool({ createErr: err(1071, 'ER_TOO_LONG_KEY') }));
  assert.equal(long.idx_gsc_history_project_query.reason, 'key_too_long');
  await assert.rejects(ensureGscHistoryIndexes(idxPool({ createErr: err(1, 'boom') })), /boom/);
  let released = 0;
  const inner = idxPool();
  await ensureGscHistoryIndexes({ getConnection: async () => ({ query: inner.query, release: () => { released++; } }) });
  assert.equal(released, 1);
});

test('regression: every generated CREATE INDEX uses space-separated ALGORITHM=INPLACE LOCK=NONE (no comma)', async () => {
  const p = idxPool();
  await ensureGscHistoryIndexes(p);
  const creates = p.calls.filter((c) => /CREATE INDEX/.test(c));
  assert.equal(creates.length, 2);
  for (const c of creates) {
    assert.match(c, /\) ALGORITHM=INPLACE LOCK=NONE$/);
    assert.doesNotMatch(c, /ALGORITHM=INPLACE\s*,/);
  }
  // Source guard: no comma form anywhere in the schema modules.
  for (const f of ['kw-schema.js', 'sync-schema.js', 'sync-crawl-schema.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join('functions/_lib', f), 'utf8'), /CREATE INDEX[^`]*ALGORITHM=\w+\s*,/);
  }
});

test('ER_PARSE_ERROR (1064) is thrown, never reported as busy', async () => {
  await assert.rejects(ensureGscHistoryIndexes(idxPool({ createErr: err(1064, 'ER_PARSE_ERROR') })), /ER_PARSE_ERROR/);
});
