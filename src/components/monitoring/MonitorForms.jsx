// The add/edit monitor form and the administrator's connection panel.
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { monitoringApi, TYPE_LABELS, when } from "../../lib/websiteMonitoring.js";

export const CARD = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
export const INPUT = "h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700 outline-none focus:border-brand-500";
const LABEL = "flex flex-col gap-1 text-[11px] font-bold uppercase tracking-wide text-slate-400";
const plain = "font-normal normal-case";
const every = (s) => (s < 60 ? `${s} seconds` : s < 3600 ? `${s / 60} minute${s === 60 ? "" : "s"}` : `${s / 3600} hour`);

// `embedded`: the form sits inside another page <form> (project settings), where a nested <form> cannot submit on its own.
export function MonitorForm({ projectId, projectUrl, monitor, options, onDone, onCancel, embedded = false }) {
  const [form, setForm] = useState(() => monitor
    ? { name: monitor.name, type: monitor.type, target: monitor.target, port: monitor.port || "", dnsType: monitor.dnsType || "A", interval: monitor.interval, retries: monitor.retries, responseLimit: monitor.responseLimit || "", notify: monitor.notify, enabled: monitor.enabled, contactEmail: monitor.contactEmail || "", notifyMode: monitor.notifyMode || "auto" }
    : { name: "", type: "http", target: projectUrl || "", port: 443, dnsType: "A", interval: 60, retries: 1, responseLimit: "", notify: true, enabled: true, contactEmail: "", notifyMode: "auto" });
  const contactRef = useRef(null);
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const changeType = (e) => {
    const type = e.target.value;
    setForm((f) => ({ ...f, type, target: type === "http" ? f.target : f.target.replace(/^https?:\/\//i, "").replace(/\/.*$/, "") }));
  };

  const save = async (event) => {
    event?.preventDefault?.();
    setBusy(true);
    setError("");
    try {
      // Browser autofill fills the box without telling React, so read what is actually in it.
      const body = { ...form, contactEmail: contactRef.current ? contactRef.current.value : form.contactEmail, allowDuplicate: again };
      if (monitor) await monitoringApi.update(projectId, monitor.id, body);
      else await monitoringApi.create(projectId, body);
      onDone();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  const Wrapper = embedded ? "div" : "form";
  return (
    <Wrapper className={`${CARD} space-y-3`} {...(embedded ? { role: "group", onKeyDown: (e) => { if (e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type !== "checkbox") { e.preventDefault(); save(); } } } : { onSubmit: save })}>
      <h2 className="text-sm font-bold text-slate-900">{monitor ? `Edit ${monitor.name}` : "Add a monitor"}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className={LABEL}>Type
          <select className={`${INPUT} w-36 ${plain}`} value={form.type} onChange={changeType}>
            {(options?.types || ["http"]).map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
          </select>
        </label>
        <label className={`${LABEL} min-w-64 flex-1`}>{form.type === "http" ? "Web address" : "Host name"}
          <input className={`${INPUT} ${plain}`} required value={form.target} onChange={set("target")} placeholder={form.type === "http" ? "https://example.com" : "example.com"} />
        </label>
        {form.type === "port" && <label className={LABEL}>Port<input className={`${INPUT} w-24 ${plain}`} type="number" min="1" max="65535" required value={form.port} onChange={set("port")} /></label>}
        {form.type === "dns" && <label className={LABEL}>Record<select className={`${INPUT} w-24 ${plain}`} value={form.dnsType} onChange={set("dnsType")}>{(options?.dnsRecordTypes || ["A"]).map((t) => <option key={t}>{t}</option>)}</select></label>}
        <label className={LABEL}>Name (optional)<input className={`${INPUT} w-48 ${plain}`} maxLength="150" value={form.name} onChange={set("name")} /></label>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className={LABEL}>Check every<select className={`${INPUT} w-36 ${plain}`} value={form.interval} onChange={set("interval")}>{(options?.intervals || [60]).map((s) => <option key={s} value={s}>{every(s)}</option>)}</select></label>
        <label className={LABEL} title="How many failed checks to retry before the monitor counts as down">Retries before down<input className={`${INPUT} w-32 ${plain}`} type="number" min="0" max="5" value={form.retries} onChange={set("retries")} /></label>
        <label className={LABEL} title="Above this response time the monitor shows as Degraded">Slow above (ms)<input className={`${INPUT} w-32 ${plain}`} type="number" min="50" max="120000" placeholder="No limit" value={form.responseLimit} onChange={set("responseLimit")} /></label>
        <label className="flex h-9 items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={form.notify} onChange={set("notify")} /> Send alerts</label>
        <label className="flex h-9 items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} /> Monitor it again if it is already monitored</label>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className={`${LABEL} min-w-64 flex-1`} title="Who is told when this site has a problem. Separate several addresses with commas.">Monitor person e-mail<input ref={contactRef} autoComplete="off" className={`${INPUT} ${plain}`} type="text" inputMode="email" placeholder="name@example.com, other@example.com" value={form.contactEmail} onChange={set("contactEmail")} /></label>
        <label className={LABEL} title="Automatic: the e-mail is sent as soon as a new issue is found. Manual: someone sends it from the incident.">Send issue e-mail<select className={`${INPUT} w-40 ${plain}`} value={form.notifyMode} onChange={set("notifyMode")}><option value="auto">Automatically</option><option value="manual">Manually</option></select></label>
      </div>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button type={embedded ? "button" : "submit"} onClick={embedded ? save : undefined} className="ui-button ui-button-primary" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} {monitor ? "Save changes" : "Add monitor"}</button>
        <button type="button" className="ui-button ui-button-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </Wrapper>
  );
}

export function ConnectionPanel({ onSaved }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ serverUrl: "http://127.0.0.1:3001", username: "", password: "", enabled: true, syncSeconds: 60, historyDays: 400 });
  const [message, setMessage] = useState({ text: "", bad: false });
  const [busy, setBusy] = useState(false);
  const fill = (s) => {
    setData(s);
    setForm({ serverUrl: s.serverUrl || "http://127.0.0.1:3001", username: s.username || "", password: "", enabled: s.configured ? s.enabled : true, syncSeconds: s.syncSeconds || 60, historyDays: s.historyDays || 400 });
  };
  useEffect(() => { monitoringApi.settings().then(fill).catch((e) => setMessage({ text: e.message, bad: true })); }, []);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const run = async (action) => {
    setBusy(true);
    setMessage({ text: "", bad: false });
    try { setMessage({ text: await action(), bad: false }); onSaved(); } catch (e) { setMessage({ text: e.message, bad: true }); }
    setBusy(false);
  };

  return (
    <div className={`${CARD} space-y-3`}>
      <h2 className="text-sm font-bold text-slate-900">Uptime Kuma connection</h2>
      <p className="text-xs text-slate-500">Only administrators see this. The password is stored encrypted on the server and is never shown again.</p>
      {data && (
        <p className="text-xs text-slate-600">
          Status: <strong>{data.configured ? data.status.replace("_", " ") : "not configured"}</strong> · Last connected: {when(data.lastConnectedAt)} · Last synchronisation: {when(data.lastSyncAt)}
          {data.version ? ` · Uptime Kuma ${data.version}` : ""}
          {data.version && data.version !== data.supportedVersion ? ` (tested with ${data.supportedVersion})` : ""}
        </p>
      )}
      {data?.lastError && <p className="text-xs text-red-600">{data.lastError}</p>}
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(async () => { fill(await monitoringApi.saveSettings(form)); return "Saved."; }); }}>
        <div className="flex flex-wrap items-end gap-3">
          <label className={`${LABEL} min-w-64 flex-1`}>Server address<input className={`${INPUT} ${plain}`} required value={form.serverUrl} onChange={set("serverUrl")} /></label>
          <label className={LABEL}>Username<input className={`${INPUT} w-48 ${plain}`} required autoComplete="off" value={form.username} onChange={set("username")} /></label>
          <label className={LABEL}>Password<input className={`${INPUT} w-56 ${plain}`} type="password" autoComplete="new-password" placeholder={data?.hasPassword ? "Saved. Type to replace" : ""} value={form.password} onChange={set("password")} /></label>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className={LABEL}>Sync every (seconds)<input className={`${INPUT} w-40 ${plain}`} type="number" min="30" max="900" value={form.syncSeconds} onChange={set("syncSeconds")} /></label>
          <label className={LABEL} title="Single checks are kept 35 days; hourly totals and incidents for the number of days here">Keep history (days)<input className={`${INPUT} w-40 ${plain}`} type="number" min="90" max="1100" value={form.historyDays} onChange={set("historyDays")} /></label>
          <label className="flex h-9 items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={form.enabled} onChange={set("enabled")} /> Integration enabled</label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="ui-button ui-button-primary" disabled={busy}>Save</button>
          <button type="button" className="ui-button ui-button-secondary" disabled={busy} onClick={() => run(async () => { const r = await monitoringApi.testSettings(form); return `Connected to Uptime Kuma ${r.version}.`; })}>Test connection</button>
          {data?.hasPassword && <button type="button" className="ui-button ui-button-secondary" disabled={busy} onClick={() => { if (window.confirm("Remove the saved sign-in? Monitoring stops until it is entered again.")) run(async () => { fill(await monitoringApi.removeCredentials()); return "Sign-in removed."; }); }}>Remove sign-in</button>}
        </div>
      </form>
      {message.text && <p role="status" className={`text-xs ${message.bad ? "text-red-600" : "text-emerald-700"}`}>{message.text}</p>}
    </div>
  );
}
