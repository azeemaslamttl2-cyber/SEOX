import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Loader2, RefreshCw, GitCompare } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchStudioArticle, runStudioArticleAction } from "../../lib/studioApi.js";
import { shouldPoll, isCurrentResponse, actionOutcome } from "../../lib/studioArticlesModel.js";
import {
  TABS, tabFromParam, headerInfo, qualityView, validationView, versionRows, toggleCompare, orderPair, canUseVersion, internalLinkRows,
  publishingView, researchView, promptView, QUALITY_LABEL, dateText,
} from "../../lib/studioArticleDetailModel.js";
import { diffSegments, diffSummary } from "../../lib/studioPromptsModel.js";
import { sanitizeHtml, safeUrl } from "../../lib/studioSanitizeHtml.js";
import StudioChip from "../../components/studio/StudioChip.jsx";
import SemanticAnalysisPanel from "../../components/studio/SemanticAnalysisPanel.jsx";
import ArticleActions, { ActionMessage, useArticleActions } from "../../components/studio/ArticleActions.jsx";
import PagedItems from "../../components/PagedItems.jsx";

const POLL_MS = 10000;
const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";
const card = "rounded-xl border border-white/10 bg-white/[0.02] p-4";
const BAR_TONE = { success: "bg-emerald-500", warning: "bg-amber-500", danger: "bg-rose-500", neutral: "bg-white/20" };
const ARTICLE_CSS = "text-sm leading-relaxed text-white/80 [&_h1]:mb-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:text-white [&_h2]:mb-2 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_h3]:mb-2 [&_h3]:mt-4 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-white [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_a]:text-sky-300 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-white/20 [&_blockquote]:pl-3 [&_table]:my-3 [&_table]:w-full [&_td]:border [&_td]:border-white/10 [&_td]:p-2 [&_th]:border [&_th]:border-white/10 [&_th]:p-2 [&_img]:max-w-full";

