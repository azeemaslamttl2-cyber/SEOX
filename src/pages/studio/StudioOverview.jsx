import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Play, Pause, RotateCcw, XCircle, RefreshCw } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchStudioOverview, runStudioAction, saveStudioSettings } from "../../lib/studioApi.js";
import {
  groupStages, runActions, retryableStages, overviewEmptyState,
  stageTone, runTone, integrationTone, integrationLabel,
  isRunActive, runProgress, currentStep, elapsedText, bumpedCounts, articleLimitFix, actionsNeeded, semanticToolRows,
} from "../../lib/studioOverviewModel.js";
import { Link } from "react-router-dom";
import StudioChip from "../../components/studio/StudioChip.jsx";

const COUNT_CARDS = [
  ["mainTopics", "Main topics"],
  ["supportingTopics", "Supporting topics"],
  ["opportunities", "Opportunities"],
  ["prompts", "Prompts"],
  ["articles", "Articles"],
  ["generating", "Generating"],
  ["optimizing", "Optimizing"],
  ["needsReview", "Needs review"],
  ["readyToPublish", "Ready to publish"],
  ["published", "Published"],
  ["failed", "Failed"],
];

const INTEGRATIONS = [
  ["gsc", "Google Search Console"],
  ["deepseek", "DeepSeek AI"],
  ["serp", "SERP provider"],
  ["cms", "CMS / WordPress"],
];

const POLL_MS = 3000; // refresh cadence while a run is active
const HIGHLIGHT_MS = 2500;

const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : null);

