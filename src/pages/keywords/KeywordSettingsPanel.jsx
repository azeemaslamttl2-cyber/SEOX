import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, Settings, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { fetchKeywordSettings, saveKeywordSettings } from "../../lib/keywordIntelApi.js";
import { runProjectSync } from "../../lib/syncApi.js";
import {
  MAX_BRANDS, MAX_BRAND_LEN, NUMBER_FIELDS, addBrand, changedKeys, formToSettings, settingsToForm, validateKeywordSettings,
} from "../../lib/keywordSettingsForm.js";

const GROUPS = [
  { title: "Low hanging", keys: ["lowHangingMinPosition", "lowHangingMaxPosition", "minImpressions"], hint: "Keywords ranking between these positions with enough impressions." },
  { title: "Lost keywords", keys: ["lostMinPrevImpressions", "lostConfirmChecks", "declinePct"], hint: "A keyword is lost after it stays missing for the confirm checks; declining means impressions fell by the decline %." },
  { title: "Relevance", keys: ["visibleMinScore", "partialMinScore", "aiBatchesPerRun"], hint: "Keywords scoring at or above the visible score are shown. AI batches per run caps AI scoring cost (0 turns it off)." },
  { title: "Lists", keys: ["defaultLimit"], hint: "Rows per page a keyword list opens with (10, 25 or 50; other values open at 10)." },
];

export default function KeywordSettingsPanel() {
  const { isAdmin } = useAuth();
  const { project } = useSelectedProjectDomain();
  const projectId = project?.id || project?.project_id || "";
  const [forbidden, setForbidden] = useState(false);
  const onForbidden = useCallback(() => setForbidden(true), []);
  if (isAdmin !== true || forbidden || !projectId) return null;
  return <Panel key={projectId} projectId={projectId} onForbidden={onForbidden} />;
}

