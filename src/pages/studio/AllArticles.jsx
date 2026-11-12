import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDownAZ, ArrowUpAZ, Loader2, MoreHorizontal, RefreshCw } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchStudioArticles, fetchStudioTopicTree, fetchCmsConnection } from "../../lib/studioApi.js";
import {
  chipCounts, buildListQuery, paginationModel, listState, hasActiveFilters, statusChip, publishingChip, optimizationChip, scoreView, articleTypeLabel,
  mainTopicOptions, ARTICLE_TYPES, SORTS, SCORE_TOOLTIP, detailLink, isCurrentResponse, secondaryBadges, isWriting,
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

  // silent = background refresh while articles are being written: no spinner, and a failed refresh keeps the list on screen.
  const load = useCallback(async (opts) => {
    const silent = opts?.silent === true;
    const mine = ++seq.current;
    if (!projectId) return;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const res = await fetchStudioArticles(JSON.parse(queryKey));
      if (isCurrentResponse({ seq: mine, current: seq.current, key: projectId, currentKey: projectRef.current })) setData(res);
    } catch (e) {
      if (mine === seq.current && !silent) setError(e.message || "Could not load articles");
    } finally {
      if (mine === seq.current && !silent) setLoading(false);
    }
  }, [projectId, queryKey]);

  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);

  // Finished articles appear by themselves while others are still being written (only when the tab is visible).
  const anyWriting = !!data?.articles?.some(isWriting);
  useEffect(() => {
    if (!anyWriting || !projectId) return undefined;
    const t = setInterval(() => { if (document.visibilityState === "visible") load({ silent: true }); }, 5000);
    return () => clearInterval(t);
  }, [anyWriting, projectId, load]);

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

  const actions = useArticleActions({ projectId, projectRef, onDone: () => load({ silent: true }) });
  const setFilter = (patch) => { setOpenRow(null); setFilters((f) => ({ ...f, page: 1, ...patch })); };
  const filtered = hasActiveFilters(effective);
  const state = listState({ projectId, loading, error, data, filtered });
  const chips = chipCounts(data?.counts);
  const pg = paginationModel(data || {});

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">All Articles</h1>
          <p className="text-sm text-white/50">{project?.name || project?.domain || "No project selected"}{data ? ` · ${data.total} article(s)` : ""}</p>
        </div>
        <button type="button" className={btn} onClick={() => load()} disabled={!projectId || loading}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
      </div>

      {state === "no-project" && <div className={box}>Select a project to see its articles.</div>}
      {state === "loading" && <div className={`${box} flex items-center justify-center gap-2`}><Loader2 className="h-4 w-4 animate-spin" /> Loading articles...</div>}
      {state === "error" && <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">Could not load articles: {error} <button type="button" className={`${btn} ml-3`} onClick={() => load()}>Try again</button></div>}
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
            <button type="button" className={btn} aria-label={filters.order === "asc" ? "Sorted ascending" : "Sorted descending"} title={filters.order === "asc" ? "Ascending" : "Descending"} onClick={() => setFilters((f) => ({ ...f, page: 1, order: f.order === "asc" ? "desc" : "asc" }))}>
              {filters.order === "asc" ? <ArrowUpAZ className="h-3.5 w-3.5" /> : <ArrowDownAZ className="h-3.5 w-3.5" />}
            </button>
            {filtered && <button type="button" className={btn} onClick={() => { setFilters(INITIAL); setDebounced(""); }}>Clear filters</button>}
            {loading && data && <Loader2 className="h-4 w-4 animate-spin text-white/40" aria-label="Loading" />}
          </div>
        </>
      )}

      {state === "empty" && <div className={box}>No articles yet. Articles appear here after a topic's prompt is approved and generation starts. <Link to="/studio/prompts" className="text-sky-300 hover:underline">Open Article Prompts</Link></div>}
      {state === "no-match" && <div className={box}>No articles match the current filters.</div>}

      {state === "ready" && (
        <>
          <ul className="divide-y divide-white/5 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
            {data.articles.map((a) => {
              const st = statusChip(a.status); const sc = scoreView(a.score); const badges = secondaryBadges(a); const writing = isWriting(a);
              const trail = [a.mainTopic?.name, a.supportingTopic?.name].filter(Boolean).join(" \u203a ");
              const meta = [trail, a.primaryKeyword, a.articleType ? articleTypeLabel(a.articleType) : null].filter(Boolean);
              return (
                <li key={a.id} className="px-4 py-3 transition hover:bg-white/[0.03]">
                  <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-72">
                      <Link to={detailLink(a.id)} className="line-clamp-2 text-sm font-semibold leading-snug text-white hover:text-sky-300">{a.title || "Untitled article"}</Link>
                      {meta.length > 0 && <p className="mt-1 truncate text-xs text-white/45" title={meta.join(" \u00b7 ")}>{meta.join(" \u00b7 ")}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {writing && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" aria-label="Writing" />}
                      <StudioChip tone={st.tone}>{writing ? `${st.label}...` : st.label}</StudioChip>
                      {badges.map((b) => <StudioChip key={b.key} tone={b.tone}>{b.label}</StudioChip>)}
                      {sc.value != null && <span title={SCORE_TOOLTIP}><StudioChip tone={sc.tone}>Score {sc.text}</StudioChip></span>}
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="whitespace-nowrap text-xs text-white/40" title={`Generated ${fmtDate(a.createdAt)}`}>Updated {fmtDate(a.updatedAt)}</span>
                      <Link to={detailLink(a.id)} className={btn}>View</Link>
                      <button type="button" className={btn} aria-expanded={openRow === a.id} onClick={() => setOpenRow((r) => (r === a.id ? null : a.id))}><MoreHorizontal className="h-3.5 w-3.5" />Actions</button>
                    </div>
                  </div>
                  {openRow === a.id && <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.02] p-3"><ArticleActions article={a} actions={actions} cms={cms} /></div>}
                </li>
              );
            })}
          </ul>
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
