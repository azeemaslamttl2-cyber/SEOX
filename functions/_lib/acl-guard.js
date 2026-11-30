// Central permission check for existing API endpoints. Called once from requireUser() (the single
// place almost every protected handler already passes through), so no per-endpoint edits are needed.
//
//  - Only paths owned by a registered module are checked (see acl-registry.js). Shared gateways and
//    unmapped paths behave exactly as before.
//  - Super Admins return immediately without touching the database.
//  - REPORT-ONLY mode (the default): a would-be denial is recorded in acl_denials and the request proceeds.
//  - ENFORCE mode (per module or global): the request fails with 403.
//  - Any internal ACL failure (e.g. DB hiccup) fails OPEN for report/unknown state so the monitor can never
//    take the app down; set ACL_DISABLED=1 to bypass the whole layer instantly.

import { moduleForApiPath, actionForRequest } from './acl-registry.js';
import { resolveAccess, can, getMode, modeFor, recordDenial } from './acl-store.js';

export async function enforceRequestAccess(request, user, env = process.env, deps = {}) {
  if (!user || user.admin) return;
  if (String(env?.ACL_DISABLED || process.env.ACL_DISABLED || '') === '1') return;
  let method;
  let path;
  try {
    method = String(request?.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') return;
    path = new URL(request.url).pathname;
  } catch {
    return;
  }
  const mod = moduleForApiPath(path);
  if (!mod) return;
  const action = actionForRequest(mod, method);

  let allowed = true;
  let mode = 'report';
  try {
    const access = await (deps.resolveAccess || resolveAccess)(user);
    allowed = can(access, mod.key, action);
    if (allowed) return;
    mode = modeFor(await (deps.getMode || getMode)(), mod.key);
    await (deps.recordDenial || recordDenial)(user.id ?? user.uid, mod.key, action, mode, path);
  } catch {
    return; // fail open on internal errors
  }
  if (mode === 'enforce') {
    const e = new Error(`You do not have permission to ${action} in "${mod.name}".`);
    e.status = 403;
    e.code = 'ACL_DENIED';
    throw e;
  }
}
