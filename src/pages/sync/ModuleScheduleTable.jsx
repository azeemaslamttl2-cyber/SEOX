import { useState } from "react";
import { Play } from "lucide-react";
import { MODULE_ROWS, applyToAll, formToSettings, frequenciesFor, settingsToForm, FREQUENCY_OPTIONS } from "./syncForm.js";
import { formatNextRun, pickLatestSource } from "./syncStatus.js";

const inputClass =
  "w-full min-w-0 rounded-xl border border-white/10 bg-white/[0.03] px-2.5 py-2 text-sm text-white/80 outline-none transition focus:border-brand-500/40 disabled:opacity-50";
const columns = "lg:grid lg:grid-cols-[minmax(10rem,1.4fr)_minmax(8.5rem,1fr)_minmax(12.5rem,1.2fr)_minmax(8rem,1fr)_minmax(8rem,1fr)_auto] lg:items-start lg:gap-3";

const RESULT = {
  completed: ["Succeeded", "text-emerald-300"],
  completed_with_errors: ["Done with warnings", "text-amber-300"],
  failed: ["Failed", "text-red-300"],
  needs_reauth: ["Reconnect needed", "text-red-300"],
  skipped: ["Skipped", "text-white/45"],
};

function LastRun({ module, latest, tz }) {
  const at = module.lastRunAt || latest?.started_at;
  const status = module.lastRunAt ? module.lastStatus : latest?.status;
  const error = module.lastRunAt ? module.lastError : latest?.error;
  if (!at) return <span className="text-white/45">Never</span>;
  const [label, tone] = RESULT[status] || ["", "text-white/45"];
  return (
    <>
      <span className="block text-white/75">{formatNextRun(at, tz)}</span>
      {label && <span className={`block text-[11px] font-semibold ${tone}`} title={error || undefined}>{label}</span>}
    </>
  );
}

function nextText({ module, row, projectOn, changed, tz }) {
  if (changed) return "Save to update";
  if (!projectOn || !row.enabled) return "Off";
  if (!module.nextRunAt) return "Being scheduled";
  return Date.parse(module.nextRunAt) <= Date.now() ? "Due now" : formatNextRun(module.nextRunAt, tz);
}

function Cell({ label, children }) {
  return (
    <div className="min-w-0 py-1 lg:py-0">
      <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-white/40 lg:hidden">{label}</span>
      {children}
    </div>
  );
}

/** Auto Sync settings: one schedule per module. */
export default function ModuleScheduleTable({ form, errors, settings, latestSources, dirty, busy, onRun, onChange }) {
  const [all, setAll] = useState({ frequency: "daily", customIntervalMinutes: "", start: "" });
  if (!form.modules) return null;
  const tz = settings.timezone;
  const saved = formToSettings(settingsToForm(settings)).modules || {};
  const current = formToSettings(form).modules;
  const update = (key, field, value) =>
    onChange((cur) => ({ ...cur, modules: { ...cur.modules, [key]: { ...cur.modules[key], [field]: value } } }));
  const timezoneChanged = form.timezone.trim() !== tz;

  return (
    <fieldset className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
      <legend className="px-2 text-xs font-semibold uppercase tracking-wider text-white/45">Module schedules</legend>
      <p className="mb-4 text-[11px] text-white/35">
        Each module runs on its own schedule. The date and time under “Runs from” set the day and time of its runs; a run starts within a few minutes of that time.
      </p>

      <div className={`hidden border-b border-white/10 pb-2 text-[10px] font-semibold uppercase tracking-wider text-white/40 ${columns}`}>
        <span>Module</span><span>Frequency</span><span>Runs from</span><span>Last run</span><span>Next run</span><span className="w-24">Run</span>
      </div>

      <ul className="divide-y divide-white/10">
        {MODULE_ROWS.filter((r) => form.modules[r.key]).map((meta) => {
          const row = form.modules[meta.key];
          const module = settings.modules[meta.key];
          const error = errors[`module_${meta.key}`];
          const changed = timezoneChanged || JSON.stringify(current[meta.key]) !== JSON.stringify(saved[meta.key]);
          const id = `module-${meta.key}`;
          return (
            <li key={meta.key} data-module={meta.key} className={`py-3 ${columns}`}>
              <div className="min-w-0 py-1 lg:py-0">
                <label htmlFor={`${id}-on`} className="flex items-center gap-2 text-sm font-semibold text-white/75">
                  <input id={`${id}-on`} type="checkbox" checked={row.enabled} onChange={(e) => update(meta.key, "enabled", e.target.checked)} />
                  {meta.label}
                </label>
                {meta.hint && <p className="ml-6 mt-0.5 text-[11px] text-white/35">{meta.hint}</p>}
                {error && <p role="alert" className="ml-6 mt-0.5 text-[11px] text-red-300">{error}</p>}
              </div>
              <Cell label="Frequency">
                <select aria-label={`${meta.label} frequency`} value={row.frequency} disabled={!row.enabled} onChange={(e) => update(meta.key, "frequency", e.target.value)} className={inputClass}>
                  {frequenciesFor(meta).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                {row.frequency === "custom" && (
                  <input
                    type="number"
                    aria-label={`${meta.label} interval in minutes`}
                    placeholder="Minutes"
                    value={row.customIntervalMinutes}
                    disabled={!row.enabled}
                    onChange={(e) => update(meta.key, "customIntervalMinutes", e.target.value)}
                    className={`${inputClass} mt-1`}
                  />
                )}
              </Cell>
              <Cell label="Runs from">
                <input
                  type="datetime-local"
                  aria-label={`${meta.label} runs from`}
                  value={row.start}
                  disabled={!row.enabled}
                  onChange={(e) => update(meta.key, "start", e.target.value)}
                  className={inputClass}
                />
              </Cell>
              <Cell label="Last run">
                <div className="text-xs lg:pt-2"><LastRun module={module} latest={pickLatestSource(latestSources, meta.key)} tz={tz} /></div>
              </Cell>
              <Cell label="Next run">
                <div className="text-xs text-white/75 lg:pt-2">{nextText({ module, row, projectOn: form.enabled, changed, tz })}</div>
              </Cell>
              <div className="w-24 py-1 lg:py-0">
                <button
                  type="button"
                  onClick={() => onRun(meta)}
                  disabled={busy || dirty}
                  title={dirty ? "Save your changes first" : `Run ${meta.label} now`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-white/75 hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-3 w-3" />Run now
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-3 flex flex-wrap items-end gap-3 border-t border-white/10 pt-4">
        <label className="text-[11px] font-semibold text-white/55">
          Frequency for all
          <select value={all.frequency} onChange={(e) => setAll({ ...all, frequency: e.target.value })} className={`${inputClass} mt-1 block`}>
            {FREQUENCY_OPTIONS.filter((o) => o.value !== "custom").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className="text-[11px] font-semibold text-white/55">
          Runs from, for all
          <input type="datetime-local" value={all.start} onChange={(e) => setAll({ ...all, start: e.target.value })} className={`${inputClass} mt-1 block`} />
        </label>
        <button
          type="button"
          data-apply-all
          onClick={() => onChange((cur) => applyToAll(cur, all))}
          className="rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-semibold text-white/75 hover:bg-white/[0.08]"
        >
          Apply to all modules
        </button>
        <span className="text-[11px] text-white/35">Does not switch modules on or off. Business Profile syncs on its own schedule.</span>
      </div>
    </fieldset>
  );
}
