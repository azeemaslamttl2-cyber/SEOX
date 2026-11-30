import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as reg from '../functions/_lib/acl-registry.js';
import * as store from '../functions/_lib/acl-store.js';
import { enforceRequestAccess } from '../functions/_lib/acl-guard.js';
import { handleAclRequest } from '../functions/api/acl.js';
import { configureMysqlConnection } from '../functions/_lib/mysql.js';

// ---------- registry ----------

test('registry: unique keys, valid actions, admin modules are not legacy', () => {
  const keys = reg.MODULES.map((m) => m.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const m of reg.MODULES) {
    for (const a of m.actions) assert.ok(reg.STANDARD_ACTIONS.includes(a), `${m.key}:${a}`);
    if (m.key.startsWith('admin.')) assert.equal(Boolean(m.legacy), false, m.key);
  }
  const legacy = reg.legacyMemberPermissions().map(([m, a]) => `${m}:${a}`);
  assert.ok(legacy.includes('seo.auditor:execute'));
  assert.ok(!legacy.some((p) => p.startsWith('admin.')));
  assert.ok(reg.getModule('admin.roles').superOnly);
});

test('registry: API path -> module (longest prefix) and method -> action', () => {
  assert.equal(reg.moduleForApiPath('/api/gbp/jobs').key, 'local.gbp');
  assert.equal(reg.moduleForApiPath('/api/tech-seo/w3c/validate').key, 'seo.tech.w3c');
  assert.equal(reg.moduleForApiPath('/api/tech-seo/other').key, 'seo.tech');
  assert.equal(reg.moduleForApiPath('/api/settings/ai-providers').key, 'admin.system_settings');
  assert.equal(reg.moduleForApiPath('/api/settings/public'), null);
  assert.equal(reg.moduleForApiPath('/api/settings/ai-active'), null);
  assert.equal(reg.moduleForApiPath('/api/settings/user-thing').key, 'settings');
  assert.equal(reg.moduleForApiPath('/api/proxy'), null, 'shared gateways are unmapped');
  assert.equal(reg.moduleForApiPath('/api/acl'), null, 'the ACL API guards itself');
  assert.equal(reg.actionForRequest(reg.getModule('seo.auditor'), 'POST'), 'execute');
  assert.equal(reg.actionForRequest(reg.getModule('projects'), 'POST'), 'create');
  assert.equal(reg.actionForRequest(reg.getModule('projects'), 'DELETE'), 'delete');
  assert.equal(reg.actionForRequest(reg.getModule('projects'), 'GET'), 'view');
});

// ---------- guard ----------

const mk = (method, path) => new Request(`http://x${path}`, { method });
const limited = { isSuper: false, permissions: new Set(['seo.auditor:view']) };

test('guard: super admin and unmapped paths never touch ACL', async () => {
  const deps = { resolveAccess: async () => { throw new Error('should not run'); } };
  await enforceRequestAccess(mk('POST', '/api/gbp/jobs'), { id: 1, admin: true }, {}, deps);
  await enforceRequestAccess(mk('POST', '/api/proxy'), { id: 2, admin: false }, {}, deps);
});

test('guard: report mode records but allows; enforce mode blocks with 403; allowed passes', async () => {
  const calls = [];
  const base = { resolveAccess: async () => limited, recordDenial: async (...a) => calls.push(a) };
  await enforceRequestAccess(mk('POST', '/api/auditor'), { id: 5, admin: false }, {}, { ...base, getMode: async () => ({ default: 'report', modules: {} }) });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 4), [5, 'seo.auditor', 'execute', 'report']);

  await assert.rejects(
    enforceRequestAccess(mk('POST', '/api/auditor'), { id: 5, admin: false }, {}, { ...base, getMode: async () => ({ default: 'report', modules: { 'seo.auditor': 'enforce' } }) }),
    (e) => e.status === 403 && e.code === 'ACL_DENIED'
  );
  // a GET is `view`, which this role holds
  await enforceRequestAccess(mk('GET', '/api/auditor'), { id: 5, admin: false }, {}, { ...base, getMode: async () => ({ default: 'enforce', modules: {} }) });
  assert.equal(calls.length, 2);
});

test('guard: internal errors fail open; ACL_DISABLED bypasses', async () => {
  await enforceRequestAccess(mk('POST', '/api/auditor'), { id: 5, admin: false }, {}, { resolveAccess: async () => { throw new Error('db down'); } });
  await enforceRequestAccess(mk('POST', '/api/auditor'), { id: 5, admin: false }, { ACL_DISABLED: '1' }, { resolveAccess: async () => { throw new Error('nope'); } });
});

// ---------- API: authorization of the ACL endpoints themselves ----------

