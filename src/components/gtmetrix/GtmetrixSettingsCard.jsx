import { useState } from "react";
import { CheckCircle2, KeyRound, Loader2, PlugZap, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { Card } from "./ui.jsx";
import { formatDate } from "../../lib/gtmetrixFormat.js";

const STATUS = {
  connected: { label: "Connected", cls: "text-emerald-400 bg-emerald-500/10 border-emerald-500/30", Icon: CheckCircle2 },
  invalid: { label: "Invalid key", cls: "text-rose-400 bg-rose-500/10 border-rose-500/30", Icon: XCircle },
  error: { label: "Connection problem", cls: "text-amber-400 bg-amber-500/10 border-amber-500/30", Icon: XCircle },
  pending: { label: "Not verified", cls: "text-white/50 bg-white/5 border-white/10", Icon: XCircle },
};

/**
 * GTmetrix API configuration. The key is typed here, sent once over HTTPS, verified against GTmetrix and stored encrypted on
 * the server; it is never returned, so a saved key is shown masked and can only be replaced or removed.
 */
export default function GtmetrixSettingsCard({ settings, onSave, onTest, onDisconnect, onClearCache }) {
  const connected = Boolean(settings?.connected);
  const known = Boolean(settings?.status);
  const [editing, setEditing] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState(null); // { kind: 'ok' | 'error', text }
  const [confirmRemove, setConfirmRemove] = useState(false);
  const showForm = !known || editing;
  const status = STATUS[settings?.status] || STATUS.pending;

  async function run(kind, fn, okText) {
    setBusy(kind);
    setMessage(null);
    try {
      await fn();
      setMessage({ kind: "ok", text: okText });
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: e.message });
      return false;
    } finally {
      setBusy("");
    }
  }

  async function save(e) {
    e.preventDefault();
    if (!apiKey.trim()) return setMessage({ kind: "error", text: "Enter your GTmetrix API key." });
    const ok = await run("save", () => onSave(apiKey), "API key verified with GTmetrix and saved securely.");
    if (ok) { setApiKey(""); setEditing(false); }
  }

  const account = settings?.account;
  return (
    <Card
      title="GTmetrix API settings"
      subtitle="Settings → API Integrations → GTmetrix. Your key is verified with GTmetrix and stored encrypted; it is never shown again."
      action={known && (
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${status.cls}`}>
          <status.Icon className="h-3.5 w-3.5" /> {status.label}
        </span>
      )}
    >
      {settings && settings.encryptionConfigured === false && (
        <div className="app-alert app-alert-error mb-4">The server has no encryption key configured, so an API key cannot be stored safely. Ask an administrator to set one.</div>
      )}

      {showForm ? (
        <form onSubmit={save} className="space-y-3">
          <label className="block text-xs font-semibold text-white/60" htmlFor="gtmetrix-key">GTmetrix API key</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/35" />
              <input
                id="gtmetrix-key" type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={(e) => setApiKey(e.target.value)}
                placeholder="Paste your API key from gtmetrix.com/api"
                className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-9 pr-3 text-sm outline-none focus:border-brand-500/60"
              />
            </div>
            <button type="submit" disabled={busy === "save"} className="ui-button ui-button-primary">
              {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} Save API settings
            </button>
            {editing && <button type="button" className="ui-button" onClick={() => { setEditing(false); setApiKey(""); setMessage(null); }}>Cancel</button>}
          </div>
          <p className="text-xs text-white/40">Get a key at gtmetrix.com → Account → API. The key is checked against GTmetrix before it is saved.</p>
        </form>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-sm tracking-widest text-white/60" aria-label="Saved API key (hidden)">
              <KeyRound className="h-4 w-4 text-white/35" /> ••••••••••••••••••••
            </div>
            <button type="button" className="ui-button" onClick={() => { setEditing(true); setMessage(null); }}>Update API key</button>
            <button type="button" className="ui-button" disabled={busy === "test"} onClick={() => run("test", onTest, "Connection to GTmetrix is working.")}>
              {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} Test API connection
            </button>
            {!confirmRemove ? (
              <button type="button" className="ui-button" onClick={() => setConfirmRemove(true)}><Trash2 className="h-4 w-4" /> Disconnect GTmetrix</button>
            ) : (
              <span className="inline-flex items-center gap-2 text-xs">
                <span className="text-white/60">Remove the saved key? Your saved reports are kept.</span>
                <button type="button" className="ui-button" disabled={busy === "remove"} onClick={async () => { const ok = await run("remove", async () => { await onDisconnect(); setConfirmRemove(false); }, "GTmetrix disconnected."); if (!ok) setConfirmRemove(false); }}>Yes, disconnect</button>
                <button type="button" className="ui-button" onClick={() => setConfirmRemove(false)}>Keep</button>
              </span>
            )}
          </div>

          <dl className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <Info label="Plan" value={account?.accountType} />
            <Info label="API credits left" value={account?.apiCredits} />
            <Info label="Daily refill" value={account?.apiRefillAmount === null || account?.apiRefillAmount === undefined ? null : `${account.apiRefillAmount} credits`} />
            <Info label="Last verified" value={settings?.lastVerifiedAt ? formatDate(settings.lastVerifiedAt) : null} />
            <Info label="Last successful request" value={settings?.lastSuccessAt ? formatDate(settings.lastSuccessAt) : null} />
          </dl>
          {settings?.lastError && !connected && <div className="app-alert app-alert-error">{settings.lastError}</div>}
          {onClearCache && (
            <button type="button" className="text-xs text-white/40 underline-offset-2 hover:text-white/70 hover:underline" onClick={() => { onClearCache(); setMessage({ kind: "ok", text: "Cached report data cleared from this browser." }); }}>
              Clear cached report data in this browser
            </button>
          )}
        </div>
      )}

      {message && (
        <div role="status" className={`mt-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs ${message.kind === "ok" ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-rose-500/30 bg-rose-500/10 text-rose-300"}`}>
          {message.kind === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" /> : <XCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />}
          <span>{message.text}</span>
        </div>
      )}
    </Card>
  );
}

function Info({ label, value }) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2">
      <dt className="text-white/40">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular-nums text-white/85">{value === null || value === undefined || value === "" ? "Not provided" : String(value)}</dd>
    </div>
  );
}
