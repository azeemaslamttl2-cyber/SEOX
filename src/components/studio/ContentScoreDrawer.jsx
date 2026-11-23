import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, TriangleAlert, X } from "lucide-react";
import { fetchStudioArticle, pullFromEditor, runStudioArticleAction } from "../../lib/studioApi.js";
import { categoryChanges, competitorBenchmarks, explainScore, needsExtraRescore, recalcSummary, scoreDelta, scoredAtLabel, scoreFreshness } from "../../lib/studioScoreExplain.js";

const POLL_MS = 3000;
const POLL_MAX_MS = 60000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STATUS_STYLE = {
  strong: { bar: "bg-emerald-400", text: "text-emerald-300", chip: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200", label: "Strong" },
  ok: { bar: "bg-amber-400", text: "text-amber-300", chip: "border-amber-500/30 bg-amber-500/10 text-amber-200", label: "Okay" },
  weak: { bar: "bg-rose-400", text: "text-rose-300", chip: "border-rose-500/30 bg-rose-500/10 text-rose-200", label: "Needs work" },
  not_measured: { bar: "bg-slate-500", text: "text-white/40", chip: "border-white/10 bg-white/5 text-white/50", label: "Not measured" },
};
const PRIORITY_STYLE = { high: "text-rose-300", medium: "text-amber-300", low: "text-white/50" };

const fmtDate = (iso) => { if (!iso) return null; const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : d.toLocaleString(); };

function CategoryRow({ c }) {
  const st = STATUS_STYLE[c.status] || STATUS_STYLE.not_measured;
  return (
    <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">{c.label}</p>
          <p className="mt-0.5 text-xs text-white/50">{c.explanation}</p>
        </div>
        <div className="shrink-0 text-right">
          <span className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${st.chip}`}>{st.label}</span>
          {c.measured && c.earned != null && <p className="mt-1 text-xs font-bold text-white">{c.earned}<span className="text-white/40"> / {c.max}</span></p>}
        </div>
      </div>
      {c.measured && (
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={c.scorePct} aria-valuemin={0} aria-valuemax={100} aria-label={c.label}>
          <div className={`h-full ${st.bar}`} style={{ width: `${c.scorePct}%` }} />
        </div>
      )}
      {c.evidence.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-white/60">{c.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
      )}
      {c.recommendation && c.status !== "strong" && (
        <p className="mt-2 text-xs text-sky-200"><span className="font-bold">Recommended: </span>{c.recommendation}{c.priority && <span className={`ml-2 font-bold uppercase ${PRIORITY_STYLE[c.priority]}`}>{c.priority} priority</span>}</p>
      )}
    </li>
  );
}

function Section({ title, children }) {
  return (
    <section className="mt-5">
      <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-white/70">{title}</h4>
      {children}
    </section>
  );
}

/**
 * Explains the stored Studio score for the article open in the editor. Everything shown comes from score_json via
 * explainScore(); nothing is recalculated here. `detail` is the Studio article-detail payload.
 */
export default function ContentScoreDrawer({ open, onClose, detail, loading, error, projectId, articleId, editorHtml, onDetail, onBeforePull }) {
  const quality = detail?.quality || null;
  const view = useMemo(() => explainScore(quality), [quality]);
  const bench = useMemo(() => competitorBenchmarks(detail), [detail]);
  const delta = useMemo(() => scoreDelta(quality?.history), [quality]);
  const freshness = scoreFreshness({ scoredHtml: detail?.content?.html, currentHtml: editorHtml });

  const [phase, setPhase] = useState("idle"); // idle | running | failed | done
  const [message, setMessage] = useState("");
  const [changes, setChanges] = useState(null);
  const [summary, setSummary] = useState(null);
  const aliveRef = useRef(true);
  const runningRef = useRef(false);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  // A finished run's banner belongs to that moment; reopening starts clean (the stale check below is always live).
  useEffect(() => { if (open && !runningRef.current) { setPhase("idle"); setChanges(null); setSummary(null); } }, [open]);

  const recalculate = useCallback(async () => {
    if (runningRef.current || !projectId || !articleId) return;
    runningRef.current = true;
    const before = quality;
    const beforeStamp = quality?.calculatedAt || null;
    setPhase("running"); setChanges(null); setMessage("Saving your edits...");
    try {
      if (onBeforePull) await onBeforePull(); // save the editor text now, not after its 3s debounce
      const pulled = await pullFromEditor(projectId, articleId); // stores editor-side edits as a new version (no-op when unchanged)
      if (aliveRef.current) setMessage("Calculating the score...");
      // a pull that created a version already queued its own rescore; a second one would score twice
      if (needsExtraRescore(pulled)) await runStudioArticleAction(projectId, articleId, "rescore");
      const deadline = Date.now() + POLL_MAX_MS;
      while (Date.now() < deadline) {
        await sleep(POLL_MS);
        if (!aliveRef.current) return;
        const next = await fetchStudioArticle(projectId, articleId);
        const q = next?.quality;
        if (q?.calculatedAt && q.calculatedAt !== beforeStamp) {
          onDetail?.(next);
          setChanges(categoryChanges(before, q));
          setSummary(recalcSummary(before, q));
          setPhase("done"); setMessage("");
          return;
        }
      }
      setPhase("failed"); setMessage("The score is still being calculated. Showing the last calculated score; check again in a moment.");
    } catch (e) {
      if (aliveRef.current) { setPhase("failed"); setMessage(e?.message || "Could not recalculate the score."); }
    } finally {
      runningRef.current = false;
    }
  }, [projectId, articleId, quality, onDetail, onBeforePull]);

  if (!open) return null;
  const stamp = scoredAtLabel(quality);
  const scoredAt = fmtDate(stamp?.iso);
  const version = detail?.article?.currentVersion;
  const running = phase === "running";

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Content score analysis">
      <button type="button" className="absolute inset-0 bg-black/60" aria-label="Close score analysis" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-xl flex-col overflow-hidden border-l border-white/10 bg-slate-900 shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-white/10 p-5">
          <div>
            <h3 className="text-base font-bold text-white">Content score analysis</h3>
            <p className="mt-0.5 text-xs text-white/50">{quality?.label || "Internal content-quality score — not a Google ranking score"}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-white/60 hover:bg-white/10 hover:text-white" aria-label="Close"><X className="h-4 w-4" /></button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {loading && !detail && <p className="flex items-center gap-2 text-sm text-white/60"><Loader2 className="h-4 w-4 animate-spin" /> Loading the stored score...</p>}
          {error && <p role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
          {running && <p role="status" className="mb-3 flex items-center gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-200"><Loader2 className="h-4 w-4 animate-spin" /> Analysis in progress: {message}</p>}
          {phase === "failed" && <p role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />{message} The score below is the last one shown{stamp?.kind === "calculated" && scoredAt ? ` (calculated ${scoredAt})` : ""}.</p>}
          {freshness === "stale" && !running && (
            <p role="status" className="mb-3 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />You have edited the article since this score was calculated. The numbers below describe the last scored text, not your current text. Recalculate to update them.</p>
          )}
          {phase === "done" && (
            <div role="status" className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
              <p className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-4 w-4" />Score recalculated{summary?.delta != null ? `: ${summary.from} → ${summary.to} (${summary.delta > 0 ? "+" : ""}${summary.delta})` : "."}</p>
              {changes?.improved.length > 0 && <p className="mt-1">Improved: {changes.improved.map((c) => `${c.label} (+${c.delta})`).join(", ")}</p>}
              {changes?.declined.length > 0 && <p className="mt-1 text-amber-200">Declined: {changes.declined.map((c) => `${c.label} (${c.delta})`).join(", ")}</p>}
            </div>
          )}
          {detail && !view && (
            <p className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-sm text-white/70">This article has not been scored yet, so there is nothing to explain. Once the Studio has scored it (or you recalculate), the breakdown appears here.</p>
          )}
          {view && (
            <>
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <p className="text-3xl font-black text-white">{view.score}<span className="text-base font-semibold text-white/40">/100</span></p>
                  <p className="text-sm font-bold text-white/80">{view.band}</p>
                </div>
                <p className="mt-1 text-xs text-white/50">
                  {version != null ? `Scored on version ${version}` : "Scored on the current version"}{scoredAt ? ` · ${stamp.kind === "calculated" ? "last calculated" : "version created"} ${scoredAt}` : ""}
                  {delta.delta != null && phase !== "done" ? ` · previous version ${delta.previous} (${delta.delta > 0 ? "+" : ""}${delta.delta})` : ""}
                </p>
                {view.partial && <p className="mt-2 text-xs text-amber-200">Partial score: the AI-judged dimensions (search intent, relevance, completeness) were unavailable, so the remaining weights were rescaled.</p>}
                {!view.hasDetails && <p className="mt-2 text-xs text-white/50">Per-scorer evidence was not recorded when this version was scored. Recalculate to include it.</p>}
                <p className="mt-3 text-sm text-white/80">
                  {view.issues.length
                    ? `Why ${view.score}/100: ${view.issues.slice(0, 3).map((i) => `${i.label.toLowerCase()} (-${i.pointsLost} pts)`).join(", ")}${view.issues.length > 3 ? " and more" : ""} cost the most points.`
                    : `Why ${view.score}/100: no category is losing meaningful points.`}
                  {view.capApplied && view.capPoints > 0 ? ` The short length cap removes another ${view.capPoints} points.` : ""}
                </p>
              </div>

              <Section title="Score breakdown">
                <ul className="space-y-2">{view.categories.map((c) => <CategoryRow key={c.key} c={c} />)}</ul>
                {view.capApplied && view.capPoints > 0 && (
                  <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">Length cap: −{view.capPoints} points because the article is under 300 words.</p>
                )}
              </Section>

              <Section title="Strengths">
                {view.strengths.length
                  ? <ul className="space-y-1 text-sm text-emerald-200">{view.strengths.map((s, i) => <li key={i} className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{s}</li>)}</ul>
                  : <p className="text-xs text-white/50">No category is strong yet (80% or above).</p>}
              </Section>

              <Section title="Issues to fix">
                {view.issues.length
                  ? (
                    <ul className="space-y-2">
                      {view.issues.map((i) => (
                        <li key={i.key} className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs text-white/70">
                          <p className="flex items-center justify-between gap-2 text-sm font-semibold text-white">{i.label}<span className={`text-[10px] font-bold uppercase ${PRIORITY_STYLE[i.priority]}`}>{i.priority} · −{i.pointsLost} pts</span></p>
                          {i.evidence.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-4">{i.evidence.map((e, n) => <li key={n}>{e}</li>)}</ul>}
                          <p className="mt-1 text-sky-200"><span className="font-bold">Recommended: </span>{i.recommendation}</p>
                        </li>
                      ))}
                    </ul>
                  )
                  : <p className="text-xs text-white/50">No open issues.</p>}
              </Section>

              {view.opportunities.length > 0 && (
                <Section title="Remaining opportunities">
                  <ul className="list-disc space-y-1 pl-4 text-xs text-white/70">{view.opportunities.map((o, i) => <li key={i}>{o}</li>)}</ul>
                </Section>
              )}

              <Section title="Competitor benchmark">
                {bench.available ? (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {[["Competitors", bench.competitorsAnalyzed], ["Avg words", bench.avgWords?.toLocaleString()], ["Avg headings", bench.avgHeadings]].map(([k, v]) => (
                      <div key={k} className="rounded-lg border border-white/10 bg-white/[0.03] p-2"><p className="text-base font-black text-white">{v}</p><p className="text-[10px] uppercase tracking-wider text-white/50">{k}</p></div>
                    ))}
                  </div>
                ) : null}
                <p className="mt-2 text-xs text-white/50">{bench.note}</p>
              </Section>
            </>
          )}
        </div>
        {projectId && articleId && (
          <footer className="flex items-center justify-between gap-3 border-t border-white/10 p-4">
            <p className="text-xs text-white/50">{freshness === "stale" ? "Edited since last calculation." : "Recalculating saves your editor text, then rescores the article."}</p>
            <button type="button" onClick={recalculate} disabled={running}
              className="inline-flex items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40">
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Recalculate score
            </button>
          </footer>
        )}
      </aside>
    </div>
  );
}
