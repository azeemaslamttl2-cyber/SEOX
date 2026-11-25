/**
 * ACL / RBAC persistence + rules. Every function takes an optional LAST `db` argument
 * ({ query, queryOne, insert, update, transaction? }) so tests can inject a fake.
 *
 * Hard rules enforced HERE (server side), never only in the UI:
 *  - Super Admin = users.is_admin=1 OR users.role='admin' (existing columns, untouched) OR the
 *    protected `super_admin` role. It always has every permission on every module (registered or future).
 *  - The super_admin role cannot be edited, deactivated, deleted or granted through ACL APIs.
 *  - A Super Admin user cannot be re-roled or deactivated through ACL user management.
 *  - superOnly modules can never be granted to another role.
 *  - Non-super actors can only grant / assign what they hold themselves (no self-escalation).
 *  - A role with users assigned cannot be deleted or deactivated until they are reassigned.
 *  - No existing table is altered or deleted from, except users.is_active / a new users row when an
 *    administrator explicitly deactivates / creates a user.
 */
import bcrypt from 'bcryptjs';
import * as mysql from './mysql.js';
import { defaultDb, toSqlUtc } from './page-urls-store.js';
import { ensureAclTables } from './acl-schema.js';
import {
  MODULES, SUPER_ROLE_KEY, DEFAULT_ROLE_KEY, getModule, isValidPermission, moduleActions, legacyMemberPermissions,
} from './acl-registry.js';

export { defaultDb };

const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));
const int = (v, lo, hi, d) => Math.max(lo, Math.min(Number.parseInt(v, 10) || d, hi));
const pad = (n) => String(n).padStart(2, '0');
const dayUtc = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parseJson = (v) => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v);
const tx = (db, fn) => (db.transaction ? db.transaction(fn) : fn(db));

let readyPromise = null;
let poolOverride = null;
export function __resetAclMemoForTests() { readyPromise = null; accessCache.clear(); modeCache = null; }
export function __setPoolForTests(pool) { poolOverride = pool; }

// ------------------------------------------------------------------ bootstrap

export async function syncModules(db = defaultDb, now = new Date()) {
  const at = toSqlUtc(now);
  for (const m of MODULES) {
    await db.query(
      `INSERT INTO acl_modules (module_key, name, module_group, actions, super_only, registered_at, updated_at)
       VALUES (?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), module_group = VALUES(module_group),
         actions = VALUES(actions), super_only = VALUES(super_only), updated_at = VALUES(updated_at)`,
      [m.key, m.name, m.group, JSON.stringify(moduleActions(m)), m.superOnly ? 1 : 0, at, at]
    );
  }
}

