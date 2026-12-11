import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Pause, Play, RefreshCw, RotateCcw, Zap } from "lucide-react";
import { clearSession, getSessionToken } from "../../lib/authSession.js";

async function api(method, body) {
  const headers = new Headers(body ? { "Content-Type": "application/json" } : undefined);
  const token = getSessionToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch("/api/schedule", { method, headers, body: body ? JSON.stringify(body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) clearSession();
  if (!response.ok) throw new Error(payload.error || `Schedule API returned HTTP ${response.status}`);
  return payload;
}

const card = "rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5";
const btn = "inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/70 transition hover:bg-white/[0.08] hover:text-white disabled:opacity-40";
const btnPrimary = "rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-400 disabled:opacity-40";
const input = "block rounded-lg border border-white/10 bg-ink-900 px-3 py-1.5 text-sm text-white outline-none focus:border-brand-500/60";
const STATE = {
  "on-schedule": ["On schedule", "bg-emerald-500/15 text-emerald-300"],
  waiting: ["Waiting for first run", "bg-sky-500/15 text-sky-300"],
  overdue: ["Overdue", "bg-red-500/15 text-red-300"],
  paused: ["Paused", "bg-amber-500/15 text-amber-300"],
  running: ["Running", "bg-emerald-500/15 text-emerald-300"],
  stale: ["Not seen lately", "bg-red-500/15 text-red-300"],
  never: ["Never reported", "bg-white/10 text-white/50"],
};
const UNITS = [["minutes", 60], ["hours", 3600], ["days", 86400]];
const fmt = (v) => (v ? new Date(v).toLocaleString() : "—");

/** "in 4 min" / "2 h ago" so the next run reads at a glance. */
function relative(value, now) {
  if (!value) return "";
  const diff = Math.round((new Date(value).getTime() - now) / 60000);
  const abs = Math.abs(diff);
  const text = abs < 1 ? "now" : abs < 90 ? `${abs} min` : abs < 2880 ? `${Math.round(abs / 60)} h` : `${Math.round(abs / 1440)} d`;
  return diff === 0 || text === "now" ? "now" : diff > 0 ? `in ${text}` : `${text} ago`;
}

function splitInterval(seconds) {
  for (const [unit, size] of [...UNITS].reverse()) if (seconds % size === 0) return { value: seconds / size, unit };
  return { value: Math.round(seconds / 60), unit: "minutes" };
}

function ControlledRow({ svc, now, onAction, busy }) {
  const initial = splitInterval(svc.intervalSeconds);
  const [value, setValue] = useState(initial.value);
  const [unit, setUnit] = useState(initial.unit);
  useEffect(() => { const s = splitInterval(svc.intervalSeconds); setValue(s.value); setUnit(s.unit); }, [svc.intervalSeconds]);
  const seconds = Math.round(Number(value) * UNITS.find(([u]) => u === unit)[1]);
  const changed = seconds !== svc.intervalSeconds;
  const [label, tone] = STATE[svc.state] || STATE.waiting;
  return (
    <div className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-display text-base font-bold">{svc.label}</h3>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${tone}`}>{label}</span>
            {svc.customised && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase text-white/60">Custom</span>}
          </div>
          <p className="mt-1 text-xs text-white/50">{svc.description}</p>
          <p className="mt-1 text-[11px] text-white/35">Triggered by: {svc.driver}</p>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
          <div><div className="text-[10px] font-bold uppercase tracking-wider text-white/40">Last run</div><div>{fmt(svc.lastRunAt)}</div><div className="text-white/40">{relative(svc.lastRunAt, now)}{svc.lastStatus === "error" ? " · failed" : ""}</div></div>
          <div><div className="text-[10px] font-bold uppercase tracking-wider text-white/40">Next run</div><div>{svc.paused ? "Paused" : fmt(svc.nextRunAt)}</div><div className="text-white/40">{svc.paused ? "" : relative(svc.nextRunAt, now)}</div></div>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-white/10 pt-4">
        <label className="text-xs text-white/60">Run every
          <span className="mt-1 flex gap-2">
            <input type="number" min="1" className={`${input} w-24`} value={value} onChange={(e) => setValue(e.target.value)} />
            <select className={input} value={unit} onChange={(e) => setUnit(e.target.value)}>{UNITS.map(([u]) => <option key={u} value={u}>{u}</option>)}</select>
          </span>
        </label>
        <button type="button" className={btnPrimary} disabled={busy || !changed || !(seconds > 0)} onClick={() => onAction({ action: "save", key: svc.key, intervalSeconds: seconds })}>Save interval</button>
        <button type="button" className={btn} disabled={busy} onClick={() => onAction({ action: "run-now", key: svc.key })}><Zap size={12} /> Run at next tick</button>
        <button type="button" className={btn} disabled={busy} onClick={() => onAction({ action: "save", key: svc.key, paused: !svc.paused })}>{svc.paused ? <><Play size={12} /> Resume</> : <><Pause size={12} /> Pause</>}</button>
        {svc.customised && <button type="button" className={btn} disabled={busy} onClick={() => onAction({ action: "reset", key: svc.key })}><RotateCcw size={12} /> Default ({splitInterval(svc.defaultSeconds).value} {splitInterval(svc.defaultSeconds).unit})</button>}
      </div>
      <p className="mt-2 text-[11px] text-white/35">Shortest possible interval: {Math.round(svc.minSeconds / 60)} min (how often the trigger fires).</p>
    </div>
  );
}

export default function AdminSchedule() {
  const [data, setData] = useState(null);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(() => api("GET").then((d) => { setData(d); setNow(Date.now()); }).catch((e) => setNote({ tone: "error", message: e.message })), []);
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);

  async function act(body) {
    setBusy(true); setNote(null);
    try { setData(await api("POST", body)); setNow(Date.now()); setNote({ tone: "ok", message: "Schedule updated." }); }
    catch (e) { setNote({ tone: "error", message: e.message }); }
    finally { setBusy(false); }
  }

  const groups = data ? [...new Set(data.controlled.map((s) => s.group))] : [];
  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-display text-2xl font-bold"><CalendarClock size={22} /> Service schedule</h1>
          <p className="mt-1 text-sm text-white/50">When each recurring service last ran and when it runs next. Changes apply at the service's next tick; times are shown in your local time zone.</p>
        </div>
        <button type="button" className={btn} onClick={load}><RefreshCw size={12} /> Refresh</button>
      </div>
      {note && <div className={`rounded-lg border px-3 py-2 text-sm ${note.tone === "error" ? "border-red-500/30 bg-red-500/10 text-red-300" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"}`}>{note.message}</div>}
      {!data && !note && <p className="text-sm text-white/50">Loading…</p>}
      {groups.map((group) => (
        <section key={group} className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-white/40">{group}</h2>
          {data.controlled.filter((s) => s.group === group).map((svc) => <ControlledRow key={svc.key} svc={svc} now={now} busy={busy} onAction={act} />)}
        </section>
      ))}
      {data && (
        <section className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-white/40">Always-on workers (status only)</h2>
          <div className={`${card} divide-y divide-white/10 !p-0`}>
            {data.observed.map((w) => {
              const [label, tone] = STATE[w.state];
              return (
                <div key={w.key} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                  <div><div className="font-semibold">{w.label}</div><div className="text-xs text-white/40">{w.note}</div></div>
                  <div className="text-right text-xs"><span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${tone}`}>{label}</span><div className="mt-1 text-white/40">{w.lastSeenAt ? `Last seen ${relative(w.lastSeenAt, now)}` : "No heartbeat yet"}</div></div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
