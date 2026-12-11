import { useCallback, useEffect, useState } from "react";
import { Mail, RefreshCw, Send } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { clearSession, getSessionToken } from "../../lib/authSession.js";
import PagedItems from "../../components/PagedItems.jsx";

async function api(method, { query, body } = {}) {
  const url = new URL("/api/email-settings", window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => v != null && v !== "" && url.searchParams.set(k, String(v)));
  const headers = new Headers(body ? { "Content-Type": "application/json" } : undefined);
  const token = getSessionToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${url.pathname}${url.search}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) clearSession();
  if (!response.ok) throw new Error(payload.error || `Email settings API returned HTTP ${response.status}`);
  return payload;
}

const inputClass = "mt-1 block w-full rounded-lg border border-white/10 bg-ink-900 px-3 py-2 text-sm text-white outline-none focus:border-brand-500/60";
const EMPTY = { host: "", port: 587, security: "starttls", user: "", password: "", fromEmail: "", fromName: "", replyTo: "", enabled: true };
const PRESETS = { ssl: 465, starttls: 587, none: 25 };
const fmt = (v) => (v ? new Date(v).toLocaleString() : "—");

export default function AdminEmailSettings() {
  const { can } = useAuth();
  const canEdit = can("admin.email", "edit");
  const canTest = can("admin.email", "manage");
  const [form, setForm] = useState(EMPTY);
  const [meta, setMeta] = useState({ passwordSet: false, configured: false, updatedAt: null });
  const [log, setLog] = useState({ items: [], total: 0 });
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState(null);

  const load = useCallback(async () => {
    try {
      const [{ config }, entries] = await Promise.all([api("GET", { query: { view: "config" } }), api("GET", { query: { view: "log", pageSize: 15 } })]);
      setForm({ ...EMPTY, ...config, password: "" });
      setMeta({ passwordSet: config.passwordSet, configured: config.configured, updatedAt: config.updatedAt });
      setLog(entries);
    } catch (e) {
      setNote({ tone: "error", message: e.message });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  async function save(e) {
    e.preventDefault();
    setBusy("save");
    setNote(null);
    try {
      await api("POST", { body: { action: "save", ...form, port: Number(form.port) } });
      setNote({ tone: "success", message: "SMTP settings saved." });
      await load();
    } catch (err) {
      setNote({ tone: "error", message: err.message });
    } finally {
      setBusy("");
    }
  }

  async function sendTest() {
    setBusy("test");
    setNote(null);
    try {
      const result = await api("POST", { body: { action: "test", to: testTo } });
      setNote(result.ok ? { tone: "success", message: `Test email sent to ${testTo}.` } : { tone: "error", message: `Test failed: ${result.error}` });
      await load();
    } catch (err) {
      setNote({ tone: "error", message: err.message });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-white"><Mail className="h-6 w-6" /> Email (SMTP)</h1>
        <p className="mt-1 text-sm text-white/50">
          Outgoing mail server used for user notifications. The password is encrypted on the server and is never shown again after saving.
        </p>
      </div>

      {note && (
        <div className={`app-alert ${note.tone === "error" ? "app-alert-error" : "app-alert-success"}`} role="status" onClick={() => setNote(null)}>{note.message}</div>
      )}

      <form onSubmit={save} className="admin-card grid gap-4 p-5 sm:grid-cols-2">
        <label className="text-xs text-white/60">SMTP host
          <input className={inputClass} value={form.host} onChange={set("host")} placeholder="smtp.example.com" required disabled={!canEdit} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs text-white/60">Port
            <input className={inputClass} type="number" min="1" max="65535" value={form.port} onChange={set("port")} required disabled={!canEdit} />
          </label>
          <label className="text-xs text-white/60">Security
            <select className={inputClass} value={form.security} disabled={!canEdit}
              onChange={(e) => setForm((f) => ({ ...f, security: e.target.value, port: PRESETS[e.target.value] }))}>
              <option value="starttls">STARTTLS (587)</option>
              <option value="ssl">SSL/TLS (465)</option>
              <option value="none">None (25)</option>
            </select>
          </label>
        </div>
        <label className="text-xs text-white/60">Username
          <input className={inputClass} value={form.user} onChange={set("user")} autoComplete="off" disabled={!canEdit} />
        </label>
        <label className="text-xs text-white/60">Password {meta.passwordSet && <span className="text-emerald-300">(saved: leave blank to keep)</span>}
          <input className={inputClass} type="password" value={form.password} onChange={set("password")} autoComplete="new-password" placeholder={meta.passwordSet ? "••••••••" : ""} disabled={!canEdit} />
        </label>
        <label className="text-xs text-white/60">From email
          <input className={inputClass} type="email" value={form.fromEmail} onChange={set("fromEmail")} placeholder="notifications@example.com" required disabled={!canEdit} />
        </label>
        <label className="text-xs text-white/60">From name
          <input className={inputClass} value={form.fromName} onChange={set("fromName")} placeholder="AI Smart" disabled={!canEdit} />
        </label>
        <label className="text-xs text-white/60">Reply-To (optional)
          <input className={inputClass} type="email" value={form.replyTo} onChange={set("replyTo")} disabled={!canEdit} />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-white/80">
          <input type="checkbox" checked={form.enabled} onChange={set("enabled")} disabled={!canEdit} /> Email sending enabled
        </label>
        <div className="flex items-center gap-3 sm:col-span-2">
          {canEdit && <button type="submit" className="ui-button ui-button-primary" disabled={busy === "save"}>{busy === "save" ? "Saving…" : "Save settings"}</button>}
          {meta.updatedAt && <span className="text-xs text-white/40">Last saved {fmt(meta.updatedAt)}</span>}
        </div>
      </form>

      {canTest && (
        <div className="admin-card flex flex-wrap items-end gap-3 p-5">
          <label className="min-w-[260px] flex-1 text-xs text-white/60">Send a test email to
            <input className={inputClass} type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" />
          </label>
          <button type="button" className="ui-button ui-button-primary" disabled={busy === "test" || !testTo || !meta.configured} onClick={sendTest}>
            <Send className="h-4 w-4" /> {busy === "test" ? "Sending…" : "Send test"}
          </button>
          {!meta.configured && <span className="text-xs text-white/40">Save the settings first.</span>}
        </div>
      )}

      <div className="admin-card overflow-x-auto">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div className="text-sm font-semibold text-white">Recent sends</div>
          <button type="button" className="ui-button" onClick={load}><RefreshCw className="h-4 w-4" /> Refresh</button>
        </div>
        <PagedItems items={log.items}>{(logRows) => (        <table className="admin-table w-full min-w-[640px]">
          <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Type</th><th>Status</th></tr></thead>
          <tbody>
            {logRows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap text-xs text-white/45">{fmt(r.createdAt)}</td>
                <td>{r.to}</td>
                <td className="max-w-[260px] truncate text-white/70" title={r.subject}>{r.subject}</td>
                <td className="text-white/50">{r.kind}</td>
                <td title={r.error || ""}><span className={`admin-badge ${r.status === "sent" ? "badge-free" : "badge-error"}`}>{r.status}</span></td>
              </tr>
            ))}
            {!log.items.length && <tr><td colSpan={5} className="py-6 text-center text-white/45">No emails sent yet.</td></tr>}
          </tbody>
        </table>)}</PagedItems>
      </div>
    </div>
  );
}
