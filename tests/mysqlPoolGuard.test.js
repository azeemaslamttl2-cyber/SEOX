import test from 'node:test';
import assert from 'node:assert/strict';
import { configureMysqlConnection, getPool } from '../functions/_lib/mysql.js';

const DB = { MYSQL_HOST: 'db.local', MYSQL_PORT: '3306', MYSQL_USER: 'app', MYSQL_PASSWORD: 'secret', MYSQL_DATABASE: 'appdb' };

test('configureMysqlConnection ignores an env without database settings (the shared pool must not be swapped or closed)', async () => {
  configureMysqlConnection(DB);
  const pool = getPool();
  // helpers that were handed process.env / {} / a partial env must be no-ops
  configureMysqlConnection({});
  configureMysqlConnection({ NODE_ENV: 'production', PATH: '/usr/bin' });
  configureMysqlConnection(undefined);
  configureMysqlConnection(null);
  assert.equal(getPool(), pool, 'pool identity unchanged');
  await assert.doesNotReject(async () => { pool.pool.config.connectionConfig; }); // still usable, not ended
  assert.equal(pool.pool._closed, false);
  await pool.end();
});

test('a different, complete database config still replaces the pool', async () => {
  configureMysqlConnection({ ...DB, MYSQL_DATABASE: 'one' });
  const first = getPool();
  configureMysqlConnection({ ...DB, MYSQL_DATABASE: 'two' });
  const second = getPool();
  assert.notEqual(second, first);
  await second.end();
});