function Panel({ projectId, onForbidden }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [load, setLoad] = useState({ status: "loading", error: "" });
  const [brandInput, setBrandInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { type: 'success'|'error', text }
  const [needsApply, setNeedsApply] = useState(false);
  const [apply, setApply] = useState({ status: "idle", text: "" });

  const loadSettings = useCallback(() => {
    const controller = new AbortController();
    setLoad({ status: "loading", error: "" });
    fetchKeywordSettings(projectId, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        // Non-admin responses only carry defaultLimit: treat as not admin.
        if (!res?.settings || res.settings.brandVariations === undefined) { onForbidden(); return; }
        setSaved(res.settings);
        setForm(settingsToForm(res.settings));
        setLoad({ status: "ready", error: "" });
      })
      .catch((error) => {
        if (controller.signal.aborted || error?.name === "AbortError") return;
        if (error?.status === 403) { onForbidden(); return; }
        setLoad({ status: "error", error: error.message || "Could not load settings." });
      });
    return () => controller.abort();
  }, [projectId, onForbidden]);

  useEffect(() => loadSettings(), [loadSettings]);

  const validation = useMemo(() => (form ? validateKeywordSettings(form) : { ok: false, errors: {} }), [form]);
  const changed = useMemo(() => (form && saved ? changedKeys(form, saved) : []), [form, saved]);
  const canSave = Boolean(form) && validation.ok && changed.length > 0 && !saving;

  const setField = (key, value) => { setForm((f) => ({ ...f, [key]: value })); setMessage(null); setApply({ status: "idle", text: "" }); };
  const commitBrand = () => {
    if (!brandInput.trim()) return;
    if (brandInput.trim().length > MAX_BRAND_LEN) { setMessage({ type: "error", text: `A brand variation can be at most ${MAX_BRAND_LEN} characters.` }); return; }
    setForm((f) => ({ ...f, brandVariations: addBrand(f.brandVariations, brandInput) }));
    setBrandInput("");
    setMessage(null);
    setApply({ status: "idle", text: "" });
  };

  const onSave = async () => {
    if (!canSave) return;
    setSaving(true); setMessage(null); setApply({ status: "idle", text: "" });
    try {
      const res = await saveKeywordSettings(projectId, formToSettings(form));
      const next = res?.settings || { ...saved, ...formToSettings(form) };
      setSaved(next);
      setForm(settingsToForm(next));
      setNeedsApply(true);
      setMessage({ type: "success", text: "Settings saved." });
    } catch (error) {
      if (error?.status === 403) { onForbidden(); return; }
      setMessage({ type: "error", text: error.message || "Could not save settings." });
    } finally {
      setSaving(false);
    }
  };

  const onApply = async () => {
    setApply({ status: "running", text: "" });
    try {
      await runProjectSync(projectId, { scope: "keywords" });
      setApply({ status: "queued", text: "Queued — the keywords run will start shortly. Refresh this page in a few minutes to see updated results." });
      setNeedsApply(false);
    } catch (error) {
      const text = error?.status === 409 ? "A sync is already running for this project. Try again once it finishes."
        : error?.status === 422 ? "Keyword sync is not enabled for this project, so the change will apply once it is enabled and runs."
          : error.message || "Could not start the run.";
      setApply({ status: "error", text });
    }
  };

  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="gke-filters" aria-label="Brand and keyword settings">
      <button type="button" className="gke-settings-toggle flex w-full items-center gap-2 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Chevron className="h-4 w-4 text-white/40" aria-hidden="true" />
        <Settings className="h-4 w-4 text-white/40" aria-hidden="true" />
        <span className="text-sm font-bold text-white/70">Brand &amp; keyword settings</span>
        <span className="ml-2 text-xs text-white/30">Admin only</span>
      </button>

      {open ? (
        <div className="mt-4 space-y-5">
          {load.status === "loading" ? <div className="flex items-center gap-2 text-xs text-white/40"><Loader2 className="h-4 w-4 animate-spin" /> Loading settings...</div> : null}
          {load.status === "error" ? (
            <div role="alert" className="text-xs text-rose-300">{load.error} <button className="ui-button gke-secondary ml-2" onClick={loadSettings}>Retry</button></div>
          ) : null}

          {form ? (
            <>
              <div>
                <label htmlFor="kw-brand-input" className="text-xs font-bold uppercase tracking-wide text-white/40">Brand variations</label>
                <p className="mt-1 text-xs text-white/35">
                  A search query is branded when it contains one of these terms as a whole word (so &quot;tower&quot; does not match &quot;towering&quot;).
                  Your project name and domain name (for example &quot;acme&quot; from acme.com) are detected automatically; add misspellings, product names or other variations here.
                  Up to {MAX_BRANDS} variations, {MAX_BRAND_LEN} characters each.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {form.brandVariations.map((b) => (
                    <span key={b} className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2.5 py-1 text-xs text-white/70">
                      {b}
                      <button type="button" aria-label={`Remove ${b}`} onClick={() => setField("brandVariations", form.brandVariations.filter((x) => x !== b))}><X className="h-3 w-3" /></button>
                    </span>
                  ))}
                  <input
                    id="kw-brand-input"
                    value={brandInput}
                    maxLength={MAX_BRAND_LEN}
                    onChange={(e) => setBrandInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commitBrand(); } }}
                    onBlur={commitBrand}
                    placeholder="Add a variation and press Enter"
                    className="kw-search-input w-64"
                  />
                </div>
                {validation.errors.brandVariations ? <p role="alert" className="mt-1 text-xs text-rose-300">{validation.errors.brandVariations}</p> : null}
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {GROUPS.map((g) => (
                  <fieldset key={g.title} className="rounded border border-white/[0.06] p-3">
                    <legend className="px-1 text-xs font-bold uppercase tracking-wide text-white/40">{g.title}</legend>
                    <p className="mb-2 text-[11px] text-white/30">{g.hint}</p>
                    <div className="space-y-2">
                      {g.keys.map((key) => {
                        const def = NUMBER_FIELDS[key];
                        const err = validation.errors[key];
                        return (
                          <div key={key}>
                            <label className="flex items-center justify-between gap-3 text-xs text-white/60" htmlFor={`kw-set-${key}`}>
                              <span>{def.label} <span className="text-white/25">({def.min}-{def.max.toLocaleString("en-US")})</span></span>
                              <input
                                id={`kw-set-${key}`}
                                type="number"
                                inputMode="numeric"
                                min={def.min}
                                max={def.max}
                                step="1"
                                value={form[key]}
                                onChange={(e) => setField(key, e.target.value)}
                                aria-invalid={err ? "true" : undefined}
                                className="kw-search-input w-24 text-right"
                              />
                            </label>
                            {err ? <p role="alert" className="mt-0.5 text-[11px] text-rose-300">{err}</p> : null}
                          </div>
                        );
                      })}
                    </div>
                  </fieldset>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className="ui-button ui-button-primary" disabled={!canSave} onClick={onSave}>
                  {saving ? "Saving..." : "Save settings"}
                </button>
                {message ? <span role={message.type === "error" ? "alert" : "status"} className={`text-xs ${message.type === "error" ? "text-rose-300" : "text-emerald-300"}`}>{message.text}</span> : null}
              </div>

              {needsApply || apply.status !== "idle" ? (
                <div className="rounded border border-white/[0.06] p-3 text-xs text-white/50" role="status">
                  {apply.status === "queued" || apply.status === "error" ? (
                    <>
                      <p className={apply.status === "error" ? "text-rose-300" : "text-emerald-300"}>{apply.text}</p>
                      {apply.status === "error" ? <button type="button" className="ui-button gke-secondary mt-2" onClick={onApply}>Retry</button> : null}
                    </>
                  ) : (
                    <>
                      <p>Brand and threshold changes re-evaluate your keywords on the next scheduled sync. To see them sooner, apply them now.</p>
                      <button type="button" className="ui-button gke-secondary mt-2" onClick={onApply} disabled={apply.status === "running"}>
                        {apply.status === "running" ? "Starting..." : "Apply now"}
                      </button>
                    </>
                  )}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