async function seedRoles(db, now) {
  const at = toSqlUtc(now);
  await db.query(
    `INSERT IGNORE INTO acl_roles (role_key, name, description, is_system, is_super, is_default, active, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [SUPER_ROLE_KEY, 'Super Admin', 'Unrestricted access to the entire application. Protected system role.', 1, 1, 0, 1, at, at]
  );
  const res = await db.query(
    `INSERT IGNORE INTO acl_roles (role_key, name, description, is_system, is_super, is_default, active, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [DEFAULT_ROLE_KEY, 'Legacy Member', 'Default role: everything ordinary users could use before access control was introduced. Edit to tighten.', 0, 0, 1, 1, at, at]
  );
  // Permissions are written only when the role is created for the first time, so later edits are never overwritten.
  if (Number(res?.affectedRows || 0) > 0) {
    const role = await db.queryOne('SELECT id FROM acl_roles WHERE role_key = ?', [DEFAULT_ROLE_KEY]);
    for (const [moduleKey, action] of legacyMemberPermissions()) {
      await db.query('INSERT IGNORE INTO acl_role_permissions (role_id, module_key, action) VALUES (?,?,?)', [role.id, moduleKey, action]);
    }
    await db.query(
      `INSERT INTO acl_audit_log (actor_user_id, action, target_type, target_id, note, created_at) VALUES (NULL,'system.seed','role',?,?,?)`,
      [DEFAULT_ROLE_KEY, 'Seeded Legacy Member with pre-ACL access', at]
    );
  }
}

export async function ready(db = defaultDb) {
  if (db !== defaultDb) return;
  if (!readyPromise) {
    readyPromise = (async () => {
      await ensureAclTables(poolOverride || mysql.getPool());
      await syncModules(db);
      await seedRoles(db, new Date());
    })().catch((e) => { readyPromise = null; throw e; });
  }
  await readyPromise;
}

// ------------------------------------------------------------------ audit

export async function audit(db, actorId, action, targetType, targetId, before, after, note) {
  await db.query(
    `INSERT INTO acl_audit_log (actor_user_id, action, target_type, target_id, before_value, after_value, note, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [actorId == null ? null : Number(actorId) || null, action, targetType || null, targetId == null ? null : String(targetId),
      before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after), clip(note, 500), toSqlUtc(new Date())]
  );
}

/** Audit entry for another admin feature (e.g. email settings). Never throws. */
export async function auditEvent(actorId, action, targetType, targetId, before, after, db = defaultDb) {
  try { await ready(db); await audit(db, actorId, action, targetType, targetId, before, after); } catch { /* never throw from auditing */ }
}

export async function recordAttempt(actorId, action, targetId, note, db = defaultDb) {
  try { await ready(db); await audit(db, actorId, action, 'attempt', targetId, undefined, undefined, note); } catch { /* never throw from auditing */ }
}

export async function listAudit({ page, pageSize, action, actorId } = {}, db = defaultDb) {
  await ready(db);
  const size = int(pageSize, 1, 200, 50);
  const p = int(page, 1, 1e6, 1);
  const where = [];
  const params = [];
  if (action) { where.push('action LIKE ?'); params.push(`${String(action).slice(0, 40)}%`); }
  if (actorId) { where.push('actor_user_id = ?'); params.push(Number(actorId)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await db.query(
    `SELECT id, actor_user_id, action, target_type, target_id, before_value, after_value, note, created_at FROM acl_audit_log ${w} ORDER BY id DESC LIMIT ${size} OFFSET ${(p - 1) * size}`, params);
  const total = await db.queryOne(`SELECT COUNT(*) AS c FROM acl_audit_log ${w}`, params);
  return {
    items: (rows || []).map((r) => ({
      id: Number(r.id), actorUserId: r.actor_user_id == null ? null : Number(r.actor_user_id), action: r.action, targetType: r.target_type,
      targetId: r.target_id, before: parseJson(r.before_value), after: parseJson(r.after_value), note: r.note, createdAt: iso(r.created_at),
    })),
    total: Number(total?.c || 0), page: p, pageSize: size,
  };
}

function iso(v) {
  if (!v) return null;
  if (v instanceof Date) return new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds())).toISOString();
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(String(v));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toISOString() : null;
}

// ------------------------------------------------------------------ users / super admin

export const isSuperUserRow = (u) => Boolean(u) && (Number(u.is_admin) === 1 || String(u.role || '').toLowerCase() === 'admin');

async function getUserRow(db, userId) {
  try {
    return await db.queryOne('SELECT id, email, display_name, is_admin, role, is_active, deleted_at FROM users WHERE id = ? LIMIT 1', [Number(userId) || 0]);
  } catch (e) {
    if (e?.code !== 'ER_BAD_FIELD_ERROR') throw e;
    return db.queryOne('SELECT id, email, display_name FROM users WHERE id = ? LIMIT 1', [Number(userId) || 0]);
  }
}

// ------------------------------------------------------------------ access resolution

const accessCache = new Map();
const CACHE_MS = 15000;
export const clearAccessCache = () => accessCache.clear();

/**
 * Effective access for a signed-in user. `user` is what requireUser returns ({ id, admin, ... }).
 * A user with no explicit assignment gets the default role (Legacy Member), so nobody loses today's access.
 */
export async function resolveAccess(user, db = defaultDb, now = Date.now()) {
  const uid = Number(user?.id ?? user?.uid) || 0;
  if (user?.admin) return { userId: uid, isSuper: true, role: { key: SUPER_ROLE_KEY, name: 'Super Admin' }, permissions: null };
  const hit = accessCache.get(uid);
  if (hit && now - hit.at < CACHE_MS) return hit.access;
  await ready(db);
  const row = await db.queryOne(
    `SELECT r.id, r.role_key, r.name, r.is_super, r.active FROM acl_user_roles ur JOIN acl_roles r ON r.id = ur.role_id WHERE ur.user_id = ? LIMIT 1`, [uid]);
  let role = row;
  if (!role) role = await db.queryOne('SELECT id, role_key, name, is_super, active FROM acl_roles WHERE is_default = 1 LIMIT 1');
  let access;
  if (role && Number(role.is_super) === 1) {
    access = { userId: uid, isSuper: true, role: { key: role.role_key, name: role.name }, permissions: null };
  } else if (!role || Number(role.active) !== 1) {
    access = { userId: uid, isSuper: false, role: role ? { key: role.role_key, name: role.name, inactive: true } : null, permissions: new Set() };
  } else {
    const perms = await db.query('SELECT module_key, action FROM acl_role_permissions WHERE role_id = ?', [role.id]);
    access = { userId: uid, isSuper: false, role: { key: role.role_key, name: role.name }, permissions: new Set((perms || []).map((p) => `${p.module_key}:${p.action}`)) };
  }
  accessCache.set(uid, { at: now, access });
  return access;
}

/** Super Admin passes every check, including modules registered in the future. */
export function can(access, moduleKey, action) {
  if (!access) return false;
  if (access.isSuper) return true;
  return access.permissions.has(`${moduleKey}:${action}`);
}

/** Serializable form for the browser (permission list only for ordinary roles). */
export function accessForClient(access, mode) {
  return {
    isSuper: Boolean(access.isSuper),
    role: access.role,
    permissions: access.isSuper ? ['*'] : [...access.permissions],
    enforcement: mode,
    modules: MODULES.map((m) => ({ key: m.key, name: m.name, group: m.group, routes: m.routes })),
  };
}

// ------------------------------------------------------------------ enforcement mode

let modeCache = null;
export async function getMode(db = defaultDb, now = Date.now()) {
  if (modeCache && now - modeCache.at < CACHE_MS) return modeCache.value;
  await ready(db);
  const row = await db.queryOne("SELECT setting_value FROM acl_settings WHERE setting_key = 'enforcement'");
  const v = parseJson(row?.setting_value) || {};
  const value = { default: v.default === 'enforce' ? 'enforce' : 'report', modules: v.modules && typeof v.modules === 'object' ? v.modules : {} };
  modeCache = { at: now, value };
  return value;
}
export const modeFor = (mode, moduleKey) => (mode.modules?.[moduleKey] === 'enforce' || mode.modules?.[moduleKey] === 'report' ? mode.modules[moduleKey] : mode.default);

export async function setMode(actorId, input, db = defaultDb) {
  await ready(db);
  const before = await getMode(db, 0);
  const next = { default: input?.default === 'enforce' ? 'enforce' : input?.default === 'report' ? 'report' : before.default, modules: { ...before.modules } };
  for (const [k, val] of Object.entries(input?.modules || {})) {
    if (!getModule(k)) throw err(400, `Unknown module: ${k}`);
    if (val === 'enforce' || val === 'report') next.modules[k] = val; else delete next.modules[k];
  }
  await db.query(
    `INSERT INTO acl_settings (setting_key, setting_value, updated_by, updated_at) VALUES ('enforcement', ?, ?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [JSON.stringify(next), Number(actorId) || null, toSqlUtc(new Date())]);
  await audit(db, actorId, 'enforcement.update', 'setting', 'enforcement', before, next);
  modeCache = null;
  return next;
}

export async function recordDenial(userId, moduleKey, action, mode, path, now = new Date(), db = defaultDb) {
  try {
    await ready(db);
    await db.query(
      `INSERT INTO acl_denials (user_id, module_key, action, day, mode, hits, last_path, last_at) VALUES (?,?,?,?,?,1,?,?)
       ON DUPLICATE KEY UPDATE hits = hits + 1, last_path = VALUES(last_path), last_at = VALUES(last_at)`,
      [Number(userId) || 0, moduleKey, action, dayUtc(now), mode, clip(path, 255), toSqlUtc(now)]);
  } catch { /* monitoring must never break a request */ }
}

export async function listDenials({ days } = {}, db = defaultDb) {
  await ready(db);
  const since = dayUtc(new Date(Date.now() - int(days, 1, 90, 14) * 86400000));
  const rows = await db.query(
    `SELECT user_id, module_key, action, mode, SUM(hits) AS hits, MAX(last_at) AS last_at FROM acl_denials WHERE day >= ?
      GROUP BY user_id, module_key, action, mode ORDER BY hits DESC LIMIT 200`, [since]);
  return (rows || []).map((r) => ({ userId: Number(r.user_id), moduleKey: r.module_key, action: r.action, mode: r.mode, hits: Number(r.hits), lastAt: iso(r.last_at) }));
}

// ------------------------------------------------------------------ roles

const roleOut = (r) => ({
  id: Number(r.id), key: r.role_key, name: r.name, description: r.description || '', isSystem: Number(r.is_system) === 1,
  isSuper: Number(r.is_super) === 1, isDefault: Number(r.is_default) === 1, active: Number(r.active) === 1,
  createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  userCount: r.user_count == null ? undefined : Number(r.user_count),
  permissionCount: r.permission_count == null ? undefined : Number(r.permission_count),
});

export async function listRoles({ q, active } = {}, db = defaultDb) {
  await ready(db);
  const where = [];
  const params = [];
  if (q) { where.push('(r.name LIKE ? OR r.description LIKE ?)'); const like = `%${String(q).slice(0, 100)}%`; params.push(like, like); }
  if (active === '1' || active === '0') { where.push('r.active = ?'); params.push(Number(active)); }
  const rows = await db.query(
    `SELECT r.id, r.role_key, r.name, r.description, r.is_system, r.is_super, r.is_default, r.active, r.created_at, r.updated_at,
            (SELECT COUNT(*) FROM acl_user_roles ur WHERE ur.role_id = r.id) AS user_count,
            (SELECT COUNT(*) FROM acl_role_permissions p WHERE p.role_id = r.id) AS permission_count
       FROM acl_roles r ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.is_super DESC, r.name ASC`, params);
  const implicit = await db.queryOne(
    `SELECT COUNT(*) AS c FROM users u WHERE (u.is_admin = 0 AND (u.role IS NULL OR LOWER(u.role) <> 'admin'))
       AND u.id NOT IN (SELECT user_id FROM acl_user_roles)`).catch(() => null);
  const roles = (rows || []).map(roleOut);
  // Users without an explicit assignment use the default role: show them in its count.
  const def = roles.find((r) => r.isDefault);
  if (def && implicit) def.userCount = (def.userCount || 0) + Number(implicit.c || 0);
  return roles;
}

export async function getRole(id, db = defaultDb) {
  await ready(db);
  const r = await db.queryOne('SELECT id, role_key, name, description, is_system, is_super, is_default, active, created_at, updated_at FROM acl_roles WHERE id = ?', [Number(id) || 0]);
  if (!r) return null;
  const perms = await db.query('SELECT module_key, action FROM acl_role_permissions WHERE role_id = ? ORDER BY module_key, action', [r.id]);
  const out = roleOut(r);
  out.permissions = Number(r.is_super) === 1 ? MODULES.flatMap((m) => moduleActions(m).map((a) => [m.key, a])) : (perms || []).map((p) => [p.module_key, p.action]);
  return out;
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'role';

function validName(name) {
  const n = String(name ?? '').trim();
  if (n.length < 2 || n.length > 80) throw err(400, 'Role name must be 2-80 characters.');
  return n;
}

export async function createRole(actor, { name, description } = {}, db = defaultDb) {
  await ready(db);
  const n = validName(name);
  const dup = await db.queryOne('SELECT id FROM acl_roles WHERE name = ?', [n]);
  if (dup) throw err(409, 'A role with this name already exists.');
  let key = slug(n);
  if (await db.queryOne('SELECT id FROM acl_roles WHERE role_key = ?', [key])) key = `${key}_${Date.now().toString(36)}`;
  const at = toSqlUtc(new Date());
  return tx(db, async (t) => {
    const ins = await t.insert(
      `INSERT INTO acl_roles (role_key, name, description, is_system, is_super, is_default, active, created_by, created_at, updated_at) VALUES (?,?,?,0,0,0,1,?,?,?)`,
      [key, n, clip(description, 500), Number(actor.id) || null, at, at]);
    await audit(t, actor.id, 'role.create', 'role', ins.insertId, undefined, { name: n, description: clip(description, 500) });
    return getRole(ins.insertId, t);
  });
}

export async function updateRole(actor, id, patch = {}, db = defaultDb) {
  await ready(db);
  const role = await getRole(id, db);
  if (!role) throw err(404, 'Role not found.');
  if (role.isSuper || role.isSystem) throw err(403, 'The Super Admin role is protected and cannot be modified.');
  const sets = [];
  const params = [];
  const before = {};
  const after = {};
  if (patch.name !== undefined) {
    const n = validName(patch.name);
    if (n !== role.name) {
      const dup = await db.queryOne('SELECT id FROM acl_roles WHERE name = ? AND id <> ?', [n, role.id]);
      if (dup) throw err(409, 'A role with this name already exists.');
      sets.push('name = ?'); params.push(n); before.name = role.name; after.name = n;
    }
  }
  if (patch.description !== undefined) {
    const d = clip(patch.description, 500) || '';
    if (d !== role.description) { sets.push('description = ?'); params.push(d); before.description = role.description; after.description = d; }
  }
  if (patch.active !== undefined && Boolean(patch.active) !== role.active) {
    if (!patch.active) {
      if (role.isDefault) throw err(409, 'The default role cannot be deactivated.');
      if ((role.userCount ?? 0) > 0 || (await assignedCount(db, role.id)) > 0) throw err(409, 'Reassign the users of this role before deactivating it.');
    }
    sets.push('active = ?'); params.push(patch.active ? 1 : 0); before.active = role.active; after.active = Boolean(patch.active);
  }
  if (!sets.length) return role;
  await tx(db, async (t) => {
    await t.update(`UPDATE acl_roles SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...params, toSqlUtc(new Date()), role.id]);
    await audit(t, actor.id, 'role.update', 'role', role.id, before, after);
  });
  clearAccessCache();
  return getRole(role.id, db);
}

const assignedCount = async (db, roleId) => Number((await db.queryOne('SELECT COUNT(*) AS c FROM acl_user_roles WHERE role_id = ?', [roleId]))?.c || 0);

export async function deleteRole(actor, id, db = defaultDb) {
  await ready(db);
  const role = await getRole(id, db);
  if (!role) throw err(404, 'Role not found.');
  if (role.isSuper || role.isSystem) throw err(403, 'The Super Admin role is protected and cannot be deleted.');
  if (role.isDefault) throw err(409, 'The default role cannot be deleted.');
  if ((await assignedCount(db, role.id)) > 0) throw err(409, 'Reassign the users of this role before deleting it.');
  await tx(db, async (t) => {
    await t.update('DELETE FROM acl_role_permissions WHERE role_id = ?', [role.id]);
    await t.update('DELETE FROM acl_roles WHERE id = ?', [role.id]);
    await audit(t, actor.id, 'role.delete', 'role', role.id, { name: role.name, permissions: role.permissions }, undefined);
  });
  clearAccessCache();
  return { ok: true };
}

/**
 * Replace a role's permission set. `permissions` = [[moduleKey, action], ...].
 * The diff (added/removed) is audited; unrelated roles are never touched.
 */
export async function setRolePermissions(actor, actorAccess, id, permissions, db = defaultDb) {
  await ready(db);
  const role = await getRole(id, db);
  if (!role) throw err(404, 'Role not found.');
  if (role.isSuper) throw err(403, 'Super Admin permissions cannot be edited.');
  if (!Array.isArray(permissions)) throw err(400, 'permissions must be an array.');
  const next = new Map();
  for (const pair of permissions) {
    const [moduleKey, action] = Array.isArray(pair) ? pair : [pair?.module, pair?.action];
    if (!isValidPermission(moduleKey, action)) throw err(400, `Unknown permission: ${moduleKey}:${action}`);
    if (getModule(moduleKey).superOnly) throw err(403, `"${getModule(moduleKey).name}" can only be used by the Super Admin and cannot be granted to a role.`);
    if (!can(actorAccess, moduleKey, action)) throw err(403, `You cannot grant a permission you do not hold (${moduleKey}:${action}).`);
    next.set(`${moduleKey}:${action}`, [moduleKey, action]);
  }
  const current = new Map(role.permissions.map(([m, a]) => [`${m}:${a}`, [m, a]]));
  const added = [...next.keys()].filter((k) => !current.has(k));
  const removed = [...current.keys()].filter((k) => !next.has(k));
  // Actors may only remove permissions they themselves could grant (non-super cannot strip what they do not hold).
  for (const k of removed) {
    const [m, a] = current.get(k);
    if (!can(actorAccess, m, a)) throw err(403, `You cannot change a permission you do not hold (${m}:${a}).`);
  }
  if (!added.length && !removed.length) return role;
  await tx(db, async (t) => {
    for (const k of removed) { const [m, a] = current.get(k); await t.update('DELETE FROM acl_role_permissions WHERE role_id = ? AND module_key = ? AND action = ?', [role.id, m, a]); }
    for (const k of added) { const [m, a] = next.get(k); await t.query('INSERT IGNORE INTO acl_role_permissions (role_id, module_key, action) VALUES (?,?,?)', [role.id, m, a]); }
    await t.update('UPDATE acl_roles SET updated_at = ? WHERE id = ?', [toSqlUtc(new Date()), role.id]);
    await audit(t, actor.id, 'role.permissions', 'role', role.id, { removed }, { added });
  });
  clearAccessCache();
  return getRole(role.id, db);
}

export async function listModules(db = defaultDb) {
  await ready(db);
  return MODULES.map((m) => ({
    key: m.key, name: m.name, group: m.group, actions: moduleActions(m), custom: m.custom || [], superOnly: Boolean(m.superOnly), legacy: Boolean(m.legacy),
  }));
}

// ------------------------------------------------------------------ users

export async function listUsers({ q, page, pageSize, status } = {}, db = defaultDb) {
  await ready(db);
  const size = int(pageSize, 1, 100, 25);
  const p = int(page, 1, 1e6, 1);
  const where = ['u.deleted_at IS NULL'];
  const params = [];
  if (q) { where.push('(u.email LIKE ? OR u.display_name LIKE ?)'); const like = `%${String(q).slice(0, 100)}%`; params.push(like, like); }
  if (status === 'active') where.push('u.is_active = 1'); else if (status === 'inactive') where.push('u.is_active = 0');
  const w = `WHERE ${where.join(' AND ')}`;
  const cols = (login) => `u.id, u.email, u.display_name, u.is_admin, u.role, u.is_active, u.created_at${login ? ', u.last_login_at' : ''}`;
  let rows;
  try {
    rows = await db.query(`SELECT ${cols(true)} FROM users u ${w} ORDER BY u.id ASC LIMIT ${size} OFFSET ${(p - 1) * size}`, params);
  } catch (e) {
    if (e?.code !== 'ER_BAD_FIELD_ERROR') throw e; // older installs have no last_login_at
    rows = await db.query(`SELECT ${cols(false)} FROM users u ${w} ORDER BY u.id ASC LIMIT ${size} OFFSET ${(p - 1) * size}`, params);
  }
  const total = await db.queryOne(`SELECT COUNT(*) AS c FROM users u ${w}`, params);
  const ids = (rows || []).map((r) => Number(r.id));
  const assigned = ids.length
    ? await db.query(`SELECT ur.user_id, r.id AS role_id, r.name, r.is_super FROM acl_user_roles ur JOIN acl_roles r ON r.id = ur.role_id WHERE ur.user_id IN (${ids.map(() => '?').join(',')})`, ids)
    : [];
  const byUser = new Map((assigned || []).map((a) => [Number(a.user_id), a]));
  const def = await db.queryOne('SELECT id, name FROM acl_roles WHERE is_default = 1 LIMIT 1');
  return {
    items: (rows || []).map((u) => {
      const sup = isSuperUserRow(u);
      const a = byUser.get(Number(u.id));
      return {
        id: Number(u.id), email: u.email, displayName: u.display_name || '', active: Number(u.is_active) === 1, isSuperAdmin: sup,
        role: sup ? { id: null, name: 'Super Admin', implicit: false } : a ? { id: Number(a.role_id), name: a.name, implicit: false } : { id: def ? Number(def.id) : null, name: def?.name || '', implicit: true },
        createdAt: iso(u.created_at), lastLoginAt: iso(u.last_login_at),
      };
    }),
    total: Number(total?.c || 0), page: p, pageSize: size,
  };
}

// Optional profile columns; older installs may not have all of them, so a missing column just yields blanks.
const PROFILE_COLUMNS = { firstName: 'first_name', lastName: 'last_name', phone: 'phone_number', country: 'country', city: 'city', timezone: 'timezone' };

async function getUserProfileFields(db, userId) {
  const out = Object.fromEntries(Object.keys(PROFILE_COLUMNS).map((k) => [k, '']));
  try {
    const r = await db.queryOne(`SELECT ${Object.values(PROFILE_COLUMNS).join(', ')} FROM users WHERE id = ? LIMIT 1`, [Number(userId) || 0]);
    if (r) for (const [k, col] of Object.entries(PROFILE_COLUMNS)) out[k] = r[col] == null ? '' : String(r[col]);
  } catch (e) {
    if (e?.code !== 'ER_BAD_FIELD_ERROR') throw e;
  }
  return out;
}

async function saveUserProfileFields(t, userId, input) {
  const sets = [];
  const params = [];
  for (const [k, col] of Object.entries(PROFILE_COLUMNS)) {
    if (input[k] === undefined) continue;
    const max = k === 'phone' || k === 'timezone' ? 50 : 100;
    sets.push(`${col} = ?`);
    params.push(input[k] === null || String(input[k]).trim() === '' ? null : clip(String(input[k]).trim(), max));
  }
  if (!sets.length) return;
  try {
    await t.update(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...params, userId]);
  } catch (e) {
    if (e?.code !== 'ER_BAD_FIELD_ERROR') throw e; // optional profile columns not present on this install
  }
}

export async function getUserAccess(userId, db = defaultDb) {
  await ready(db);
  const row = await getUserRow(db, userId);
  if (!row) return null;
  const access = await resolveAccess({ id: row.id, admin: isSuperUserRow(row) }, db, 0);
  const profile = await getUserProfileFields(db, row.id);
  return {
    user: { id: Number(row.id), email: row.email, displayName: row.display_name || '', active: Number(row.is_active ?? 1) === 1, isSuperAdmin: isSuperUserRow(row), ...profile },
    role: access.role, isSuper: access.isSuper, permissions: access.isSuper ? ['*'] : [...access.permissions].sort(),
  };
}

export async function assignUserRole(actor, actorAccess, userId, roleId, db = defaultDb) {
  await ready(db);
  const target = await getUserRow(db, userId);
  if (!target) throw err(404, 'User not found.');
  if (isSuperUserRow(target)) throw err(403, 'A Super Admin cannot be changed through user management.');
  if (Number(target.id) === Number(actor.id)) throw err(403, 'You cannot change your own role.');
  const prev = await db.queryOne('SELECT r.id, r.name FROM acl_user_roles ur JOIN acl_roles r ON r.id = ur.role_id WHERE ur.user_id = ?', [target.id]);
  let role = null;
  if (roleId != null && roleId !== '') {
    role = await getRole(roleId, db);
    if (!role) throw err(404, 'Role not found.');
    if (role.isSuper) throw err(403, 'The Super Admin role cannot be assigned through user management.');
    if (!role.active) throw err(409, 'This role is inactive.');
    for (const [m, a] of role.permissions) {
      if (!can(actorAccess, m, a)) throw err(403, 'You cannot assign a role that has permissions you do not hold.');
    }
  }
  await tx(db, async (t) => {
    if (role) {
      await t.query(
        `INSERT INTO acl_user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE role_id = VALUES(role_id), assigned_by = VALUES(assigned_by), assigned_at = VALUES(assigned_at)`,
        [target.id, role.id, Number(actor.id) || null, toSqlUtc(new Date())]);
    } else {
      await t.update('DELETE FROM acl_user_roles WHERE user_id = ?', [target.id]);
    }
    await audit(t, actor.id, 'user.role', 'user', target.id, { role: prev ? prev.name : '(default)' }, { role: role ? role.name : '(default)' });
  });
  clearAccessCache();
  return getUserAccess(target.id, db);
}

export async function setUserActive(actor, userId, active, db = defaultDb) {
  await ready(db);
  const target = await getUserRow(db, userId);
  if (!target) throw err(404, 'User not found.');
  if (isSuperUserRow(target)) throw err(403, 'A Super Admin account cannot be deactivated through user management.');
  if (Number(target.id) === Number(actor.id)) throw err(403, 'You cannot deactivate your own account.');
  const next = active ? 1 : 0;
  if (Number(target.is_active) === next) return { ok: true, unchanged: true };
  await tx(db, async (t) => {
    await t.update('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?', [next, toSqlUtc(new Date()), target.id]);
    await audit(t, actor.id, next ? 'user.activate' : 'user.deactivate', 'user', target.id, { active: !next }, { active: Boolean(next) });
  });
  clearAccessCache();
  return { ok: true };
}

/**
 * Edits an ordinary account's profile (and, for callers holding 'manage', its email and password).
 * A Super Admin account can never be edited here. The password is never logged or audited.
 */
export async function updateUser(actor, userId, input = {}, db = defaultDb) {
  await ready(db);
  const target = await getUserRow(db, userId);
  if (!target) throw err(404, 'User not found.');
  if (isSuperUserRow(target)) throw err(403, 'A Super Admin account cannot be edited through user management.');
  const before = { email: target.email, displayName: target.display_name || '' };
  const sets = [];
  const params = [];
  let nextEmail = before.email;
  if (input.email !== undefined) {
    const mail = String(input.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mail) || mail.length > 255) throw err(400, 'A valid email is required.');
    if (mail !== String(target.email).toLowerCase()) {
      if (await db.queryOne('SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1', [mail, target.id])) throw err(409, 'Another user already has this email.');
      sets.push('email = ?');
      params.push(mail);
      nextEmail = mail;
    }
  }
  let nextName = before.displayName;
  if (input.displayName !== undefined) {
    nextName = clip(String(input.displayName).trim(), 255) || '';
    sets.push('display_name = ?');
    params.push(nextName || null);
  }
  let passwordChanged = false;
  if (input.password) {
    const pw = String(input.password);
    if (pw.length < 10 || pw.length > 200) throw err(400, 'The new password must be at least 10 characters.');
    sets.push('password_hash = ?');
    params.push(await bcrypt.hash(pw, 12));
    passwordChanged = true;
  }
  const at = toSqlUtc(new Date());
  await tx(db, async (t) => {
    if (sets.length) await t.update(`UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...params, at, target.id]);
    await saveUserProfileFields(t, target.id, input);
    await audit(t, actor.id, 'user.update', 'user', target.id, before, { email: nextEmail, displayName: nextName, passwordChanged });
  });
  clearAccessCache();
  return getUserAccess(target.id, db);
}

export async function createUser(actor, actorAccess, { email, displayName, password, roleId, firstName, lastName, phone, country, city, timezone } = {}, db = defaultDb) {
  await ready(db);
  const mail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mail) || mail.length > 255) throw err(400, 'A valid email is required.');
  const pw = String(password || '');
  if (pw.length < 10 || pw.length > 200) throw err(400, 'Initial password must be at least 10 characters.');
  if (await db.queryOne('SELECT id FROM users WHERE email = ? LIMIT 1', [mail])) throw err(409, 'A user with this email already exists.');
  let role = null;
  if (roleId != null && roleId !== '') {
    role = await getRole(roleId, db);
    if (!role) throw err(404, 'Role not found.');
    if (role.isSuper) throw err(403, 'The Super Admin role cannot be assigned through user management.');
    if (!role.active) throw err(409, 'This role is inactive.');
    for (const [m, a] of role.permissions) if (!can(actorAccess, m, a)) throw err(403, 'You cannot assign a role that has permissions you do not hold.');
  }
  const hash = await bcrypt.hash(pw, 12); // same cost as the public registration flow
  const at = toSqlUtc(new Date());
  const id = await tx(db, async (t) => {
    const ins = await t.insert(
      'INSERT INTO users (email, password_hash, display_name, provider, created_at, updated_at) VALUES (?,?,?,?,?,?)',
      [mail, hash, clip(displayName, 255), 'email', at, at]);
    if (role) await t.query('INSERT INTO acl_user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?,?,?,?)', [ins.insertId, role.id, Number(actor.id) || null, at]);
    await saveUserProfileFields(t, ins.insertId, { firstName, lastName, phone, country, city, timezone });
    await audit(t, actor.id, 'user.create', 'user', ins.insertId, undefined, { email: mail, role: role ? role.name : '(default)' });
    return ins.insertId;
  });
  clearAccessCache();
  return getUserAccess(id, db);
}
