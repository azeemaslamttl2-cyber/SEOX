import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CheckCircle2, Link2, Loader2, PlugZap, RefreshCw, Unplug } from "lucide-react";

/**
 * Settings -> Ubersuggest. Connects the application to Ubersuggest's official MCP server with OAuth (nobody types a
 * password or key here), shows the connection status and plan usage, and tests or disconnects it. Tokens stay on the
 * server; this page only ever receives status.
 */
const when = (iso) => (iso ? new Date(iso).toLocaleString() : "never");
const STATE = {
  connected: ["Connected", "text-emerald-600"],
  reauth_required: ["Sign-in expired: connect again", "text-amber-600"],
  disconnected: ["Not connected", "text-white/60"],
};

async function call(method, body) {
  const response = await fetch("/api/ubersuggest-mcp", { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || `Request failed (HTTP ${response.status}).`);
  return data;
}

export default function UbersuggestPanel() {
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [test, setTest] = useState(null);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try { setStatus((await call("GET")).status); setError(""); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Back from Ubersuggest's sign-in page.
  useEffect(() => {
    if (params.get("ubersuggest_connected")) setNote("Ubersuggest is connected.");
    else if (params.get("ubersuggest_error")) setError(`Ubersuggest sign-in did not finish: ${params.get("reason") || "cancelled"}.`);
    if (params.get("ubersuggest_connected") || params.get("ubersuggest_error")) {
      const next = new URLSearchParams(params);
      ["ubersuggest_connected", "ubersuggest_error", "reason"].forEach((k) => next.delete(k));
      setParams(next, { replace: true });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (name, work) => {
    setBusy(name); setError(""); setNote("");
    try { await work(); } catch (e) { setError(e.message); } finally { setBusy(""); }
  };
  const connect = () => run("connect", async () => {
    const { authorizeUrl } = await call("POST", { action: "connect", redirectUri: `${window.location.origin}/api/ubersuggest-mcp/callback` });
    window.location.assign(authorizeUrl);
  });
  const testConnection = () => run("test", async () => {
    const data = await call("POST", { action: "test" });
    setStatus(data.status); setTest(data.result);
  });
  const disconnect = () => run("disconnect", async () => {
    if (!window.confirm("Disconnect Ubersuggest? Saved keyword metrics are kept.")) return;
    setStatus((await call("DELETE")).status); setTest(null);
  });

  if (!status && !error) return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin opacity-60" /></div>;
  const [label, tone] = STATE[status?.status] || STATE.disconnected;
  const usage = (test?.account || status?.account)?.usage;

  return (
    <div className="space-y-4">
      {error && <div className="app-alert app-alert-error" role="alert">{error}</div>}
      {note && <div className="app-alert app-alert-info" role="status">{note}</div>}
      <section className="settings-card space-y-3 rounded-xl border border-white/10 p-5" aria-label="Ubersuggest connection">
        <div className="flex flex-wrap items-center gap-3">
          <PlugZap className="h-5 w-5" aria-hidden="true" />
          <h3 className="text-base font-semibold">Ubersuggest (official MCP server)</h3>
          <span className={`text-sm font-semibold ${tone}`}>{label}</span>
        </div>
        <p className="text-sm text-white/60">
          Gives Keyword Difficulty Analysis a real External KD, search volume, CPC and paid difficulty from your own Ubersuggest account.
          You sign in on Ubersuggest&apos;s page; no password or key is typed or stored here. Your Ubersuggest plan decides how much data
          comes back and how many searches you have. Nothing is purchased automatically.
        </p>
        {!status?.encryptionReady && <div className="app-alert app-alert-error">No encryption key is configured on the server, so the sign-in cannot be stored. Set AI_KEY_ENCRYPTION_KEY and restart.</div>}
        <dl className="grid grid-cols-[180px_1fr] gap-x-3 gap-y-1 text-sm text-white/70">
          <dt>Connected since</dt><dd>{status?.connectedAt ? when(status.connectedAt) : "-"}</dd>
          <dt>Last successful request</dt><dd>{when(status?.lastSuccessAt)}</dd>
          {status?.lastError && (<><dt>Last problem</dt><dd className="text-amber-600">{status.lastError} ({when(status.lastErrorAt)})</dd></>)}
          {(test?.account || status?.account)?.tier && (<><dt>Account plan</dt><dd>{String((test?.account || status.account).tier)}</dd></>)}
        </dl>
        {usage && (
          <div>
            <div className="text-sm font-medium mb-1">Plan usage (from Ubersuggest)</div>
            <ul className="text-xs text-white/70 space-y-0.5">
              {Object.entries(usage).map(([name, v]) => <li key={name}>{name.replace(/_/g, " ")}: {v.used ?? "?"} used{v.limit != null ? ` of ${v.limit}` : ""}</li>)}
            </ul>
          </div>
        )}
        {test && !test.ok && <div className="app-alert app-alert-error" role="alert">{test.message}</div>}
        {test?.ok && <div className="app-alert app-alert-info" role="status"><CheckCircle2 className="inline h-4 w-4" /> The connection works.</div>}
        {test?.account?.limitsText && <pre className="whitespace-pre-wrap text-xs text-white/60">{test.account.limitsText}</pre>}
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" className="ui-button ui-button-primary" onClick={connect} disabled={Boolean(busy) || !status?.encryptionReady}>
            {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
            {status?.connected ? "Reconnect account" : "Connect Ubersuggest account"}
          </button>
          <button type="button" className="ui-button ui-button-secondary" onClick={testConnection} disabled={Boolean(busy) || !status?.connected}>
            {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Test connection
          </button>
          <button type="button" className="ui-button ui-button-secondary" onClick={disconnect} disabled={Boolean(busy) || !status?.connected}>
            <Unplug className="h-4 w-4" /> Disconnect
          </button>
        </div>
        <p className="text-xs text-white/40">Only administrators can connect or disconnect. Terms: Ubersuggest&apos;s own terms apply to the connected account.</p>
      </section>
    </div>
  );
}
