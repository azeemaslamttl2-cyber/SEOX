import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { saveToolResult, onRequest } from '../functions/api/projects.js';
import { configureMysqlConnection, query, getPool } from '../functions/_lib/mysql.js';

function loadEnv() {
  const env = {};
  for (const f of ['.env', '.env.local']) {
    try {
      for (const line of fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^([A-Z_0-9]+)=(.*)$/);
        if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    } catch { /* none */ }
  }
  return env;
}
const env = loadEnv();
const dbOk = Boolean(env.MYSQL_HOST === '127.0.0.1' && env.MYSQL_DATABASE);

test('MySQL: newer save wins over a late older save; projects stay isolated; failed data never needed to overwrite', { skip: !dbOk }, async () => {
  configureMysqlConnection(env);
  const user = Number((await query('SELECT id FROM users ORDER BY id LIMIT 1'))[0]?.id);
  if (!user) return; // no users in this database
  const A = 'zz-sync-a.test';
  const B = 'zz-sync-b.test';
  const cleanup = async () => {
    await query('DELETE FROM tool_results WHERE user_id = ? AND project_id IN (?, ?)', [user, A, B]);
    await query('DELETE FROM user_projects WHERE user_id = ? AND project_id IN (?, ?)', [user, A, B]);
  };
  await cleanup();
  const data = (url, result) => ({ project_url: url, result, updated_at: new Date().toISOString().replace('T', ' ').replace('Z', '') });
  const read = async (project, key = 'speed') => {
    const row = (await query('SELECT result FROM tool_results WHERE user_id = ? AND project_id = ? AND tool_key = ?', [user, project, key]))[0];
    return row ? (typeof row.result === 'string' ? JSON.parse(row.result) : row.result) : null;
  };
  try {
    const t1 = '2026-11-25T10:00:00.000Z';
    const t2 = '2026-11-25T10:00:05.000Z';
    // project A: first result, then a newer one, then a LATE OLDER one that must be ignored
    await saveToolResult(user, A, 'speed', data('https://a.test', { mobile: { score: 69 }, desktop: { score: 67 }, syncedAt: t1 }));
    await saveToolResult(user, A, 'speed', data('https://a.test', { mobile: { score: 85 }, desktop: { score: 91 }, syncedAt: t2 }));
    const late = await saveToolResult(user, A, 'speed', data('https://a.test', { mobile: { score: 11 }, desktop: { score: 12 }, syncedAt: t1 }));
    assert.equal(late.stale, true);
    assert.equal((await read(A)).mobile.score, 85, 'newest result is kept');

    // project B is untouched by A's saves, and has its own value
    await saveToolResult(user, B, 'speed', data('https://b.test', { mobile: { score: 65 }, desktop: { score: 72 }, syncedAt: t1 }));
    await saveToolResult(user, A, 'speed', data('https://a.test', { mobile: { score: 90 }, desktop: { score: 95 }, syncedAt: '2026-11-25T10:01:00.000Z' }));
    assert.equal((await read(B)).mobile.score, 65);
    assert.equal((await read(A)).mobile.score, 90);

    // results saved without a stamp (older clients / server-side writers) still save normally
    await saveToolResult(user, A, 'speed', data('https://a.test', { mobile: { score: 50 }, desktop: { score: 55 } }));
    assert.equal((await read(A)).mobile.score, 50);
    // ...and a stamped save after that is accepted (nothing newer is stored)
    await saveToolResult(user, A, 'speed', data('https://a.test', { mobile: { score: 77 }, desktop: { score: 78 }, syncedAt: '2026-11-25T10:02:00.000Z' }));
    assert.equal((await read(A)).mobile.score, 77);
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  try { if (dbOk) await getPool().end(); } catch { /* ignore */ }
});
