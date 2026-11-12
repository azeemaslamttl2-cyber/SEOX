import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Play, Pause, RotateCcw, XCircle, RefreshCw } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchStudioOverview, runStudioAction } from "../../lib/studioApi.js";
import {
  groupStages, runActions, failedStages, overviewEmptyState,
  stageTone, runTone, integrationTone, integrationLabel,
} from "../../lib/studioOverviewModel.js";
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

const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : null);

export default function StudioOverview() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const seq = useRef(0);
  const pidRef = useRef(projectId);
  pidRef.current = projectId;

  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchStudioOverview(projectId);
      if (mine === seq.current && pidRef.current === projectId) setData(next);
    } catch (e) {
      if (mine === seq.current) setError(e.message || "Could not load overview");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId]);

  // Project switch: drop the previous project's data immediately, then refetch.
  useEffect(() => {
    setData(null);
    setActionError(null);
    load();
    return () => { seq.current += 1; };
  }, [load]);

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

  const retryFailed = async () => {
    setBusy("retry");
    setActionError(null);
    try {
      for (const s of failedStages(data?.run?.stages)) {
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
        <button type="button" className={btn} onClick={load} disabled={!projectId || loading}>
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
          <button type="button" className={`${btn} ml-3`} onClick={load}>Try again</button>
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
                <button type="button" className={btn} disabled={!can.retry || !!busy} onClick={retryFailed}><RotateCcw className="h-3.5 w-3.5" /> Retry failed</button>
              </div>
            </div>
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
                      {g.errors[0] && <p className="mt-0.5 truncate text-xs text-rose-300" title={g.errors[0]}>{g.errors[0]}</p>}
                    </div>
                    <StudioChip tone={stageTone(g.status)}>{g.status}</StudioChip>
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
              <div key={key} className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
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