const call = (method, qs, body, deps) =>
  handleAclRequest({ request: new Request(`http://x/api/acl${qs}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), env: {} }, deps);

test('API: role/user management requires the matching permission (ordinary user -> 403, unauthenticated -> 401)', async () => {
  const attempts = [];
  const deps = {
    requireUser: async () => ({ id: 9, admin: false }),
    store: { resolveAccess: async () => limited, recordAttempt: async (...a) => attempts.push(a), getMode: async () => ({ default: 'report', modules: {} }) },
  };
  assert.equal((await call('GET', '?view=roles', null, deps)).status, 403);
  assert.equal((await call('POST', '', { action: 'role.create', name: 'X' }, deps)).status, 403);
  assert.equal((await call('POST', '', { action: 'user.role', userId: 1, roleId: 2 }, deps)).status, 403);
  assert.equal(attempts.length, 3, 'unauthorized attempts are audited');
  assert.equal((await call('GET', '?view=me', null, deps)).status, 200, 'any signed-in user may read their own access');
  const denied = await call('GET', '?view=roles', null, { requireUser: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); }, store: {} });
  assert.equal(denied.status, 401);
});

// ---------- MySQL integration ----------

function loadEnv() {
  const env = {};
  for (const f of ['.env', '.env.local']) {
    try {
      for (const line of fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^(MYSQL_\w+)=(.*)$/);
        if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    } catch { /* none */ }
  }
  return env;
}
const env = loadEnv();
const dbAvailable = Boolean(env.MYSQL_HOST === '127.0.0.1' && env.MYSQL_DATABASE);

test('MySQL: super admin protection, role rules, escalation guard, user rules, audit', { skip: !dbAvailable }, async () => {
  configureMysqlConnection(env);
  const db = store.defaultDb;
  const tag = `zz_acl_${Date.now()}`;
  const created = { users: [], roles: [] };
  const rejects = async (p, status) => assert.rejects(p, (e) => e.status === status, `expected ${status}`);
  try {
    await store.ready(db);
    const superRole = (await store.listRoles()).find((r) => r.isSuper);
    assert.ok(superRole && superRole.isSystem);
    const legacy = (await store.listRoles()).find((r) => r.isDefault);
    assert.ok(legacy.permissionCount > 10);

    // a Super Admin actor (flag-based, as in production) and ordinary users
    const superAccess = await store.resolveAccess({ id: 1, admin: true });
    assert.equal(store.can(superAccess, 'any.future.module', 'anything'), true);
    const actor = { id: 1 };
    const u = async (name, roleId) => { const r = await store.createUser(actor, superAccess, { email: `${tag}_${name}@example.test`, password: 'correct-horse-battery', roleId }); created.users.push(r.user.id); return r.user.id; };

    // ---- Super Admin role protection
    await rejects(store.updateRole(actor, superRole.id, { name: 'Hacked' }), 403);
    await rejects(store.updateRole(actor, superRole.id, { active: false }), 403);
    await rejects(store.deleteRole(actor, superRole.id), 403);
    await rejects(store.setRolePermissions(actor, superAccess, superRole.id, []), 403);
    await rejects(store.deleteRole(actor, legacy.id), 409);

    // ---- role CRUD
    const seo = await store.createRole(actor, { name: `${tag} SEO Manager`, description: 'x' });
    created.roles.push(seo.id);
    await rejects(store.createRole(actor, { name: `${tag} seo manager` }), 409); // duplicate (case-insensitive)
    await rejects(store.createRole(actor, { name: 'a' }), 400);
    const renamed = await store.updateRole(actor, seo.id, { name: `${tag} SEO Lead`, description: 'y' });
    assert.equal(renamed.name, `${tag} SEO Lead`);

    // ---- permissions
    await rejects(store.setRolePermissions(actor, superAccess, seo.id, [['seo.auditor', 'delete']]), 400); // invalid action for module
    await rejects(store.setRolePermissions(actor, superAccess, seo.id, [['nope', 'view']]), 400);
    await rejects(store.setRolePermissions(actor, superAccess, seo.id, [['admin.roles', 'view']]), 403); // superOnly
    const withPerms = await store.setRolePermissions(actor, superAccess, seo.id, [['seo.auditor', 'view'], ['seo.auditor', 'execute'], ['admin.users', 'view'], ['admin.users', 'manage']]);
    assert.equal(withPerms.permissions.length, 4);
    const trimmed = await store.setRolePermissions(actor, superAccess, seo.id, [['seo.auditor', 'view'], ['seo.auditor', 'execute'], ['admin.users', 'view'], ['admin.users', 'manage']]);
    assert.equal(trimmed.permissions.length, 4, 'idempotent');

    // ---- escalation guard: a non-super actor can only grant what they hold
    const lowRole = await store.createRole(actor, { name: `${tag} Low` });
    created.roles.push(lowRole.id);
    await store.setRolePermissions(actor, superAccess, lowRole.id, [['seo.auditor', 'view']]);
    const mgrId = await u('mgr', seo.id);
    const mgrAccess = await store.resolveAccess({ id: mgrId, admin: false }, db, Date.now() + 1e6);
    assert.equal(store.can(mgrAccess, 'seo.auditor', 'execute'), true);
    assert.equal(store.can(mgrAccess, 'seo.on_page', 'view'), false);
    assert.equal(store.can(mgrAccess, 'admin.roles', 'view'), false);
    await rejects(store.setRolePermissions({ id: mgrId }, mgrAccess, lowRole.id, [['seo.auditor', 'view'], ['seo.on_page', 'view']]), 403);
    await rejects(store.assignUserRole({ id: mgrId }, mgrAccess, await u('victim', null), legacy.id), 403); // legacy has perms the manager lacks

    // ---- user rules
    const plainId = await u('plain', null);
    const plainAccess = await store.resolveAccess({ id: plainId, admin: false }, db, Date.now() + 2e6);
    assert.equal(plainAccess.role.key, 'legacy_member', 'users with no assignment get the default role');
    assert.equal(store.can(plainAccess, 'seo.auditor', 'execute'), true);
    assert.equal(store.can(plainAccess, 'admin.users', 'view'), false);

    await rejects(store.assignUserRole(actor, superAccess, plainId, superRole.id), 403);          // cannot hand out Super Admin
    await rejects(store.assignUserRole({ id: plainId }, plainAccess, plainId, seo.id), 403);      // cannot change own role
    const after = await store.assignUserRole(actor, superAccess, plainId, lowRole.id);
    assert.equal(after.role.name, lowRole.name);

    // a flag-based super admin cannot be re-roled or deactivated through user management
    const adminId = await u('admin', null);
    await db.update('UPDATE users SET is_admin = 1 WHERE id = ?', [adminId]);
    await rejects(store.assignUserRole(actor, superAccess, adminId, seo.id), 403);
    await rejects(store.setUserActive(actor, adminId, false), 403);
    const lst = await store.listUsers({ q: `${tag}_admin` });
    assert.equal(lst.items[0].isSuperAdmin, true);
    await rejects(store.setUserActive({ id: plainId }, plainId, false), 403);                      // not yourself

    // deactivation (existing is_active flag, which requireUser already honours)
    await store.setUserActive(actor, plainId, false);
    assert.equal((await db.queryOne('SELECT is_active FROM users WHERE id = ?', [plainId])).is_active, 0);
    await store.setUserActive(actor, plainId, true);

    // role in use cannot be deleted/deactivated; after reassigning it can
    await rejects(store.deleteRole(actor, lowRole.id), 409);
    await rejects(store.updateRole(actor, lowRole.id, { active: false }), 409);
    await store.assignUserRole(actor, superAccess, plainId, null);
    assert.equal((await store.getUserAccess(plainId)).role.key, 'legacy_member');
    await store.updateRole(actor, lowRole.id, { active: false });
    await rejects(store.assignUserRole(actor, superAccess, plainId, lowRole.id), 409);             // inactive role
    await store.deleteRole(actor, lowRole.id);
    created.roles = created.roles.filter((id) => id !== lowRole.id);

    // duplicate email
    await assert.rejects(store.createUser(actor, superAccess, { email: `${tag}_plain@example.test`, password: 'correct-horse-battery' }), (e) => e.status === 409);
    await assert.rejects(store.createUser(actor, superAccess, { email: `${tag}_x@example.test`, password: 'short' }), (e) => e.status === 400);

    // ---- enforcement mode + audit trail
    await store.setMode(actor.id, { modules: { 'seo.auditor': 'enforce' } });
    const mode = await store.getMode(db, 0);
    assert.equal(store.modeFor(mode, 'seo.auditor'), 'enforce');
    assert.equal(store.modeFor(mode, 'seo.on_page'), 'report');
    await store.setMode(actor.id, { modules: { 'seo.auditor': null } });
    const log = await store.listAudit({ pageSize: 200 });
    const actions = new Set(log.items.map((i) => i.action));
    for (const a of ['role.create', 'role.update', 'role.permissions', 'role.delete', 'user.create', 'user.role', 'user.deactivate', 'user.activate', 'enforcement.update']) assert.ok(actions.has(a), a);
  } finally {
    for (const id of created.users) {
      await db.update('DELETE FROM acl_user_roles WHERE user_id = ?', [id]);
      await db.update('DELETE FROM users WHERE id = ?', [id]);
    }
    for (const id of created.roles) {
      await db.update('DELETE FROM acl_role_permissions WHERE role_id = ?', [id]);
      await db.update('DELETE FROM acl_roles WHERE id = ?', [id]);
    }
    await db.update("DELETE FROM acl_roles WHERE name LIKE ?", [`${tag}%`]);
    await db.update("DELETE FROM acl_settings WHERE setting_key = 'enforcement'");
  }
});

test.after(async () => {
  try {
    const { getPool } = await import('../functions/_lib/mysql.js');
    if (dbAvailable) await getPool().end();
  } catch { /* ignore */ }
});
