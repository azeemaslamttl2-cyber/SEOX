import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { Card } from "../../../components/gtmetrix/ui.jsx";
import { Tile, inputClass } from "../../../components/moz/MozShared.jsx";
import { mozSettings, projectIdOf, show, when } from "../../../lib/mozApi.js";
import { useSelectedProjectDomain } from "../../../hooks/useSelectedProjectDomain.js";

const STATUS = {
  not_configured: ["Not Configured", "neutral"],
  saved: ["Configuration Saved", "neutral"],
  connecting: ["Connecting", "neutral"],
  connected: ["Connected", "success"],
  connection_failed: ["Connection Failed", "danger"],
  invalid_token: ["Invalid API Token / Authentication Failed", "danger"],
  insufficient_permissions: ["Insufficient API Permissions", "warning"],
  quota_exhausted: ["Quota Exhausted", "warning"],
  quota_unavailable: ["Quota Information Unavailable", "warning"],
  service_unavailable: ["API Service Unavailable", "warning"],
  disabled: ["Integration Disabled", "neutral"],
};
const AUTH = { accepted: "Accepted by Moz", rejected: "Rejected by Moz", unconfirmed: "Not confirmed" };
const QUOTA = { ok: "Retrieved", low: "Retrieved (low)", exhausted: "Used up", unavailable: "Not retrieved" };
const TTL_LABELS = { domain: "Website metrics", backlinks: "Backlinks and linking domains", anchorText: "Anchor text", keyword: "Keywords", competitor: "Competitors" };

