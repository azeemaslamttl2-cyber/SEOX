import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { Sparkles, Loader2, RefreshCw, AlertCircle, ChevronRight, FileSearch, Lightbulb } from "lucide-react";
import { CATEGORIES, getModule } from "../../../functions/_lib/ai-suggestions/registry.js";
import { useAiSuggestions } from "../../hooks/useAiSuggestions.js";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { projectIdFor } from "../../hooks/useTechSeoToolResult.js";
import { generateSuggestions } from "../../lib/aiSuggestionsApi.js";
import { filterRecommendations, groupRecommendations, summarize, statusOf, panelState } from "../../lib/aiSuggestionsView.js";
import RecommendationCard, { SEVERITY_CLASS } from "../../components/aiSuggestions/RecommendationCard.jsx";
import SuggestionsOverview from "../../components/aiSuggestions/SuggestionsOverview.jsx";
import PagedItems from "../../components/PagedItems.jsx";

const STOP_STATUSES = ["no_key", "rate_limited"];
const FILTER_LABEL = { critical: "Critical (open)", high: "High (open)", resolved: "Resolved" };
const FILTER_EMPTY = {
  critical: "No open critical recommendations.",
  high: "No open high-priority recommendations.",
  resolved: "Nothing has been marked resolved yet. Use Mark Resolved on a recommendation.",
};

function Skeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="ais-skeleton" />
      ))}
    </div>
  );
}

function EmptyState({ icon: Icon, children, action }) {
  return (
    <div className="ais-empty">
      <div className="ais-empty-icon">
        <Icon className="h-6 w-6" aria-hidden="true" />
      </div>
      <p>{children}</p>
      {action}
    </div>
  );
}

function ModulePanel({ moduleId }) {
  const mod = getModule(moduleId);
  const { loading, generating, error, analysis, statuses, stale, auditAvailable, hasAnalysis, history, generate, setStatus } =
    useAiSuggestions(moduleId);
  const summary = summarize(analysis, statuses);
  const { groups, ignored } = groupRecommendations(analysis, statuses);
  const state = panelState({ loading, generating, auditAvailable, hasAnalysis });
  const [filter, setFilter] = useState("all"); // summary tile: all | critical | high | resolved
  const filtered = filter === "all" ? [] : filterRecommendations(analysis, statuses, filter);
  const showSettingsLink = /deepseek/i.test(String(error || ""));

  return (
    <div className="flex flex-col gap-5">
      <div className="ais-toolbar">
        <button
          type="button"
          onClick={generate}
          disabled={generating || loading || !auditAvailable}
          className="ui-button ui-button-primary"
        >
          {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : hasAnalysis ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
          {generating ? "Generating..." : hasAnalysis ? "Regenerate" : "Generate AI suggestions"}
        </button>
        {history.length > 0 && (
          <span className="ais-muted">{history.length} {history.length === 1 ? "analysis" : "analyses"} saved</span>
        )}
      </div>

      {error && (
        <div role="alert" className="ais-alert ais-alert-error">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
          <span>
            {error}{" "}
            {showSettingsLink && <Link to="/settings/deepseek">Open DeepSeek Settings</Link>}
          </span>
        </div>
      )}

      {loading && <Skeleton />}

      {state === "no_audit" && (
        <EmptyState
          icon={FileSearch}
          action={
            mod && (
              <Link to={mod.pagePath} className="ui-button ui-button-secondary">
                Open {mod.label} <ChevronRight className="h-4 w-4" />
              </Link>
            )
          }
        >
          Run the {mod?.label || "module"} audit first, then generate AI suggestions.
        </EmptyState>
      )}

      {state === "no_analysis" && (
        <EmptyState icon={Lightbulb}>
          No suggestions yet. Click Generate AI suggestions to analyse your latest {mod?.label || "module"} results.
        </EmptyState>
      )}

      {state === "analysis" && (
        <>
          <SuggestionsOverview analysis={analysis} summary={summary} stale={stale} onRegenerate={generate} generating={generating} filter={filter} onFilter={(next) => setFilter(next === filter ? "all" : next)} />
          {filter !== "all" && (
            <section className="ais-group" aria-label={FILTER_LABEL[filter]}>
              <h4 className="ais-group-title">
                <span className="ais-chip">{FILTER_LABEL[filter]}</span>
                <span className="ais-group-count">{filtered.length} {filtered.length === 1 ? "recommendation" : "recommendations"}</span>
                <button type="button" className="ais-btn-clear" onClick={() => setFilter("all")}>Show all</button>
              </h4>
              {filtered.length === 0 ? (
                <div className="ais-empty"><p>{FILTER_EMPTY[filter]}</p></div>
              ) : (
                <PagedItems items={filtered} resetKey={filter}>{(rows) => rows.map((rec) => (
                  <RecommendationCard key={rec.id} rec={rec} status={statusOf(statuses, rec.id)} onSetStatus={setStatus} />
                ))}</PagedItems>
              )}
            </section>
          )}
          {filter === "all" && groups.map((g) => (
            <section key={g.severity} className="ais-group" aria-label={`${g.severity} priority`}>
              <h4 className="ais-group-title">
                <span className={`ais-chip ${SEVERITY_CLASS[g.severity] || ""}`}>{g.severity}</span>
                <span className="ais-group-count">{g.items.length} {g.items.length === 1 ? "recommendation" : "recommendations"}</span>
              </h4>
              <PagedItems items={g.items} resetKey={g.severity}>{(rows) => rows.map((rec) => (
                <RecommendationCard key={rec.id} rec={rec} status={statusOf(statuses, rec.id)} onSetStatus={setStatus} />
              ))}</PagedItems>
            </section>
          ))}
          {filter === "all" && ignored.length > 0 && (
            <details className="ais-card ais-ignored">
              <summary>Ignored ({ignored.length})</summary>
              <div>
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

// `category` is passed by routes that live outside /tech-seo (e.g. /on-page/ai-suggestions); the Technical SEO
// routes keep reading it from the URL.
export default function AiSuggestionsPage({ category: fixedCategory } = {}) {
  const { category: paramCategory } = useParams();
  const categoryId = fixedCategory || paramCategory;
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
    <div className="ais-page">
      <header className="ais-header">
        <div className="ais-title-row">
          <span className="ais-title-icon">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="ais-title">AI Suggestions: {category.label}</h1>
            <p className="ais-subtitle">AI-generated recommendations based on your saved audit results.</p>
          </div>
        </div>
        <button type="button" onClick={analyzeAll} disabled={running} className="ui-button ui-button-secondary">
          {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {running ? `Analyzing ${run.index} of ${run.total}` : "Analyze all modules"}
        </button>
      </header>

      {run && (!run.done || run.notes.length > 0) && (
        <div className="ais-card ais-progress" role="status">
          {running && <p>Progress: {run.index} of {run.total}</p>}
          {run.done && <p><strong>Finished.</strong></p>}
          {run.notes.map((n, i) => <p key={i}>{n}</p>)}
        </div>
      )}

      <div role="tablist" aria-label="Modules" className="ais-tabs">
        {category.modules.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={m.id === moduleId}
            onClick={() => setParams({ tab: m.id }, { replace: true })}
            className="ais-btn-tab"
          >
            {m.label}
          </button>
        ))}
      </div>

      <ModulePanel key={`${moduleId}:${refreshKey}`} moduleId={moduleId} />
    </div>
  );
}
