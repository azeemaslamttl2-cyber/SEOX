import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, Info, Loader2, RefreshCw, TriangleAlert, X } from "lucide-react";
import { fetchStudioArticle, pullFromEditor, runStudioArticleAction } from "../../lib/studioApi.js";
import { categoryChanges, competitorBenchmarks, explainScore, needsExtraRescore, recalcSummary, scoreDelta, scoredAtLabel, scoreFreshness } from "../../lib/studioScoreExplain.js";

const POLL_MS = 3000;
const POLL_MAX_MS = 60000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// status -> theme tone (see the csd-* rules in index.css; all colours come from the app tokens)
const STATUS = {
  strong: { tone: "success", label: "Strong" },
  ok: { tone: "warning", label: "Okay" },
  weak: { tone: "error", label: "Needs work" },
};
const PRIORITY = { high: { tone: "error", label: "High priority" }, medium: { tone: "warning", label: "Medium priority" }, low: { tone: "", label: "Low priority" } };
const scoreTone = (n) => (n >= 70 ? "success" : n >= 50 ? "warning" : "error");
const TONE_COLOR = { success: "var(--success)", warning: "var(--warning)", error: "var(--error)" };

const fmtDate = (iso) => { if (!iso) return null; const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : d.toLocaleString(); };

function ScoreRing({ score }) {
  const R = 42;
  const C = 2 * Math.PI * R;
  const tone = scoreTone(score);
  return (
    <div className="csd-ring" role="img" aria-label={`Score ${score} out of 100`}>
      <svg width="96" height="96" viewBox="0 0 96 96">
        <circle cx="48" cy="48" r={R} fill="none" stroke="var(--surface-muted)" strokeWidth="9" />
        <circle cx="48" cy="48" r={R} fill="none" stroke={TONE_COLOR[tone]} strokeWidth="9" strokeLinecap="round"
          strokeDasharray={C} strokeDashoffset={C - (Math.max(0, Math.min(100, score)) / 100) * C} />
      </svg>
      <div className="csd-ring-num"><strong>{Math.round(score)}</strong><span>out of 100</span></div>
    </div>
  );
}

