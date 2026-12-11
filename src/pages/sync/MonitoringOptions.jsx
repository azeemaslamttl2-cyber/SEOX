import { useCallback, useEffect, useState } from "react";
import { Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { CARD, MonitorForm } from "../../components/monitoring/MonitorForms.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { monitoringApi, STATUS, TYPE_LABELS } from "../../lib/websiteMonitoring.js";

const small = "rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-xs text-white/70 hover:bg-white/[0.08] disabled:opacity-40";

/**
 * Website Monitoring set-up for one project: add, edit, pause and remove monitors. The monitors live in Uptime Kuma
 * and the monitoring API, so this block saves on its own rather than with the sync form.
 */
export default function MonitoringOptions({ projectId }) {
  const { project, projectUrl } = useSelectedProjectDomain();
  const [options, setOptions] = useState(null);
  const [monitors, setMonitors] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    monitoringApi.status().then(setOptions).catch((e) => setError(e.message));
    monitoringApi.overview(projectId, { range: "24h" }).then((d) => { setMonitors(d.monitors || []); setError(""); }).catch((e) => setError(e.message));
  }, [projectId]);
  useEffect(() => { setMonitors(null); setForm(null); load(); }, [load]);

  const act = async (name, action) => {
    setBusy(name); setError("");
    try { await action(); load(); } catch (e) { setError(e.message); }
    setBusy("");
  };
  const ready = options?.configured && options?.enabled;
  const sameProject = project && (project.id === projectId || project.projectId === projectId);

  return (
    <fieldset className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
      <legend className="px-2 text-xs font-semibold uppercase tracking-wider text-white/45">Website Monitoring</legend>
      <div className="space-y-3">
        {options && !ready && <p className="text-xs text-amber-300">Monitoring is {options.configured ? "switched off" : "not connected yet"}. {options.admin ? "An administrator can connect it on the Website Monitoring page." : "Ask an administrator to set it up."}</p>}
        {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
        {!monitors && !error && <p className="text-xs text-white/45">Loading…</p>}
        {monitors && !monitors.length && <p className="text-xs text-white/45">No monitors for this website yet.</p>}
        {monitors?.map((m) => {
          const st = STATUS[m.status] || STATUS.unknown;
          return (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-white/80">{m.name} <span className="ml-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase text-white/60">{st.label}</span></div>
                <div className="truncate text-[11px] text-white/40">{TYPE_LABELS[m.type]} · {m.target} · every {m.interval}s</div>
              </div>
              <div className="flex gap-1">
                <button type="button" className={small} aria-label={`Edit ${m.name}`} disabled={!ready} onClick={() => setForm({ monitor: m })}><Pencil className="h-3 w-3" /></button>
                <button type="button" className={small} aria-label={`${m.enabled ? "Pause" : "Resume"} ${m.name}`} disabled={!ready || busy === `t${m.id}`} onClick={() => act(`t${m.id}`, () => monitoringApi.toggle(projectId, m.id, !m.enabled))}>{m.enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}</button>
                <button type="button" className={small} aria-label={`Remove ${m.name}`} disabled={!ready} onClick={() => { if (window.confirm(`Stop monitoring ${m.name}? Its past results are kept.`)) act(`d${m.id}`, () => monitoringApi.remove(projectId, m.id)); }}><Trash2 className="h-3 w-3" /></button>
              </div>
            </div>
          );
        })}
        <button type="button" className="inline-flex items-center gap-1 rounded-xl bg-brand-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40" disabled={!ready} onClick={() => setForm({})}><Plus className="h-4 w-4" /> Add monitor</button>
        {form && (
          <div className={CARD}>
            <MonitorForm embedded key={form.monitor?.id || "new"} projectId={projectId} projectUrl={sameProject ? projectUrl : ""} monitor={form.monitor} options={options} onCancel={() => setForm(null)} onDone={() => { setForm(null); load(); }} />
          </div>
        )}
        <p className="text-[11px] text-white/35">Changes here apply immediately and are saved separately from the sync settings above. Uptime, incidents and SSL results are on the Website Monitoring page.</p>
      </div>
    </fieldset>
  );
}