const Empty = ({ children }) => <p className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-sm text-white/50">{children}</p>;
const Tags = ({ items }) => <div className="flex flex-wrap gap-1.5">{items.map((x, i) => <span key={i} className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-xs text-white/80">{x}</span>)}</div>;
const Bullets = ({ title, items, empty }) => (
  <section><h4 className="text-xs font-semibold text-white">{title}</h4>
    {items.length ? <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-white/70">{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="mt-1 text-sm text-white/40">{empty || "None recorded."}</p>}
  </section>
);

export default function ArticleDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = tabFromParam(params.get("tab"));
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const loadedFor = useRef(null); // project the current article was loaded under
  const seq = useRef(0);

  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async ({ silent = false } = {}) => {
    const mine = ++seq.current;
    if (!projectId || !id) return;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const res = await fetchStudioArticle(projectId, id);
      if (isCurrentResponse({ seq: mine, current: seq.current, key: projectId, currentKey: projectRef.current })) { loadedFor.current = projectId; setDetail(res); setError(null); }
    } catch (e) {
      if (mine !== seq.current) return;
      // Foreign / deleted article: it does not belong to this project, go back to the list.
      if (e.status === 404) { navigate("/studio/articles", { replace: true }); return; }
      if (!silent) setError(e.message || "Could not load the article");
    } finally {
      if (mine === seq.current && !silent) setLoading(false);
    }
  }, [projectId, id, navigate]);

  useEffect(() => {
    // Switching project while viewing an article leaves the page: the article belongs to the old project.
    if (loadedFor.current && loadedFor.current !== projectId) { navigate("/studio/articles", { replace: true }); return undefined; }
    setDetail(null);
    load();
    return () => { seq.current += 1; };
  }, [load, projectId, navigate]);

  const article = detail?.article || null;
  const polling = shouldPoll(article);
  useEffect(() => {
    if (!polling) return undefined;
    const t = setInterval(() => load({ silent: true }), POLL_MS);
    return () => clearInterval(t);
  }, [polling, load]);

  const actions = useArticleActions({ projectId, projectRef, onDone: () => load({ silent: true }) });
  const head = useMemo(() => headerInfo(detail), [detail]);
  const setTab = (t) => { const next = new URLSearchParams(params); next.set("tab", t); setParams(next, { replace: true }); };

  if (!projectId) return <div className="mx-auto max-w-7xl"><Empty>Select a project to see this article.</Empty></div>;

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link to="/studio/articles" className="inline-flex items-center gap-1 text-xs text-sky-300 hover:underline"><ArrowLeft className="h-3.5 w-3.5" /> All Articles</Link>
        <div className="flex items-center gap-2">
          {polling && <span className="inline-flex items-center gap-1 text-xs text-sky-300"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Live: refreshing every 10 s</span>}
          <button type="button" className={btn} onClick={() => load()} disabled={loading}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
        </div>
      </div>

      {loading && !detail && <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading article...</div>}
      {error && !detail && <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">Could not load the article: {error} <button type="button" className={`${btn} ml-3`} onClick={() => load()}>Try again</button></div>}

      {detail && head && (
        <>
          <header className={card}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h1 className="text-xl font-semibold text-white">{head.title}</h1>
              <div className="flex flex-wrap items-center gap-2">
                <StudioChip tone={head.status.tone}>{head.status.label}</StudioChip>
                <StudioChip tone={head.optimization.tone}>{head.optimization.label}</StudioChip>
                <StudioChip tone={head.publishing.tone}>{head.publishing.label}</StudioChip>
                <span title="Internal content-quality score. Not a Google ranking score."><StudioChip tone={head.score.tone}>Score {head.score.text}</StudioChip></span>
              </div>
            </div>
            {head.error && <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-sm text-rose-200">Failed: {head.error}</p>}
            {head.optimizationNote && <p className="mt-2 text-xs text-white/50">{head.optimizationNote}</p>}
            <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {head.fields.map(([k, v]) => <div key={k}><dt className="text-[11px] uppercase tracking-wide text-white/40">{k}</dt><dd className="break-words text-white/80">{v}</dd></div>)}
            </dl>
          </header>

          <ArticleActions article={article} available={article.availableActions} actions={actions} showUnapprove cms={detail.publishing?.cms?.connection ? { ...detail.publishing.cms.connection, connected: true } : { connected: false }} />
          <ActionMessage message={actions.message} />

          <nav className="flex flex-wrap gap-1 border-b border-white/10" role="tablist">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={`px-3 py-2 text-xs font-semibold ${tab === k ? "border-b-2 border-sky-400 text-white" : "text-white/50 hover:text-white/80"}`}>{label}</button>
            ))}
          </nav>

          {tab === "content" && <ContentTab detail={detail} />}
          {tab === "research" && <ResearchTab detail={detail} />}
          {tab === "semantic" && (article.topicId
            ? <SemanticAnalysisPanel key={`${projectId}:${article.topicId}`} projectId={projectId} topicId={article.topicId} researchStatus={detail.research?.status === "ready" ? "ready" : (detail.research?.status || "none")} stageStatus={article.status} />
            : <Empty>This article has no linked topic, so there is no semantic analysis.</Empty>)}
          {tab === "prompt" && <PromptTab prompt={detail.prompt} />}
          {tab === "quality" && <QualityTab detail={detail} />}
          {tab === "versions" && <VersionsTab detail={detail} projectId={projectId} projectRef={projectRef} onChanged={() => load({ silent: true })} />}
          {tab === "links" && <LinksTab links={detail.internalLinks} />}
          {tab === "publishing" && <PublishingTab publishing={detail.publishing} />}
        </>
      )}
    </div>
  );
}

function ContentTab({ detail }) {
  const html = useMemo(() => sanitizeHtml(detail.content?.html || ""), [detail.content?.html]);
  if (!html.trim()) return <Empty>This article has no content yet{detail.article.status === "generating" ? " (still generating)" : ""}.</Empty>;
  return (
    <article className={`${card} max-w-4xl`}>
      <p className="mb-3 text-[11px] text-white/40">Version v{detail.content.version}</p>
      <div className={ARTICLE_CSS} dangerouslySetInnerHTML={{ __html: html }} />
    </article>
  );
}

