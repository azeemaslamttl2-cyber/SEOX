import { useEffect, useRef, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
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

const MAX_RULES = 30;
const SUGGESTED_RULES = [
  ["Prioritize semantic entities", "Prioritize semantically relevant entities and use them naturally throughout the article."],
  ["Natural keyword distribution", "Maintain natural keyword distribution. Avoid keyword stuffing and unnecessary repetition."],
  ["Use NLP terms and N-grams", "Include the important NLP terms and N-grams from the analysis where they fit the context."],
  ["Cover competitor gaps", "Follow competitor content gaps and topical coverage so the article is more complete than the pages that rank."],
  ["Structure and headings", "Maintain the required content structure and a clean heading hierarchy (one H1, logical H2/H3 nesting)."],
  ["Tone and writing guidelines", "Follow the website's content tone and writing guidelines: clear, professional and helpful to the reader."],
];
const newRuleId = () => `rule-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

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

  const rules = form?.promptRules || [];
  const setRule = (i, changes) => patch({ promptRules: rules.map((r, j) => (j === i ? { ...r, ...changes } : r)) });
  const removeRule = (i) => patch({ promptRules: rules.filter((_, j) => j !== i) });
  const addSuggested = () => {
    const have = new Set(rules.map((r) => r.text.trim()));
    const fresh = SUGGESTED_RULES.filter(([, text]) => !have.has(text)).map(([title, text]) => ({ id: newRuleId(), title, text, enabled: true }));
    patch({ promptRules: [...rules, ...fresh].slice(0, MAX_RULES) });
  };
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
          <h2 className="text-sm font-semibold text-white">Prompt rules</h2>
          <span className="text-xs text-white/40">{rules.filter((r) => r.enabled).length}/{rules.length} enabled</span>
        </div>
        <p className="mb-3 text-xs text-white/40">
          Standing instructions for this website. When the Studio writes an article prompt, DeepSeek receives these rules together with the SEO analysis
          (entities, N-grams, NLP, skip-grams, competitor gaps) and must follow them. Only enabled rules are used.
        </p>
        <div className="space-y-3">
          {rules.map((r, i) => (
            <div key={r.id} className={`rounded-xl border p-3 ${r.enabled ? "border-teal-400/20 bg-teal-500/5" : "border-white/10 bg-white/[0.02]"}`}>
              <div className="flex items-center gap-2">
                <input type="checkbox" aria-label="Enable rule" checked={r.enabled} onChange={(e) => setRule(i, { enabled: e.target.checked })} />
                <input type="text" maxLength={120} className={input} value={r.title} placeholder="Rule name" onChange={(e) => setRule(i, { title: e.target.value })} />
                <button type="button" aria-label="Remove rule" onClick={() => removeRule(i)} className="rounded-lg p-2 text-white/40 transition hover:bg-rose-500/10 hover:text-rose-300"><Trash2 className="h-4 w-4" /></button>
              </div>
              <textarea rows={2} maxLength={1500} className={`${input} mt-2`} value={r.text} placeholder="What should the AI always do for this website?" onChange={(e) => setRule(i, { text: e.target.value })} />
            </div>
          ))}
          {rules.length === 0 && <p className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-white/40">No prompt rules yet. Add your own or start from the suggested rules.</p>}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={rules.length >= MAX_RULES} onClick={() => patch({ promptRules: [...rules, { id: newRuleId(), title: "", text: "", enabled: true }] })}
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-white/80 transition hover:bg-white/[0.1] disabled:opacity-40"><Plus className="h-3.5 w-3.5" /> Add rule</button>
          <button type="button" disabled={rules.length >= MAX_RULES} onClick={addSuggested}
            className="rounded-lg bg-teal-500/15 px-3 py-1.5 text-xs font-medium text-teal-200 transition hover:bg-teal-500/25 disabled:opacity-40">Add suggested rules</button>
        </div>
        <p className="mt-2 text-xs text-white/30">Rules with no text are dropped on save. Changing the rules regenerates article prompts the next time they are built.</p>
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
