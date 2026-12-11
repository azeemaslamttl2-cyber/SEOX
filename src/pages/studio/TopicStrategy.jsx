import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronRight, Check, X, Loader2, RefreshCw, Sparkles, ChevronsUpDown } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import {
  fetchStudioTopicTree, updateStudioTopic, bulkStudioTopicApproval, rediscoverStudioTopics,
} from "../../lib/studioApi.js";
import {
  statusChip, stageTab, filterTree, sortTree, flattenTree, allMainIds, toggleId, selectionState, bulkIds,
  topicsEmptyState, parentNameOf, scoreLabel, approvalTone, applyUpdatedTopic, findTopic, treeCounts, STATUS_FILTERS,
} from "../../lib/studioTopicsModel.js";
import CompetitorResearchPanel from "../../components/studio/CompetitorResearchPanel.jsx";
import SemanticAnalysisPanel from "../../components/studio/SemanticAnalysisPanel.jsx";
import StudioChip from "../../components/studio/StudioChip.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../../components/Pager.jsx";

const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";
const input = "rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white placeholder:text-white/30 focus:border-sky-400/50 focus:outline-none";
const TABS = [["details", "Details"], ["research", "Competitor research"], ["semantic", "Semantic analysis"], ["prompt", "Prompt"], ["article", "Article"]];
const COLS = [["name", "Topic"], ["keyword", "Primary keyword"], ["priority", "Priority"], ["score", "Score"]];

const Chip = ({ stage, value }) => { const c = statusChip(stage, value); return <StudioChip tone={c.tone}>{c.label}</StudioChip>; };
const kv = (label, value) => (
  <div key={label}><dt className="text-[11px] uppercase tracking-wide text-white/40">{label}</dt><dd className="mt-0.5 text-sm text-white/80">{value || "—"}</dd></div>
);
const list = (arr) => (arr && arr.length ? arr.join(", ") : "—");

