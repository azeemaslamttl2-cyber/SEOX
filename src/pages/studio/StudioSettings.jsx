import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchStudioSettings, saveStudioSettings } from "../../lib/studioApi.js";
import { stageLabel, weightsTotal, WEIGHT_KEYS } from "../../lib/studioOverviewModel.js";
import CmsConnection from "../../components/studio/CmsConnection.jsx";

const STAGES = ["crawl", "profile", "topics", "serp", "competitors", "semantic", "prompts", "articles", "optimize", "intelligence"];

const TOGGLES = [
  ["autoStart", "Start the Studio workflow automatically when a project is added"],
  ["autoApproveTopics", "Approve proposed topics automatically (otherwise wait for manual approval)"],
  ["requirePromptApproval", "Require prompt approval before generating articles"],
  ["requireArticleApproval", "Require article approval before publishing"],
  ["autoPublish", "Auto-publish approved articles (otherwise saved as draft)"],
];

// key, label, min, max
const NUMBERS = [
  ["targetScore", "Target internal score", 50, 100],
  ["maxIterations", "Max optimization iterations", 0, 10],
  ["minImprovement", "Min improvement per iteration", 0, 20],
  ["maxArticlesPerRun", "Max articles per run", 1, 200],
  ["maxMainTopics", "Max main topics", 1, 50],
  ["maxSupportingPerMain", "Max supporting topics per main topic", 0, 30],
  ["syncFrequencyDays", "Sync frequency (days)", 1, 90],
];

const WEIGHT_LABELS = {
  intent: "Intent match", entities: "Entities", semantic: "Semantic coverage", supporting: "Supporting topics",
  completeness: "Completeness", structure: "Structure", grammar: "Grammar", keywords: "Keywords", onpage: "On-page",
};

const input = "w-full rounded-lg border border-white/10 bg-ink-900/60 px-3 py-1.5 text-sm text-white focus:border-teal-400/50 focus:outline-none";

