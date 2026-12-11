import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchPublishedArticles, fetchArticlePerformance, syncArticlePerformance, requestArticleRefresh } from "../../lib/studioApi.js";
import {
  listState, safeHttpUrl, articleLink, versionHistoryLink, metricsView, flagChips, syncLabel, gscNotice, formatDate, performanceView,
  refreshOutcome, syncOutcome, isCurrentResponse, REFRESH_CONFIRM, formatDateTime,
} from "../../lib/studioPublishedModel.js";
import StudioChip from "../../components/studio/StudioChip.jsx";
import { ActionMessage, useArticleActions } from "../../components/studio/ArticleActions.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../../components/Pager.jsx";

const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";
const box = "rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50";
const DELTA_TONE = { success: "text-emerald-300", danger: "text-rose-300", neutral: "text-white/40" };

function Metric({ label, m }) {
  return (
    <div className="flex items-baseline gap-1.5 whitespace-nowrap text-xs">
      <span className="w-16 text-white/40">{label}</span>
      <span className="font-medium text-white/90">{m.value}</span>
      {m.delta && <span className={DELTA_TONE[m.delta.tone]}>{m.delta.text}</span>}
    </div>
  );
}

function MetricsCell({ metrics }) {
  const v = metricsView(metrics);
  if (!v.available) return <span className="text-xs text-white/40">{v.label}</span>;
  return (
    <div title={v.period ? `Last 28 days ending ${v.period.split(" to ")[1]} (Search Console)` : undefined}>
      <Metric label="Clicks" m={v.clicks} /><Metric label="Impr." m={v.impressions} /><Metric label="CTR" m={v.ctr} /><Metric label="Avg pos." m={v.position} />
    </div>
  );
}

function QueryTable({ title, rows, empty }) {
  return (
    <div>
      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-white/40">{title}</h4>
      {rows.length === 0 ? <p className="text-xs text-white/40">{empty}</p> : (
        <table className="w-full text-left text-xs">
          <thead className="text-white/40"><tr><th className="py-1 pr-2">Query</th><th className="px-2">Clicks</th><th className="px-2">Impr.</th><th className="px-2">CTR</th><th className="px-2">Pos.</th></tr></thead>
          <tbody className="divide-y divide-white/5">
            {rows.map((r) => <tr key={r.query}><td className="py-1 pr-2 text-white/80">{r.query}</td><td className="px-2">{r.clicks}</td><td className="px-2">{r.impressions}</td><td className="px-2">{r.ctr}</td><td className="px-2">{r.position}</td></tr>)}
          </tbody>
        </table>
      )}
    </div>
  );
}

