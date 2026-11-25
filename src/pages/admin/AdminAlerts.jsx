import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, RefreshCw, Send, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { clearSession, getSessionToken } from "../../lib/authSession.js";

async function api(method, { query, body } = {}) {
  const url = new URL("/api/alerts", window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => v != null && v !== "" && url.searchParams.set(k, String(v)));
  const headers = new Headers(body ? { "Content-Type": "application/json" } : undefined);
  const token = getSessionToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${url.pathname}${url.search}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) clearSession();
  if (!response.ok) throw new Error(payload.error || `Alerts API returned HTTP ${response.status}`);
  return payload;
}
const post = (action, body) => api("POST", { body: { action, ...body } });

const inputClass = "mt-1 block w-full rounded-lg border border-white/10 bg-ink-900 px-3 py-2 text-sm text-white outline-none focus:border-brand-500/60";
const btn = "rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/70 transition hover:bg-white/[0.08] hover:text-white disabled:opacity-40";
const btnPrimary = "rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-400 disabled:opacity-40";
const card = "rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5";
const SEV_STYLE = {
  critical: "bg-red-500/15 text-red-300",
  high: "bg-orange-500/15 text-orange-300",
  medium: "bg-amber-500/15 text-amber-300",
  low: "bg-sky-500/15 text-sky-300",
};
const fmt = (v) => (v ? new Date(v).toLocaleString() : "—");
const Badge = ({ sev }) => <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${SEV_STYLE[sev] || ""}`}>{sev}</span>;

function Stat({ label, value, tone }) {
  return (
    <div className={card + " !p-4"}>
      <div className={`font-display text-2xl font-bold ${tone || ""}`}>{value}</div>
      <div className="mt-1 text-[10px] font-bold uppercase tracking-wider text-white/40">{label}</div>
    </div>
  );
}

export default function AdminAlerts() {
  const { can } = useAuth();
  const canEdit = can("admin.alerts", "edit");
  const canManage = can("admin.alerts", "manage");
  const [tab, setTab] = useState("issues");
  const [note, setNote] = useState(null);
  const [overview, setOverview] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [filters, setFilters] = useState({ module: "", severity: "", status: "open", q: "", recurring: false });
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ items: [], total: 0, pageSize: 25 });
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState("");

  const fail = (e) => setNote({ tone: "error", message: e.message });

  const loadOverview = useCallback(() => api("GET", { query: { view: "overview" } }).then(setOverview).catch(fail), []);
  const loadConfig = useCallback(() => api("GET", { query: { view: "config" } }).then(setCfg).catch(fail), []);
  const loadList = useCallback(() => api("GET", { query: { view: "issues", ...filters, recurring: filters.recurring ? 1 : "", page } }).then(setList).catch(fail), [filters, page]);
  const openIssue = useCallback((id) => api("GET", { query: { view: "issue", id } }).then(setDetail).catch(fail), []);

  useEffect(() => { loadOverview(); loadConfig(); }, [loadOverview, loadConfig]);
  useEffect(() => { loadList(); }, [loadList]);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("issue");
    if (id) openIssue(id);
  }, [openIssue]);

  const refresh = () => { loadOverview(); loadList(); if (detail) openIssue(detail.issue.id); };
  const run = async (key, fn, ok) => {
    setBusy(key); setNote(null);
    try { await fn(); if (ok) setNote({ tone: "success", message: ok }); } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const moduleName = useMemo(() => Object.fromEntries((cfg?.modules || []).map((m) => [m.key, m.name])), [cfg]);

  return (
    <section>
      <div className="mb-5 flex items-start justify-between">
        <div>
          <h1 className="flex items-center gap-3 font-display text-2xl font-bold tracking-tight"><Bell className="h-6 w-6 text-brand-400" />Alerts &amp; Issue Reporting</h1>
          <p className="mt-1 text-sm text-white/45">Detected application issues, who is responsible, and email notification history.</p>
        </div>
        <button className={btn} onClick={refresh}><RefreshCw className="mr-1 inline h-3.5 w-3.5" />Refresh</button>
      </div>

      {overview && !overview.enabled && (
        <div className="mb-4 rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          Alert monitoring is currently <b>off</b>: nothing is recorded or emailed. Turn it on under the Settings tab once recipients are assigned.
        </div>
      )}
      {overview && overview.enabled && !overview.smtpConfigured && (
        <div className="mb-4 rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          Issues are recorded, but emails cannot be delivered until SMTP is configured under Email (SMTP).
        </div>
      )}
      {note && <div className={`mb-4 rounded-xl border px-4 py-3 text-sm ${note.tone === "error" ? "border-red-500/20 bg-red-500/10 text-red-200" : "border-emerald-500/20 bg-emerald-500/10 text-emerald-200"}`}>{note.message}</div>}

      {overview && (
        <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          <Stat label="Critical" value={overview.severity.critical} tone="text-red-300" />
          <Stat label="High" value={overview.severity.high} tone="text-orange-300" />
          <Stat label="Medium" value={overview.severity.medium} tone="text-amber-300" />
          <Stat label="Low" value={overview.severity.low} tone="text-sky-300" />
          <Stat label="New" value={overview.status.New} />
          <Stat label="In progress" value={overview.status["In Progress"]} />
          <Stat label="Unassigned" value={overview.unassigned} />
          <Stat label="Mail queued / failed" value={`${overview.queued} / ${overview.failedNotifications}`} />
        </div>
      )}

      <div className="mb-4 flex gap-2">
        {[["issues", "Issues"], ["people", "Responsible persons"], ["settings", "Settings"], ["mail", "Notification history"]].map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`rounded-xl border px-4 py-2 text-sm font-semibold transition ${tab === k ? "" : "border-white/10 bg-white/[0.04] text-white/60 hover:text-white"}`}
            style={tab === k ? { background: "#df3c27", borderColor: "#df3c27", color: "#ffffff", boxShadow: "0 6px 16px -6px rgba(223,60,39,0.55)" } : undefined}
          >{label}</button>
        ))}
      </div>

      {tab === "issues" && (
        <div className={card}>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <label className="text-xs text-white/50">Section
              <select className={inputClass} value={filters.module} onChange={(e) => { setPage(1); setFilters({ ...filters, module: e.target.value }); }}>
                <option value="">All</option>
                {(cfg?.modules || []).map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
              </select>
            </label>
            <label className="text-xs text-white/50">Severity
              <select className={inputClass} value={filters.severity} onChange={(e) => { setPage(1); setFilters({ ...filters, severity: e.target.value }); }}>
                <option value="">All</option>
                {["critical", "high", "medium", "low"].map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            <label className="text-xs text-white/50">Status
              <select className={inputClass} value={filters.status} onChange={(e) => { setPage(1); setFilters({ ...filters, status: e.target.value }); }}>
                <option value="open">All open</option>
                <option value="">Everything</option>
                {(cfg?.statuses || []).map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            <label className="text-xs text-white/50">Search
              <input className={inputClass} value={filters.q} placeholder="ID or title" onChange={(e) => { setPage(1); setFilters({ ...filters, q: e.target.value }); }} />
            </label>
            <label className="flex items-center gap-2 pb-2 text-xs text-white/50">
              <input type="checkbox" checked={filters.recurring} onChange={(e) => setFilters({ ...filters, recurring: e.target.checked })} />Recurring only
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead><tr className="border-b border-white/[0.06] text-[10px] uppercase tracking-wider text-white/40">
                <th className="pb-2">ID</th><th className="pb-2">Severity</th><th className="pb-2">Title</th><th className="pb-2">Section</th><th className="pb-2">Status</th><th className="pb-2 text-right">Seen</th><th className="pb-2">Last seen</th>
              </tr></thead>
              <tbody>
                {list.items.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-white/30">No issues match these filters.</td></tr>}
                {list.items.map((i) => (
                  <tr key={i.id} onClick={() => openIssue(i.id)} className="cursor-pointer border-b border-white/[0.03] hover:bg-white/[0.03]">
                    <td className="py-2.5 font-mono text-xs text-white/60">{i.publicId}</td>
                    <td><Badge sev={i.severity} /></td>
                    <td className="max-w-md truncate pr-3 text-white/85">{i.title}</td>
                    <td className="text-white/55">{moduleName[i.module] || i.module}</td>
                    <td className="text-white/70">{i.status}</td>
                    <td className="text-right text-white/60">{i.occurrences}×</td>
                    <td className="pl-3 text-white/45">{fmt(i.lastSeenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-white/40">
            <span>{list.total} issue{list.total === 1 ? "" : "s"}</span>
            <span className="flex gap-2">
              <button className={btn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button className={btn} disabled={page * list.pageSize >= list.total} onClick={() => setPage(page + 1)}>Next</button>
            </span>
          </div>
        </div>
      )}

      {tab === "people" && cfg && <PeoplePanel cfg={cfg} canManage={canManage} reload={() => { loadConfig(); loadOverview(); }} run={run} busy={busy} />}
      {tab === "settings" && cfg && <SettingsPanel cfg={cfg} canManage={canManage} reload={() => { loadConfig(); loadOverview(); }} run={run} busy={busy} />}
      {tab === "mail" && <MailPanel />}

      {detail && (
        <IssueDrawer detail={detail} people={cfg?.people || []} statuses={cfg?.statuses || []} moduleName={moduleName} canEdit={canEdit} busy={busy}
          onClose={() => setDetail(null)} run={run} reload={() => { loadList(); loadOverview(); openIssue(detail.issue.id); }} />
      )}
    </section>
  );
}

function IssueDrawer({ detail, people, statuses, moduleName, canEdit, busy, onClose, run, reload }) {
  const { issue } = detail;
  const [comment, setComment] = useState("");
  const [reason, setReason] = useState("");
  const setStatus = (status) => {
    let why = reason;
    if (status === "Ignored" && !why.trim()) { why = window.prompt("Reason for ignoring this issue (required):") || ""; if (!why.trim()) return; }
    run("status", async () => { await post("status", { id: issue.id, status, reason: why }); setReason(""); reload(); }, `Status set to ${status}.`);
  };
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <aside className="h-full w-full max-w-xl overflow-y-auto border-l border-white/10 bg-ink-900 p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <div className="font-mono text-xs text-white/50">{issue.publicId}</div>
            <h2 className="mt-1 font-display text-lg font-bold">{issue.title}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-white/55"><Badge sev={issue.severity} /><span>{moduleName[issue.module] || issue.module}</span><span>· {issue.status}</span><span>· {issue.occurrences} occurrence{issue.occurrences === 1 ? "" : "s"}</span></div>
          </div>
          <button className={btn} onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <dl className="mb-4 grid grid-cols-2 gap-3 text-xs text-white/55">
          <div><dt className="text-white/35">First seen</dt><dd>{fmt(issue.firstSeenAt)}</dd></div>
          <div><dt className="text-white/35">Last seen</dt><dd>{fmt(issue.lastSeenAt)}</dd></div>
          <div><dt className="text-white/35">Last notified</dt><dd>{fmt(issue.lastNotifiedAt)}</dd></div>
          <div><dt className="text-white/35">Emails sent</dt><dd>{issue.notifyCount}</dd></div>
          {issue.url && <div className="col-span-2"><dt className="text-white/35">Affected page / endpoint</dt><dd className="break-all">{issue.url}</dd></div>}
          {issue.ignoredReason && <div className="col-span-2"><dt className="text-white/35">Ignored because</dt><dd>{issue.ignoredReason}</dd></div>}
        </dl>
        {issue.summary && <pre className="mb-4 whitespace-pre-wrap rounded-lg bg-white/[0.03] p-3 text-xs text-white/70">{issue.summary}</pre>}

        {canEdit && (
          <div className="mb-5 space-y-3">
            <div className="flex flex-wrap gap-2">
              {statuses.filter((s) => s !== issue.status && !["New", "Assigned", "Notification Sent"].includes(s)).map((s) => (
                <button key={s} className={s === "Resolved" ? btnPrimary : btn} disabled={busy === "status"} onClick={() => setStatus(s)}>{s === "Reopened" ? "Reopen" : `Mark ${s}`}</button>
              ))}
              <button className={btn} disabled={busy === "resend"} onClick={() => run("resend", async () => { await post("resend", { id: issue.id }); reload(); }, "Notification queued.")}><Send className="mr-1 inline h-3 w-3" />Re-send email</button>
            </div>
            <label className="block text-xs text-white/50">Assigned person
              <select className={inputClass} value={issue.assigneePersonId || ""} onChange={(e) => run("assign", async () => { await post("assign", { id: issue.id, personId: e.target.value || null }); reload(); }, "Assignee updated.")}>
                <option value="">Unassigned</option>
                {people.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}
              </select>
            </label>
          </div>
        )}

        <Section title="Technical log (latest occurrences)">
          {detail.events.length === 0 && <p className="text-xs text-white/30">No occurrence details recorded.</p>}
          {detail.events.slice(0, 5).map((e) => (
            <div key={e.id} className="mb-2 rounded-lg bg-white/[0.03] p-3 text-xs text-white/65">
              <div className="mb-1 text-white/40">{fmt(e.at)}</div>
              {e.message && <div className="mb-1 break-words">{e.message}</div>}
              {e.context?.stack && <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-white/45">{e.context.stack}</pre>}
            </div>
          ))}
        </Section>
        <Section title="Status history">
          {detail.history.map((h, i) => <div key={i} className="mb-1 text-xs text-white/55">{fmt(h.at)} · {h.from || "—"} → <b>{h.to}</b> · {h.actor}{h.reason ? ` · ${h.reason}` : ""}</div>)}
        </Section>
        <Section title="Email notifications">
          {detail.notifications.length === 0 && <p className="text-xs text-white/30">No emails sent for this issue yet.</p>}
          {detail.notifications.map((n) => <div key={n.id} className="mb-1 text-xs text-white/55">{fmt(n.sentAt || n.at)} · {n.kind} → {n.to} · <b className={n.status === "failed" ? "text-red-300" : ""}>{n.status}</b>{n.error ? ` (${n.error})` : ""}</div>)}
        </Section>
        <Section title="Comments">
          {detail.comments.map((c) => <div key={c.id} className="mb-2 rounded-lg bg-white/[0.03] p-2 text-xs text-white/70"><div className="text-white/35">{fmt(c.at)}</div>{c.body}</div>)}
          {canEdit && (
            <div className="mt-2 flex gap-2">
              <input className={inputClass + " !mt-0"} value={comment} placeholder="Add a note" onChange={(e) => setComment(e.target.value)} />
              <button className={btnPrimary} disabled={!comment.trim() || busy === "comment"} onClick={() => run("comment", async () => { await post("comment", { id: issue.id, body: comment }); setComment(""); reload(); })}>Add</button>
            </div>
          )}
        </Section>
      </aside>
    </div>
  );
}

const Section = ({ title, children }) => (
  <div className="mb-5"><h3 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-white/40">{title}</h3>{children}</div>
);

function PeoplePanel({ cfg, canManage, reload, run, busy }) {
  const [form, setForm] = useState({ name: "", email: "" });
  const peopleById = Object.fromEntries(cfg.people.map((p) => [p.id, p]));
  const assigned = (key, role) => cfg.assignments.filter((a) => a.moduleKey === key && a.role === role).map((a) => a.personId);
  const save = (key, role, ids) => {
    const keep = cfg.assignments.filter((a) => a.moduleKey === key && a.role !== role).map(({ personId, role: r }) => ({ personId, role: r }));
    run("assign-" + key, async () => { await post("set-assignments", { moduleKey: key, assignments: [...keep, ...ids.map((personId) => ({ personId: Number(personId), role }))] }); reload(); }, "Assignment saved.");
  };
  return (
    <div className="space-y-5">
      <div className={card}>
        <h3 className="mb-3 font-display text-sm font-bold">Responsible persons</h3>
        <p className="mb-3 text-xs text-white/45">Add the people who should receive reports. Nobody is created automatically; sections with no one assigned fall back to all active admins (if enabled in Settings).</p>
        <table className="mb-4 w-full text-left text-[13px]"><tbody>
          {cfg.people.length === 0 && <tr><td className="py-3 text-white/30">No responsible persons yet.</td></tr>}
          {cfg.people.map((p) => (
            <tr key={p.id} className="border-b border-white/[0.03]">
              <td className="py-2 text-white/85">{p.name}</td><td className="text-white/55">{p.email}</td>
              <td className="text-white/40">{p.active ? "Active" : "Inactive"}</td>
              <td className="text-right">{canManage && <button className={btn} onClick={() => run("person", async () => { await post("save-person", { ...p, active: !p.active }); reload(); })}>{p.active ? "Deactivate" : "Activate"}</button>}</td>
            </tr>
          ))}
        </tbody></table>
        {canManage && (
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); run("person", async () => { await post("save-person", form); setForm({ name: "", email: "" }); reload(); }, "Person saved."); }}>
            <label className="text-xs text-white/50">Name<input className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
            <label className="text-xs text-white/50">Email<input type="email" className={inputClass} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
            <button className={btnPrimary} disabled={busy === "person"}>Add person</button>
          </form>
        )}
      </div>
      <div className={card}>
        <h3 className="mb-3 font-display text-sm font-bold">Section assignments</h3>
        <p className="mb-3 text-xs text-white/45">Primary and CC receive every immediate alert. Backup is added on escalation. Hold Ctrl/Cmd to pick several.</p>
        <div className="space-y-3">
          {cfg.modules.map((m) => (
            <div key={m.key} className="grid grid-cols-1 gap-3 border-b border-white/[0.04] pb-3 md:grid-cols-4">
              <div className="text-sm text-white/80">{m.name}<div className="text-[10px] text-white/35">{m.key}</div>
                {canManage && <label className="mt-1 flex items-center gap-2 text-[11px] text-white/50"><input type="checkbox" checked={m.enabled} onChange={(e) => run("mod", async () => { await post("set-module", { key: m.key, enabled: e.target.checked }); reload(); })} />Monitoring on</label>}
              </div>
              {["primary", "cc", "backup"].map((role) => (
                <label key={role} className="text-xs capitalize text-white/50">{role}
                  <select multiple disabled={!canManage} className={inputClass + " h-20"} value={assigned(m.key, role).map(String)}
                    onChange={(e) => save(m.key, role, [...e.target.selectedOptions].map((o) => o.value))}>
                    {cfg.people.filter((p) => p.active || assigned(m.key, role).includes(p.id)).map((p) => <option key={p.id} value={p.id}>{peopleById[p.id].name}</option>)}
                  </select>
                </label>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SettingsPanel({ cfg, canManage, reload, run, busy }) {
  const [c, setC] = useState(cfg.config);
  const [to, setTo] = useState("");
  useEffect(() => setC(cfg.config), [cfg]);
  const num = (key, sub) => (e) => setC((x) => (sub ? { ...x, [key]: { ...x[key], [sub]: Number(e.target.value) } } : { ...x, [key]: Number(e.target.value) }));
  return (
    <div className={card}>
      <h3 className="mb-4 font-display text-sm font-bold">Alert settings</h3>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <label className="flex items-center gap-2 text-sm text-white/80 md:col-span-3"><input type="checkbox" disabled={!canManage} checked={c.enabled} onChange={(e) => setC({ ...c, enabled: e.target.checked })} /><b>Enable alert monitoring and email notifications</b></label>
        <label className="flex items-center gap-2 text-xs text-white/60 md:col-span-3"><input type="checkbox" disabled={!canManage} checked={c.adminFallback} onChange={(e) => setC({ ...c, adminFallback: e.target.checked })} />Send to all active admins when a section has no assigned person</label>
        <label className="text-xs text-white/50">Email immediately at or above
          <select disabled={!canManage} className={inputClass} value={c.immediateMin} onChange={(e) => setC({ ...c, immediateMin: e.target.value })}>{cfg.severities.map((s) => <option key={s}>{s}</option>)}</select>
          <span className="text-[10px] text-white/35">Lower severities go into a digest.</span>
        </label>
        <label className="text-xs text-white/50">Digest every (hours)<input type="number" disabled={!canManage} className={inputClass} value={c.digestHours} onChange={num("digestHours")} /></label>
        <label className="text-xs text-white/50">Max emails per person / hour<input type="number" disabled={!canManage} className={inputClass} value={c.throttlePerHour} onChange={num("throttlePerHour")} /></label>
        <label className="text-xs text-white/50">Remind Critical every (h)<input type="number" disabled={!canManage} className={inputClass} value={c.reminderHours.critical} onChange={num("reminderHours", "critical")} /></label>
        <label className="text-xs text-white/50">Remind High every (h)<input type="number" disabled={!canManage} className={inputClass} value={c.reminderHours.high} onChange={num("reminderHours", "high")} /></label>
        <label className="text-xs text-white/50">Auto-resolve monitored issues after (h)<input type="number" disabled={!canManage} className={inputClass} value={c.autoResolveHours} onChange={num("autoResolveHours")} /></label>
        <label className="text-xs text-white/50">Escalate Critical to admins after (h)<input type="number" disabled={!canManage} className={inputClass} value={c.escalateAfterHours.critical} onChange={num("escalateAfterHours", "critical")} /></label>
        <label className="text-xs text-white/50">Escalate High to admins after (h)<input type="number" disabled={!canManage} className={inputClass} value={c.escalateAfterHours.high} onChange={num("escalateAfterHours", "high")} /></label>
      </div>
      {canManage && (
        <div className="mt-5 flex flex-wrap items-end gap-3">
          <button className={btnPrimary} disabled={busy === "cfg"} onClick={() => run("cfg", async () => { await post("save-config", { config: c }); reload(); }, "Settings saved.")}>Save settings</button>
          <button className={btn} disabled={busy === "tick"} onClick={() => run("tick", async () => { await post("tick", {}); reload(); }, "Checks ran.")}>Run checks now</button>
          <label className="text-xs text-white/50">Test email to<input className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@company.com" /></label>
          <button className={btn} disabled={!to || busy === "test"} onClick={() => run("test", async () => { const r = await post("test", { to }); if (!r.ok) throw new Error(r.error || "Test failed"); }, "Test email sent.")}>Send test</button>
        </div>
      )}
      {!cfg.smtpConfigured && <p className="mt-4 text-xs text-amber-300">SMTP is not configured yet. Set it up under Email (SMTP) before enabling email notifications.</p>}
    </div>
  );
}

function MailPanel() {
  const [data, setData] = useState({ items: [], total: 0 });
  useEffect(() => { api("GET", { query: { view: "notifications", pageSize: 50 } }).then(setData).catch(() => {}); }, []);
  return (
    <div className={card}>
      <h3 className="mb-3 font-display text-sm font-bold">Notification history</h3>
      <table className="w-full text-left text-[13px]">
        <thead><tr className="border-b border-white/[0.06] text-[10px] uppercase tracking-wider text-white/40"><th className="pb-2">Time</th><th>Issue</th><th>Type</th><th>Recipient</th><th>Status</th></tr></thead>
        <tbody>
          {data.items.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-white/30">No notifications yet.</td></tr>}
          {data.items.map((n) => (
            <tr key={n.id} className="border-b border-white/[0.03]">
              <td className="py-2 text-white/50">{fmt(n.sentAt || n.at)}</td><td className="font-mono text-xs text-white/60">{n.issue || "digest"}</td><td className="text-white/60">{n.kind}</td><td className="text-white/70">{n.to}</td>
              <td className={n.status === "failed" ? "text-red-300" : "text-white/60"}>{n.status}{n.error ? ` — ${n.error}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
