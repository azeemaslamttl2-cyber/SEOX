import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, RefreshCw } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchStudioArticles, fetchStudioTopicTree, fetchCmsConnection } from "../../lib/studioApi.js";
import {
  chipCounts, buildListQuery, paginationModel, listState, hasActiveFilters, statusChip, publishingChip, optimizationChip, scoreView, articleTypeLabel,
  mainTopicOptions, ARTICLE_TYPES, SORTS, SCORE_TOOLTIP, detailLink, isCurrentResponse,
} from "../../lib/studioArticlesModel.js";
import StudioChip from "../../components/studio/StudioChip.jsx";
import ArticleActions, { ActionMessage, useArticleActions } from "../../components/studio/ArticleActions.jsx";

const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";
const input = "rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white placeholder:text-white/30 focus:border-sky-400/50 focus:outline-none";
const box = "rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50";
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString() : "—");
const INITIAL = { search: "", status: "all", mainTopicId: "all", type: "all", page: 1, sort: "updated", order: "desc" };

export default function AllArticles() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const seq = useRef(0);

  const [filters, setFilters] = useState(INITIAL);
  const [debounced, setDebounced] = useState("");
  const [cms, setCms] = useState(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [mains, setMains] = useState([]);
  const [openRow, setOpenRow] = useState(null);

  // Search is debounced; every other filter applies immediately.
  useEffect(() => { const t = setTimeout(() => setDebounced(filters.search), 300); return () => clearTimeout(t); }, [filters.search]);
  const effective = useMemo(() => ({ ...filters, search: debounced }), [filters, debounced]);
  const queryKey = useMemo(() => JSON.stringify(buildListQuery(projectId, effective)), [projectId, effective]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!projectId) return;
    setLoading(true); setError(null);
    try {
      const res = await fetchStudioArticles(JSON.parse(queryKey));
      if (isCurrentResponse({ seq: mine, current: seq.current, key: projectId, currentKey: projectRef.current })) setData(res);
    } catch (e) {
      if (mine === seq.current) setError(e.message || "Could not load articles");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId, queryKey]);

  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);

  // Project switch: reset everything that belongs to the previous project.
  useEffect(() => {
    setFilters(INITIAL); setDebounced(""); setData(null); setOpenRow(null); setMains([]); setCms(null);
    if (!projectId) return undefined;
    const ctrl = new AbortController();
    fetchCmsConnection(projectId, { signal: ctrl.signal })
      .then((r) => { if (projectRef.current === projectId) setCms(r?.connection || { connected: false }); })
      .catch(() => {});
    fetchStudioTopicTree(projectId, { signal: ctrl.signal })
      .then((r) => { if (projectRef.current === projectId) setMains(mainTopicOptions(r?.tree)); })
      .catch(() => {});
    return () => ctrl.abort();
  }, [projectId]);

  const actions = useArticleActions({ projectId, projectRef, onDone: load });
  const setFilter = (patch) => { setOpenRow(null); setFilters((f) => ({ ...f, page: 1, ...patch })); };
  const filtered = hasActiveFilters(effective);
  const state = listState({ projectId, loading, error, data, filtered });
  const chips = chipCounts(data?.counts);
  const pg = paginationModel(data || {});
  const sortBy = (sort) => setFilters((f) => ({ ...f, page: 1, sort, order: f.sort === sort ? (f.order === "desc" ? "asc" : "desc") : (sort === "title" ? "asc" : "desc") }));
  const arrow = (k) => (filters.sort === k ? (filters.order === "asc" ? " ↑" : " ↓") : "");

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">All Articles</h1>
          <p className="text-sm text-white/50">{project?.name || project?.domain || "No project selected"}{data ? ` · ${data.total} article(s)` : ""}</p>
        </div>
        <button type="button" className={btn} onClick={load} disabled={!projectId || loading}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
      </div>

      {state === "no-project" && <div className={box}>Select a project to see its articles.</div>}
      {state === "loading" && <div className={`${box} flex items-center justify-center gap-2`}><Loader2 className="h-4 w-4 animate-spin" /> Loading articles...</div>}
      {state === "error" && <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">Could not load articles: {error} <button type="button" className={`${btn} ml-3`} onClick={load}>Try again</button></div>}
      {error && data && <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">Refresh failed: {error}. Showing the last loaded results.</div>}
      <ActionMessage message={actions.message} />

      {projectId && (state === "ready" || state === "empty" || state === "no-match" || (data && state !== "loading")) && (
        <>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Status filter">
            {chips.map((c) => (
              <button key={c.value} type="button" aria-pressed={filters.status === c.value} onClick={() => setFilter({ status: c.value })}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${filters.status === c.value ? "border-sky-400/60 bg-sky-500/15 text-sky-200" : "border-white/10 bg-white/[0.03] text-white/60 hover:bg-white/[0.07]"}`}>
                {c.label} <span className="text-white/40">{c.count}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input className={`${input} w-64`} placeholder="Search title, keyword or topic" aria-label="Search articles" value={filters.search} onChange={(e) => setFilter({ search: e.target.value })} />
            <select className={input} aria-label="Main topic" value={filters.mainTopicId} onChange={(e) => setFilter({ mainTopicId: e.target.value })}>
              <option value="all">All main topics</option>
              {mains.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <select className={input} aria-label="Article type" value={filters.type} onChange={(e) => setFilter({ type: e.target.value })}>
              <option value="all">All article types</option>
              {ARTICLE_TYPES.map((t) => <option key={t} value={t}>{articleTypeLabel(t)}</option>)}
            </select>
            <select className={input} aria-label="Sort" value={filters.sort} onChange={(e) => setFilter({ sort: e.target.value, order: e.target.value === "title" ? "asc" : "desc" })}>
              {SORTS.map(([v, l]) => <option key={v} value={v}>Sort: {l}</option>)}
            </select>
            {filtered && <button type="button" className={btn} onClick={() => { setFilters(INITIAL); setDebounced(""); }}>Clear filters</button>}
            {loading && data && <Loader2 className="h-4 w-4 animate-spin text-white/40" aria-label="Loading" />}
          </div>
        </>
      )}

      {state === "empty" && <div className={box}>No articles yet. Articles appear here after a topic's prompt is approved and generation starts. <Link to="/studio/prompts" className="text-sky-300 hover:underline">Open Article Prompts</Link></div>}
      {state === "no-match" && <div className={box}>No articles match the current filters.</div>}

      {state === "ready" && (
        <>
          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-white/[0.02]">
            <table className="w-full min-w-[1300px] text-left text-sm">
              <thead className="border-b border-white/10 text-[11px] uppercase tracking-wide text-white/40">
                <tr>
                  <th className="cursor-pointer px-3 py-2" onClick={() => sortBy("title")}>Title{arrow("title")}</th>
                  <th className="px-2 py-2">Main topic</th><th className="px-2 py-2">Supporting topic</th><th className="px-2 py-2">Primary keyword</th>
                  <th className="px-2 py-2">Type</th>
                  <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("created")}>Generated{arrow("created")}</th>
                  <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("updated")}>Last updated{arrow("updated")}</th>
                  <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("score")} title={SCORE_TOOLTIP}>Quality score{arrow("score")} <span aria-hidden className="text-white/30">(internal)</span></th>
                  <th className="px-2 py-2">Status</th><th className="px-2 py-2">Optimization</th><th className="px-2 py-2">Publishing</th>
                  <th className="px-2 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {data.articles.map((a) => {
                  const st = statusChip(a.status); const sc = scoreView(a.score); const opt = optimizationChip(a.optimization); const pub = publishingChip(a.publishingStatus);
                  return (
                    <Fragment key={a.id}>
                      <tr className="align-top hover:bg-white/[0.03]">
                        <td className="max-w-[280px] px-3 py-2"><Link to={detailLink(a.id)} className="font-medium text-white hover:text-sky-300">{a.title || "Untitled article"}</Link></td>
                        <td className="px-2 py-2 text-white/70">{a.mainTopic?.name || "—"}</td>
                        <td className="px-2 py-2 text-white/60">{a.supportingTopic?.name || "—"}</td>
                        <td className="px-2 py-2 text-white/80">{a.primaryKeyword || "—"}</td>
                        <td className="px-2 py-2 text-white/70">{articleTypeLabel(a.articleType)}</td>
                        <td className="px-2 py-2 text-white/60">{fmtDate(a.createdAt)}</td>
                        <td className="px-2 py-2 text-white/60">{fmtDate(a.updatedAt)}</td>
                        <td className="px-2 py-2" title={SCORE_TOOLTIP}><StudioChip tone={sc.tone}>{sc.text}</StudioChip></td>
                        <td className="px-2 py-2"><StudioChip tone={st.tone}>{st.label}</StudioChip></td>
                        <td className="px-2 py-2"><StudioChip tone={opt.tone}>{opt.label}</StudioChip></td>
                        <td className="px-2 py-2"><StudioChip tone={pub.tone}>{pub.label}</StudioChip></td>
                        <td className="px-2 py-2"><ArticleActions article={a} actions={actions} variant="row" open={openRow === a.id} onToggle={() => setOpenRow((r) => (r === a.id ? null : a.id))} /></td>
                      </tr>
                      {openRow === a.id && <tr className="bg-white/[0.02]"><td colSpan={12} className="px-3 py-3"><ArticleActions article={a} actions={actions} cms={cms} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between text-xs text-white/50">
            <span>Showing {pg.from}-{pg.to} of {data.total}</span>
            <div className="flex items-center gap-2">
              <button type="button" className={btn} disabled={!pg.hasPrev || loading} onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}>Previous</button>
              <span>Page {pg.page} of {pg.totalPages}</span>
              <button type="button" className={btn} disabled={!pg.hasNext || loading} onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}>Next</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
