import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { fetchSemantic, retrySemantic } from "../../lib/studioApi.js";
import {
  SEMANTIC_TOOLS, orderTools, statusChip, sourceBadge, canRetryTool, retryableTools,
  panelNotice, summarizeResult, isCurrentResponse, NO_KEY_TEXT,
} from "../../lib/studioSemanticModel.js";
import StudioChip from "./StudioChip.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../Pager.jsx";

const NOTICE_CLASS = { error: "text-rose-300", blocked: "text-white/60", awaiting: "text-amber-300" };
const LABELS = Object.fromEntries(SEMANTIC_TOOLS.map((t) => [t.tool, t.label]));
const th = "px-2 py-1.5 font-medium";

function formatTime(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString();
}

function Tags({ items }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((x, i) => <span key={i} className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-xs text-white/80">{x}</span>)}
    </div>
  );
}

function Table({ head, rows }) {
  const { rows: pageRows, pagerProps } = usePagedList(rows, { resetKey: String(rows.length) });
  return (
    <div>
      <div className="max-h-72 overflow-auto rounded-xl border border-white/10">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-[#10131a] text-white/40"><tr>{head.map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>{pageRows.map((r, i) => <tr key={i} className="border-t border-white/5">{r.map((c, j) => <td key={j} className="px-2 py-1.5 text-white/75">{c ?? "—"}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <Pager {...pagerProps} className="mt-2" />
    </div>
  );
}

function ResultView({ tool, data }) {
  const s = summarizeResult(tool, data);
  if (s.empty) return <p className="text-sm text-white/40">The result contains no data.</p>;
  switch (s.kind) {
    case "entities":
      return <Table head={["Entity", "Type", "Salience %"]} rows={s.rows.map((r) => [r.entity, r.type, r.salience])} />;
    case "groups":
      return (
        <div className="space-y-3">
          {s.groups.map((g, i) => (
            <div key={i}>
              <h5 className="mb-1 text-xs font-semibold text-white">{g.keyword || "—"}</h5>
              {g.entities.length ? <Tags items={g.entities} /> : <p className="text-xs text-white/40">No entities.</p>}
            </div>
          ))}
        </div>
      );
    case "ngrams":
      return (
        <div className="space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            {s.tables.map((t) => (
              <div key={t.label}>
                <h5 className="mb-1 text-xs font-semibold text-white">{t.label}</h5>
                {t.rows.length ? <Table head={["N-gram", "Count"]} rows={t.rows.map((r) => [r.ngram, r.count])} /> : <p className="text-xs text-white/40">None.</p>}
              </div>
            ))}
          </div>
          {s.unique.length > 0 && (<div><h5 className="mb-1 text-xs font-semibold text-white">Unique n-grams</h5><Tags items={s.unique} /></div>)}
        </div>
      );
    case "keywords":
      return <Table head={["Keyword", "Relevance", "Type", "Sentiment"]} rows={s.rows.map((r) => [r.keyword, r.relevance, r.type, r.sentiment])} />;
    case "categories":
      return (
        <div className="space-y-3">
          {s.categories.map((c) => (<div key={c.key}><h5 className="mb-1 text-xs font-semibold text-white">{c.label} ({c.terms.length})</h5><Tags items={c.terms} /></div>))}
        </div>
      );
    case "phrases":
      return <Tags items={s.items} />;
    default:
      return null;
  }
}

function ToolCard({ t, blocked, retrying, onRetry }) {
  const [open, setOpen] = useState(false);
  const chip = statusChip(t.status);
  const badge = sourceBadge(t.source);
  const time = formatTime(t.analyzedAt);
  const awaiting = t.status === "awaiting_config";
  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.02]">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex flex-1 items-center gap-2 text-left text-sm font-semibold text-white">
          {open ? <ChevronDown className="h-4 w-4 text-white/50" /> : <ChevronRight className="h-4 w-4 text-white/50" />}
          {LABELS[t.tool] || t.tool}
        </button>
        <StudioChip tone={chip.tone}>{chip.label}</StudioChip>
        {badge && <StudioChip tone={badge.tone}>{badge.label}</StudioChip>}
        {canRetryTool(t) && !blocked && (
          <button type="button" disabled={retrying} onClick={() => onRetry([t.tool])} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-xs text-white/80 hover:bg-white/5 disabled:opacity-40">
            {retrying ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}Retry
          </button>
        )}
      </div>
      {open && (
        <div className="space-y-3 border-t border-white/5 px-3 py-3">
          {(time || t.toolVersion) && (
            <p className="text-[11px] text-white/40">{time ? `Analyzed ${time}` : ""}{time && t.toolVersion ? " · " : ""}{t.toolVersion ? `version ${t.toolVersion}` : ""}</p>
          )}
          {blocked && t.status !== "done" && <p className="text-sm text-white/50">Blocked until competitor research is finished.</p>}
          {!blocked && t.status === "pending" && !t.error && <p className="text-sm text-white/50">Not run yet.</p>}
          {awaiting && <p className="text-sm text-amber-300">{NO_KEY_TEXT}. Add the API key in Settings &gt; AI Integrations, then retry.</p>}
          {t.status === "failed" && <p className="text-sm text-rose-300">Failed: {t.error || "unknown error"}</p>}
          {t.status === "done" && <ResultView tool={t.tool} data={t.result} />}
        </div>
      )}
    </section>
  );
}

