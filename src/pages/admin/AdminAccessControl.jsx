import { useCallback, useEffect, useMemo, useState } from "react";
import { Lock, Pencil, Plus, RefreshCw, Search, ShieldCheck, Trash2 } from "lucide-react";
import UserFormModal from "../../components/admin/UserFormModal.jsx";
import { useAuth } from "../../context/AuthContext.jsx";
import {
  assignUserRole,
  createRole,
  createUser,
  deleteRole,
  getAclUser,
  getEnforcement,
  getModules,
  getRole,
  listAclUsers,
  listAudit,
  listDenials,
  listRoles,
  setEnforcement,
  setRolePermissions,
  setUserActive,
  updateRole,
  updateUser,
} from "../../lib/aclApi.js";

const ACTION_LABELS = { view: "View", create: "Create", edit: "Edit", delete: "Delete", manage: "Manage", export: "Export", import: "Import", execute: "Execute" };
const STANDARD = Object.keys(ACTION_LABELS);
const fmt = (v) => (v ? new Date(v).toLocaleString() : "—");
const inputClass = "rounded-lg border border-white/10 bg-ink-900 px-3 py-2 text-sm text-white outline-none focus:border-brand-500/60";

function Badge({ children, tone = "info" }) {
  return <span className={`admin-badge badge-${tone}`}>{children}</span>;
}