function CredentialCard({ scope, title, subtitle, cred, source, usage, thresholds, busy, act }) {
  const [token, setToken] = useState("");
  const [visible, setVisible] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [limit, setLimit] = useState(cred.monthlyLimit ?? "");
  const [confirmOff, setConfirmOff] = useState(false);
  useEffect(() => { setLimit(cred.monthlyLimit ?? ""); }, [cred.monthlyLimit]);

  const testing = busy === `${scope}:test` || busy === `${scope}:refreshQuota`;
  const [label, tone] = STATUS[testing ? "connecting" : cred.status] || STATUS.connection_failed;
  const quota = cred.quota;
  const reached = quota?.percentUsed != null ? [...(thresholds || [])].reverse().find((t) => quota.percentUsed >= t) : undefined;
  const editing = !cred.configured || replacing;

  const submit = async (action) => {
    const ok = await act(scope, action, token.trim() ? { token: token.trim() } : {});
    if (ok) { setToken(""); setReplacing(false); setVisible(false); }
  };

  return (
    <Card title={title} subtitle={subtitle} action={<span className={`app-badge app-badge-${tone}`}>{label}</span>}>
      <div className="space-y-4">
        {cred.message && <div className={`app-alert app-alert-${cred.status === "connected" && cred.quotaStatus !== "low" ? "success" : cred.status === "invalid_token" ? "error" : "info"}`}>{cred.message}</div>}

        {editing ? (
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-white/60" htmlFor={`moz-${scope}`}>Moz API token</label>
            <div className="flex gap-2">
              <input id={`moz-${scope}`} type={visible ? "text" : "password"} autoComplete="off" spellCheck={false} className={inputClass} value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste the token from your Moz API account" />
              <button type="button" className="ui-button ui-button-secondary" onClick={() => setVisible((v) => !v)} aria-label={visible ? "Hide token" : "Show token"}>
                {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-sm tracking-widest text-white/60">{cred.maskedToken}</div>
        )}

        <div className="flex flex-wrap gap-2">
          {editing && <button type="button" className="ui-button ui-button-secondary" disabled={!!busy || !token.trim()} onClick={() => submit("save")}>Save</button>}
          <button type="button" className="ui-button ui-button-primary" disabled={!!busy} onClick={() => submit("test")}>
            {testing && <Loader2 className="h-4 w-4 animate-spin" />} {token.trim() ? "Save and test connection" : "Test connection"}
          </button>
          {cred.configured && (
            <>
              <button type="button" className="ui-button ui-button-secondary" disabled={!!busy} onClick={() => act(scope, "refreshQuota")}>Refresh quota</button>
              <button type="button" className="ui-button ui-button-secondary" onClick={() => { setReplacing((v) => !v); setToken(""); }}>{replacing ? "Keep current token" : "Replace token"}</button>
              <button type="button" className="ui-button ui-button-secondary" disabled={!!busy} onClick={() => act(scope, "setEnabled", { enabled: !cred.enabled })}>{cred.enabled ? "Disable" : "Enable"}</button>
              <button type="button" className="ui-button ui-button-secondary" disabled={!!busy} onClick={() => (confirmOff ? act(scope, "disconnect").then(() => setConfirmOff(false)) : setConfirmOff(true))}>
                {confirmOff ? "Click again to remove the token" : "Disconnect"}
              </button>
            </>
          )}
        </div>

        {cred.configured && (
          <>
            {reached !== undefined && <div className="app-alert app-alert-warning">{reached}% quota warning: {quota.percentUsed}% of the monthly rows are used.</div>}
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <Tile label="Monthly quota (rows)" value={show(quota?.total)} />
              <Tile label="Used rows" value={show(quota?.used)} />
              <Tile label="Remaining rows" value={show(quota?.remaining)} />
              <Tile label="Used" value={show(quota?.percentUsed, "%")} />
            </div>
            <dl className="grid gap-x-6 gap-y-1 text-xs text-white/55 sm:grid-cols-2">
              {[
                ["Connection", label],
                ["Authentication", AUTH[cred.authStatus] || "Not tested"],
                ["Quota lookup", QUOTA[cred.quotaStatus] || "Not tested"],
                ["Quota resets", show(quota?.resetsAt)],
                ["Last connection attempt", when(cred.lastAttemptAt)],
                ["Last successful connection", when(cred.lastSuccessAt)],
                ["Last quota check", when(cred.quotaCheckedAt)],
                ["Credential", source],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-white/[0.05] py-1"><dt>{k}</dt><dd className="text-right font-semibold">{v}</dd></div>
              ))}
            </dl>
            {quota?.raw && (
              <details className="text-xs text-white/45">
                <summary className="cursor-pointer">Quota reply exactly as Moz sent it</summary>
                <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all">{quota.raw}</pre>
              </details>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-white/55">
                Monthly row limit set in iSmart (blank = none)
                <input type="number" min="0" className={`${inputClass} mt-1 max-w-[200px]`} value={limit} onChange={(e) => setLimit(e.target.value)} />
              </label>
              <button type="button" className="ui-button ui-button-secondary" disabled={!!busy} onClick={() => act(scope, "setLimit", { monthlyLimit: limit })}>Save limit</button>
            </div>
          </>
        )}
        <Usage usage={usage} />
      </div>
    </Card>
  );
}

function Usage({ usage }) {
  if (!usage?.months?.length) return <p className="text-xs text-white/40">No Moz data requests have been made yet.</p>;
  return (
    <details className="text-xs text-white/55">
      <summary className="cursor-pointer font-semibold">Usage history</summary>
      <table className="mt-2 w-full text-left">
        <thead><tr className="text-white/40"><th>Month</th><th>Rows</th><th>Requests</th><th>Failed</th></tr></thead>
        <tbody>{usage.months.map((m) => <tr key={m.month}><td>{m.month}</td><td>{m.rows}</td><td>{m.requests}</td><td>{m.failed}</td></tr>)}</tbody>
      </table>
      <div className="mt-3 max-h-56 overflow-auto">
        <table className="w-full text-left">
          <thead><tr className="text-white/40"><th>When</th><th>User</th><th>Request</th><th>Rows (estimate)</th><th>Result</th></tr></thead>
          <tbody>
            {usage.recent.map((r, i) => (
              <tr key={i}><td>{when(r.at)}</td><td>{r.userId}</td><td>{r.method}</td><td>{r.rows ?? "…"} ({r.estimated})</td><td>{r.error || r.status}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Check({ label, checked, onChange }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} /> <span>{label}</span>
    </label>
  );
}

function AdminConfig({ config, busy, act }) {
  const [form, setForm] = useState(config);
  useEffect(() => { setForm(config); }, [config]);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const number = (label, value, onChange) => (
    <label className="text-xs text-white/55">{label}<input type="number" min="0" className={`${inputClass} mt-1`} value={value ?? ""} onChange={(e) => onChange(e.target.value)} /></label>
  );
  return (
    <Card title="Shared access and limits" subtitle="Administrator only.">
      <div className="space-y-4">
        <Check label="Let users run requests with the shared token" checked={form.sharedAccessEnabled} onChange={(v) => set({ sharedAccessEnabled: v })} />
        <Check label="I have confirmed that our Moz plan allows showing Moz data to other users of this application. Until this is ticked, only administrators can use the shared token." checked={form.commercialApprovalConfirmed} onChange={(v) => set({ commercialApprovalConfirmed: v })} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {number("Shared token: rows per month (blank = no limit)", form.sharedMonthlyLimit, (v) => set({ sharedMonthlyLimit: v }))}
          {number("Each user's share: rows per month", form.perUserMonthlyLimit, (v) => set({ perUserMonthlyLimit: v }))}
          {number("Say 'quota low' from this % used", form.lowQuotaPercentUsed, (v) => set({ lowQuotaPercentUsed: v }))}
          {number("Pause between requests (ms; free plan needs 10000)", form.minIntervalMs, (v) => set({ minIntervalMs: v }))}
          <label className="text-xs text-white/55">
            Warn at these % used (comma separated)
            <input className={`${inputClass} mt-1`} value={[].concat(form.warnThresholds).join(",")} onChange={(e) => set({ warnThresholds: e.target.value.split(",") })} />
          </label>
        </div>
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-white/55">How long saved results are reused (hours)</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            {Object.entries(TTL_LABELS).map(([k, label]) => <div key={k}>{number(label, form.ttlHours?.[k], (v) => set({ ttlHours: { ...form.ttlHours, [k]: v } }))}</div>)}
          </div>
        </details>
        <button type="button" className="ui-button ui-button-primary" disabled={!!busy} onClick={() => act("shared", "saveConfig", { config: form })}>Save settings</button>
      </div>
    </Card>
  );
}

/** Settings -> Moz API. Everyone manages their own token; administrators also manage the shared one. */
export default function MozPanel() {
  const { project, projectDomain } = useSelectedProjectDomain();
  const projectId = projectIdOf(project);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setData(await mozSettings.status(projectId)); setError(""); } catch (e) { setError(e.message); }
  }, [projectId]);
  useEffect(() => { load(); }, [load]);

  const act = async (scope, action, body = {}) => {
    setBusy(`${scope}:${action}`);
    setError("");
    try {
      setData(await mozSettings.act(action, { scope, projectId, ...body }));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  };

  if (!data) return error ? <div className="app-alert app-alert-error">{error}</div> : <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin opacity-60" /></div>;

  const choice = (value, onChange, label) => (
    <label className="text-xs text-white/55">
      {label}
      <select className={`${inputClass} mt-1`} value={value} disabled={!!busy} onChange={(e) => onChange(e.target.value)}>
        <option value="inherit">Inherit default</option>
        <option value="shared">Administrator API</option>
        <option value="personal">Personal API</option>
      </select>
    </label>
  );

  return (
    <div className="space-y-4">
      {error && <div className="app-alert app-alert-error">{error}</div>}

      <CredentialCard scope="personal" title="Your Moz API token" subtitle="Used for your own requests. Stored encrypted and never shown again." cred={data.personal} source="Your personal token" usage={data.personalUsage} thresholds={data.config.warnThresholds} busy={busy} act={act} />

      {data.isAdmin ? (
        <>
          <CredentialCard scope="shared" title="Shared Moz API token (administrator)" subtitle="One token for the whole application." cred={data.shared} source="Administrator token" usage={data.sharedUsage} thresholds={data.config.warnThresholds} busy={busy} act={act} />
          <AdminConfig config={data.config} busy={busy} act={act} />
        </>
      ) : (
        <Card title="Administrator's Moz access">
          <p className="text-sm text-white/60">{data.shared.available ? "Available to your account." : "Not available to your account. Add your own token above."}</p>
          <Usage usage={data.sharedUsage} />
        </Card>
      )}

      <Card title="Which token to use" subtitle={`Right now: ${data.preference.effective === "shared" ? "Administrator API" : "Personal API"}. A token that fails is never swapped for the other one.`}>
        <div className="grid gap-3 sm:grid-cols-2">
          {choice(data.preference.account, (preference) => act("personal", "setPreference", { preference, projectId: "" }).then(load), "Your default")}
          {projectId && choice(data.preference.project, (preference) => act("personal", "setPreference", { preference }), `This project (${projectDomain || "selected"})`)}
        </div>
      </Card>
    </div>
  );
}
