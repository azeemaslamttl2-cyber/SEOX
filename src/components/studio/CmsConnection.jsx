import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { fetchCmsConnection, saveCmsConnection, testCmsConnection, disconnectCms } from "../../lib/studioApi.js";

const input = "w-full rounded-lg border border-white/10 bg-ink-900/60 px-3 py-1.5 text-sm text-white focus:border-teal-400/50 focus:outline-none";
const btn = "inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40";

/** Honest status line for the saved connection. */
export function connectionStatusText(data) {
  if (!data) return "Loading...";
  const c = data.connection || {};
  if (!c.connected) return data.encryptionConfigured ? "Not connected." : "Not connected. Encryption key not configured on the server, so credentials cannot be saved yet.";
  if (c.status === "active") return `Connected to ${c.siteUrl}${c.username ? ` as ${c.username}` : ""}.`;
  return `Connection problem${c.lastError ? `: ${c.lastError}` : "."}`;
}

// WordPress connection (application password). The password is write-only: it is never displayed after saving.
export default function CmsConnection({ projectId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  const [siteUrl, setSiteUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const pidRef = useRef(projectId);
  pidRef.current = projectId;

  const apply = useCallback((r) => {
    setData({ connection: r.connection, encryptionConfigured: r.encryptionConfigured });
    if (r.connection?.connected) { setSiteUrl(r.connection.siteUrl || ""); setUsername(r.connection.username || ""); }
  }, []);

  useEffect(() => {
    setData(null); setError(null); setNote(null); setPassword(""); setSiteUrl(""); setUsername("");
    if (!projectId) return undefined;
    const ctrl = new AbortController();
    fetchCmsConnection(projectId, { signal: ctrl.signal }).then(apply).catch((e) => { if (e.name !== "AbortError") setError(e.message || "Could not load the WordPress connection"); });
    return () => ctrl.abort();
  }, [projectId, apply]);

  const run = async (key, fn, okMessage) => {
    const pid = projectId;
    setBusy(key); setError(null); setNote(null);
    try {
      const r = await fn();
      if (pidRef.current !== pid) return;
      apply(r);
      setPassword("");
      if (r.ok === false) setError(r.error || "The connection test failed.");
      else setNote(okMessage);
    } catch (e) {
      if (pidRef.current === pid) setError(e.message || "Request failed");
    } finally {
      if (pidRef.current === pid) setBusy(null);
    }
  };

  const connected = !!data?.connection?.connected;
  const encryptionOff = data && data.encryptionConfigured === false;
  const canConnect = !!siteUrl.trim() && !!username.trim() && password.trim().length >= 8 && !busy && !encryptionOff;

  return (
    <section className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5">
      <div>
        <h2 className="text-sm font-semibold text-white">WordPress connection</h2>
        <p className="text-xs text-white/40">Articles are saved to WordPress as drafts by default. Use a WordPress Application Password (Users, Profile, Application Passwords); it is encrypted on the server and never shown again.</p>
      </div>
      <p role="status" className={`text-sm ${connected && data.connection.status === "active" ? "text-emerald-300" : data?.connection?.status === "error" || encryptionOff ? "text-amber-300" : "text-white/60"}`}>{connectionStatusText(data)}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-xs text-white/50 sm:col-span-3">Site URL
          <input type="url" className={`${input} mt-1`} placeholder="https://blog.example.com" value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} autoComplete="off" />
        </label>
        <label className="block text-xs text-white/50">Username
          <input type="text" className={`${input} mt-1`} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        </label>
        <label className="block text-xs text-white/50 sm:col-span-2">Application password
          <input type="password" className={`${input} mt-1`} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={connected ? "Saved (enter a new one to replace it)" : "xxxx xxxx xxxx xxxx"} autoComplete="new-password" />
        </label>
      </div>
      {error && <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-sm text-rose-200">{error}</p>}
      {note && <p className="text-sm text-emerald-300">{note}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!canConnect} onClick={() => run("connect", () => saveCmsConnection(projectId, { siteUrl: siteUrl.trim(), username: username.trim(), applicationPassword: password }), "Connected. The credentials were tested and saved encrypted.")}
          className={`${btn} bg-teal-500/20 text-teal-200 hover:bg-teal-500/30`}>
          {busy === "connect" && <Loader2 className="h-4 w-4 animate-spin" />} {connected ? "Update connection" : "Connect"}
        </button>
        <button type="button" disabled={!connected || !!busy} onClick={() => run("test", () => testCmsConnection(projectId), "The connection works.")}
          className={`${btn} bg-white/10 text-white/80 hover:bg-white/15`}>
          {busy === "test" && <Loader2 className="h-4 w-4 animate-spin" />} Test connection
        </button>
        <button type="button" disabled={!connected || !!busy} onClick={() => { if (window.confirm("Disconnect WordPress? Saved credentials will be deleted.")) run("disconnect", () => disconnectCms(projectId), "Disconnected."); }}
          className={`${btn} bg-rose-500/15 text-rose-200 hover:bg-rose-500/25`}>
          {busy === "disconnect" && <Loader2 className="h-4 w-4 animate-spin" />} Disconnect
        </button>
      </div>
    </section>
  );
}
