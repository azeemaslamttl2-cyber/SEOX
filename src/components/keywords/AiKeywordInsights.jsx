import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, Check, Download, Lightbulb, Loader2, Plus, RefreshCw, Sparkles, X } from "lucide-react";
import { downloadCsv } from "../../lib/keywordTools.js";
import { fetchKeywords } from "../../lib/keywordIntelApi.js";
import {
  aiPost,
  analyseCollected,
  assembleResult,
  collectKeywords,
  exportRows,
  gscMetricsFor,
  regionForCountry,
  selectViews,
} from "../../lib/keywordAiResearch.js";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../Pager.jsx";

const TABS = [
  { id: "best", label: "Best Opportunities" },
  { id: "longTail", label: "Long-tail" },
  { id: "questions", label: "Questions" },
  { id: "clusters", label: "Clusters" },
  { id: "content", label: "Content Plan" },
  { id: "all", label: "All Keywords" },
];
const NOT_AVAILABLE_HINT =
  "Search volume, keyword difficulty, CPC, competition and trends need a keyword-metrics provider, which is not connected. They are never estimated.";
const INTENT_CLASS = { Informational: "kai-i-info", Commercial: "kai-i-comm", Transactional: "kai-i-trans", Navigational: "kai-i-nav" };
const PRIORITY_CLASS = { High: "kai-p-high", Medium: "kai-p-med", Low: "kai-p-low" };

const when = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
};

function Stat({ label, value, children }) {
  return (
    <div className="kai-card kai-stat">
      <div className="kai-stat-label">{label}</div>
      <div className="kai-stat-value">{value}</div>
      {children}
    </div>
  );
}

function GscNote({ gsc }) {
  if (!gsc) return null;
  return (
    <div className="kai-gsc" title="Your site's own Search Console data for this query">
      GSC: {gsc.impressions.toLocaleString()} impr · {gsc.clicks.toLocaleString()} clicks{gsc.position ? ` · pos ${gsc.position.toFixed(1)}` : ""}
    </div>
  );
}