export default function StudioSettings() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const [form, setForm] = useState(null);
  const [manualUrlText, setManualUrlText] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveErrors, setSaveErrors] = useState([]);
  const [saved, setSaved] = useState(false);
  const pidRef = useRef(projectId);
  pidRef.current = projectId;

  useEffect(() => {
    setForm(null);
    setManualUrlText(null);
    setLoadError(null);
    setSaveErrors([]);
    setSaved(false);
    if (!projectId) return undefined;
    const ctrl = new AbortController();
    setLoading(true);
    fetchStudioSettings(projectId, { signal: ctrl.signal })
      .then((r) => setForm(r.settings))
      .catch((e) => { if (e.name !== "AbortError") setLoadError(e.message || "Could not load settings"); })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [projectId]);

  const patch = (changes) => { setForm((f) => ({ ...f, ...changes })); setSaved(false); };
  const total = form ? weightsTotal(form.scoreWeights) : 0;
  const weightsValid = Math.abs(total - 100) < 0.001;

  const num = (v) => (v === "" ? "" : Number(v));
  const numbersValid = form && NUMBERS.every(([k, , min, max]) => Number.isFinite(form[k]) && form[k] >= min && form[k] <= max);

  const onSave = async (e) => {
    e.preventDefault();
    if (!weightsValid || !numbersValid) return;
    setSaving(true);
    setSaveErrors([]);
    try {
      const r = await saveStudioSettings(projectId, form);
      if (pidRef.current !== projectId) return;
      setForm(r.settings);
      setManualUrlText(null);
      setSaved(true);
    } catch (err) {
      if (pidRef.current === projectId) setSaveErrors(err.errors?.length ? err.errors : [err.message || "Could not save settings"]);
    } finally {
      setSaving(false);
    }
  };

  if (!projectId) {
    return <div className="mx-auto max-w-3xl rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50">Select a project to edit its AI Content Studio settings.</div>;
  }
  if (loading || (!form && !loadError)) {
    return <div className="flex items-center justify-center gap-2 p-8 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading settings...</div>;
  }
  if (loadError) {
    return <div className="mx-auto max-w-3xl rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">Could not load settings: {loadError}</div>;
  }

  return (
    <form onSubmit={onSave} className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-white">Studio settings</h1>
        <p className="text-sm text-white/50">Per-project workflow configuration for {project?.name || project?.domain || "this project"}.</p>
      </div>

      <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
        <h2 className="mb-3 text-sm font-semibold text-white">Workflow stages</h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {STAGES.map((s) => (
            <label key={s} className="flex items-center gap-2 text-sm text-white/70">
              <input type="checkbox" checked={!!form.stages?.[s]} onChange={(e) => patch({ stages: { ...form.stages, [s]: e.target.checked } })} />
              {stageLabel(s)}
            </label>
          ))}
        </div>
      </section>

      <section className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.02] p-5">
        <h2 className="mb-1 text-sm font-semibold text-white">Approvals and publishing</h2>
        {TOGGLES.map(([k, label]) => (
          <label key={k} className="flex items-center gap-2 text-sm text-white/70">
            <input type="checkbox" checked={!!form[k]} onChange={(e) => patch({ [k]: e.target.checked })} />
            {label}
          </label>
        ))}
      </section>

      <CmsConnection projectId={projectId} />

      <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
        <h2 className="mb-3 text-sm font-semibold text-white">Limits and targets</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {NUMBERS.map(([k, label, min, max]) => {
            const bad = !(Number.isFinite(form[k]) && form[k] >= min && form[k] <= max);
            return (
              <label key={k} className="block text-xs text-white/50">
                {label} <span className="text-white/30">({min}-{max})</span>
                <input type="number" min={min} max={max} className={`${input} mt-1 ${bad ? "border-rose-500/50" : ""}`} value={form[k]} onChange={(e) => patch({ [k]: num(e.target.value) })} />
              </label>
            );
          })}
          <label className="block text-xs text-white/50">
            Geo target (optional)
            <input type="text" maxLength={120} className={`${input} mt-1`} value={form.geo || ""} onChange={(e) => patch({ geo: e.target.value })} placeholder="e.g. United Kingdom" />
          </label>
          <label className="block text-xs text-white/50 sm:col-span-2">
            Manual competitor URLs (optional, one per line, max 20)
            <textarea rows={4} className={`${input} mt-1 font-mono`} value={manualUrlText ?? (form.manualCompetitorUrls || []).join("\n")}
              onChange={(e) => { setManualUrlText(e.target.value); patch({ manualCompetitorUrls: e.target.value.split(/\s*\n\s*/).map((s) => s.trim()).filter(Boolean) }); }}
              placeholder={"https://competitor-one.com/guide\nhttps://competitor-two.com/blog/post"} />
            <span className="text-white/30">Used instead of search results when no SERP provider is configured or it is unavailable. Invalid links are dropped on save.</span>
          </label>
          <label className="block text-xs text-white/50">
            AI model
            <input type="text" maxLength={64} className={`${input} mt-1`} value={form.model || ""} onChange={(e) => patch({ model: e.target.value })} />
          </label>
        </div>
      </section>

      <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Internal score weights</h2>
          <span className={`text-xs font-semibold ${weightsValid ? "text-emerald-300" : "text-rose-300"}`}>Total {total} / 100</span>
        </div>
        <p className="mb-3 text-xs text-white/40">Internal score only, not a Google ranking score. Weights must total exactly 100.</p>
        <div className="grid gap-4 sm:grid-cols-3">
          {WEIGHT_KEYS.map((k) => (
            <label key={k} className="block text-xs text-white/50">
              {WEIGHT_LABELS[k]}
              <input type="number" min={0} max={100} className={`${input} mt-1`} value={form.scoreWeights?.[k] ?? 0}
                onChange={(e) => patch({ scoreWeights: { ...form.scoreWeights, [k]: num(e.target.value) } })} />
            </label>
          ))}
        </div>
        {!weightsValid && <p className="mt-3 text-xs text-rose-300">Weights total {total}; adjust them to 100 to save.</p>}
      </section>

      {saveErrors.length > 0 && (
        <ul className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
          {saveErrors.map((m) => <li key={m}>{m}</li>)}
        </ul>
      )}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={saving || !weightsValid || !numbersValid}
          className="inline-flex items-center gap-2 rounded-lg bg-teal-500/20 px-4 py-2 text-sm font-semibold text-teal-200 transition hover:bg-teal-500/30 disabled:cursor-not-allowed disabled:opacity-40">
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save settings
        </button>
        {saved && <span className="text-sm text-emerald-300">Saved.</span>}
      </div>
    </form>
  );
}