function ResearchTab({ detail }) {
  const r = researchView(detail.research, detail.keywords);
  const href = (u) => safeUrl(u);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2"><StudioChip tone={r.status === "ready" ? "success" : "neutral"}>{r.status}</StudioChip><span className="text-xs text-white/40">Researched {r.researchedAt}</span></div>
      {r.error && <p className="text-sm text-rose-300">{r.error}</p>}
      {r.status !== "ready" && !r.error && <Empty>No competitor research is stored for this article's topic yet.</Empty>}
      <div className={`${card} space-y-3`}>
        <h3 className="text-sm font-semibold text-white">Keyword research</h3>
        <p className="text-sm text-white/70"><span className="text-white/40">Primary:</span> {r.keywords.primary || "—"} <span className="ml-3 text-white/40">Search intent:</span> {r.intent || "—"}</p>
        <div><h4 className="mb-1 text-xs font-semibold text-white">Secondary keywords</h4>{r.keywords.secondary.length ? <Tags items={r.keywords.secondary} /> : <p className="text-sm text-white/40">None.</p>}</div>
        <div><h4 className="mb-1 text-xs font-semibold text-white">Related keywords</h4>{r.keywords.related.length ? <Tags items={r.keywords.related} /> : <p className="text-sm text-white/40">None.</p>}</div>
        {r.serpKeywords.length > 0 && <div><h4 className="mb-1 text-xs font-semibold text-white">SERP keywords</h4><Tags items={r.serpKeywords} /></div>}
      </div>
      <div className={`${card} space-y-3`}>
        <h3 className="text-sm font-semibold text-white">Research summary</h3>
        <Bullets title="Covered subtopics" items={r.covered} /><Bullets title="Common structure" items={r.structure} /><Bullets title="FAQs" items={r.faqs} />
        {r.depth && <p className="text-sm text-white/70"><span className="text-white/40">Depth:</span> {r.depth.level || "—"}{r.depth.notes ? ` — ${r.depth.notes}` : ""}{r.depth.words ? ` (words min ${r.depth.words.min}, median ${r.depth.words.median}, max ${r.depth.words.max} across ${r.depth.words.pages} pages)` : ""}</p>}
        <Bullets title="Content gaps" items={r.gaps} empty="No content gaps recorded." />
      </div>
      <div className={card}>
        <h3 className="mb-2 text-sm font-semibold text-white">Competitor references ({r.competitors.length})</h3>
        {r.competitors.length === 0 ? <p className="text-sm text-white/40">No competitor pages recorded.</p> : (
          <PagedItems items={r.competitors}>{(compRows) => (<div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-white/40"><tr>{["Rank", "Domain", "Title", "Words", "Status"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
            <tbody>{compRows.map((c, i) => <tr key={i} className="border-t border-white/5"><td className="px-2 py-1.5 text-white/70">{c.rank ?? "—"}</td><td className="px-2 py-1.5 text-white/80">{c.domain || "—"}</td>
              <td className="px-2 py-1.5 text-white/70">{href(c.url) && /^https?:/i.test(href(c.url)) ? <a href={href(c.url)} target="_blank" rel="noopener noreferrer" className="text-sky-300 hover:underline">{c.title || c.url}</a> : (c.title || "—")}</td>
              <td className="px-2 py-1.5 text-white/70">{c.wordCount || "—"}</td><td className="px-2 py-1.5 text-white/60">{c.status || "—"}{c.error ? ` (${c.error})` : ""}</td></tr>)}</tbody></table></div>)}</PagedItems>
        )}
      </div>
      <div className={card}>
        <h3 className="mb-2 text-sm font-semibold text-white">Google Search Console</h3>
        {!r.gsc.available ? <p className="text-sm text-white/50">{r.gsc.reason}</p> : (
          <>
            <p className="mb-2 text-[11px] text-white/40">Source: {r.gsc.source || "GSC"} · built {r.gsc.builtAt}</p>
            <PagedItems items={r.gsc.rows}>{(gscRows) => (<table className="w-full text-left text-xs"><thead className="text-white/40"><tr>{["Keyword", "Clicks", "Impressions", "Position", "CTR"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
              <tbody>{gscRows.map((k, i) => <tr key={i} className="border-t border-white/5"><td className="px-2 py-1.5 text-white/80">{k.keyword}</td><td className="px-2 py-1.5">{k.clicks ?? "—"}</td><td className="px-2 py-1.5">{k.impressions ?? "—"}</td><td className="px-2 py-1.5">{k.position != null ? Number(k.position).toFixed(1) : "—"}</td><td className="px-2 py-1.5">{k.ctr != null ? `${(Number(k.ctr) * (k.ctr <= 1 ? 100 : 1)).toFixed(1)}%` : "—"}</td></tr>)}</tbody></table>)}</PagedItems>
          </>
        )}
      </div>
    </div>
  );
}

function PromptTab({ prompt }) {
  const p = promptView(prompt);
  if (!p) return <Empty>No prompt is linked to this article.</Empty>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm text-white/70">
        <StudioChip tone={p.tone}>{p.status}</StudioChip><span>{p.version}</span><span>Created {p.created}</span><span>Approved: {p.approved}</span><span>Topic: {p.topic}</span>
        {p.link && <Link to={p.link} className="text-sky-300 hover:underline">Open in Article Prompts</Link>}
      </div>
      <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs text-white/80">{p.text || "(prompt text is empty)"}</pre>
    </div>
  );
}

function QualityTab({ detail }) {
  const q = qualityView(detail.quality);
  const v = validationView(detail.validation);
  return (
    <div className="space-y-4">
      <p className="text-xs text-white/50">{QUALITY_LABEL}</p>
      {!q || q.score.value == null ? <Empty>This article has not been scored yet.</Empty> : (
        <div className={`${card} space-y-3`}>
          <div className="flex items-center gap-3"><span className="text-3xl font-semibold text-white">{q.score.text}</span><span className="text-sm text-white/50">/ 100</span>{q.partial && <StudioChip tone="warning">partial score</StudioChip>}</div>
          {q.partial && <p className="text-xs text-amber-200/80">AI-judged dimensions were unavailable, so only the measurable parts are included.</p>}
          <div className="space-y-2">
            {q.bars.map((b) => (
              <div key={b.key} className="grid grid-cols-[12rem_1fr_5rem] items-center gap-3 text-xs">
                <span className="text-white/70">{b.label}</span>
                <div className="h-2 rounded-full bg-white/10" role="progressbar" aria-valuenow={b.value ?? undefined} aria-valuemin={0} aria-valuemax={100} aria-label={b.label}><div className={`h-2 rounded-full ${BAR_TONE[b.tone]}`} style={{ width: `${b.width}%` }} /></div>
                <span className={b.measured ? "text-white/80" : "text-white/35"}>{b.text}</span>
              </div>
            ))}
          </div>
          {q.methodology && <p className="text-[11px] text-white/40">{q.methodology}</p>}
        </div>
      )}
      {q && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className={card}><Bullets title="Missing entities" items={q.missingEntities} empty="None missing." /></div>
          <div className={card}><Bullets title="Missing concepts" items={q.missingConcepts} empty="None missing." /></div>
          <div className={`${card} md:col-span-2`}><Bullets title="Recommendations" items={q.recommendations} empty="No recommendations." /></div>
        </div>
      )}
      {q && (
        <div className={card}>
          <div className="mb-2 flex items-center gap-3"><h3 className="text-sm font-semibold text-white">Score history</h3>
            {q.history.rows.length > 1 && <svg viewBox="0 0 100 28" className="h-7 w-24" role="img" aria-label="Score history sparkline"><polyline fill="none" stroke="#38bdf8" strokeWidth="1.5" points={q.history.points} /></svg>}
            {q.history.delta != null && <span className="text-xs text-white/50">{q.history.delta > 0 ? "+" : ""}{q.history.delta} since first score</span>}
          </div>
          {q.history.rows.length === 0 ? <p className="text-sm text-white/40">No score history yet.</p> : (
            <table className="w-full text-left text-xs"><thead className="text-white/40"><tr>{["Version", "Score", "Source", "Date"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
              <tbody>{q.history.rows.map((r, i) => <tr key={i} className="border-t border-white/5"><td className="px-2 py-1.5">v{r.version}</td><td className="px-2 py-1.5">{r.score.toFixed(1)}</td><td className="px-2 py-1.5">{r.source || "—"}</td><td className="px-2 py-1.5 text-white/60">{dateText(r.createdAt)}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
      <div className={card}>
        <div className="mb-2 flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold text-white">Validation checks</h3>
          {v.present && <><StudioChip tone={v.tone}>{v.status}</StudioChip><span className="text-xs text-white/50">{v.summary.pass} pass · {v.summary.warn} warn · {v.summary.fail} fail · checked {v.checkedAt}</span></>}</div>
        {!v.present ? <p className="text-sm text-white/40">{v.message}</p> : (
          <>
            {v.message && <p className="mb-2 text-xs text-amber-200">{v.message}</p>}
            <ul className="space-y-2">{v.checks.map((c) => (
              <li key={c.id} className="flex items-start gap-2 text-sm"><StudioChip tone={c.tone}>{c.status}</StudioChip>
                <div><span className="text-white/80">{c.label}{c.blocking ? <span className="ml-1 text-[10px] text-rose-300">blocks approval</span> : null}</span>{c.messages.map((m, i) => <p key={i} className="text-xs text-white/50">{m}</p>)}</div></li>
            ))}</ul>
          </>
        )}
      </div>
    </div>
  );
}

function VersionsTab({ detail, projectId, projectRef, onChanged }) {
  const rows = useMemo(() => versionRows(detail.versions), [detail.versions]);
  const [selected, setSelected] = useState([]);
  const [mode, setMode] = useState("words");
  const [cmp, setCmp] = useState({ key: "", loading: false, error: null, result: null });
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const articleId = detail.article.id;
  const pair = orderPair(selected, detail.versions);
  const pairKey = pair ? `${projectId}:${articleId}:${pair.a}:${pair.b}` : "";

  useEffect(() => { setSelected([]); setNote(null); setCmp({ key: "", loading: false, error: null, result: null }); }, [projectId, articleId]);
  useEffect(() => {
    const mine = ++seq.current;
    if (!pair) { setCmp({ key: "", loading: false, error: null, result: null }); return undefined; }
    setCmp({ key: pairKey, loading: true, error: null, result: null });
    fetchStudioArticle(projectId, articleId, { compareA: pair.a, compareB: pair.b })
      .then((r) => { if (mine === seq.current && projectRef.current === projectId) setCmp({ key: pairKey, loading: false, error: null, result: r.compare || null }); })
      .catch((e) => { if (mine === seq.current) setCmp({ key: pairKey, loading: false, error: e.message || "Compare failed", result: null }); });
    return () => { seq.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairKey]);

  const useVersion = async (v) => {
    if (!window.confirm(`Use v${v.version} as the current version? It is copied as a new version; history is kept and the score is recalculated.`)) return;
    const pid = projectId; setBusy(true); setNote(null);
    let outcome;
    try { outcome = actionOutcome("select-version", await runStudioArticleAction(pid, articleId, "select-version", { versionId: v.id }), null); }
    catch (e) { outcome = actionOutcome("select-version", null, e); }
    if (projectRef.current !== pid) return;
    setBusy(false); setNote(outcome); onChanged();
  };

  if (!rows.length) return <Empty>No versions exist yet.</Empty>;
  const tones = { warning: "text-amber-200", danger: "text-rose-300", success: "text-emerald-200", info: "text-sky-200" };
  return (
    <div className="space-y-4">
      {note && <p className={`text-sm ${tones[note.tone] || ""}`}>{note.message}</p>}
      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full text-left text-xs">
          <thead className="text-white/40"><tr>{["Compare", "Version", "Source", "Score", "Date", "Change summary", ""].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>{rows.map((r) => {
            const raw = detail.versions.find((x) => x.id === r.id);
            return (
              <tr key={r.id} className="border-t border-white/5 align-top">
                <td className="px-2 py-2"><input type="checkbox" aria-label={`Compare ${r.label}`} checked={selected.includes(r.id)} onChange={() => setSelected((s) => toggleCompare(s, r.id))} /></td>
                <td className="px-2 py-2 text-white/80">{r.label}{r.isCurrent && <span className="ml-1"><StudioChip tone="success">current</StudioChip></span>}</td>
                <td className="px-2 py-2 text-white/70">{r.source}{r.optimization && <div className="text-[11px] text-white/40">{r.optimization}</div>}</td>
                <td className="px-2 py-2"><StudioChip tone={r.score.tone}>{r.score.text}</StudioChip></td>
                <td className="px-2 py-2 text-white/60">{r.date}</td>
                <td className="max-w-xs px-2 py-2 text-white/70">{r.summary}</td>
                <td className="px-2 py-2"><button type="button" className={btn} disabled={busy || !canUseVersion(raw, detail.article.availableActions)} onClick={() => useVersion(raw)}>Use this version</button></td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <div className={card}>
        <div className="mb-2 flex items-center gap-2"><GitCompare className="h-4 w-4 text-white/50" /><h3 className="text-sm font-semibold text-white">Compare</h3>
          <select className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-xs text-white" aria-label="Diff mode" value={mode} onChange={(e) => setMode(e.target.value)}><option value="words">Word diff</option><option value="lines">Line diff</option></select></div>
        {!pair && <p className="text-sm text-white/40">Tick two versions to see what changed between them.</p>}
        {cmp.loading && <p className="flex items-center gap-2 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Comparing...</p>}
        {cmp.error && cmp.key === pairKey && <p className="text-sm text-rose-300">{cmp.error}</p>}
        {cmp.result && cmp.key === pairKey && (
          <div>
            <p className="text-xs text-white/50">{diffSummary(cmp.result)}{cmp.result.scoreDelta != null ? ` · score change ${cmp.result.scoreDelta > 0 ? "+" : ""}${cmp.result.scoreDelta}` : ""}</p>
            <div className="mt-2 max-h-96 overflow-auto rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs leading-relaxed">
              {mode === "words"
                ? diffSegments(cmp.result, "words").map((s) => <span key={s.key} className={`${s.className} rounded-sm px-0.5`}>{s.text}{" "}</span>)
                : diffSegments(cmp.result, "lines").map((s) => <div key={s.key} className={`${s.className} whitespace-pre-wrap`}><span className="select-none pr-2 text-white/30">{s.marker}</span>{s.text || " "}</div>)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function LinksTab({ links }) {
  const rows = internalLinkRows(links);
  if (!rows.length) return <Empty>No internal links are recorded for this article.</Empty>;
  return (
    <div className="overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full text-left text-xs"><thead className="text-white/40"><tr>{["Anchor", "Target", "Status"].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.key} className="border-t border-white/5"><td className="px-2 py-2 text-white/80">{r.anchor}</td><td className="break-all px-2 py-2 text-white/70">{r.target}</td><td className="px-2 py-2"><StudioChip tone={r.tone}>{r.broken ? `broken (${r.status})` : r.status}</StudioChip></td></tr>)}</tbody></table>
    </div>
  );
}

function PublishingTab({ publishing }) {
  const p = publishingView(publishing);
  const url = p.url ? safeUrl(p.url) : null;
  return (
    <div className="space-y-4">
      <div className={`${card} grid gap-3 text-sm sm:grid-cols-2`}>
        <div><div className="text-[11px] uppercase text-white/40">Status</div><StudioChip tone={p.status.tone}>{p.status.label}</StudioChip></div>
        <div><div className="text-[11px] uppercase text-white/40">CMS</div><span className="text-white/80">{p.cms}</span></div>
        <div className="sm:col-span-2"><div className="text-[11px] uppercase text-white/40">Connection</div><span className="text-white/80">{p.connection}</span>{p.connectionError && <p className="text-xs text-rose-300">{p.connectionError}</p>}</div>
        <div><div className="text-[11px] uppercase text-white/40">Published URL</div>{url && /^https?:/i.test(url) ? <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-sky-300 hover:underline">{url}</a> : <span className="text-white/50">—</span>}</div>
        <div><div className="text-[11px] uppercase text-white/40">CMS post id</div><span className="text-white/80">{p.cmsPostId}</span></div>
        <div><div className="text-[11px] uppercase text-white/40">Last record</div><span className="text-white/80">{p.date}</span></div>
      </div>
      <div className={card}>
        <h3 className="mb-2 text-sm font-semibold text-white">Publishing log</h3>
        {p.empty ? <p className="text-sm text-white/40">{p.empty}</p> : (
          <table className="w-full text-left text-xs"><thead className="text-white/40"><tr>{["Date", "Action", "Status", "CMS id", "Attempt", "Error"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
            <tbody>{p.records.map((r) => <tr key={r.id} className="border-t border-white/5"><td className="px-2 py-1.5 text-white/60">{r.date}</td><td className="px-2 py-1.5">{r.action}</td><td className="px-2 py-1.5"><StudioChip tone={r.tone}>{r.status}</StudioChip></td><td className="px-2 py-1.5">{r.cmsPostId}</td><td className="px-2 py-1.5">{r.attempt}</td><td className="px-2 py-1.5 text-rose-300">{r.error || ""}</td></tr>)}</tbody></table>
        )}
      </div>
    </div>
  );
}
