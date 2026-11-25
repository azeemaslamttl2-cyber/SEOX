import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, KeyRound, Lock, Shield, UserPlus, UserCog, X } from "lucide-react";

const field = "mt-1 block w-full rounded-lg border border-white/10 bg-ink-900 px-3 py-2 text-sm text-white outline-none focus:border-brand-500/60 disabled:opacity-60";
const label = "block text-xs font-semibold text-white/60";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Time zones grouped by region (Asia, Europe, ...) so the dropdown is short to scan instead of one 400-row list.
function timeZones() {
  let all;
  try {
    all = Intl.supportedValuesOf("timeZone");
  } catch {
    all = ["Asia/Karachi", "Asia/Dubai", "Asia/Kolkata", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney"];
  }
  const groups = new Map();
  for (const z of all) {
    const region = z.includes("/") ? z.split("/")[0] : "Other";
    if (!groups.has(region)) groups.set(region, []);
    groups.get(region).push(z);
  }
  if (!groups.has("Other")) groups.set("Other", []);
  if (!groups.get("Other").includes("UTC")) groups.get("Other").unshift("UTC");
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([region, items]) => ({ region, items }));
}

/** Searchable time-zone picker: type to filter (e.g. "kara", "london", "+5"), arrows/Enter to choose, Esc to close. */
function TimeZoneSelect({ value, groups, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef(null);
  const listRef = useRef(null);

  const flat = useMemo(() => groups.flatMap((g) => g.items.map((z) => ({ z, region: g.region }))), [groups]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/[\s_]+/g, "");
    if (!q) return flat;
    return flat.filter(({ z }) => z.toLowerCase().replace(/_/g, "").includes(q));
  }, [flat, query]);

  useEffect(() => { setActive(0); }, [query, open]);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const choose = (z) => { onChange(z); setOpen(false); setQuery(""); };
  function onKeyDown(e) {
    if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setQuery(""); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((i) => Math.min(matches.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter" && open) { e.preventDefault(); if (matches[active]) choose(matches[active].z); }
  }

  return (
    <div ref={rootRef} className="relative">
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        className={`${field} pr-16`}
        disabled={disabled}
        placeholder="Search time zone (e.g. Karachi, London)"
        value={open ? query : value ? value.replace(/_/g, " ") : ""}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onKeyDown={onKeyDown}
      />
      {value && !disabled && (
        <button type="button" tabIndex={-1} onClick={() => choose("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-white/50 hover:text-white" aria-label="Clear time zone">Clear</button>
      )}
      {open && !disabled && (
        <ul ref={listRef} role="listbox" className="absolute left-0 right-0 z-20 mt-1 max-h-56 overflow-y-auto rounded-lg border border-white/10 bg-ink-900 py-1 shadow-xl">
          {matches.length === 0 && <li className="px-3 py-2 text-xs font-normal text-white/50">No time zone matches "{query}".</li>}
          {matches.slice(0, 300).map(({ z, region }, i) => (
            <li
              key={z}
              role="option"
              aria-selected={z === value}
              data-active={i === active}
              onMouseDown={(e) => { e.preventDefault(); choose(z); }}
              onMouseEnter={() => setActive(i)}
              className="flex cursor-pointer items-center justify-between px-3 py-1.5 text-sm font-normal"
              style={i === active ? { background: "rgba(223,60,39,0.12)" } : undefined}
            >
              <span className={z === value ? "font-semibold text-brand-400" : "text-white"}>{z.replace(/_/g, " ")}</span>
              <span className="text-[11px] text-white/40">{region}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function strengthOf(pw) {
  if (!pw) return { score: 0, text: "" };
  let score = 0;
  if (pw.length >= 10) score++;
  if (pw.length >= 14) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
  return { score, text: ["Too weak", "Weak", "Fair", "Good", "Strong"][score] };
}

function generatePassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*?";
  const bytes = new Uint32Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

function Section({ icon: Icon, title, hint, children }) {
  return (
    <section className="rounded-xl border border-white/10 p-4">
      <div className="mb-3 flex items-center gap-2">
        <Icon className="h-4 w-4 text-brand-400" />
        <h3 className="text-sm font-bold text-white">{title}</h3>
        {hint && <span className="text-[11px] text-white/40">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/**
 * Add / edit user dialog.
 *  mode="create": email + initial password required.
 *  mode="edit":   `user` is the detail from /api/acl?view=user; only changed access fields are sent.
 * Fields the signed-in admin may not change (email/password/role/status without the manage permission, or their own
 * role/status) are disabled rather than hidden, so the form always shows the full picture.
 */
export default function UserFormModal({ mode, user, currentRoleId, roles, defaultRole, canManage, isSelf, busy, onClose, onSubmit }) {
  const editing = mode === "edit";
  const locked = Boolean(user?.user?.isSuperAdmin);
  const initial = useMemo(() => {
    const u = user?.user || {};
    return {
      email: u.email || "",
      password: "",
      firstName: u.firstName || "",
      lastName: u.lastName || "",
      displayName: u.displayName || "",
      phone: u.phone || "",
      country: u.country || "",
      timezone: u.timezone || "",
      roleId: editing ? (currentRoleId && currentRoleId !== defaultRole?.id ? String(currentRoleId) : "") : "",
      active: editing ? u.active !== false : true,
    };
  }, [user, editing, defaultRole, currentRoleId]);
  const [form, setForm] = useState(initial);
  const [showPw, setShowPw] = useState(false);
  const [touched, setTouched] = useState({});
  const firstRef = useRef(null);
  const zones = useMemo(timeZones, []);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => { firstRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const errors = {};
  if (!EMAIL_RE.test(form.email.trim())) errors.email = "Enter a valid email address.";
  if (!editing && form.password.length < 10) errors.password = "Use at least 10 characters.";
  if (editing && form.password && form.password.length < 10) errors.password = "Use at least 10 characters, or leave blank to keep the current password.";
  const strength = strengthOf(form.password);
  const hasErrors = Object.keys(errors).length > 0;
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const canChangeAccess = canManage && !locked;
  const roleOptions = roles.filter((r) => !r.isDefault);
  const defaultLabel = defaultRole ? `${defaultRole.name} (default)` : "Default role";

  function submit(e) {
    e.preventDefault();
    setTouched({ email: true, password: true, submitted: true });
    if (hasErrors || locked) return;
    const payload = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      displayName: form.displayName.trim() || [form.firstName, form.lastName].filter(Boolean).join(" ").trim(),
      phone: form.phone.trim(),
      country: form.country.trim(),
      timezone: form.timezone.trim(),
    };
    if (!editing) {
      onSubmit({ ...payload, email: form.email.trim(), password: form.password, roleId: form.roleId ? Number(form.roleId) : null });
      return;
    }
    if (canManage) {
      if (form.email.trim().toLowerCase() !== initial.email.toLowerCase()) payload.email = form.email.trim();
      if (form.password) payload.password = form.password;
      if (!isSelf) {
        if (form.roleId !== initial.roleId) payload.roleId = form.roleId ? Number(form.roleId) : null;
        if (form.active !== initial.active) payload.active = form.active;
      }
    }
    onSubmit(payload);
  }

  // Errors appear after a submit attempt, or once the person has typed something and left the field (never on an untouched empty field).
  const show = (k) => touched[k] && errors[k] && (touched.submitted || form[k]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form onSubmit={submit} noValidate role="dialog" aria-modal="true" aria-label={editing ? "Edit user" : "Add user"} className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-ink-900 shadow-2xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500/15 text-brand-400">{editing ? <UserCog className="h-5 w-5" /> : <UserPlus className="h-5 w-5" />}</span>
            <div>
              <h2 className="font-display text-lg font-bold text-white">{editing ? "Edit user" : "Add user"}</h2>
              <p className="text-xs text-white/50">{editing ? initial.email : "Create an account and choose what it can access."}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="ui-button" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {locked && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <Lock className="h-3.5 w-3.5" /> Super Admin accounts are protected and cannot be edited here.
            </div>
          )}

          <Section icon={KeyRound} title="Account" hint={editing && !canManage ? "Email and password need the Manage permission" : undefined}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={label}>Email address *
                <input ref={firstRef} type="email" className={field} value={form.email} onChange={set("email")} onBlur={() => setTouched((t) => ({ ...t, email: true }))} disabled={locked || (editing && !canManage)} autoComplete="off" />
                {show("email") && <span className="mt-1 block text-[11px] font-normal text-red-500">{errors.email}</span>}
              </label>
              <label className={label}>{editing ? "New password" : "Initial password *"}
                <div className="relative">
                  <input type={showPw ? "text" : "password"} className={`${field} pr-10`} value={form.password} onChange={set("password")} onBlur={() => setTouched((t) => ({ ...t, password: true }))} disabled={locked || (editing && !canManage)} autoComplete="new-password" placeholder={editing ? "Leave blank to keep current" : "Minimum 10 characters"} />
                  <button type="button" tabIndex={-1} onClick={() => setShowPw((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-white/50 hover:text-white" aria-label={showPw ? "Hide password" : "Show password"}>{showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
                </div>
                {show("password") && <span className="mt-1 block text-[11px] font-normal text-red-500">{errors.password}</span>}
                {form.password && (
                  <div className="mt-2">
                    <div className="flex gap-1">{[0, 1, 2, 3].map((i) => <span key={i} className="h-1 flex-1 rounded-full" style={{ background: i < strength.score ? ["#ef4444", "#f59e0b", "#84cc16", "#22c55e"][Math.max(0, strength.score - 1)] : "rgba(148,163,184,0.35)" }} />)}</div>
                    <span className="mt-1 block text-[11px] font-normal text-white/50">Strength: {strength.text}</span>
                  </div>
                )}
                {!(locked || (editing && !canManage)) && (
                  <button type="button" className="mt-2 text-[11px] font-semibold text-brand-400 hover:underline" onClick={() => { setForm((f) => ({ ...f, password: generatePassword() })); setShowPw(true); }}>Generate a strong password</button>
                )}
              </label>
            </div>
          </Section>

          <Section icon={UserCog} title="Profile">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={label}>First name<input className={field} value={form.firstName} onChange={set("firstName")} disabled={locked} /></label>
              <label className={label}>Last name<input className={field} value={form.lastName} onChange={set("lastName")} disabled={locked} /></label>
              <label className={`${label} sm:col-span-2`}>Display name<input className={field} value={form.displayName} onChange={set("displayName")} placeholder="Shown across the app (defaults to first + last name)" disabled={locked} /></label>
              <label className={label}>Phone<input className={field} value={form.phone} onChange={set("phone")} inputMode="tel" disabled={locked} /></label>
              <label className={label}>Country<input className={field} value={form.country} onChange={set("country")} disabled={locked} /></label>
              <div className={`${label} sm:col-span-2`}>Time zone
                <TimeZoneSelect value={form.timezone} groups={zones} disabled={locked} onChange={(tz) => setForm((f) => ({ ...f, timezone: tz }))} />
              </div>
            </div>
          </Section>

          <Section icon={Shield} title="Access" hint={isSelf ? "You cannot change your own role or status" : !canManage ? "Needs the Manage permission" : undefined}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={label}>Role
                <select className={field} value={form.roleId} onChange={set("roleId")} disabled={!canChangeAccess || isSelf}>
                  <option value="">{defaultLabel}</option>
                  {roleOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
                <span className="mt-1 block text-[11px] font-normal text-white/40">The role decides which modules this person can use.</span>
              </label>
              {editing && (
                <div className={label}>Account status
                  <button type="button" role="switch" aria-checked={form.active} disabled={!canChangeAccess || isSelf} onClick={() => setForm((f) => ({ ...f, active: !f.active }))}
                    className="mt-2 flex items-center gap-3 disabled:opacity-60">
                    <span className="relative h-6 w-11 rounded-full transition" style={{ background: form.active ? "#22c55e" : "rgba(148,163,184,0.5)" }}>
                      <span className="absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all" style={{ left: form.active ? "22px" : "2px" }} />
                    </span>
                    <span className="text-sm font-semibold text-white">{form.active ? "Active" : "Deactivated"}</span>
                  </button>
                  <span className="mt-1 block text-[11px] font-normal text-white/40">Deactivated users cannot sign in.</span>
                </div>
              )}
            </div>
          </Section>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-white/10 px-6 py-4">
          <button type="button" className="ui-button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="ui-button ui-button-primary" disabled={busy || locked || (editing && !dirty)}>{busy ? "Saving…" : editing ? "Save changes" : "Create user"}</button>
        </div>
      </form>
    </div>
  );
}