export default function SemanticAnalysisPanel({ projectId, topicId, researchStatus, stageStatus }) {
  const [state, setState] = useState({ key: "", data: null, error: null, loading: false });
  const [action, setAction] = useState({ key: "", pending: [], error: null, queued: false });
  const seq = useRef(0);
  const key = `${projectId}:${topicId}`;
  const keyRef = useRef(key);
  keyRef.current = key;

  const load = useCallback((signal) => {
    const mine = ++seq.current;
    return fetchSemantic(projectId, topicId, { signal })
      .then((data) => { if (isCurrentResponse({ seq: mine, current: seq.current, key, currentKey: keyRef.current })) setState({ key, data, error: null, loading: false }); })
      .catch((e) => { if (e?.name !== "AbortError" && isCurrentResponse({ seq: mine, current: seq.current, key, currentKey: keyRef.current })) setState({ key, data: null, error: e.message || "Failed to load", loading: false }); });
  }, [projectId, topicId, key]);

  useEffect(() => {
    if (!projectId || !topicId) return undefined;
    const ctrl = new AbortController();
    setState({ key, data: null, error: null, loading: true });
    load(ctrl.signal);
    return () => { ctrl.abort(); };
  }, [projectId, topicId, stageStatus, key, load]);

  const retry = async (tools) => {
    const at = key;
    setAction({ key: at, pending: tools, error: null, queued: false });
    try {
      await retrySemantic(projectId, topicId, tools);
      if (keyRef.current !== at) return;
      setAction({ key: at, pending: [], error: null, queued: true });
      load();
    } catch (e) {
      if (keyRef.current !== at) return;
      setAction({ key: at, pending: [], error: e.message || "Retry failed", queued: false });
    }
  };

  const fresh = state.key === key;
  const loading = !fresh || state.loading;
  const data = fresh ? state.data : null;
  const tools = orderTools(data?.tools);
  const blocked = researchStatus != null && researchStatus !== "done" && researchStatus !== "ready";
  const notice = panelNotice({ loadError: fresh ? state.error : null, researchStatus: blocked ? researchStatus || "none" : null, tools: data ? tools : null });
  const act = action.key === key ? action : { pending: [], error: null, queued: false };
  const failed = retryableTools(tools, { blocked });
  const doneCount = tools.filter((t) => t.status === "done").length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {data && <StudioChip tone={statusChip(data.overall === "partial" ? "running" : data.overall).tone}>{data.overall === "partial" ? "partially done" : statusChip(data.overall).label}</StudioChip>}
        {data && <span className="text-xs text-white/50">{doneCount}/{tools.length} tools done</span>}
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-white/40" aria-label="Loading" />}
        {failed.length > 0 && (
          <button type="button" disabled={act.pending.length > 0} onClick={() => retry(failed)} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1 text-xs text-white/80 hover:bg-white/5 disabled:opacity-40">
            {act.pending.length > 0 ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}Re-run failed tools ({failed.length})
          </button>
        )}
      </div>
      {notice && <p className={`text-sm ${NOTICE_CLASS[notice.kind]}`}>{notice.message}</p>}
      {act.error && <p className="text-sm text-rose-300">{act.error}</p>}
      {act.queued && <p className="text-sm text-sky-300">Retry queued. Results refresh when the job finishes; reopen this tab to check.</p>}
      <div className="space-y-2">
        {tools.map((t) => <ToolCard key={t.tool} t={t} blocked={blocked} retrying={act.pending.includes(t.tool)} onRetry={retry} />)}
      </div>
    </div>
  );
}