function Notice({ tone = "", icon: Icon = Info, role, children }) {
  return (
    <div className={`csd-notice ${tone ? `is-${tone}` : ""}`} role={role}>
      <Icon size={16} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

function CategoryCard({ c }) {
  const st = STATUS[c.status];
  const pr = c.priority ? PRIORITY[c.priority] : null;
  return (
    <li className="csd-card">
      <div className="csd-cat-head">
        <div style={{ minWidth: 0 }}>
          <h5 className="csd-cat-name">{c.label}</h5>
          <p className="csd-cat-expl">{c.explanation}</p>
        </div>
        <div className="csd-cat-side">
          <span className={`csd-chip is-${st.tone}`}>{st.label}</span>
          {c.earned != null && <span className="csd-pts">{c.earned}<span> / {c.max} pts</span></span>}
        </div>
      </div>
      <div className="csd-bar" role="progressbar" aria-valuenow={c.scorePct} aria-valuemin={0} aria-valuemax={100} aria-label={c.label}>
        <i className={`is-${st.tone}`} style={{ width: `${c.scorePct}%` }} />
      </div>
      {c.evidence.length > 0 && <ul className="csd-evidence">{c.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      {c.recommendation && c.status !== "strong" && (
        <div className="csd-rec">
          <span><b>Recommended: </b>{c.recommendation}</span>
          {pr && <span className={`csd-chip ${pr.tone ? `is-${pr.tone}` : ""}`}>{pr.label}</span>}
        </div>
      )}
    </li>
  );
}

function Section({ title, children }) {
  return (
    <section>
      <h4 className="csd-section-title">{title}</h4>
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
  const panelRef = useRef(null);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  // A finished run's banner belongs to that moment; reopening starts clean (the stale check below is always live).
  useEffect(() => { if (open && !runningRef.current) { setPhase("idle"); setChanges(null); setSummary(null); } }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    document.addEventListener("keydown", onKey);
    panelRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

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

  if (!open || typeof document === "undefined") return null;
  const stamp = scoredAtLabel(quality);
  const scoredAt = fmtDate(stamp?.iso);
  const version = detail?.article?.currentVersion;
  const running = phase === "running";
  const measured = view ? view.categories.filter((c) => c.measured) : [];
  const unmeasured = view ? view.categories.filter((c) => !c.measured) : [];

  // Rendered in a portal: the gauge sits inside a centered, overflow-hidden panel that must not shape the drawer.
  return createPortal(
    <div className="csd-root">
      <div className="csd-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="csd-panel" role="dialog" aria-modal="true" aria-labelledby="csd-title" ref={panelRef} tabIndex={-1} style={{ outline: "none" }}>
        <header className="csd-header">
          <div>
            <h3 className="csd-title" id="csd-title">Content score analysis</h3>
            <p className="csd-sub">{quality?.label || "Internal content-quality score — not a Google ranking score"}</p>
          </div>
          <button type="button" onClick={onClose} className="ui-button ui-button-secondary csd-close" aria-label="Close score analysis"><X size={16} /></button>
        </header>

        <div className="csd-body">
          {loading && !detail && <div className="csd-state"><Loader2 size={16} className="animate-spin" /> Loading the stored score...</div>}
          {error && <Notice tone="error" icon={TriangleAlert} role="alert"><p>{error}</p></Notice>}
          {running && <Notice tone="info" icon={Loader2} role="status"><p><b>Analysis in progress.</b> {message}</p></Notice>}
          {phase === "failed" && (
            <Notice tone="error" icon={TriangleAlert} role="alert">
              <p>{message}</p>
              <p>The score below is the last one shown{stamp?.kind === "calculated" && scoredAt ? ` (calculated ${scoredAt})` : ""}.</p>
            </Notice>
          )}
          {freshness === "stale" && !running && (
            <Notice tone="warning" icon={TriangleAlert} role="status">
              <p><b>You have edited the article since this score was calculated.</b> The numbers below describe the last scored text, not your current text. Recalculate to update them.</p>
            </Notice>
          )}
          {phase === "done" && (
            <Notice tone="success" icon={CheckCircle2} role="status">
              <p><b>Score recalculated{summary?.delta != null ? `: ${summary.from} → ${summary.to} (${summary.delta > 0 ? "+" : ""}${summary.delta})` : "."}</b></p>
              {changes?.improved.length > 0 && <p>Improved: {changes.improved.map((c) => `${c.label} (+${c.delta})`).join(", ")}</p>}
              {changes?.declined.length > 0 && <p>Declined: {changes.declined.map((c) => `${c.label} (${c.delta})`).join(", ")}</p>}
            </Notice>
          )}
          {detail && !view && (
            <div className="csd-card"><p className="csd-muted-note" style={{ fontSize: 13 }}>This article has not been scored yet, so there is nothing to explain. Once the Studio has scored it, or you recalculate, the breakdown appears here.</p></div>
          )}

          {view && (
            <>
              <div className="csd-card">
                <div className="csd-hero">
                  <ScoreRing score={view.score} />
                  <div className="csd-hero-main">
                    <span className={`csd-chip csd-band is-${scoreTone(view.score)}`}>{view.band}</span>
                    <p className="csd-meta">
                      {version != null ? `Scored on version ${version}` : "Scored on the current version"}
                      {scoredAt ? ` · ${stamp.kind === "calculated" ? "last calculated" : "version created"} ${scoredAt}` : ""}
                      {delta.delta != null && phase !== "done" ? ` · previous version ${delta.previous} (${delta.delta > 0 ? "+" : ""}${delta.delta})` : ""}
                    </p>
                    {view.partial && <p className="csd-meta">Partial score: the AI-judged parts (search intent, relevance, completeness) were unavailable, so the remaining weights were rescaled.</p>}
                    {!view.hasDetails && <p className="csd-meta">Per-scorer evidence was not recorded for this version. Recalculate to include it.</p>}
                  </div>
                </div>
                <p className="csd-why">
                  <b style={{ color: "var(--text-primary)" }}>Why {view.score}/100? </b>
                  {view.issues.length
                    ? `${view.issues.slice(0, 3).map((i) => `${i.label} (−${i.pointsLost} pts)`).join(", ")}${view.issues.length > 3 ? " and more" : ""} cost the most points.`
                    : "No category is losing meaningful points."}
                  {view.capApplied && view.capPoints > 0 ? ` The short-length cap removes another ${view.capPoints} points.` : ""}
                </p>
              </div>

              <Section title="Issues to fix">
                {view.issues.length ? (
                  <ol className="csd-stack">
                    {view.issues.map((i, n) => {
                      const pr = PRIORITY[i.priority] || PRIORITY.low;
                      return (
                        <li key={i.key} className="csd-card csd-issue">
                          <span className="csd-issue-rank">{n + 1}</span>
                          <div className="csd-issue-main">
                            <div className="csd-issue-top">
                              <h5 className="csd-cat-name">{i.label}</h5>
                              <span className={`csd-chip ${pr.tone ? `is-${pr.tone}` : ""}`}>{pr.label} · −{i.pointsLost} pts</span>
                            </div>
                            <p className="csd-cat-expl" style={{ color: "var(--text-secondary)" }}>{i.recommendation}</p>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                ) : <p className="csd-muted-note">No open issues.</p>}
              </Section>

              <Section title="Score breakdown">
                <ul className="csd-stack">{measured.map((c) => <CategoryCard key={c.key} c={c} />)}</ul>
                {view.capApplied && view.capPoints > 0 && (
                  <div style={{ marginTop: 10 }}><Notice tone="warning" icon={TriangleAlert}><p><b>Length cap: −{view.capPoints} points.</b> The article is under 300 words.</p></Notice></div>
                )}
                {unmeasured.length > 0 && (
                  <p className="csd-muted-note" style={{ marginTop: 12 }}>
                    <b>Not measured for this version</b> (no data, so they neither add nor remove points): {unmeasured.map((c) => c.label).join("; ")}.
                  </p>
                )}
              </Section>

              <Section title="Strengths">
                {view.strengths.length
                  ? <ul className="csd-list">{view.strengths.map((s, i) => <li key={i}><CheckCircle2 size={16} aria-hidden="true" />{s}</li>)}</ul>
                  : <p className="csd-muted-note">No category is strong yet (80% or above).</p>}
              </Section>

              {view.opportunities.length > 0 && (
                <Section title="Remaining opportunities">
                  <ul className="csd-evidence" style={{ marginTop: 0 }}>{view.opportunities.map((o, i) => <li key={i}>{o}</li>)}</ul>
                </Section>
              )}

              <Section title="Competitor benchmark">
                {bench.available && (
                  <div className="csd-stats">
                    {[["Competitors", bench.competitorsAnalyzed], ["Avg words", bench.avgWords?.toLocaleString()], ["Avg headings", bench.avgHeadings]].map(([k, v]) => (
                      <div key={k} className="csd-stat"><strong>{v}</strong><span>{k}</span></div>
                    ))}
                  </div>
                )}
                <p className="csd-muted-note" style={{ marginTop: bench.available ? 10 : 0 }}>{bench.note}</p>
              </Section>
            </>
          )}
        </div>

        {projectId && articleId && (
          <footer className="csd-footer">
            <p className="csd-foot-note">{freshness === "stale" ? "Edited since the last calculation." : "Recalculating saves your editor text, then rescores the article."}</p>
            <button type="button" onClick={recalculate} disabled={running} className="ui-button ui-button-primary">
              {running ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />} Recalculate score
            </button>
          </footer>
        )}
      </aside>
    </div>,
    document.body
  );
}
