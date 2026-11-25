import { clearSession, getSessionToken } from "./authSession.js";

async function call(method, { query, body } = {}) {
  const url = new URL("/api/acl", window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => {
    if (v != null && v !== "") url.searchParams.set(k, String(v));
  });
  const headers = new Headers(body ? { "Content-Type": "application/json" } : undefined);
  const token = getSessionToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${url.pathname}${url.search}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) clearSession();
  if (!response.ok) throw new Error(payload.error || `Access control API returned HTTP ${response.status}`);
  return payload;
}

export const getMyAccess = () => call("GET", { query: { view: "me" } });
export const getModules = () => call("GET", { query: { view: "modules" } });
export const listRoles = (params = {}) => call("GET", { query: { view: "roles", ...params } });
export const getRole = (id) => call("GET", { query: { view: "role", id } });
export const listAclUsers = (params = {}) => call("GET", { query: { view: "users", ...params } });
export const getAclUser = (id) => call("GET", { query: { view: "user", id } });
export const listAudit = (params = {}) => call("GET", { query: { view: "audit", ...params } });
export const listDenials = (days) => call("GET", { query: { view: "denials", days } });
export const getEnforcement = () => call("GET", { query: { view: "mode" } });

const act = (action, body) => call("POST", { body: { action, ...body } });
export const createRole = (b) => act("role.create", b);
export const updateRole = (b) => act("role.update", b);
export const setRolePermissions = (b) => act("role.permissions", b);
export const deleteRole = (b) => act("role.delete", b);
export const createUser = (b) => act("user.create", b);
export const updateUser = (b) => act("user.update", b);
export const assignUserRole = (b) => act("user.role", b);
export const setUserActive = (b) => act("user.active", b);
export const setEnforcement = (b) => act("mode.set", b);
