// Access-control API (roles, permissions, users, audit). One route, action based.
//   GET  ?view=me                      -> caller's effective access (any signed-in user; drives navigation)
//   GET  ?view=modules                 -> module registry
//   GET  ?view=roles[&q&active]        -> roles with user/permission counts
//   GET  ?view=role&id=                -> one role with its permissions
//   GET  ?view=users[&q&page&status]   -> users with their role
//   GET  ?view=user&id=                -> a user's effective permissions
//   GET  ?view=audit | denials | mode
//   POST { action: role.create|role.update|role.permissions|role.delete|user.create|user.role|user.active|mode.set, ... }
// Every call re-checks the caller on the server. Super Admin always passes; ordinary roles need the
// matching admin.* permission (admin.roles / admin.audit are Super-Admin-only and cannot be granted).

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import * as realStore from '../_lib/acl-store.js';

export async function handleAclRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const store = { ...realStore, ...(deps.store || {}) };
  const requireUser = deps.requireUser || realRequireUser;
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  let user = null;

  try {
    user = await requireUser(request, env);
    const actor = { id: user.id ?? user.uid };
    const access = await store.resolveAccess({ id: actor.id, admin: user.admin });
    const need = async (moduleKey, action) => {
      if (!store.can(access, moduleKey, action)) {
        await store.recordAttempt(actor.id, 'unauthorized_attempt', `${moduleKey}:${action}`, `${request.method} ${new URL(request.url).pathname}`);
        const e = new Error('You do not have permission to do that.');
        e.status = 403;
        throw e;
      }
    };
    const q = new URL(request.url).searchParams;

    if (request.method === 'GET') {
      const view = q.get('view') || 'me';
      if (view === 'me') {
        const mode = await store.getMode();
        return jsonResponse(store.accessForClient(access, mode), 200, headers);
      }
      if (view === 'modules') {
        if (!store.can(access, 'admin.roles', 'view') && !store.can(access, 'admin.users', 'view')) await need('admin.roles', 'view');
        return jsonResponse({ modules: await store.listModules() }, 200, headers);
      }
      if (view === 'roles') {
        if (q.get('forAssignment') === '1') await need('admin.users', 'view'); else await need('admin.roles', 'view');
        const roles = await store.listRoles({ q: q.get('q'), active: q.get('active') });
        return jsonResponse({ roles: q.get('forAssignment') === '1' ? roles.filter((r) => !r.isSuper && r.active) : roles }, 200, headers);
      }
      if (view === 'role') {
        await need('admin.roles', 'view');
        const role = await store.getRole(q.get('id'));
        if (!role) return fail(404, 'Role not found.');
        return jsonResponse({ role }, 200, headers);
      }
      if (view === 'users') {
        await need('admin.users', 'view');
        return jsonResponse(await store.listUsers({ q: q.get('q'), page: q.get('page'), pageSize: q.get('pageSize'), status: q.get('status') }), 200, headers);
      }
      if (view === 'user') {
        await need('admin.users', 'view');
        const out = await store.getUserAccess(q.get('id'));
        if (!out) return fail(404, 'User not found.');
        return jsonResponse(out, 200, headers);
      }
      if (view === 'audit') {
        await need('admin.audit', 'view');
        return jsonResponse(await store.listAudit({ page: q.get('page'), pageSize: q.get('pageSize'), action: q.get('action'), actorId: q.get('actorId') }), 200, headers);
      }
      if (view === 'denials') {
        await need('admin.audit', 'view');
        return jsonResponse({ denials: await store.listDenials({ days: q.get('days') }) }, 200, headers);
      }
      if (view === 'mode') {
        await need('admin.roles', 'view');
        return jsonResponse({ mode: await store.getMode() }, 200, headers);
      }
      return fail(400, 'Unknown view.');
    }

    if (request.method !== 'POST') return fail(405, 'Method not allowed');
    const body = (await readJson(request)) || {};
    switch (body.action) {
      case 'role.create':
        await need('admin.roles', 'create');
        return jsonResponse({ role: await store.createRole(actor, body) }, 200, headers);
      case 'role.update':
        await need('admin.roles', 'edit');
        return jsonResponse({ role: await store.updateRole(actor, body.id, body) }, 200, headers);
      case 'role.permissions':
        await need('admin.roles', 'edit');
        return jsonResponse({ role: await store.setRolePermissions(actor, access, body.id, body.permissions) }, 200, headers);
      case 'role.delete':
        await need('admin.roles', 'delete');
        return jsonResponse(await store.deleteRole(actor, body.id), 200, headers);
      case 'user.create':
        await need('admin.users', 'create');
        return jsonResponse(await store.createUser(actor, access, body), 200, headers);
      case 'user.update': {
        await need('admin.users', 'edit');
        const wantsRole = body.roleId !== undefined;
        const wantsActive = body.active !== undefined;
        if (body.email !== undefined || body.password || wantsRole || wantsActive) await need('admin.users', 'manage');
        const updated = await store.updateUser(actor, body.userId, body);
        const wantedRole = body.roleId === '' || body.roleId == null ? null : Number(body.roleId);
        // The form only sends roleId when it changed; assignUserRole itself is idempotent and enforces every guard.
        if (wantsRole && !updated.user.isSuperAdmin) await store.assignUserRole(actor, access, body.userId, wantedRole);
        if (wantsActive && updated.user.active !== Boolean(body.active)) await store.setUserActive(actor, body.userId, Boolean(body.active));
        return jsonResponse(await store.getUserAccess(body.userId), 200, headers);
      }
      case 'user.role':
        await need('admin.users', 'manage');
        return jsonResponse(await store.assignUserRole(actor, access, body.userId, body.roleId), 200, headers);
      case 'user.active':
        await need('admin.users', 'manage');
        return jsonResponse(await store.setUserActive(actor, body.userId, Boolean(body.active)), 200, headers);
      case 'mode.set':
        await need('admin.roles', 'manage');
        return jsonResponse({ mode: await store.setMode(actor.id, body) }, 200, headers);
      default:
        return fail(400, 'Unknown action.');
    }
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('[acl] request failed:', String(error?.message || '').replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300));
    return jsonResponse({ error: status >= 500 ? 'Access control request failed' : error.message }, status, headers);
  }
}

export const onRequest = (ctx, deps) => handleAclRequest(ctx, deps);
