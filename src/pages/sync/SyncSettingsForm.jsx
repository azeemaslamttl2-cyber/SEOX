import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { FREQUENCY_OPTIONS, LIMITS, MODE_OPTIONS, formToSettings, settingsToForm, validateForm } from "./syncForm.js";

const MODULE_CHECKS = [
  ["eeat", "EEAT Audit"],
  ["semantic", "Semantic Audit"],
  ["crawlOptimization", "Crawl Optimization"],
  ["w3c", "W3C Validation"],
  ["gtmetrix", "GTmetrix", "Each test uses GTmetrix credits from your account."],
];

const inputClass =
  "w-full rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-sm text-white/80 outline-none transition focus:border-brand-500/40";
const hintClass = "mt-1 text-[11px] text-white/35";

function Field({ id, label, error, hint, children }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-white/60">{label}</label>
      {children}
      {hint && !error && <p className={hintClass}>{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="mt-1 text-[11px] text-red-300">{error}</p>}
    </div>
  );
}

function Check({ id, checked, onChange, label, hint }) {
  return (
    <div>
      <label htmlFor={id} className="flex items-center gap-2 text-sm text-white/70">
        <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
      {hint && <p className={`${hintClass} ml-6`}>{hint}</p>}
    </div>
  );
}

function Section({ title, children }) {
  return (
    <fieldset className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
      <legend className="px-2 text-xs font-semibold uppercase tracking-wider text-white/45">{title}</legend>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

export default function SyncSettingsForm({ settings, saving, error, saved, onSave }) {
  const [form, setForm] = useState(() => settingsToForm(settings));
  const [dirty, setDirty] = useState(false);

  // Re-seed from the server copy after a save/reload, but never clobber edits.
  useEffect(() => {
    if (!dirty) setForm(settingsToForm(settings));
  }, [settings, dirty]);

  const { ok, errors } = useMemo(() => validateForm(form), [form]);
  const set = (key) => (value) => {
    setDirty(true);
    setForm((cur) => ({ ...cur, [key]: value }));
  };
  const text = (key) => (e) => set(key)(e.target.value);
  const pagespeedOn = form.integrations.includes("pagespeed");
  const num = (key, label, hint) => (
    <Field id={`sync-${key}`} label={label} error={errors[key]} hint={hint}>
      <input
        id={`sync-${key}`}
        type="number"
        inputMode="numeric"
        min={LIMITS[key][0]}
        max={LIMITS[key][1]}
        value={form[key]}
        onChange={text(key)}
        aria-invalid={Boolean(errors[key])}
        aria-describedby={errors[key] ? `sync-${key}-error` : undefined}
        className={inputClass}
      />
    </Field>
  );

  const submit = async (event) => {
    event.preventDefault();
    if (!ok || saving) return;
    const success = await onSave(formToSettings(form));
    if (success) setDirty(false);
  };

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <Section title="Schedule">
        <div className="sm:col-span-2">
          <Check id="sync-enabled" checked={form.enabled} onChange={set("enabled")} label="Automation enabled" hint="When off, no scheduled runs happen. Manual runs still work." />
        </div>
        <Field id="sync-frequency" label="Frequency" error={errors.frequency}>
          <select id="sync-frequency" value={form.frequency} onChange={text("frequency")} className={inputClass}>
            {FREQUENCY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        {form.frequency === "custom" && num("customIntervalMinutes", "Custom interval (minutes)", "Minimum 60 minutes.")}
        <Field id="sync-mode" label="Default mode" error={errors.mode} hint="Incremental fetches what changed; full re-reads everything.">
          <select id="sync-mode" value={form.mode} onChange={text("mode")} className={inputClass}>
            {MODE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <Field id="sync-timezone" label="Timezone" error={errors.timezone} hint="IANA name. Run times are shown in this timezone.">
          <input id="sync-timezone" value={form.timezone} onChange={text("timezone")} aria-invalid={Boolean(errors.timezone)} className={inputClass} />
        </Field>
        <Field id="sync-startAt" label="Start at (optional)" error={errors.startAt} hint="Anchor for the schedule, with an explicit offset or Z, e.g. 2026-11-12T09:00:00+05:00. Leave empty to start now.">
          <input id="sync-startAt" value={form.startAt} onChange={text("startAt")} aria-invalid={Boolean(errors.startAt)} className={inputClass} />
        </Field>
      </Section>

      <Section title="Sources">
        <Check id="sync-crawlEnabled" checked={form.crawlEnabled} onChange={set("crawlEnabled")} label="Website crawling" />
        <Check id="sync-gscEnabled" checked={form.gscEnabled} onChange={set("gscEnabled")} label="Search Console" />
        <Check
          id="sync-pagespeed"
          checked={pagespeedOn}
          onChange={(on) => set("integrations")(on ? [...new Set([...form.integrations, "pagespeed"])] : form.integrations.filter((k) => k !== "pagespeed"))}
          label="PageSpeed"
        />
        {MODULE_CHECKS.map(([key, label, hint]) => (
          <Check
            key={key}
            id={`sync-${key}`}
            checked={form.integrations.includes(key)}
            onChange={(on) => set("integrations")(on ? [...new Set([...form.integrations, key])] : form.integrations.filter((k) => k !== key))}
            label={label}
            hint={hint}
          />
        ))}
        <p className="text-[11px] text-white/35 sm:col-span-2">Business Profile syncs on its own schedule.</p>
      </Section>

      <Section title="Crawl limits">
        <div className="sm:col-span-2">
          <Check id="sync-respectRobots" checked={form.respectRobots} onChange={set("respectRobots")} label="Respect robots.txt" />
        </div>
        {num("maxUrls", "Max URLs")}
        {num("maxDepth", "Max depth")}
        {num("concurrency", "Concurrency", "1 to 5 parallel requests.")}
        {num("delayMs", "Delay between requests (ms)")}
        {num("timeoutMs", "Request timeout (ms)")}
        <Field id="sync-includePatterns" label="Include patterns" error={errors.includePatterns} hint="One per line. Up to 50 patterns, 200 characters each.">
          <textarea id="sync-includePatterns" rows={4} value={form.includePatterns} onChange={text("includePatterns")} className={inputClass} />
        </Field>
        <Field id="sync-excludePatterns" label="Exclude patterns" error={errors.excludePatterns} hint="One per line. Up to 50 patterns, 200 characters each.">
          <textarea id="sync-excludePatterns" rows={4} value={form.excludePatterns} onChange={text("excludePatterns")} className={inputClass} />
        </Field>
      </Section>

      {error && <div role="alert" className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</div>}
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={!ok || saving || !dirty}
          className="inline-flex items-center gap-2 rounded-xl bg-brand-500/90 px-5 py-2 text-sm font-semibold text-white transition hover:bg-brand-500 disabled:opacity-40"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          Save settings
        </button>
        {!ok && <span className="text-xs text-red-300">Fix the highlighted fields to save.</span>}
        {ok && dirty && <span className="text-xs text-amber-300/80">Unsaved changes</span>}
        {saved && !dirty && !error && <span role="status" className="text-xs text-emerald-300">Saved</span>}
      </div>
    </form>
  );
}