export default function StudioOverview() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [bumped, setBumped] = useState([]);
  const seq = useRef(0);
  const inflight = useRef(false);
  const prevCounts = useRef(null);
  const bumpTimer = useRef(null);
  const pidRef = useRef(projectId);
  pidRef.current = projectId;

  // silent = background refresh while a run is active: no spinner, and a failed poll keeps what is on screen.
  const load = useCallback(async (opts) => {
    const silent = opts?.silent === true;
    const mine = ++seq.current;
    if (!projectId) return;
    inflight.current = true;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const next = await fetchStudioOverview(projectId);
      if (mine === seq.current && pidRef.current === projectId) {
        const up = bumpedCounts(prevCounts.current, next?.counts);
        prevCounts.current = next?.counts || null;
        setData(next);
        if (up.length) {
          setBumped(up);
          clearTimeout(bumpTimer.current);
          bumpTimer.current = setTimeout(() => setBumped([]), HIGHLIGHT_MS);
        }
      }
    } catch (e) {
      if (mine === seq.current && !silent) setError(e.message || "Could not load overview");
    } finally {
      inflight.current = false;
      if (mine === seq.current && !silent) setLoading(false);
    }
  }, [projectId]);

  // Project switch: drop the previous project's data immediately, then refetch.
  useEffect(() => {
    setData(null);
    setActionError(null);
    prevCounts.current = null;
    setBumped([]);
    load();
    return () => { seq.current += 1; clearTimeout(bumpTimer.current); };
  }, [load]);

  // Live view: while the run can still progress, re-read the overview every few seconds (only when the tab is visible)
  // and tick the elapsed-time clock.
  const active = isRunActive(data?.run);
  useEffect(() => {
    if (!active || !projectId) return undefined;
    const poll = setInterval(() => {
      if (document.visibilityState === "visible" && !inflight.current) load({ silent: true });
    }, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [active, projectId, load]);

  const act = async (action) => {
    setBusy(action);
    setActionError(null);
    try {
      await runStudioAction(projectId, action);
      // Project switched mid-action: the switch effect already loads the new project; a stale load would discard it.
      if (pidRef.current === projectId) await load();
    } catch (e) {
      if (pidRef.current === projectId) setActionError(e.message || "Action failed");
    } finally {
      setBusy(null);
    }
  };

  // `limit` (optional): raise the per-run article limit first, then retry what that limit had blocked.
  const retryFailed = async (limit) => {
    setBusy(limit ? "limit" : "retry");
    setActionError(null);
    try {
      if (Number.isInteger(limit)) await saveStudioSettings(projectId, { maxArticlesPerRun: limit });
      for (const s of retryableStages(data?.run?.stages)) {
        await runStudioAction(projectId, "retry", { stage: s.stage, topicId: s.topicId });
      }
      if (pidRef.current === projectId) await load();
    } catch (e) {
      if (pidRef.current === projectId) setActionError(e.message || "Retry failed");
    } finally {
      setBusy(null);
    }
  };

  const state = overviewEmptyState({ projectId, loading, error, data });
  const run = data?.run || null;
  const stages = run?.stages || [];
  const groups = groupStages(stages);
  const can = runActions(run, stages);
  const progress = runProgress(stages);
  const limitFix = articleLimitFix(stages);
  const needs = actionsNeeded(stages);
  const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">AI Content Studio</h1>
          <p className="text-sm text-white/50">
            {project?.name || project?.domain || "No project selected"}
            {data?.lastProcessedAt ? ` · Last processed ${fmt(data.lastProcessedAt)}` : ""}
          </p>
        </div>
        <button type="button" className={btn} onClick={() => load()} disabled={!projectId || loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {state === "no-project" && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50">
          Select a project to see its AI Content Studio overview.
        </div>
      )}
      {state === "loading" && (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-sm text-white/50">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading overview...
        </div>
      )}
      {state === "error" && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          Could not load the overview: {error}
          <button type="button" className={`${btn} ml-3`} onClick={() => load()}>Try again</button>
        </div>
      )}

      {data && (
        <>
          {error && <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">Refresh failed: {error}</div>}

          <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">Workflow</h2>
                {run && <StudioChip tone={runTone(run.status)}>{run.status}</StudioChip>}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn} disabled={!can.start || !!busy} onClick={() => act("start")}><Play className="h-3.5 w-3.5" /> Start</button>
                <button type="button" className={btn} disabled={!can.pause || !!busy} onClick={() => act("pause")}><Pause className="h-3.5 w-3.5" /> Pause</button>
                <button type="button" className={btn} disabled={!can.resume || !!busy} onClick={() => act("resume")}><Play className="h-3.5 w-3.5" /> Resume</button>
                <button type="button" className={btn} disabled={!can.cancel || !!busy} onClick={() => act("cancel")}><XCircle className="h-3.5 w-3.5" /> Cancel</button>
                <button type="button" className={btn} disabled={!can.retry || !!busy} onClick={() => retryFailed()}><RotateCcw className="h-3.5 w-3.5" /> Retry failed / blocked</button>
              </div>
            </div>
            {active && (
              <div role="status" aria-live="polite" className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3">
                <div className="flex items-center gap-2 text-sm text-sky-100">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-sky-400" />
                  </span>
                  <span className="font-semibold">{run.status === "awaiting" ? "Waiting" : "Working now"}</span>
                  <span className="min-w-0 truncate text-sky-100/80">{currentStep(stages) || (run.status === "awaiting" ? "Waiting for a connection or approval" : "Starting up...")}</span>
                  {elapsedText(run.startedAt, now) && <span className="ml-auto shrink-0 text-xs text-sky-100/60">{elapsedText(run.startedAt, now)} elapsed</span>}
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
                    <div className="h-full rounded-full bg-sky-400 transition-all duration-700" style={{ width: `${progress.percent}%` }} />
                  </div>
                  <span className="shrink-0 text-xs tabular-nums text-sky-100/70">{progress.done}/{progress.total} steps · {progress.percent}%</span>
                </div>
              </div>
            )}
            {needs.length > 0 && (
              <div role="alert" className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100">
                <p className="font-semibold">Action required to finish</p>
                <ul className="mt-1 space-y-2">
                  {needs.map((n) => (
                    <li key={n.stage}>
                      <p className="text-amber-100/90"><span className="font-semibold">{n.label}:</span> {n.message}</p>
                      {n.link && <Link to={n.link.to} className={`${btn} mt-1.5 border-amber-500/40 text-amber-100`}>{n.link.label}</Link>}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-amber-100/60">The rest of the workflow has already run. This page updates on its own once the step above is fixed.</p>
              </div>
            )}
            {limitFix && (
              <div role="alert" className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
                <p className="font-semibold">Article limit reached</p>
                <p className="mt-0.5 text-amber-100/80">
                  This run has {limitFix.needed} articles but the limit for one run is lower, so the rest are waiting. Raising the limit lets them be written
                  (each costs about a cent or two of DeepSeek credit; nothing is published automatically).
                </p>
                <button type="button" className={`${btn} mt-2`} disabled={!!busy || !can.retry} onClick={() => retryFailed(limitFix.suggested)}>
                  <RotateCcw className="h-3.5 w-3.5" /> Raise limit to {limitFix.suggested} and continue
                </button>
              </div>
            )}
            {run?.status === "paused" && run.lastError && (
              <div role="alert" className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
                <p className="font-semibold">Processing stopped</p>
                <p className="mt-0.5 text-amber-100/80">{run.lastError}</p>
              </div>
            )}
            {busy && <p className="mt-2 flex items-center gap-1.5 text-xs text-white/50"><Loader2 className="h-3 w-3 animate-spin" /> Working...</p>}
            {actionError && <p className="mt-2 text-xs text-rose-300">{actionError}</p>}

            {state === "not-started" && (
              <div className="mt-4 rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-5 text-center">
                <p className="text-sm font-semibold text-white">No AI Content workflow has run for this project yet</p>
                <p className="mx-auto mt-1 max-w-xl text-xs text-white/50">
                  The workflow crawls your site, builds main and supporting topics, and drafts article prompts.
                  It uses Google Search Console, DeepSeek AI, a SERP provider and your CMS; the status of each is shown below.
                </p>
                <button
                  type="button"
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-bold text-white transition hover:bg-brand-400 disabled:opacity-40"
                  disabled={!can.start || !!busy}
                  onClick={() => act("start")}
                >
                  <Play className="h-4 w-4" /> Start AI Content workflow
                </button>
              </div>
            )}
            {groups.length > 0 && (
              <ul className="mt-4 divide-y divide-white/5">
                {groups.map((g) => (
                  <li key={g.stage} className="flex items-start justify-between gap-3 py-2 text-sm">
                    <div className="min-w-0">
                      <span className="text-white/80">{g.label}</span>
                      {g.total > 1 && <span className="ml-2 text-xs text-white/40">{g.counts.done || 0}/{g.total} done</span>}
                      {(g.counts.running || 0) > 0 && g.total > 1 && <span className="ml-2 text-xs text-sky-300/80">{g.counts.running} running</span>}
                      {g.status === "queued" && <span className="ml-2 text-xs text-white/40">{g.counts.pending || 0} waiting</span>}
                      {g.errors[0] && <p className="mt-0.5 truncate text-xs text-rose-300" title={g.errors[0]}>{g.errors[0]}</p>}
                      {g.stage === "semantic" && (
                        <ul className="mt-2 space-y-1 border-l border-white/10 pl-3" aria-label="Semantic tools">
                          {semanticToolRows(data?.research?.semantic?.tools, g.total).map((t) => (
                            <li key={t.tool} className="flex items-start justify-between gap-3 text-xs">
                              <div className="min-w-0">
                                <span className="text-white/70">{t.label}</span>
                                {t.total > 0 && <span className="ml-2 text-white/40">{t.done}/{t.total} done</span>}
                                {t.error && <p className="truncate text-rose-300" title={t.error}>{t.error}</p>}
                              </div>
                              <StudioChip tone={stageTone(t.status)}>{t.status}</StudioChip>
                            </li>
                          ))}
                        </ul>
                      )}
                      {limitFix && g.stage === "article" && (
                        <button type="button" className={`${btn} mt-2 border-amber-500/40 text-amber-100`} disabled={!!busy || !can.retry} onClick={() => retryFailed(limitFix.suggested)}>
                          <RotateCcw className="h-3.5 w-3.5" /> Raise limit to {limitFix.suggested} and continue
                        </button>
                      )}
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {(g.counts.running || 0) > 0 && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" aria-label="running" />}
                      <StudioChip tone={stageTone(g.status)}>{g.status}</StudioChip>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {state === "no-content" && (
            <p className="text-sm text-white/50">Nothing generated yet. Topics, prompts and articles appear here as workflow stages complete.</p>
          )}

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {COUNT_CARDS.map(([key, label]) => (
              <div key={key} className={`rounded-xl border p-4 transition-colors duration-700 ${bumped.includes(key) ? "border-emerald-400/60 bg-emerald-400/10" : "border-white/10 bg-white/[0.02]"}`}>
                <div className="text-2xl font-semibold text-white">{data.counts?.[key] ?? 0}</div>
                <div className="mt-1 text-xs text-white/50">{label}</div>
              </div>
            ))}
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
              <h2 className="mb-3 text-sm font-semibold text-white">Integrations</h2>
              <ul className="space-y-2">
                {INTEGRATIONS.map(([key, label]) => {
                  const i = data.integrations?.[key] || { status: "not_configured" };
                  return (
                    <li key={key} className="flex items-start justify-between gap-3 text-sm">
                      <div>
                        <span className="text-white/80">{label}</span>
                        {i.detail && <p className="text-xs text-white/40">{i.detail}</p>}
                        {i.lastSyncedAt && <p className="text-xs text-white/40">Last synced {fmt(i.lastSyncedAt)}</p>}
                      </div>
                      <StudioChip tone={integrationTone(i.status)}>{integrationLabel(i.status)}</StudioChip>
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
              <h2 className="mb-3 text-sm font-semibold text-white">Recent activity</h2>
              {(data.recentActivity || []).length === 0 ? (
                <p className="text-sm text-white/40">No activity yet.</p>
              ) : (
                <ul className="space-y-2">
                  {data.recentActivity.map((a, idx) => (
                    <li key={idx} className="text-sm">
                      <div className="flex items-center gap-2">
                        <StudioChip tone={a.level === "error" ? "danger" : a.level === "warn" ? "warning" : "neutral"}>{a.level}</StudioChip>
                        {a.stage && <span className="text-xs text-white/40">{a.stage}</span>}
                        <span className="ml-auto text-xs text-white/30">{fmt(a.at)}</span>
                      </div>
                      <p className="mt-0.5 text-white/70">{a.message}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