function PerformancePanel({ state, onSync, syncing }) {
  if (state.loading && !state.detail) return <div className="flex items-center gap-2 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading performance...</div>;
  if (state.error && !state.detail) return <div className="text-sm text-rose-200">Could not load performance: {state.error}</div>;
  const v = performanceView(state.detail);
  if (!v) return null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-white/50">
        <span>Last Search Console sync: {syncLabel(state.detail.gsc?.lastSyncedAt, state.detail.gsc)}{state.detail.gsc?.dataThrough ? ` · data through ${state.detail.gsc.dataThrough}` : ""}</span>
        <button type="button" className={btn} disabled={syncing || !v.connected} onClick={onSync}>{syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Sync now</button>
      </div>
      {!v.connected && <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">Search Console is not connected or has not synced yet, so there is no organic data for this article.</div>}
      {v.connected && !v.synced && <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-sm text-white/60">No performance data has been collected for this article yet. The first sync runs after the article has been live for a while, or use Sync now.</div>}
      {v.notEnoughData && (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-sm text-white/70">
          <strong className="text-white">Not enough data yet.</strong> No conclusions are drawn until there is enough search data.
          <ul className="mt-1 list-disc pl-5 text-xs text-white/50">{v.notEnoughReasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      )}
      {v.synced && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-white/40">Latest 28 days{v.latest.period ? ` (${v.latest.period})` : ""}</h4>
              {v.latest.available ? <MetricsCell metrics={state.detail.latest} /> : <span className="text-xs text-white/40">No data yet</span>}
            </div>
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-white/40">Refresh</h4>
              {v.refresh.recommended ? (
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-200">{v.refresh.reasons.map((r) => <li key={r.code}>{r.message}</li>)}</ul>
              ) : <p className="text-xs text-white/40">{v.notEnoughData ? "No recommendation yet." : "No refresh recommended."}</p>}
              {v.refresh.requestedAt && <p className="mt-1 text-xs text-sky-300">Refresh requested {formatDateTime(v.refresh.requestedAt)}.</p>}
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <QueryTable title="Top queries" rows={v.topQueries} empty="No queries recorded for this period." />
            <QueryTable title="New queries" rows={v.newQueries} empty={v.notEnoughData ? "Not evaluated yet." : "No new queries."} />
            <QueryTable title="Content gaps" rows={v.contentGaps} empty={v.notEnoughData ? "Not evaluated yet." : "No uncovered queries."} />
          </div>
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-white/40">History (stored periods)</h4>
            <table className="w-full text-left text-xs">
              <thead className="text-white/40"><tr><th className="py-1 pr-2">Period</th><th className="px-2">Clicks</th><th className="px-2">Impr.</th><th className="px-2">CTR</th><th className="px-2">Pos.</th><th className="px-2">Synced</th></tr></thead>
              <tbody className="divide-y divide-white/5">
                {v.history.map((h) => <tr key={h.period}><td className="py-1 pr-2 text-white/80">{h.period}</td><td className="px-2">{h.clicks}</td><td className="px-2">{h.impressions}</td><td className="px-2">{h.ctr}</td><td className="px-2">{h.position}</td><td className="px-2 text-white/40">{h.syncedAt}</td></tr>)}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="text-[11px] text-white/30">Source: Google Search Console. Clicks, impressions, CTR and average position are reported by Google and may lag a few days.</p>
    </div>
  );
}

export default function PublishedArticles() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const seq = useRef(0);
  const perfSeq = useRef(0);

  const [data, setData] = useState(null);
  const { rows: pageRows, pagerProps } = usePagedList(data?.rows || [], { resetKey: projectId });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);
  const [perf, setPerf] = useState({ loading: false, error: null, detail: null });
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!projectId) return;
    setLoading(true); setError(null);
    try {
      const res = await fetchPublishedArticles(projectId);
      if (isCurrentResponse({ seq: mine, current: seq.current, key: projectId, currentKey: projectRef.current })) setData(res);
    } catch (e) {
      if (mine === seq.current) setError(e.message || "Could not load published articles");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { setData(null); setOpen(null); setPerf({ loading: false, error: null, detail: null }); setMessage(null); load(); return () => { seq.current += 1; perfSeq.current += 1; }; }, [load]);

  const loadPerf = useCallback(async (articleId) => {
    const mine = ++perfSeq.current;
    const pid = projectId;
    setPerf((p) => ({ ...p, loading: true, error: null }));
    try {
      const detail = await fetchArticlePerformance(pid, articleId);
      if (mine === perfSeq.current && projectRef.current === pid) setPerf({ loading: false, error: null, detail });
    } catch (e) {
      if (mine === perfSeq.current) setPerf((p) => ({ ...p, loading: false, error: e.message || "Could not load performance" }));
    }
  }, [projectId]);

  const togglePerf = (articleId) => {
    if (open === articleId) { setOpen(null); return; }
    setOpen(articleId); setPerf({ loading: true, error: null, detail: null }); loadPerf(articleId);
  };

  const actions = useArticleActions({ projectId, projectRef, onDone: load });

  const doRefresh = async (row) => {
    if (busy || !window.confirm(REFRESH_CONFIRM)) return;
    const pid = projectId;
    setBusy(`${row.articleId}:refresh`); setMessage(null);
    let outcome;
    try { outcome = refreshOutcome(await requestArticleRefresh(pid, row.articleId), null); } catch (e) { outcome = refreshOutcome(null, e); }
    setBusy(null);
    if (projectRef.current !== pid) return;
    setMessage(outcome);
    if (open === row.articleId) loadPerf(row.articleId);
  };

  const doSync = async (row) => {
    if (busy) return;
    const pid = projectId;
    setBusy(`${row.articleId}:sync`); setMessage(null);
    let outcome;
    try { outcome = syncOutcome(await syncArticlePerformance(pid, row.articleId), null); } catch (e) { outcome = syncOutcome(null, e); }
    setBusy(null);
    if (projectRef.current === pid) setMessage(outcome);
  };

  const state = listState({ projectId, loading, error, data });
  const notice = gscNotice(data?.gsc);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Published Articles</h1>
          <p className="text-sm text-white/50">{project?.name || project?.domain || "No project selected"}{data ? ` · ${data.total} article(s) confirmed live by the CMS` : ""}</p>
        </div>
        <button type="button" className={btn} onClick={load} disabled={!projectId || loading}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
      </div>

      {state === "no-project" && <div className={box}>Select a project to see its published articles.</div>}
      {state === "loading" && <div className={`${box} flex items-center justify-center gap-2`}><Loader2 className="h-4 w-4 animate-spin" /> Loading published articles...</div>}
      {state === "error" && <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">Could not load published articles: {error} <button type="button" className={`${btn} ml-3`} onClick={load}>Try again</button></div>}
      {error && data && <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">Refresh failed: {error}. Showing the last loaded results.</div>}
      {notice && state !== "loading" && state !== "no-project" && <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">{notice}</div>}
      <ActionMessage message={actions.message} />
      {message && <ActionMessage message={message} />}

      {state === "empty" && (
        <div className={box}>
          No article has been published yet. Articles appear here only after WordPress confirms they are live; drafts saved to WordPress are not listed.{" "}
          <Link to="/studio/articles" className="text-sky-300 hover:underline">Open All Articles</Link>
        </div>
      )}

      {state === "ready" && (
        <div className="overflow-x-auto rounded-2xl border border-white/10 bg-white/[0.02]">
          <table className="w-full min-w-[1400px] text-left text-sm">
            <thead className="border-b border-white/10 text-[11px] uppercase tracking-wide text-white/40">
              <tr>
                <th className="px-3 py-2">Title</th><th className="px-2 py-2">Published URL</th><th className="px-2 py-2">CMS</th><th className="px-2 py-2">Published</th>
                <th className="px-2 py-2">Main topic</th><th className="px-2 py-2">Supporting topic</th><th className="px-2 py-2">Target keywords</th>
                <th className="px-2 py-2">Last GSC sync</th><th className="px-2 py-2">Organic performance</th><th className="px-2 py-2">Status</th><th className="px-2 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {pageRows.map((r) => {
                const live = safeHttpUrl(r.remoteUrl);
                const chips = flagChips(r.flags, { hasMetrics: !!r.metrics });
                return (
                  <Fragment key={r.articleId}>
                    <tr className="align-top hover:bg-white/[0.03]">
                      <td className="max-w-[260px] px-3 py-2"><Link to={articleLink(r.articleId)} className="font-medium text-white hover:text-sky-300">{r.title || "Untitled article"}</Link></td>
                      <td className="max-w-[240px] break-all px-2 py-2 text-xs text-white/60">{live || "—"}</td>
                      <td className="px-2 py-2 capitalize text-white/70">{r.cms}</td>
                      <td className="px-2 py-2 text-white/60">{formatDate(r.publishedAt)}</td>
                      <td className="px-2 py-2 text-white/70">{r.mainTopic?.name || "—"}</td>
                      <td className="px-2 py-2 text-white/60">{r.supportingTopic?.name || "—"}</td>
                      <td className="max-w-[200px] px-2 py-2 text-xs text-white/70">{r.targetKeywords.length ? r.targetKeywords.join(", ") : "—"}</td>
                      <td className="px-2 py-2 text-xs text-white/60">{syncLabel(r.lastGscSync, data.gsc)}</td>
                      <td className="px-2 py-2"><MetricsCell metrics={r.metrics} /></td>
                      <td className="px-2 py-2"><div className="flex flex-wrap gap-1">{chips.map((c) => <StudioChip key={c.label} tone={c.tone}>{c.label}</StudioChip>)}</div></td>
                      <td className="px-2 py-2">
                        <div className="flex max-w-[260px] flex-wrap gap-1.5">
                          {live ? <a href={live} target="_blank" rel="noopener noreferrer" className={btn}><ExternalLink className="h-3 w-3" /> Open Live Article</a> : <span className="text-xs text-white/30">No live link</span>}
                          <Link to={articleLink(r.articleId)} className={btn}>View Article</Link>
                          <button type="button" className={btn} disabled={actions.busy != null} onClick={() => actions.run("edit", { id: r.articleId })}>Edit Article</button>
                          <Link to={versionHistoryLink(r.articleId)} className={btn}>View Version History</Link>
                          <button type="button" className={btn} aria-expanded={open === r.articleId} onClick={() => togglePerf(r.articleId)}>View Performance</button>
                          <button type="button" className={btn} disabled={busy != null} onClick={() => doRefresh(r)}>{busy === `${r.articleId}:refresh` ? "Requesting..." : "Request Content Refresh"}</button>
                        </div>
                      </td>
                    </tr>
                    {open === r.articleId && (
                      <tr className="bg-white/[0.02]"><td colSpan={11} className="px-4 py-4"><PerformancePanel state={perf} syncing={busy === `${r.articleId}:sync`} onSync={() => doSync(r)} /></td></tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          <Pager {...pagerProps} className="border-t border-white/10 px-3 py-3" />
        </div>
      )}
    </div>
  );
}
