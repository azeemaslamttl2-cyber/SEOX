import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { X, Loader2, RefreshCw, Copy, Check, Pencil, RotateCcw, GitCompare, FileText, ExternalLink } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import {
  fetchStudioPrompts, fetchStudioPrompt, saveStudioPromptVersion, approveStudioPrompt, regenerateStudioPrompt,
  compareStudioPrompts, generateStudioArticle,
} from "../../lib/studioApi.js";
import {
  STATUS_OPTIONS, promptStatusChip, versionLabel, mainTopicName, supportingTopicName, articleCell, mainTopicOptions, filterPrompts,
  sortPrompts, promptForTopicParam, promptActions, generateArticleOutcome, structuredSections, seoSummary, diffSegments, diffSummary,
  defaultComparePair, canCompareSelection, promptsEmptyState, PREREQUISITES,
} from "../../lib/studioPromptsModel.js";
import StudioChip from "../../components/studio/StudioChip.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../../components/Pager.jsx";

const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";
const input = "rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white placeholder:text-white/30 focus:border-sky-400/50 focus:outline-none";
const box = "rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-white/50";
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString() : "—");
const Chip = ({ status }) => { const c = promptStatusChip(status); return <StudioChip tone={c.tone}>{c.label}</StudioChip>; };

export default function ArticlePrompts() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const seq = useRef(0);
  const [params, setParams] = useSearchParams();
  const topicParam = params.get("topic");

  const [prompts, setPrompts] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [filters, setFilters] = useState({ search: "", status: "all", mainTopic: "all" });
  const [sort, setSort] = useState({ key: "created", dir: "desc" });
  const [openId, setOpenId] = useState(null);
  const handledTopic = useRef(null);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!projectId) return;
    setLoading(true); setError(null);
    try {
      const res = await fetchStudioPrompts(projectId);
      if (mine === seq.current) setPrompts(res.prompts || []);
    } catch (e) {
      if (mine === seq.current) setError(e.message || "Could not load prompts");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setPrompts(null); setOpenId(null); handledTopic.current = null;
    load();
    return () => { seq.current += 1; };
  }, [load]);

  // ?topic=<id> opens that topic's prompt once the list is loaded.
  useEffect(() => {
    if (!prompts || !topicParam || handledTopic.current === `${projectId}:${topicParam}`) return;
    handledTopic.current = `${projectId}:${topicParam}`;
    const hit = promptForTopicParam(prompts, topicParam);
    if (hit) setOpenId(hit.id);
  }, [prompts, topicParam, projectId]);

  const closeDrawer = () => {
    setOpenId(null);
    if (topicParam) { const next = new URLSearchParams(params); next.delete("topic"); setParams(next, { replace: true }); }
  };

  const visible = useMemo(() => sortPrompts(filterPrompts(prompts, filters), sort.key, sort.dir), [prompts, filters, sort]);
  const { rows: pageRows, pagerProps } = usePagedList(visible, { resetKey: JSON.stringify([filters, sort, projectId]) });
  const mains = useMemo(() => mainTopicOptions(prompts), [prompts]);
  const state = promptsEmptyState({ projectId, loading, error, prompts, visibleCount: visible.length });
  const sortBy = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: key === "created" || key === "version" ? "desc" : "asc" }));
  const arrow = (k) => (sort.key === k ? (sort.dir === "asc" ? " ↑" : " ↓") : "");
  const unmatchedTopic = topicParam && prompts && !promptForTopicParam(prompts, topicParam);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Article Prompts</h1>
          <p className="text-sm text-white/50">{project?.name || project?.domain || "No project selected"}{prompts ? ` · ${prompts.length} prompt(s)` : ""}</p>
        </div>
        <button type="button" className={btn} onClick={load} disabled={!projectId || loading}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
      </div>

      {unmatchedTopic && <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">No prompt exists yet for the requested topic. {PREREQUISITES}</div>}

      {state === "no-project" && <div className={box}>Select a project to see its article prompts.</div>}
      {state === "loading" && <div className={`${box} flex items-center justify-center gap-2`}><Loader2 className="h-4 w-4 animate-spin" /> Loading prompts...</div>}
      {state === "error" && <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">Could not load prompts: {error} <button type="button" className={`${btn} ml-3`} onClick={load}>Try again</button></div>}
      {state === "no-prompts" && <div className={box}>No article prompts yet. {PREREQUISITES}</div>}

      {prompts && prompts.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input className={`${input} w-64`} placeholder="Search title, topic or keyword" value={filters.search} onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} />
            <select className={input} aria-label="Approval status" value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}>
              {STATUS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className={input} aria-label="Main topic" value={filters.mainTopic} onChange={(e) => setFilters((f) => ({ ...f, mainTopic: e.target.value }))}>
              <option value="all">All main topics</option>
              {mains.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {state === "no-match" ? <div className={box}>No prompts match the current filters.</div> : (
            <div className="overflow-x-auto rounded-2xl border border-white/10 bg-white/[0.02]">
              <table className="w-full min-w-[1100px] text-left text-sm">
                <thead className="border-b border-white/10 text-[11px] uppercase tracking-wide text-white/40">
                  <tr>
                    <th className="cursor-pointer px-3 py-2" onClick={() => sortBy("title")}>Prompt title{arrow("title")}</th>
                    <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("main")}>Main topic{arrow("main")}</th>
                    <th className="px-2 py-2">Supporting topic</th>
                    <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("keyword")}>Primary keyword{arrow("keyword")}</th>
                    <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("created")}>Created{arrow("created")}</th>
                    <th className="cursor-pointer px-2 py-2" onClick={() => sortBy("version")}>Version{arrow("version")}</th>
                    <th className="px-2 py-2">Approval</th>
                    <th className="px-2 py-2">Article</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {pageRows.map((p) => {
                    const art = articleCell(p);
                    return (
                      <tr key={p.id} className="align-top hover:bg-white/[0.03]">
                        <td className="max-w-[280px] px-3 py-2"><button type="button" className="text-left font-medium text-white hover:text-sky-300" onClick={() => setOpenId(p.id)}>{p.title || p.topic?.name || `Prompt ${p.id}`}</button></td>
                        <td className="px-2 py-2 text-white/70">{mainTopicName(p) || "—"}</td>
                        <td className="px-2 py-2 text-white/60">{supportingTopicName(p) || "—"}</td>
                        <td className="px-2 py-2 text-white/80">{p.primaryKeyword || "—"}</td>
                        <td className="px-2 py-2 text-white/60">{fmtDate(p.createdAt)}</td>
                        <td className="px-2 py-2 text-white/70">{versionLabel(p)}{p.versionCount > 1 ? <span className="ml-1 text-xs text-white/40">of {p.versionCount}</span> : null}</td>
                        <td className="px-2 py-2"><Chip status={p.status} /></td>
                        <td className="px-2 py-2">{art.link ? <Link to={art.link} className="text-sky-300 hover:underline">{art.label} →</Link> : <span className="text-white/40">{art.label}</span>}</td>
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

      {openId != null && <PromptDrawer key={`${projectId}`} projectId={projectId} projectRef={projectRef} promptId={openId} onSelect={setOpenId} onClose={closeDrawer} onChanged={load} />}
    </div>
  );
}

function PromptDrawer({ projectId, projectRef, promptId, onSelect, onClose, onChanged }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [compare, setCompare] = useState(null);
  const seq = useRef(0);

  const loadDetail = useCallback(async (id) => {
    const mine = ++seq.current;
    setLoading(true); setError(null);
    try {
      const res = await fetchStudioPrompt(projectId, id);
      if (mine === seq.current && projectRef.current === projectId) setDetail(res);
    } catch (e) {
      if (mine === seq.current) setError(e.message || "Could not load prompt");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId, projectRef]);

  useEffect(() => {
    setDetail(null); setEditing(false); setCompare(null); setMsg(null);
    loadDetail(promptId);
    return () => { seq.current += 1; };
  }, [promptId, loadDetail]);

  const prompt = detail?.prompt || null;
  const versions = detail?.versions || [];
  const latestId = versions.length ? [...versions].sort((a, b) => b.version - a.version)[0].id : null;
  const view = prompt ? { ...prompt, article: detail.article, versionCount: versions.length } : null;
  const act = promptActions(view, { latestId, busy: !!busy, editing });

  const run = async (key, fn, onOk, onFail) => {
    const pid = projectId;
    setBusy(key); setMsg(null);
    try {
      const res = await fn();
      if (projectRef.current !== pid) return;
      await onOk?.(res);
    } catch (e) {
      if (projectRef.current === pid) { if (onFail) onFail(e); else setMsg({ tone: "danger", text: e.errors?.join("; ") || e.message || "Action failed" }); }
    } finally {
      if (projectRef.current === pid) setBusy(null);
    }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt.promptText); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { setMsg({ tone: "warning", text: "Copy failed; select the text and copy it manually." }); }
  };
  const close = () => { if (editing && draft !== prompt.promptText && !window.confirm("Discard your unsaved edits?")) return; onClose(); };
  const startEdit = () => { setDraft(prompt.promptText); setEditing(true); setCompare(null); };
  const cancelEdit = () => { if (draft !== prompt.promptText && !window.confirm("Discard your unsaved edits?")) return; setEditing(false); };
  const save = () => run("save", () => saveStudioPromptVersion(projectId, prompt.id, draft), async (res) => {
    setEditing(false); setMsg({ tone: "success", text: `Saved as new version v${res.version}. The previous version is kept.` });
    onChanged(); onSelect(res.id); if (res.id === prompt.id) loadDetail(res.id);
  });
  const approve = () => run("approve", () => approveStudioPrompt(projectId, prompt.id), async () => { setMsg({ tone: "success", text: "Prompt approved." }); onChanged(); await loadDetail(prompt.id); });
  const regenerate = () => {
    if (!window.confirm("Regenerate this prompt? A new AI version is queued; your current versions are kept.")) return;
    run("regen", () => regenerateStudioPrompt(projectId, prompt.topicId), () => setMsg({ tone: "info", text: "Regeneration queued. A new version appears here when the job finishes; use Refresh in a moment." }));
  };
  const generate = () => run("gen", () => generateStudioArticle(projectId, prompt.id), async () => {
    const o = generateArticleOutcome(null); setMsg({ tone: o.tone, text: o.message }); onChanged(); await loadDetail(prompt.id);
  }, async (e) => {
    const o = generateArticleOutcome(e); setMsg({ tone: o.tone, text: o.message });
    if (e.status === 409) { onChanged(); loadDetail(prompt.id); }
  });
  const openCompare = () => { const pair = defaultComparePair(versions); setCompare({ a: pair?.a ?? "", b: pair?.b ?? "", mode: "words", result: null, loading: false, error: null }); };
  const runCompare = () => {
    const { a, b } = compare;
    setCompare((c) => ({ ...c, loading: true, error: null, result: null }));
    const pid = projectId;
    compareStudioPrompts(projectId, Number(a), Number(b))
      .then((r) => { if (projectRef.current === pid) setCompare((c) => (c && c.a === a && c.b === b ? { ...c, loading: false, result: r } : c)); })
      .catch((e) => { if (projectRef.current === pid) setCompare((c) => (c ? { ...c, loading: false, error: e.message || "Compare failed" } : c)); });
  };

  const tones = { danger: "border-rose-500/30 bg-rose-500/10 text-rose-200", success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200", warning: "border-amber-500/30 bg-amber-500/10 text-amber-200", info: "border-sky-500/30 bg-sky-500/10 text-sky-200" };
  const seo = prompt ? seoSummary(prompt.structured) : null;
  const art = view ? articleCell(view) : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onClick={close}>
      <aside className="h-full w-full max-w-3xl overflow-y-auto border-l border-white/10 bg-[#0b0d12] p-5 shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Prompt detail">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">{prompt?.title || "Prompt"}</h2>
            {prompt && <p className="mt-0.5 text-xs text-white/50">{versionLabel(prompt)} · created {fmtDate(prompt.createdAt)}{prompt.approvedAt ? ` · approved ${fmtDate(prompt.approvedAt)}` : ""}</p>}
          </div>
          <button type="button" className={btn} onClick={close} aria-label="Close"><X className="h-3.5 w-3.5" /></button>
        </div>

        {loading && !prompt && <div className="mt-6 flex items-center gap-2 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading prompt...</div>}
        {error && <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">{error} <button type="button" className={`${btn} ml-2`} onClick={() => loadDetail(promptId)}>Try again</button></div>}

        {prompt && (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Chip status={prompt.status} />
              {versions.length > 1 && (
                <select className={input} aria-label="Version" value={prompt.id} disabled={!!busy || editing} onChange={(e) => onSelect(Number(e.target.value))}>
                  {versions.map((v) => <option key={v.id} value={v.id}>{versionLabel(v)} · {promptStatusChip(v.status).label}</option>)}
                </select>
              )}
              {art.link ? <Link to={art.link} className="inline-flex items-center gap-1 text-xs text-sky-300 hover:underline"><ExternalLink className="h-3 w-3" /> Open associated article ({art.label})</Link> : <span className="text-xs text-white/40">No article yet</span>}
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className={btn} disabled={!act.canEdit} onClick={startEdit}><Pencil className="h-3.5 w-3.5" /> Edit Prompt</button>
              <button type="button" className={btn} disabled={!act.canApprove} onClick={approve}>{busy === "approve" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve</button>
              <button type="button" className={btn} disabled={!act.canRegenerate} onClick={regenerate}>{busy === "regen" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} Regenerate</button>
              <button type="button" className={btn} disabled={!act.canCompare} onClick={openCompare} title={versions.length < 2 ? "Needs at least two versions" : undefined}><GitCompare className="h-3.5 w-3.5" /> Compare Versions</button>
              <button type="button" className={btn} disabled={!act.canGenerate} onClick={generate}>{busy === "gen" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />} Generate Article</button>
              {act.canOpenArticle && art.link && <Link to={art.link} className={btn}><ExternalLink className="h-3.5 w-3.5" /> Open Article</Link>}
            </div>
            {act.reason && <p className="mt-2 text-xs text-white/40">{act.reason}</p>}
            {msg && <div className={`mt-3 rounded-xl border p-3 text-sm ${tones[msg.tone] || tones.info}`}>{msg.text}</div>}

            {compare && (
              <section className="mt-4 rounded-xl border border-white/10 bg-white/[0.02] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xs font-semibold text-white">Compare versions</h3>
                  {["a", "b"].map((k) => (
                    <select key={k} className={input} aria-label={k === "a" ? "From version" : "To version"} value={compare[k]} onChange={(e) => setCompare((c) => ({ ...c, [k]: e.target.value, result: null }))}>
                      <option value="">{k === "a" ? "From..." : "To..."}</option>
                      {versions.map((v) => <option key={v.id} value={v.id}>{versionLabel(v)}</option>)}
                    </select>
                  ))}
                  <button type="button" className={btn} disabled={!canCompareSelection(compare.a, compare.b) || compare.loading} onClick={runCompare}>{compare.loading ? "Comparing..." : "Compare"}</button>
                  <select className={input} aria-label="Diff mode" value={compare.mode} onChange={(e) => setCompare((c) => ({ ...c, mode: e.target.value }))}><option value="words">Word diff</option><option value="lines">Line diff</option></select>
                  <button type="button" className={`${btn} ml-auto`} onClick={() => setCompare(null)} aria-label="Close compare"><X className="h-3.5 w-3.5" /></button>
                </div>
                {compare.error && <p className="mt-2 text-sm text-rose-300">{compare.error}</p>}
                {compare.result && (
                  <div className="mt-3">
                    <p className="text-xs text-white/50">{diffSummary(compare.result)}</p>
                    <div className="mt-2 max-h-96 overflow-auto rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs leading-relaxed">
                      {compare.mode === "words"
                        ? diffSegments(compare.result, "words").map((s) => <span key={s.key} className={`${s.className} rounded-sm px-0.5`}>{s.text}{" "}</span>)
                        : diffSegments(compare.result, "lines").map((s) => <div key={s.key} className={`${s.className} whitespace-pre-wrap`}><span className="select-none pr-2 text-white/30">{s.marker}</span>{s.text || " "}</div>)}
                    </div>
                  </div>
                )}
              </section>
            )}

            {seo && (seo.title || seo.meta || seo.slug) && (
              <dl className="mt-4 space-y-1 rounded-xl border border-white/10 bg-white/[0.02] p-3 text-sm">
                <div><dt className="inline text-[11px] uppercase text-white/40">SEO title </dt><dd className="inline text-white/80">{seo.title || "—"}</dd></div>
                <div><dt className="inline text-[11px] uppercase text-white/40">Meta </dt><dd className="inline text-white/80">{seo.meta || "—"}</dd></div>
                <div><dt className="inline text-[11px] uppercase text-white/40">Slug </dt><dd className="inline font-mono text-white/80">{seo.slug || "—"}</dd></div>
              </dl>
            )}

            <section className="mt-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white">{editing ? "Editing prompt text" : "Complete prompt text"}</h3>
                {!editing && <button type="button" className={btn} onClick={copy}>{copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? "Copied" : "Copy"}</button>}
              </div>
              {editing ? (
                <>
                  <textarea className="mt-2 h-96 w-full rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs text-white focus:border-sky-400/50 focus:outline-none" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Prompt text" />
                  <p className="mt-1 text-xs text-white/40">Saving creates version v{(versions.reduce((m, v) => Math.max(m, v.version), 0)) + 1}; the existing version is not modified. The prompt must keep the mandatory quality rules.</p>
                  <div className="mt-2 flex gap-2">
                    <button type="button" className={btn} disabled={!!busy || !draft.trim() || draft === prompt.promptText} onClick={save}>{busy === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Save as new version</button>
                    <button type="button" className={btn} disabled={!!busy} onClick={cancelEdit}>Cancel</button>
                  </div>
                </>
              ) : (
                <pre className="mt-2 max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs text-white/80">{prompt.promptText}</pre>
              )}
            </section>

            <section className="mt-5 space-y-3">
              <h3 className="text-xs font-semibold text-white">Structured sections</h3>
              {structuredSections(prompt.structured).map((s) => (
                <details key={s.key} className="rounded-xl border border-white/10 bg-white/[0.02] p-3" open={s.letter === "B"}>
                  <summary className="cursor-pointer text-sm font-medium text-white/80">{s.letter}. {s.title}</summary>
                  {s.rows.length === 0 ? <p className="mt-2 text-xs text-white/40">Not provided in this version.</p> : (
                    <dl className="mt-2 space-y-2">
                      {s.rows.map((r, i) => (
                        <div key={i}>{r.label && <dt className="text-[11px] uppercase tracking-wide text-white/40">{r.label}</dt>}<dd className="whitespace-pre-wrap break-words text-sm text-white/70">{r.text}</dd></div>
                      ))}
                    </dl>
                  )}
                </details>
              ))}
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