/* ───────────────────────── Roles ───────────────────────── */
function RolesTab({ canCreate, canEdit, canDelete, onEditPermissions, notify }) {
  const [roles, setRoles] = useState([]);
  const [q, setQ] = useState("");
  const [active, setActive] = useState("");
  const [form, setForm] = useState({ name: "", description: "" });
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRoles((await listRoles({ q, active })).roles);
    } catch (e) {
      notify(e.message, "error");
    }
  }, [q, active, notify]);
  useEffect(() => { load(); }, [load]);

  async function run(fn, ok) {
    setBusy(true);
    try {
      await fn();
      notify(ok, "success");
      await load();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="admin-card flex flex-wrap items-end gap-3 p-4">
        <div className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-white/10 bg-ink-900 px-3 py-2">
          <Search className="h-3.5 w-3.5 text-white/40" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search roles" className="w-full bg-transparent text-sm text-white outline-none placeholder:text-white/30" />
        </div>
        <select className={inputClass} value={active} onChange={(e) => setActive(e.target.value)} aria-label="Status filter">
          <option value="">All statuses</option>
          <option value="1">Active</option>
          <option value="0">Inactive</option>
        </select>
        <button type="button" className="ui-button" onClick={load}><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>

      {canCreate && (
        <form
          className="admin-card flex flex-wrap items-end gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => { await createRole(form); setForm({ name: "", description: "" }); }, "Role created");
          }}
        >
          <label className="text-xs text-white/60">Role name
            <input className={`${inputClass} mt-1 block w-56`} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. SEO Manager" required />
          </label>
          <label className="min-w-[240px] flex-1 text-xs text-white/60">Description
            <input className={`${inputClass} mt-1 block w-full`} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What this role is for" />
          </label>
          <button type="submit" className="ui-button ui-button-primary" disabled={busy}><Plus className="h-4 w-4" /> Create role</button>
        </form>
      )}

      <div className="admin-card overflow-x-auto">
        <table className="admin-table w-full min-w-[800px]">
          <thead><tr><th>Role</th><th>Description</th><th>Users</th><th>Permissions</th><th>Status</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id}>
                <td>
                  {editing?.id === r.id ? (
                    <input className={`${inputClass} w-44`} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  ) : (
                    <span className="font-semibold text-white">{r.name}</span>
                  )}
                  {r.isSuper && <span className="ml-2 inline-flex items-center gap-1 text-[11px] text-brand-200"><Lock className="h-3 w-3" /> protected</span>}
                  {r.isDefault && <span className="ml-2 text-[11px] text-white/40">default</span>}
                </td>
                <td className="max-w-[260px] text-white/60">
                  {editing?.id === r.id ? (
                    <input className={`${inputClass} w-full`} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
                  ) : r.description}
                </td>
                <td className="numeric">{r.userCount ?? 0}</td>
                <td className="numeric">{r.isSuper ? "All" : r.permissionCount ?? 0}</td>
                <td><Badge tone={r.active ? "free" : "warning"}>{r.active ? "Active" : "Inactive"}</Badge></td>
                <td className="text-xs text-white/45">{fmt(r.updatedAt)}</td>
                <td className="whitespace-nowrap text-right">
                  <button type="button" className="ui-button" onClick={() => onEditPermissions(r.id)}>{r.isSuper ? "View" : "Permissions"}</button>
                  {canEdit && !r.isSuper && (editing?.id === r.id ? (
                    <>
                      <button type="button" className="ui-button ui-button-primary ml-1" disabled={busy} onClick={() => run(async () => { await updateRole({ id: r.id, name: editing.name, description: editing.description }); setEditing(null); }, "Role updated")}>Save</button>
                      <button type="button" className="ui-button ml-1" onClick={() => setEditing(null)}>Cancel</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="ui-button ml-1" onClick={() => setEditing({ id: r.id, name: r.name, description: r.description })}>Edit</button>
                      <button type="button" className="ui-button ml-1" disabled={busy} onClick={() => run(() => updateRole({ id: r.id, active: !r.active }), r.active ? "Role deactivated" : "Role activated")}>{r.active ? "Deactivate" : "Activate"}</button>
                    </>
                  ))}
                  {canDelete && !r.isSuper && !r.isDefault && (
                    <button type="button" className="ui-button ml-1" disabled={busy} aria-label={`Delete ${r.name}`} onClick={() => { if (window.confirm(`Delete role "${r.name}"?`)) run(() => deleteRole({ id: r.id }), "Role deleted"); }}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!roles.length && <tr><td colSpan={7} className="py-8 text-center text-white/45">No roles found.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ───────────────────────── Permissions matrix ───────────────────────── */
function PermissionsTab({ roleId, setRoleId, canEdit, notify }) {
  const [roles, setRoles] = useState([]);
  const [modules, setModules] = useState([]);
  const [role, setRole] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([listRoles(), getModules()])
      .then(([r, m]) => {
        setRoles(r.roles);
        setModules(m.modules);
        // Opening the tab with no role chosen selects one automatically (first editable role, else the first role).
        if (!roleId && r.roles.length) setRoleId((r.roles.find((x) => !x.isSuper) || r.roles[0]).id);
      })
      .catch((e) => notify(e.message, "error"));
  }, [notify]);

  useEffect(() => {
    if (!roleId) { setRole(null); return; }
    getRole(roleId)
      .then(({ role: r }) => { setRole(r); setSelected(new Set(r.permissions.map(([m, a]) => `${m}:${a}`))); })
      .catch((e) => notify(e.message, "error"));
  }, [roleId, notify]);

  const readOnly = !canEdit || role?.isSuper;
  const editable = useMemo(() => modules.filter((m) => !m.superOnly), [modules]);
  const groups = useMemo(() => {
    const map = new Map();
    for (const m of modules) { if (!map.has(m.group)) map.set(m.group, []); map.get(m.group).push(m); }
    return [...map.entries()];
  }, [modules]);
  const customKeys = useMemo(() => [...new Set(modules.flatMap((m) => (m.custom || []).map((c) => c.key)))], [modules]);
  const columns = [...STANDARD, ...customKeys];
  const has = (m, a) => (role?.isSuper ? true : selected.has(`${m}:${a}`));

  const toggle = (m, a) => setSelected((s) => { const n = new Set(s); n.has(`${m}:${a}`) ? n.delete(`${m}:${a}`) : n.add(`${m}:${a}`); return n; });
  const setModule = (mod, on) => setSelected((s) => { const n = new Set(s); mod.actions.forEach((a) => (on ? n.add(`${mod.key}:${a}`) : n.delete(`${mod.key}:${a}`))); return n; });
  const setAll = (on) => setSelected(on ? new Set(editable.flatMap((m) => m.actions.map((a) => `${m.key}:${a}`))) : new Set());

  async function save() {
    setSaving(true);
    try {
      const permissions = [...selected].map((k) => k.split(":"));
      const { role: updated } = await setRolePermissions({ id: roleId, permissions });
      setRole(updated);
      notify("Permissions saved", "success");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="admin-card flex flex-wrap items-center gap-3 p-4">
        <label className="text-xs text-white/60">Role
          <select className={`${inputClass} ml-2`} value={roleId || ""} onChange={(e) => setRoleId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Select a role…</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}{r.active ? "" : " (inactive)"}</option>)}
          </select>
        </label>
        {role?.isSuper && <span className="inline-flex items-center gap-1 text-xs text-brand-200"><ShieldCheck className="h-4 w-4" /> Super Admin has unrestricted access to every module, including future ones. This role cannot be edited.</span>}
        {role && !readOnly && (
          <div className="ml-auto flex gap-2">
            <button type="button" className="ui-button" onClick={() => setAll(true)}>Select all</button>
            <button type="button" className="ui-button" onClick={() => setAll(false)}>Deselect all</button>
            <button type="button" className="ui-button ui-button-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save permissions"}</button>
          </div>
        )}
      </div>

      {role && (
        <div className="admin-card overflow-x-auto">
          <table className="admin-table w-full min-w-[900px]">
            <thead>
              <tr>
                <th>Module</th>
                {columns.map((c) => <th key={c} className="text-center">{ACTION_LABELS[c] || c}</th>)}
                <th className="text-center">All</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(([group, mods]) => (
                <GroupRows key={group} group={group} mods={mods} columns={columns} has={has} toggle={toggle} setModule={setModule} readOnly={readOnly} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!role && <div className="admin-card p-8 text-center text-sm text-white/45">Select a role to view or edit its permissions.</div>}
    </div>
  );
}

function GroupRows({ group, mods, columns, has, toggle, setModule, readOnly }) {
  return (
    <>
      <tr><td colSpan={columns.length + 2} className="bg-white/[0.03] text-[11px] font-bold uppercase tracking-wider text-white/45">{group}</td></tr>
      {mods.map((m) => {
        const all = m.actions.every((a) => has(m.key, a));
        const locked = readOnly || m.superOnly;
        return (
          <tr key={m.key}>
            <td>
              <span className="text-white/90">{m.name}</span>
              {m.superOnly && <span className="ml-2 inline-flex items-center gap-1 text-[11px] text-amber-300"><Lock className="h-3 w-3" /> Super Admin only</span>}
            </td>
            {columns.map((c) => (
              <td key={c} className="text-center">
                {m.actions.includes(c) ? (
                  <input type="checkbox" checked={has(m.key, c)} disabled={locked} onChange={() => toggle(m.key, c)} aria-label={`${m.name} ${c}`} />
                ) : <span className="text-white/15">–</span>}
              </td>
            ))}
            <td className="text-center">
              <input type="checkbox" checked={all} disabled={locked} onChange={(e) => setModule(m, e.target.checked)} aria-label={`${m.name} all`} />
            </td>
          </tr>
        );
      })}
    </>
  );
}

/* ───────────────────────── Users ───────────────────────── */
function UsersTab({ canCreate, canEdit, canManage, notify }) {
  const { user: me } = useAuth();
  const [data, setData] = useState({ items: [], total: 0 });
  const [roles, setRoles] = useState([]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [dialog, setDialog] = useState(null); // { mode: "create" } | { mode: "edit", user, currentRoleId, isSelf }
  const [busy, setBusy] = useState(false);
  // "Default role" is not a separate role: leaving the role unset assigns the default role. Show its real name.
  const defaultRole = roles.find((r) => r.isDefault);
  const otherRoles = roles.filter((r) => !r.isDefault);
  const defaultLabel = defaultRole ? `${defaultRole.name} (default)` : "Default role";

  const load = useCallback(async () => {
    try {
      const [u, r] = await Promise.all([listAclUsers({ q, status, page, pageSize: 25 }), listRoles({ forAssignment: 1 })]);
      setData(u);
      setRoles(r.roles);
    } catch (e) {
      notify(e.message, "error");
    }
  }, [q, status, page, notify]);
  useEffect(() => { load(); }, [load]);

  async function run(fn, ok) {
    setBusy(true);
    try { await fn(); notify(ok, "success"); await load(); } catch (e) { notify(e.message, "error"); } finally { setBusy(false); }
  }
  const pages = Math.max(1, Math.ceil(data.total / 25));

  async function openEdit(u) {
    try {
      const detailed = await getAclUser(u.id);
      setDialog({ mode: "edit", user: detailed, currentRoleId: u.role.implicit ? null : u.role.id, isSelf: String(u.id) === String(me?.uid ?? me?.id ?? "") });
    } catch (e) {
      notify(e.message, "error");
    }
  }

  async function submitDialog(payload) {
    setBusy(true);
    try {
      if (dialog.mode === "create") {
        await createUser(payload);
        notify("User created", "success");
      } else {
        await updateUser({ userId: dialog.user.user.id, ...payload });
        notify("User updated", "success");
      }
      setDialog(null);
      await load();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {dialog && (
        <UserFormModal
          key={dialog.mode + (dialog.user?.user?.id ?? "new")}
          mode={dialog.mode}
          user={dialog.user}
          currentRoleId={dialog.currentRoleId}
          roles={roles}
          defaultRole={defaultRole}
          canManage={canManage}
          isSelf={Boolean(dialog.isSelf)}
          busy={busy}
          onClose={() => setDialog(null)}
          onSubmit={submitDialog}
        />
      )}
      <div className="admin-card flex flex-wrap items-center gap-3 p-4">
        <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-white/10 bg-ink-900 px-3 py-2">
          <Search className="h-3.5 w-3.5 text-white/40" />
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Search by name or email" className="w-full bg-transparent text-sm text-white outline-none placeholder:text-white/30" />
        </div>
        <select className={inputClass} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Account status">
          <option value="">All accounts</option><option value="active">Active</option><option value="inactive">Deactivated</option>
        </select>
        <button type="button" className="ui-button" onClick={load}><RefreshCw className="h-4 w-4" /> Refresh</button>
        {canCreate && <button type="button" className="ui-button ui-button-primary" onClick={() => setDialog({ mode: "create" })}><Plus className="h-4 w-4" /> Add user</button>}
      </div>


      <div className="admin-card overflow-x-auto">
        <table className="admin-table w-full min-w-[900px]">
          <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last login</th><th /></tr></thead>
          <tbody>
            {data.items.map((u) => (
              <tr key={u.id}>
                <td><div className="font-semibold text-white">{u.displayName || u.email}</div><div className="text-xs text-white/45">{u.email}</div></td>
                <td>
                  {u.isSuperAdmin ? (
                    <span className="inline-flex items-center gap-1 text-brand-200"><Lock className="h-3 w-3" /> Super Admin</span>
                  ) : canManage ? (
                    <select className={inputClass} value={u.role.implicit || u.role.id === defaultRole?.id ? "" : u.role.id} disabled={busy} onChange={(e) => run(() => assignUserRole({ userId: u.id, roleId: e.target.value ? Number(e.target.value) : null }), "Role updated")}>
                      <option value="">{defaultLabel}</option>
                      {otherRoles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  ) : u.role.name}
                </td>
                <td><Badge tone={u.active ? "free" : "warning"}>{u.active ? "Active" : "Deactivated"}</Badge></td>
                <td className="text-xs text-white/45">{fmt(u.lastLoginAt)}</td>
                <td className="whitespace-nowrap text-right">
                  {canEdit && (
                    <button type="button" className="ui-button mr-1" disabled={busy} onClick={() => openEdit(u)}><Pencil className="h-3.5 w-3.5" /> Edit</button>
                  )}
                  <button type="button" className="ui-button" onClick={async () => { try { setDetail(await getAclUser(u.id)); } catch (e) { notify(e.message, "error"); } }}>Permissions</button>
                  {canManage && !u.isSuperAdmin && (
                    <button type="button" className="ui-button ml-1" disabled={busy} onClick={() => run(() => setUserActive({ userId: u.id, active: !u.active }), u.active ? "User deactivated" : "User activated")}>{u.active ? "Deactivate" : "Activate"}</button>
                  )}
                </td>
              </tr>
            ))}
            {!data.items.length && <tr><td colSpan={5} className="py-8 text-center text-white/45">No users found.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-xs text-white/50">
        <span>{data.total} user{data.total === 1 ? "" : "s"}</span>
        <div className="flex items-center gap-2">
          <button type="button" className="ui-button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>
          <span>Page {page} of {pages}</span>
          <button type="button" className="ui-button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      </div>

      {detail && (
        <div className="admin-card p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-sm font-semibold text-white">{detail.user.email} · {detail.role?.name || "No role"}</div>
            <button type="button" className="ui-button" onClick={() => setDetail(null)}>Close</button>
          </div>
          {detail.isSuper ? <p className="text-sm text-white/60">Unrestricted access to every module.</p> : (
            <div className="flex flex-wrap gap-1.5">
              {detail.permissions.map((p) => <span key={p} className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-white/70">{p}</span>)}
              {!detail.permissions.length && <span className="text-sm text-white/45">No permissions.</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Audit + enforcement ───────────────────────── */
function AuditTab({ canManage, notify }) {
  const [audit, setAudit] = useState({ items: [], total: 0 });
  const [denials, setDenials] = useState([]);
  const [mode, setMode] = useState(null);
  const [modules, setModules] = useState([]);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");

  const load = useCallback(async () => {
    try {
      const [a, d, m, mods] = await Promise.all([listAudit({ page, pageSize: 25, action }), listDenials(14), getEnforcement(), getModules()]);
      setAudit(a); setDenials(d.denials); setMode(m.mode); setModules(mods.modules);
    } catch (e) { notify(e.message, "error"); }
  }, [page, action, notify]);
  useEffect(() => { load(); }, [load]);

  async function change(payload) {
    try { await setEnforcement(payload); notify("Enforcement updated", "success"); await load(); } catch (e) { notify(e.message, "error"); }
  }
  const modeOf = (key) => mode?.modules?.[key] || mode?.default || "report";

  return (
    <div className="space-y-4">
      <div className="admin-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-white">Enforcement</div>
            <p className="mt-1 text-xs text-white/50">Report-only logs what would be blocked but lets requests through. Switch a module to Enforce once the would-be denials below look right. Administration modules are always enforced.</p>
          </div>
          {canManage && mode && (
            <select className={inputClass} value={mode.default} onChange={(e) => change({ default: e.target.value })} aria-label="Default enforcement">
              <option value="report">Default: report-only</option>
              <option value="enforce">Default: enforce everywhere</option>
            </select>
          )}
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {modules.filter((m) => !m.key.startsWith("admin.")).map((m) => (
            <label key={m.key} className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] px-3 py-2 text-xs text-white/70">
              <span className="truncate">{m.name}</span>
              <select disabled={!canManage} className={`${inputClass} py-1 text-xs`} value={modeOf(m.key)} onChange={(e) => change({ modules: { [m.key]: e.target.value } })}>
                <option value="report">Report</option><option value="enforce">Enforce</option>
              </select>
            </label>
          ))}
        </div>
      </div>

      <div className="admin-card overflow-x-auto">
        <div className="border-b border-white/10 px-4 py-3 text-sm font-semibold text-white">Would-be / actual denials (last 14 days)</div>
        <table className="admin-table w-full min-w-[640px]">
          <thead><tr><th>User</th><th>Module</th><th>Action</th><th>Mode</th><th>Hits</th><th>Last</th></tr></thead>
          <tbody>
            {denials.map((d, i) => (<tr key={i}><td>#{d.userId}</td><td>{d.moduleKey}</td><td>{d.action}</td><td><Badge tone={d.mode === "enforce" ? "error" : "warning"}>{d.mode}</Badge></td><td className="numeric">{d.hits}</td><td className="text-xs text-white/45">{fmt(d.lastAt)}</td></tr>))}
            {!denials.length && <tr><td colSpan={6} className="py-6 text-center text-white/45">No denials recorded.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="admin-card overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
          <div className="text-sm font-semibold text-white">Audit log (append-only)</div>
          <select className={`${inputClass} py-1 text-xs`} value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}>
            <option value="">All actions</option><option value="role.">Roles</option><option value="user.">Users</option><option value="enforcement">Enforcement</option><option value="unauthorized">Unauthorized attempts</option>
          </select>
        </div>
        <table className="admin-table w-full min-w-[800px]">
          <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Change</th></tr></thead>
          <tbody>
            {audit.items.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap text-xs text-white/45">{fmt(a.createdAt)}</td>
                <td>{a.actorUserId ? `#${a.actorUserId}` : "system"}</td>
                <td>{a.action}</td>
                <td className="text-white/60">{a.targetType} {a.targetId}</td>
                <td className="max-w-[320px] truncate font-mono text-[11px] text-white/45" title={JSON.stringify({ before: a.before, after: a.after, note: a.note })}>{a.note || JSON.stringify(a.after ?? a.before ?? "")}</td>
              </tr>
            ))}
            {!audit.items.length && <tr><td colSpan={5} className="py-6 text-center text-white/45">No entries.</td></tr>}
          </tbody>
        </table>
        <div className="flex items-center justify-between px-4 py-3 text-xs text-white/50">
          <span>{audit.total} entries</span>
          <div className="flex items-center gap-2">
            <button type="button" className="ui-button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>
            <span>Page {page}</span>
            <button type="button" className="ui-button" disabled={page * 25 >= audit.total} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Page ───────────────────────── */
export default function AdminAccessControl() {
  const { can } = useAuth();
  const [tab, setTab] = useState(can("admin.roles", "view") ? "roles" : "users");
  const [roleId, setRoleId] = useState(null);
  const [note, setNote] = useState(null);
  const notify = useCallback((message, tone) => { setNote({ message, tone }); }, []);

  const tabs = [
    can("admin.roles", "view") && ["roles", "Roles"],
    can("admin.roles", "view") && ["permissions", "Permissions"],
    can("admin.users", "view") && ["users", "Users"],
    can("admin.audit", "view") && ["audit", "Audit & Enforcement"],
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">User Management</h1>
        <p className="mt-1 text-sm text-white/50">Roles, module permissions and user assignments. The Super Admin role is protected and always has full access.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`rounded-xl border px-4 py-2 text-sm font-semibold transition ${tab === key ? "" : "border-white/10 bg-white/[0.04] text-white/60 hover:text-white"}`}
            style={tab === key ? { background: "#df3c27", borderColor: "#df3c27", color: "#ffffff", boxShadow: "0 6px 16px -6px rgba(223,60,39,0.55)" } : undefined}
          >{label}</button>
        ))}
      </div>
      {note && (
        <div className={`app-alert ${note.tone === "error" ? "app-alert-error" : "app-alert-success"}`} role="status" onClick={() => setNote(null)}>{note.message}</div>
      )}
      {tab === "roles" && (
        <RolesTab
          canCreate={can("admin.roles", "create")} canEdit={can("admin.roles", "edit")} canDelete={can("admin.roles", "delete")}
          onEditPermissions={(id) => { setRoleId(id); setTab("permissions"); }} notify={notify}
        />
      )}
      {tab === "permissions" && <PermissionsTab roleId={roleId} setRoleId={setRoleId} canEdit={can("admin.roles", "edit")} notify={notify} />}
      {tab === "users" && <UsersTab canCreate={can("admin.users", "create")} canEdit={can("admin.users", "edit")} canManage={can("admin.users", "manage")} notify={notify} />}
      {tab === "audit" && <AuditTab canManage={can("admin.roles", "manage")} notify={notify} />}
    </div>
  );
}