export default function TopicStrategy() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const seq = useRef(0);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());
  const [selected, setSelected] = useState(() => new Set());
  const [filters, setFilters] = useState({ status: "all", approval: "all", search: "" });
  const [sort, setSort] = useState({ key: "priority", dir: "desc" });
  const [openId, setOpenId] = useState(null);
  const [tab, setTab] = useState("details");

  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchStudioTopicTree(projectId);
      if (mine === seq.current) setData(next);
    } catch (e) {
      if (mine === seq.current) setError(e.message || "Could not load topics");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setData(null); setActionError(null); setNotice(null); setSelected(new Set()); setExpanded(new Set()); setOpenId(null); setBusy(null);
    load();
    return () => { seq.current += 1; };
  }, [load]);

  // Run a mutation for the project that was selected when it started; drop results if the project changed meanwhile.
  const mutate = async (key, fn, onOk) => {
    const pid = projectId;
    setBusy(key); setActionError(null); setNotice(null);
    try {
      const res = await fn(pid);
      if (projectRef.current !== pid) return;
      onOk?.(res);
    } catch (e) {
      if (projectRef.current === pid) setActionError(e.errors?.join("; ") || e.message || "Action failed");
    } finally {
      if (projectRef.current === pid) setBusy(null);
    }
  };

  const tree = data?.tree || null;
  const visible = useMemo(() => sortTree(filterTree(tree, filters), sort.key, sort.dir), [tree, filters, sort]);
  const filtering = filters.status !== "all" || filters.approval !== "all" || filters.search.trim() !== "";
  const rows = useMemo(() => flattenTree(visible, expanded, { forceExpand: filtering }), [visible, expanded, filtering]);
  // Paging is display only: select-all, bulk approve/reject and the counts keep working on every filtered row.
  const { rows: pageRows, pagerProps } = usePagedList(rows, { resetKey: JSON.stringify([filters, sort, projectId]) });
  const visibleIds = rows.map((r) => r.topic.id);
  const headState = selectionState(selected, visibleIds);
  const state = topicsEmptyState({ projectId, loading, error, tree, visibleCount: visible.length });
  const counts = treeCounts(tree);
  const open = openId != null ? findTopic(tree, openId) : null;

  const setTopic = (topic) => setData((d) => (d ? { ...d, tree: applyUpdatedTopic(d.tree, topic) } : d));
  const patchTopic = (id, patch) => mutate(`t${id}`, (pid) => updateStudioTopic(pid, id, patch), (res) => { setTopic(res.topic); if (res.enqueued) setNotice(`${res.enqueued} downstream job(s) queued.`); });
  const bulk = (approval) => {
    const ids = bulkIds(visible, selected, approval);
    if (!ids.length) { setNotice(`Nothing to ${approval === "approved" ? "approve" : "reject"} in the selection.`); return; }
    mutate("bulk", (pid) => bulkStudioTopicApproval(pid, ids, approval), (res) => {
      setNotice(`${res.updated ?? ids.length} topic(s) ${approval}.`); setSelected(new Set()); load();
    });
  };
  const rediscover = () => mutate("rediscover", (pid) => rediscoverStudioTopics(pid), () => setNotice("Topic re-discovery queued. Refresh in a moment to see new proposals."));

  const sortBy = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: key === "name" || key === "keyword" ? "asc" : "desc" }));
  const mainsWithKids = allMainIds(visible);
  const allOpen = mainsWithKids.length > 0 && mainsWithKids.every((id) => expanded.has(id));

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Topic Strategy</h1>
          <p className="text-sm text-white/50">
            {project?.name || project?.domain || "No project selected"}
            {tree ? ` · ${counts.main} main, ${counts.supporting} supporting · ${counts.proposed} proposed, ${counts.approved} approved, ${counts.rejected} rejected` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={btn} onClick={load} disabled={!projectId || loading}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
          <button type="button" className={btn} onClick={rediscover} disabled={!projectId || !!busy}><Sparkles className="h-3.5 w-3.5" /> Re-discover topics</button>
        </div>
      </div>

      {actionError && <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">{actionError}</div>}
      {notice && <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-sky-200">{notice}</div>}

      {state === "no-project" && <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50">Select a project to see its topic strategy.</div>}
      {state === "loading" && <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading topics...</div>}
      {state === "error" && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          Could not load topics: {error} <button type="button" className={`${btn} ml-3`} onClick={load}>Try again</button>
        </div>
      )}
      {state === "no-topics" && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50">
          No topics yet. Topics appear after the workflow's topic discovery stage runs; start a workflow from the Overview, or use Re-discover topics once a run exists.
        </div>
      )}

      {tree && tree.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input className={`${input} w-56`} placeholder="Search topic or keyword" value={filters.search} onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} />
            <select className={input} value={filters.approval} onChange={(e) => setFilters((f) => ({ ...f, approval: e.target.value }))}>
              <option value="all">All approvals</option><option value="proposed">Proposed</option><option value="approved">Approved</option><option value="rejected">Rejected</option>
            </select>
            <select className={input} value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}>
              {STATUS_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <button type="button" className={btn} disabled={!mainsWithKids.length || filtering} onClick={() => setExpanded(allOpen ? new Set() : new Set(mainsWithKids))}>
              <ChevronsUpDown className="h-3.5 w-3.5" /> {allOpen ? "Collapse all" : "Expand all"}
            </button>
            <div className="ml-auto flex items-center gap-2">
              <span className="text-xs text-white/40">{selected.size} selected</span>
              <button type="button" className={btn} disabled={!selected.size || !!busy} onClick={() => bulk("approved")}><Check className="h-3.5 w-3.5" /> Approve</button>
              <button type="button" className={btn} disabled={!selected.size || !!busy} onClick={() => bulk("rejected")}><X className="h-3.5 w-3.5" /> Reject</button>
            </div>
          </div>

          {state === "no-match" ? (
            <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50">No topics match the current filters.</div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-white/10 bg-white/[0.02]">
              <table className="w-full min-w-[1250px] text-left text-sm">
                <thead className="border-b border-white/10 text-[11px] uppercase tracking-wide text-white/40">
                  <tr>
                    <th className="w-8 px-3 py-2">
                      <input type="checkbox" aria-label="Select all visible" checked={headState === "all"} ref={(el) => { if (el) el.indeterminate = headState === "some"; }}
                        onChange={() => setSelected(headState === "all" ? new Set() : new Set(visibleIds))} />
                    </th>
                    {COLS.slice(0, 1).map(([k, l]) => <th key={k} className="cursor-pointer px-2 py-2" onClick={() => sortBy(k)}>{l}{sort.key === k ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}</th>)}
                    <th className="px-2 py-2">Parent</th>
                    <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("keyword")}>Primary keyword{sort.key === "keyword" ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}</th>
                    <th className="px-2 py-2">Related keywords</th>
                    <th className="px-2 py-2">Intent</th>
                    <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("priority")}>Priority{sort.key === "priority" ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}</th>
                    <th className="px-2 py-2">Research</th><th className="px-2 py-2">Semantic</th><th className="px-2 py-2">Prompt</th><th className="px-2 py-2">Article</th>
                    <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("score")} title="Internal score — not a Google ranking score">Score{sort.key === "score" ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}</th>
                    <th className="px-2 py-2">Publishing</th><th className="px-2 py-2">Planned</th><th className="px-2 py-2">Approval</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {pageRows.map(({ topic: t, depth, hasChildren, expanded: isOpen }) => {
                    const s = t.statuses || {};
                    const rowBusy = busy === `t${t.id}`;
                    return (
                      <tr key={t.id} className={`align-top hover:bg-white/[0.03] ${depth ? "bg-white/[0.01]" : ""}`}>
                        <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${t.name}`} checked={selected.has(t.id)} onChange={() => setSelected((s0) => toggleId(s0, t.id))} /></td>
                        <td className="px-2 py-2">
                          <div className="flex items-start gap-1" style={{ paddingLeft: depth * 20 }}>
                            {hasChildren ? (
                              <button type="button" aria-label={isOpen ? "Collapse" : "Expand"} className="mt-0.5 text-white/50 hover:text-white" onClick={() => setExpanded((e) => toggleId(e, t.id))}>
                                {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                              </button>
                            ) : <span className="w-4" />}
                            <button type="button" className="text-left font-medium text-white hover:text-sky-300" onClick={() => { setOpenId(t.id); setTab("details"); }}>
                              {t.name}{hasChildren ? <span className="ml-1.5 text-xs font-normal text-white/40">({t.children.length})</span> : null}
                            </button>
                          </div>
                        </td>
                        <td className="px-2 py-2 text-white/60">{parentNameOf(tree, t)}</td>
                        <td className="px-2 py-2 text-white/80">{t.primaryKeyword || "—"}</td>
                        <td className="max-w-[220px] px-2 py-2 text-xs text-white/50"><span className="line-clamp-2" title={list(t.secondaryKeywords)}>{list(t.secondaryKeywords)}</span></td>
                        <td className="px-2 py-2 text-white/60">{t.intent || "—"}</td>
                        <td className="px-2 py-2">
                          <input type="number" min="0" max="100" defaultValue={t.priority} key={`${t.id}-${t.priority}`} disabled={rowBusy} aria-label={`Priority for ${t.name}`}
                            className={`${input} w-16`}
                            onBlur={(e) => { const v = Number(e.target.value); if (e.target.value !== "" && Number.isInteger(v) && v >= 0 && v <= 100 && v !== t.priority) patchTopic(t.id, { priority: v }); else e.target.value = t.priority; }} />
                        </td>
                        <td className="px-2 py-2"><Chip stage="research" value={s.research} /></td>
                        <td className="px-2 py-2"><Chip stage="semantic" value={s.semantic} /></td>
                        <td className="px-2 py-2"><Chip stage="prompt" value={s.prompt} /></td>
                        <td className="px-2 py-2"><Chip stage="article" value={s.article} /></td>
                        <td className="px-2 py-2 text-white/70">{scoreLabel(s.score)}</td>
                        <td className="px-2 py-2"><Chip stage="publishing" value={s.publishing} /></td>
                        <td className="px-2 py-2">
                          <input type="date" defaultValue={t.plannedDate || ""} key={`${t.id}-${t.plannedDate}`} disabled={rowBusy} aria-label={`Planned date for ${t.name}`} className={input}
                            onChange={(e) => { if (e.target.value !== (t.plannedDate || "")) patchTopic(t.id, { plannedDate: e.target.value || null }); }} />
                        </td>
                        <td className="px-2 py-2">
                          <div className="flex items-center gap-1.5">
                            <StudioChip tone={approvalTone(t.approval)}>{t.approval}</StudioChip>
                            {t.approval !== "approved" && <button type="button" title="Approve" aria-label={`Approve ${t.name}`} disabled={rowBusy} className="rounded p-1 text-emerald-300 hover:bg-white/10 disabled:opacity-40" onClick={() => patchTopic(t.id, { approval: "approved" })}><Check className="h-3.5 w-3.5" /></button>}
                            {t.approval !== "rejected" && <button type="button" title="Reject" aria-label={`Reject ${t.name}`} disabled={rowBusy} className="rounded p-1 text-rose-300 hover:bg-white/10 disabled:opacity-40" onClick={() => patchTopic(t.id, { approval: "rejected" })}><X className="h-3.5 w-3.5" /></button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <Pager {...pagerProps} className="border-t border-white/10 px-3 py-3" />
            </div>
          )}
        </>
      )}

      {open && <TopicDrawer projectId={projectId} topic={open} tree={tree} tab={tab} setTab={setTab} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function TopicDrawer({ projectId, topic: t, tree, tab, setTab, onClose }) {
  const opp = t.opportunity || {};
  const cov = t.coverage || {};
  const s = t.statuses || {};
  const stageKey = tab === "details" ? null : tab;
  const info = stageKey ? stageTab(stageKey, t) : null;
  const children = t.children || [];
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onClick={onClose}>
      <aside className="h-full w-full max-w-xl overflow-y-auto border-l border-white/10 bg-[#0b0d12] p-5 shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Topic ${t.name}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">{t.name}</h2>
            <p className="mt-0.5 text-xs text-white/50">{t.kind} topic{t.parentId != null ? ` of ${parentNameOf(tree, t)}` : ""} · priority {t.priority}</p>
          </div>
          <button type="button" className={btn} onClick={onClose} aria-label="Close"><X className="h-3.5 w-3.5" /></button>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <StudioChip tone={approvalTone(t.approval)}>{t.approval}</StudioChip>
          {t.intent && <StudioChip tone="info">{t.intent}</StudioChip>}
          {t.contentType && <StudioChip>{t.contentType}</StudioChip>}
        </div>
        <div className="mt-4 flex flex-wrap gap-1 border-b border-white/10">
          {TABS.map(([k, l]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`px-3 py-2 text-xs font-semibold ${tab === k ? "border-b-2 border-sky-400 text-white" : "text-white/50 hover:text-white/80"}`}>{l}</button>
          ))}
        </div>

        {tab === "details" && (
          <div className="mt-4 space-y-4">
            <dl className="grid grid-cols-2 gap-4">
              {kv("Primary keyword", t.primaryKeyword)}
              {kv("Search intent", t.intent)}
              {kv("Audience", t.audience)}
              {kv("Planned date", t.plannedDate)}
              {kv("Recommended action", (t.recommendedAction || "").replace(/_/g, " "))}
              {kv("Quality score (internal, not a Google score)", scoreLabel(s.score))}
            </dl>
            <dl className="space-y-4">
              {kv("Description", t.description)}
              {kv("Business relevance", t.businessRelevance)}
              {kv("Reason for action", cov.action_reason)}
              {kv("Secondary keywords", list(t.secondaryKeywords))}
              {kv("Related queries", list(t.relatedQueries))}
              {kv("Content gaps", list(cov.content_gaps))}
              {kv("Existing pages covering it", list(cov.existing_pages?.map?.((p) => (typeof p === "string" ? p : p.url || p.title))))}
              {kv("Existing coverage note", cov.existing_coverage_note)}
              {kv("Competitor coverage (AI general knowledge, unverified)", cov.competitor_coverage_note)}
            </dl>
            <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <h3 className="text-xs font-semibold text-white">Opportunity formula</h3>
              <p className="mt-1 text-xs text-white/50">{opp.formula || "priority = round(100 x relevance x opportunity x gap)"}</p>
              <dl className="mt-2 grid grid-cols-2 gap-2 text-xs text-white/70">
                <div>Relevance: {opp.relevance ?? "—"}</div><div>Opportunity: {opp.opportunity ?? "—"}</div>
                <div>Gap: {opp.gap ?? "—"}</div><div>Source: {opp.source || "—"}</div>
                <div>GSC impressions: {opp.gsc ? opp.gsc.impressions : "no GSC data"}</div><div>GSC position: {opp.gsc?.position != null ? Number(opp.gsc.position).toFixed(1) : "—"}</div>
              </dl>
            </section>
            {children.length > 0 && (
              <section>
                <h3 className="text-xs font-semibold text-white">Supporting topics ({children.length})</h3>
                <ul className="mt-1 list-disc pl-5 text-sm text-white/70">{children.map((c) => <li key={c.id}>{c.name}</li>)}</ul>
              </section>
            )}
          </div>
        )}

        {info && (
          <div className="mt-4 space-y-3 text-sm">
            <div className="flex items-center gap-2"><span className="text-white/80">{info.title}</span><Chip stage={info.stage} value={info.status} /></div>
            {!info.available && <p className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-white/50">{info.message}</p>}
            {info.available && tab === "research" && <CompetitorResearchPanel projectId={projectId} topicId={t.id} stageStatus={info.status} />}
            {info.available && tab === "semantic" && <SemanticAnalysisPanel projectId={projectId} topicId={t.id} researchStatus={s.research} stageStatus={info.status} />}
            {info.available && tab === "prompt" && <p className="text-white/60">Prompt status: {info.status}.</p>}
            {info.available && tab === "article" && <p className="text-white/60">Article status: {info.status}; internal score {scoreLabel(s.score)}; publishing {s.publishing && s.publishing !== "none" ? s.publishing : "—"}.</p>}
            {info.link && <Link to={info.link} className="inline-block text-sky-300 hover:underline">{tab === "prompt" ? "Open prompt" : tab === "article" ? "Open article" : "Open"} →</Link>}
          </div>
        )}
      </aside>
    </div>
  );
}