export default function AiKeywordInsights({ seed, mode, countryName, projectId, projectData }) {
  const [result, setResult] = useState(null);
  const [savedAt, setSavedAt] = useState("");
  const [saveWarning, setSaveWarning] = useState("");
  const [stage, setStage] = useState(null); // { label, percent }
  const [error, setError] = useState({ message: "", settings: false });
  const [tab, setTab] = useState("best");
  const [selected, setSelected] = useState(() => new Set());
  const [savedKeywords, setSavedKeywords] = useState(() => new Set());
  const [notice, setNotice] = useState("");
  const [detail, setDetail] = useState(null); // keyword string
  const [ideas, setIdeas] = useState({}); // keyword -> { status, data, error }
  const runRef = useRef(0);
  const projectRef = useRef("");
  projectRef.current = projectId;
  // Server Search Console rows for the selected project, loaded once per project. A failure yields [] so the page
  // never breaks and no stale snapshot figures are presented as real ones.
  const gscRowsRef = useRef({ projectId: "", promise: null });
  const loadGscRows = useCallback((forProject) => {
    if (!forProject) return Promise.resolve([]);
    if (gscRowsRef.current.projectId !== forProject || !gscRowsRef.current.promise) {
      const promise = fetchKeywords("all", { projectId: forProject, range: "28d", limit: 100 })
        .then((res) => (Array.isArray(res?.rows) ? res.rows : []))
        .catch(() => []);
      gscRowsRef.current = { projectId: forProject, promise };
    }
    return gscRowsRef.current.promise;
  }, []);
  useEffect(() => { loadGscRows(projectId); }, [projectId, loadGscRows]);

  const running = Boolean(stage);
  const region = useMemo(() => regionForCountry(countryName), [countryName]);
  const views = useMemo(() => (result ? selectViews(result) : null), [result]);
  const cleanSeed = String(seed || "").trim();

  // Opening the page or switching project restores the project's last saved analysis and saved keyword list.
  useEffect(() => {
    runRef.current += 1; // abandon any run for the previous project
    setStage(null);
    setResult(null);
    setSavedAt("");
    setSelected(new Set());
    setDetail(null);
    setIdeas({});
    setError({ message: "", settings: false });
    setSavedKeywords(new Set());
    if (!projectId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const latest = await fetch(`/api/keywords/ai-research?project_id=${encodeURIComponent(projectId)}`).then((r) => r.json());
        if (!cancelled && latest?.found && latest.result) {
          setResult(latest.result);
          setSavedAt(latest.created_at);
        }
        const saved = await fetch(`/api/keywords/ai-research?view=saved&project_id=${encodeURIComponent(projectId)}`).then((r) => r.json());
        if (!cancelled && Array.isArray(saved?.keywords)) setSavedKeywords(new Set(saved.keywords.map((k) => k.keyword.toLowerCase())));
      } catch {
        // Saved results are a convenience; the page still works without them.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const fail = (err) => {
    setError({ message: err?.message || "AI keyword analysis failed.", settings: err?.code === "DEEPSEEK_NOT_CONFIGURED" });
  };

  const run = useCallback(async () => {
    if (!cleanSeed || running) return;
    const runId = ++runRef.current;
    const forProject = projectId;
    const isCurrent = () => runRef.current === runId && projectRef.current === forProject;
    setError({ message: "", settings: false });
    setNotice("");
    setSaveWarning("");
    setSelected(new Set());
    setDetail(null);
    setIdeas({});
    try {
      setStage({ label: "Collecting Google keyword suggestions", percent: 0 });
      const collected = await collectKeywords(cleanSeed, region, {
        onProgress: (percent) => isCurrent() && setStage({ label: "Collecting Google keyword suggestions", percent }),
      });
      if (!isCurrent()) return;
      if (!collected.length) throw new Error("Google returned no keyword suggestions for this seed keyword. Try a broader keyword.");

      const gsc = gscMetricsFor(projectData, await loadGscRows(forProject));
      if (!isCurrent()) return;
      const { analysed, plan, failedBatches } = await analyseCollected({
        seed: cleanSeed,
        projectId: forProject,
        collected,
        gsc,
        isCancelled: () => !isCurrent(),
        onProgress: ({ stage: name, done, total }) =>
          isCurrent() &&
          setStage(
            name === "analyse"
              ? { label: `AI is analysing keywords (batch ${done} of ${total})`, percent: Math.round((done / total) * 100) }
              : { label: "Building clusters and content plan", percent: 100 }
          ),
      });
      if (!isCurrent()) return;

      const assembled = assembleResult({ seed: cleanSeed, region, collected, analysed, plan, gsc, failedBatches });
      setResult(assembled);
      setTab("best");
      try {
        const saved = await aiPost({ action: "save", project_id: forProject, seed: cleanSeed, region: region.name, result: assembled });
        if (isCurrent() && saved) setSavedAt(assembled.createdAt);
      } catch {
        if (isCurrent()) setSaveWarning("The analysis could not be saved to the database. It is shown here but will not be there next time.");
      }
    } catch (err) {
      if (isCurrent()) fail(err);
    } finally {
      if (isCurrent()) setStage(null);
    }
  }, [cleanSeed, loadGscRows, projectId, region, running]);

  const addKeywords = useCallback(
    async (list) => {
      const items = list.filter((k) => !savedKeywords.has(k.keyword.toLowerCase()));
      if (!items.length) {
        setNotice("Already in your keyword list.");
        return;
      }
      try {
        await aiPost({
          action: "addKeywords",
          project_id: projectId,
          seed: result?.seed || cleanSeed,
          keywords: items.map((k) => ({ keyword: k.keyword, intent: k.intent, priority: k.priority })),
        });
        setSavedKeywords((prev) => new Set([...prev, ...items.map((k) => k.keyword.toLowerCase())]));
        setSelected(new Set());
        setNotice(`Added ${items.length} keyword${items.length === 1 ? "" : "s"} to your keyword list (shown in the Dashboard Keyword Bucket).`);
      } catch (err) {
        setNotice(err?.message || "Could not add keywords.");
      }
    },
    [cleanSeed, projectId, result, savedKeywords]
  );

  const loadIdeas = useCallback(
    async (keyword) => {
      setIdeas((prev) => ({ ...prev, [keyword]: { status: "loading" } }));
      try {
        const data = await aiPost({ action: "ideas", project_id: projectId, seed: result?.seed || cleanSeed, keyword, intent: result?.keywords.find((k) => k.keyword === keyword)?.intent });
        setIdeas((prev) => ({ ...prev, [keyword]: { status: "ready", data } }));
      } catch (err) {
        setIdeas((prev) => ({ ...prev, [keyword]: { status: "error", error: err?.message || "Could not generate content ideas." } }));
      }
    },
    [cleanSeed, projectId, result]
  );

  const tabKeywords = views && ["best", "longTail", "questions", "all"].includes(tab) ? views[tab] : [];
  // The 200-row cut-off is gone: the whole tab is paged. Ticks are kept per keyword, so they survive page changes.
  const { rows: pageKeywords, pagerProps } = usePagedList(tabKeywords, { resetKey: tab });
  const toggle = (keyword) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(keyword)) next.delete(keyword);
      else next.add(keyword);
      return next;
    });
  const selectedList = result ? result.keywords.filter((k) => selected.has(k.keyword)) : [];
  const detailKeyword = detail && result ? result.keywords.find((k) => k.keyword === detail) : null;
  const detailCluster = detailKeyword && result?.plan.clusters.find((c) => c.primary === detailKeyword.keyword || c.secondary.includes(detailKeyword.keyword));
  const maxIntent = result ? Math.max(1, ...Object.values(result.intents)) : 1;

  const exportCurrent = () => {
    const list = selectedList.length ? selectedList : tabKeywords.length ? tabKeywords : result.keywords;
    downloadCsv(`${result.seed.replace(/\s+/g, "-")}-ai-keywords.csv`, exportRows(result, list));
  };

  return (
    <section className="kai-root" aria-label="AI keyword recommendations">
      <div className="kai-head">
        <div className="kai-title-row">
          <span className="kai-icon"><Sparkles className="h-5 w-5" aria-hidden="true" /></span>
          <div>
            <h2 className="kai-title">AI Keyword Recommendations</h2>
            <p className="kai-sub">
              Collects Google Autocomplete keywords for your seed keyword, then AI analyses intent and priority and builds clusters and a content plan.
            </p>
          </div>
        </div>
        <button type="button" onClick={run} disabled={running || !cleanSeed || mode !== "seed"} className="ui-button ui-button-primary">
          {running ? <Loader2 className="h-4 w-4 animate-spin" /> : result ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
          {running ? "Analysing..." : result ? "Re-run AI analysis" : "Run AI analysis"}
        </button>
      </div>

      <div className="kai-alert kai-alert-info" role="note">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <span>
          <strong>Real data vs AI.</strong> Keywords come from Google Autocomplete. Search volume, difficulty, CPC, competition and trends are shown as
          <em> Not Available</em> because no keyword-metrics provider is connected; the AI never estimates them. Where a keyword matches your site's own Search Console data, those real figures are shown. Intent, priority, explanations and recommendations are the AI's qualitative judgement.
        </span>
      </div>

      {mode !== "seed" && <div className="kai-alert kai-alert-warning">AI recommendations work from a seed keyword. Switch to Seed Keyword mode above.</div>}
      {mode === "seed" && !cleanSeed && !result && <div className="kai-empty">Enter a seed keyword above, then run the AI analysis.</div>}

      {running && (
        <div className="kai-card kai-progress" role="status" aria-live="polite">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <div className="kai-progress-body">
            <div>{stage.label}</div>
            <div className="kai-bar"><span style={{ width: `${Math.max(4, stage.percent)}%` }} /></div>
          </div>
        </div>
      )}

      {error.message && (
        <div role="alert" className="kai-alert kai-alert-error">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
          <span>
            {error.message}{" "}
            {error.settings && <Link to="/settings/general?tab=ai-provider">Open AI Settings</Link>}
            {!error.settings && cleanSeed && mode === "seed" && (
              <button type="button" className="kai-link" onClick={run}>Try again</button>
            )}
          </span>
        </div>
      )}
      {saveWarning && <div className="kai-alert kai-alert-warning">{saveWarning}</div>}

      {result && (
        <>
          <div className="kai-stats">
            <Stat label="Primary keyword" value={<span className="kai-seed">{result.seed}</span>}>
              <div className="kai-muted">{result.region}{savedAt ? ` · ${when(savedAt)}` : ""}</div>
            </Stat>
            <Stat label="Keywords discovered" value={result.discovered.toLocaleString()} />
            <Stat label="AI-analysed" value={result.analysedCount.toLocaleString()}>
              {result.failedBatches > 0 && <div className="kai-muted kai-warn">{result.failedBatches} batch(es) failed. Re-run to retry.</div>}
            </Stat>
            <Stat label="Keyword clusters" value={result.plan.clusters.length} />
            <div className="kai-card kai-stat kai-stat-wide">
              <div className="kai-stat-label">Search intent</div>
              {Object.keys(result.intents).length === 0 ? (
                <div className="kai-muted">No analysed keywords.</div>
              ) : (
                <div className="kai-intents">
                  {Object.entries(result.intents).sort((a, b) => b[1] - a[1]).map(([name, count]) => (
                    <div key={name} className="kai-intent-row">
                      <span className="kai-intent-name">{name}</span>
                      <span className="kai-intent-track"><span className={INTENT_CLASS[name]} style={{ width: `${(count / maxIntent) * 100}%` }} /></span>
                      <span className="kai-intent-count">{count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div role="tablist" aria-label="AI keyword views" className="kai-tabs">
            {TABS.map((item) => {
              const count = item.id === "clusters" ? result.plan.clusters.length : item.id === "content" ? result.plan.content.length : views[item.id].length;
              return (
                <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)} className="kai-btn-tab">
                  {item.label} <span className="kai-tab-count">{count}</span>
                </button>
              );
            })}
          </div>

          {["best", "longTail", "questions", "all"].includes(tab) && (
            <div className="kai-card">
              <div className="kai-toolbar">
                <span className="kai-muted">{selectedList.length ? `${selectedList.length} selected` : `${tabKeywords.length} keywords`}</span>
                <div className="kai-toolbar-actions">
                  <button type="button" className="ui-button ui-button-secondary" disabled={!selectedList.length} onClick={() => addKeywords(selectedList)}>
                    <Plus className="h-4 w-4" /> Add to Keyword List
                  </button>
                  <button type="button" className="ui-button ui-button-secondary" onClick={exportCurrent}>
                    <Download className="h-4 w-4" /> Export Keywords
                  </button>
                </div>
              </div>
              {notice && <div className="kai-notice" role="status">{notice}</div>}
              {tabKeywords.length === 0 ? (
                <div className="kai-empty">
                  {tab === "best" ? "No high-priority keywords were identified." : "No keywords in this view."}
                </div>
              ) : (
                <div className="kai-table-wrap">
                  <table className="kai-table">
                    <thead>
                      <tr>
                        <th className="kai-col-check"><span className="sr-only">Select</span></th>
                        <th>Keyword</th>
                        <th>Intent</th>
                        <th>AI priority</th>
                        <th title={NOT_AVAILABLE_HINT}>Volume / KD / Competition</th>
                        <th>AI explanation and action</th>
                        <th className="kai-col-actions">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageKeywords.map((k) => (
                        <tr key={k.keyword} className={detail === k.keyword ? "is-active" : ""}>
                          <td className="kai-col-check">
                            <input type="checkbox" checked={selected.has(k.keyword)} onChange={() => toggle(k.keyword)} aria-label={`Select ${k.keyword}`} />
                          </td>
                          <td>
                            <div className="kai-kw">{k.keyword}</div>
                            <div className="kai-badges">
                              {k.isQuestion && <span className="kai-chip">Question</span>}
                              {k.isLongTail && <span className="kai-chip">Long-tail</span>}
                            </div>
                          </td>
                          <td>{k.intent ? <span className={`kai-chip ${INTENT_CLASS[k.intent]}`}>{k.intent}</span> : <span className="kai-muted">Not analysed</span>}</td>
                          <td>{k.priority ? <span className={`kai-chip ${PRIORITY_CLASS[k.priority]}`}>{k.priority} Priority</span> : <span className="kai-muted">-</span>}</td>
                          <td>
                            <span className="kai-na" title={NOT_AVAILABLE_HINT}>Not Available</span>
                            <GscNote gsc={k.gsc} />
                          </td>
                          <td className="kai-explain">
                            {k.explanation || <span className="kai-muted">-</span>}
                            {k.action && <div className="kai-action"><strong>Action:</strong> {k.action}</div>}
                          </td>
                          <td className="kai-col-actions">
                            <div className="kai-row-actions">
                              <button type="button" className="ui-button ui-button-tertiary" onClick={() => setDetail(detail === k.keyword ? null : k.keyword)}>
                                {detail === k.keyword ? "Close" : "Analyze"}
                              </button>
                              <button
                                type="button"
                                className="ui-button ui-button-secondary"
                                onClick={() => addKeywords([k])}
                                disabled={savedKeywords.has(k.keyword.toLowerCase())}
                                aria-label={`Add ${k.keyword} to keyword list`}
                              >
                                {savedKeywords.has(k.keyword.toLowerCase()) ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {tabKeywords.length > 0 && <Pager {...pagerProps} className="kai-pad" />}
            </div>
          )}

          {detailKeyword && ["best", "longTail", "questions", "all"].includes(tab) && (
            <div className="kai-card kai-detail">
              <div className="kai-detail-head">
                <h3>{detailKeyword.keyword}</h3>
                <button type="button" className="ui-button ui-button-tertiary" onClick={() => setDetail(null)} aria-label="Close details"><X className="h-4 w-4" /></button>
              </div>
              <div className="kai-detail-grid">
                <div>
                  <h4>Analysis</h4>
                  <p>{detailKeyword.explanation || "This keyword was not analysed by the AI."}</p>
                  {detailKeyword.action && <p><strong>Recommended action:</strong> {detailKeyword.action}</p>}
                  <p className="kai-muted">Found via: {detailKeyword.sources.join(", ") || "Google Autocomplete"}</p>
                  <GscNote gsc={detailKeyword.gsc} />
                </div>
                <div>
                  <h4>Related keywords{detailCluster ? ` - ${detailCluster.name}` : ""}</h4>
                  {detailCluster ? (
                    <div className="kai-chips">
                      {[detailCluster.primary, ...detailCluster.secondary].filter((v) => v !== detailKeyword.keyword).map((v) => (
                        <button key={v} type="button" className="kai-btn-chip" onClick={() => setDetail(v)}>{v}</button>
                      ))}
                    </div>
                  ) : (
                    <p className="kai-muted">This keyword is not part of a cluster.</p>
                  )}
                </div>
              </div>
              <div className="kai-ideas">
                {!ideas[detailKeyword.keyword] && (
                  <button type="button" className="ui-button ui-button-secondary" onClick={() => loadIdeas(detailKeyword.keyword)}>
                    <Lightbulb className="h-4 w-4" /> Generate Content Ideas
                  </button>
                )}
                {ideas[detailKeyword.keyword]?.status === "loading" && <div className="kai-muted"><Loader2 className="inline h-4 w-4 animate-spin" /> Generating content ideas...</div>}
                {ideas[detailKeyword.keyword]?.status === "error" && (
                  <div className="kai-alert kai-alert-error">
                    {ideas[detailKeyword.keyword].error}{" "}
                    <button type="button" className="kai-link" onClick={() => loadIdeas(detailKeyword.keyword)}>Try again</button>
                  </div>
                )}
                {ideas[detailKeyword.keyword]?.status === "ready" && (
                  <div className="kai-idea-list">
                    {ideas[detailKeyword.keyword].data.ideas.map((idea, i) => (
                      <div key={i} className="kai-idea">
                        <div className="kai-idea-title">{idea.title}</div>
                        {idea.format && <span className="kai-chip">{idea.format}</span>}
                        {idea.h1 && <div><strong>H1:</strong> {idea.h1}</div>}
                        {idea.h2.length > 0 && <ul>{idea.h2.map((h, j) => <li key={j}>{h}</li>)}</ul>}
                        {idea.angle && <div className="kai-muted">{idea.angle}</div>}
                      </div>
                    ))}
                    {ideas[detailKeyword.keyword].data.supporting?.length > 0 && (
                      <div className="kai-idea"><div className="kai-idea-title">Supporting articles</div><ul>{ideas[detailKeyword.keyword].data.supporting.map((s, i) => <li key={i}>{s}</li>)}</ul></div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "clusters" && (
            result.plan.clusters.length === 0 ? (
              <div className="kai-empty">No clusters were generated. Re-run the analysis to try again.</div>
            ) : (
              <div className="kai-grid">
                {result.plan.clusters.map((c) => (
                  <div key={c.primary} className="kai-card kai-cluster">
                    <div className="kai-cluster-head">
                      <h3>{c.name}</h3>
                      <button type="button" className="ui-button ui-button-secondary" onClick={() => addKeywords(result.keywords.filter((k) => k.keyword === c.primary || c.secondary.includes(k.keyword)))}>
                        <Plus className="h-4 w-4" /> Add all
                      </button>
                    </div>
                    <div><span className="kai-label">Primary</span> <span className="kai-chip kai-p-high">{c.primary}</span></div>
                    <div className="kai-chips"><span className="kai-label">Secondary</span>{c.secondary.map((s) => <span key={s} className="kai-chip">{s}</span>)}</div>
                    {c.rationale && <p className="kai-muted">{c.rationale}</p>}
                  </div>
                ))}
              </div>
            )
          )}

          {tab === "content" && (
            <div className="kai-stack">
              {result.plan.content.length === 0 && result.plan.gaps.length === 0 ? (
                <div className="kai-empty">No content plan was generated. Re-run the analysis to try again.</div>
              ) : (
                <>
                  <div className="kai-grid">
                    {result.plan.content.map((c, i) => (
                      <div key={i} className="kai-card kai-cluster">
                        <h3>{c.title || c.topic}</h3>
                        {c.topic && c.title && <div className="kai-muted">Topic: {c.topic}</div>}
                        {c.h1 && <div><strong>H1:</strong> {c.h1}</div>}
                        {c.h2.length > 0 && <ul>{c.h2.map((h, j) => <li key={j}>{h}</li>)}</ul>}
                        {c.targets.length > 0 && <div className="kai-chips"><span className="kai-label">Targets</span>{c.targets.map((t) => <span key={t} className="kai-chip">{t}</span>)}</div>}
                        {c.note && <p className="kai-muted">{c.note}</p>}
                      </div>
                    ))}
                  </div>
                  {result.plan.gaps.length > 0 && (
                    <div className="kai-card kai-pad"><h3>Content gaps</h3><ul>{result.plan.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul></div>
                  )}
                  {result.plan.internal_links.length > 0 && (
                    <div className="kai-card kai-pad"><h3>Supporting articles and internal linking</h3><ul>{result.plan.internal_links.map((g, i) => <li key={i}>{g}</li>)}</ul></div>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
