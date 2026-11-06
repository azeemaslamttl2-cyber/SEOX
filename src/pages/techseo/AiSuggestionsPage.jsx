import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { Sparkles, Loader2, RefreshCw, AlertCircle, ChevronRight } from "lucide-react";
import { CATEGORIES, getModule } from "../../../functions/_lib/ai-suggestions/registry.js";
import { useAiSuggestions } from "../../hooks/useAiSuggestions.js";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { projectIdFor } from "../../hooks/useTechSeoToolResult.js";
import { generateSuggestions } from "../../lib/aiSuggestionsApi.js";
import { formatTimestamp, groupRecommendations, summarize, statusOf } from "../../lib/aiSuggestionsView.js";
import RecommendationCard, { SEVERITY_STYLES } from "../../components/aiSuggestions/RecommendationCard.jsx";
import SuggestionsOverview from "../../components/aiSuggestions/SuggestionsOverview.jsx";

const STOP_STATUSES = ["no_key", "rate_limited"];

function Skeleton() {
  return (
    <div className="space-y-3" aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-16 animate-pulse rounded-xl bg-white/[0.05]" />
      ))}
    </div>
  );
}

function ModulePanel({ moduleId }) {
  const mod = getModule(moduleId);
  const { loading, generating, error, analysis, statuses, stale, hasResult, history, generate, setStatus } =
    useAiSuggestions(moduleId);
  const summary = summarize(analysis, statuses);
  const { groups, ignored } = groupRecommendations(analysis, statuses);
  const showSettingsLink = /deepseek/i.test(String(error || ""));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={generate}
          disabled={generating || loading}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-400 disabled:opacity-50"
        >
          {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : hasResult ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
          {generating ? "Generating..." : hasResult ? "Regenerate" : "Generate AI suggestions"}
        </button>
        {history.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-white/55">
            History
            <select
              className="rounded-lg border border-white/10 bg-ink-900 px-2 py-1 text-xs text-white/80"
              value={history[0]?.id}
              onChange={() => {}}
            >
              {history.map((h) => (
                <option key={h.id} value={h.id}>{formatTimestamp(h.createdAt)}</option>
              ))}
            </select>
            <span className="text-white/35">Viewing older analyses is not supported yet; the latest is shown.</span>
          </label>
        )}
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>
            {error}{" "}
            {showSettingsLink && (
              <Link to="/settings/deepseek" className="font-semibold underline">Open DeepSeek Settings</Link>
            )}
          </span>
        </div>
      )}

      {loading && <Skeleton />}

      {!loading && !hasResult && !generating && (
        <div className="rounded-xl border border-dashed border-white/15 p-8 text-center">
          <p className="text-sm text-white/70">Run the {mod?.label || "module"} audit first, then generate AI suggestions.</p>
          {mod && (
            <Link to={mod.pagePath} className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand-300 hover:underline">
              Open {mod.label} <ChevronRight className="h-4 w-4" />
            </Link>
          )}
        </div>
      )}

      {!loading && hasResult && (
        <>
          <SuggestionsOverview analysis={analysis} summary={summary} stale={stale} onRegenerate={generate} generating={generating} />
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => (
              <span key={g.severity} className={`rounded-full border px-3 py-1 text-xs font-semibold ${SEVERITY_STYLES[g.severity]}`}>
                {g.severity}: {g.items.length}
              </span>
            ))}
          </div>
          {groups.map((g) => (
            <section key={g.severity} className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-white/40">{g.severity}</h4>
              {g.items.map((rec) => (
                <RecommendationCard key={rec.id} rec={rec} status={statusOf(statuses, rec.id)} onSetStatus={setStatus} />
              ))}
            </section>
          ))}
          {ignored.length > 0 && (
            <details className="rounded-xl border border-white/10 p-3">
              <summary className="cursor-pointer text-sm text-white/60">Ignored ({ignored.length})</summary>
              <div className="mt-3 space-y-2">
                {ignored.map((rec) => (
                  <RecommendationCard key={rec.id} rec={rec} status="Ignored" onSetStatus={setStatus} />
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

export default function AiSuggestionsPage() {
  const { category: categoryId } = useParams();
  const [params, setParams] = useSearchParams();
  const { project, projectUrl } = useSelectedProjectDomain();
  const [run, setRun] = useState(null); // { index, total, notes, done }
  const [refreshKey, setRefreshKey] = useState(0);
  const runningRef = useRef(false);
  const runIdRef = useRef(0);

  // Invalidate any in-flight Analyze-all when the category changes or the page unmounts.
  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      runningRef.current = false;
      setRun(null);
    };
  }, [categoryId]);

  const category = CATEGORIES.find((c) => c.id === categoryId);
  if (!category) return <Navigate to={`/tech-seo/ai-suggestions/${CATEGORIES[0].id}`} replace />;

  const tabParam = params.get("tab");
  const moduleId = category.modules.some((m) => m.id === tabParam) ? tabParam : category.modules[0].id;

  const analyzeAll = async () => {
    if (runningRef.current) return;
    const projectId = projectIdFor(project, projectUrl);
    if (!projectId) {
      setRun({ index: 0, total: 0, notes: ["Select a project first."], done: true });
      return;
    }
    runningRef.current = true;
    const runId = ++runIdRef.current;
    const isCurrent = () => runIdRef.current === runId;
    const mods = category.modules;
    const notes = [];
    try {
      for (let i = 0; i < mods.length; i += 1) {
        if (!isCurrent()) break;
        setRun({ index: i + 1, total: mods.length, notes: [...notes], done: false });
        try {
          const body = await generateSuggestions(mods[i].id, {
            projectId,
            projectUrl,
            projectName: project?.name || project?.title || "",
          });
          if (!isCurrent()) break;
          if (body?.status === "no_data") notes.push(`${mods[i].label}: skipped (run the audit first)`);
        } catch (err) {
          if (!isCurrent()) break;
          notes.push(`${mods[i].label}: ${err?.message || "failed"}`);
          if (STOP_STATUSES.includes(err?.status)) {
            notes.push("Stopped early.");
            break;
          }
        }
      }
    } finally {
      if (isCurrent()) {
        runningRef.current = false;
        setRun({ index: mods.length, total: mods.length, notes, done: true });
        setRefreshKey((k) => k + 1);
      }
    }
  };

  const running = Boolean(run && !run.done);

  return (
    <div className="space-y-5 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-white">
            <Sparkles className="h-5 w-5 text-brand-400" /> AI Suggestions: {category.label}
          </h1>
          <p className="mt-1 text-sm text-white/55">AI-generated recommendations based on your saved audit results.</p>
        </div>
        <button
          type="button"
          onClick={analyzeAll}
          disabled={running}
          className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/[0.04] px-4 py-2 text-sm font-semibold text-white hover:bg-white/[0.08] disabled:opacity-50"
        >
          {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {running ? `Analyzing ${run.index} of ${run.total}` : "Analyze all modules"}
        </button>
      </header>

      {run && (!run.done || run.notes.length > 0) && (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-white/65">
          {running && <p>Progress: {run.index} of {run.total}</p>}
          {run.done && <p className="font-semibold text-white/80">Finished.</p>}
          {run.notes.map((n, i) => <p key={i}>{n}</p>)}
        </div>
      )}

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-white/10">
        {category.modules.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={m.id === moduleId}
            onClick={() => setParams({ tab: m.id }, { replace: true })}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${
              m.id === moduleId ? "border-brand-400 text-brand-200" : "border-transparent text-white/55 hover:text-white"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <ModulePanel key={`${moduleId}:${refreshKey}`} moduleId={moduleId} />
    </div>
  );
}
