import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import * as store from '../functions/_lib/acl-store.js';
import { configureMysqlConnection } from '../functions/_lib/mysql.js';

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

test('MySQL: create with profile, edit profile/email/password, guards', { skip: !dbOk }, async () => {
  configureMysqlConnection(env);
  const db = store.defaultDb;
  const A = 'zz-user-edit-a@example.test';
  const B = 'zz-user-edit-b@example.test';
  const S = 'zz-user-edit-super@example.test';
  const cleanup = async () => {
    for (const e of [A, B, S, 'zz-user-edit-a2@example.test']) {
      const u = await db.queryOne('SELECT id FROM users WHERE email = ?', [e]);
      if (u) { await db.update('DELETE FROM acl_user_roles WHERE user_id = ?', [u.id]); await db.update('DELETE FROM users WHERE id = ?', [u.id]); }
    }
  };
  await cleanup();
  const actor = { id: 1 };
  const access = { isSuper: true, permissions: null };
  try {
    const created = await store.createUser(actor, access, { email: A, displayName: 'Zed One', password: 'correct-horse-1', firstName: 'Zed', lastName: 'One', phone: '+92 300 0000000', country: 'Pakistan', timezone: 'Asia/Karachi' });
    assert.equal(created.user.firstName, 'Zed');
    assert.equal(created.user.timezone, 'Asia/Karachi');
    const id = created.user.id;

    // profile edit leaves the password alone
    const before = await db.queryOne('SELECT password_hash FROM users WHERE id = ?', [id]);
    const edited = await store.updateUser(actor, id, { displayName: 'Zed Updated', phone: '', city: 'Lahore' });
    assert.equal(edited.user.displayName, 'Zed Updated');
    assert.equal(edited.user.phone, '');
    assert.equal(edited.user.city, 'Lahore');
    assert.equal((await db.queryOne('SELECT password_hash FROM users WHERE id = ?', [id])).password_hash, before.password_hash);

    // validation + uniqueness
    await assert.rejects(() => store.updateUser(actor, id, { email: 'not-an-email' }), (e) => e.status === 400);
    await assert.rejects(() => store.updateUser(actor, id, { password: 'short' }), (e) => e.status === 400);
    await store.createUser(actor, access, { email: B, password: 'another-long-pass-2' });
    await assert.rejects(() => store.updateUser(actor, id, { email: B.toUpperCase() }), (e) => e.status === 409);

    // email + password change
    const A2 = 'zz-user-edit-a2@example.test';
    await store.updateUser(actor, id, { email: A2, password: 'brand-new-password-3' });
    const row = await db.queryOne('SELECT email, password_hash FROM users WHERE id = ?', [id]);
    assert.equal(row.email, A2);
    assert.ok(await bcrypt.compare('brand-new-password-3', row.password_hash));

    // the audit entry never contains the password
    const log = await db.queryOne("SELECT after_json FROM acl_audit_log WHERE action = 'user.update' AND target_id = ? ORDER BY id DESC LIMIT 1", [String(id)]).catch(() => null);
    if (log) assert.ok(!JSON.stringify(log).includes('brand-new-password-3'));

    // Super Admin accounts are not editable here; unknown ids 404
    await store.createUser(actor, access, { email: S, password: 'super-long-password-4' });
    await db.update('UPDATE users SET is_admin = 1 WHERE email = ?', [S]);
    const sid = (await db.queryOne('SELECT id FROM users WHERE email = ?', [S])).id;
    await assert.rejects(() => store.updateUser(actor, sid, { displayName: 'x' }), (e) => e.status === 403);
    await assert.rejects(() => store.updateUser(actor, 999999999, { displayName: 'x' }), (e) => e.status === 404);
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  try {
    const { getPool } = await import('../functions/_lib/mysql.js');
    if (dbOk) await getPool().end();
  } catch { /* ignore */ }
});
