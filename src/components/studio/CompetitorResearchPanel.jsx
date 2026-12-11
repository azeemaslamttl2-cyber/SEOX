import { useEffect, useRef, useState } from "react";
import { Loader2, ChevronDown, ChevronRight } from "lucide-react";
import { fetchCompetitors } from "../../lib/studioApi.js";
import {
  pageStatusChip, safeHttpUrl, researchState, normalizeSummary, groupPages, isCurrentResponse,
} from "../../lib/studioCompetitorsModel.js";
import StudioChip from "./StudioChip.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../Pager.jsx";

const STATE_TONE = { awaiting: "warning", failed: "danger", error: "danger", ready: "success", running: "info", none: "neutral" };

function Block({ title, items }) {
  if (!items?.length) return null;
  return (
    <section>
      <h4 className="text-xs font-semibold text-white">{title}</h4>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-white/70">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </section>
  );
}

function PageRow({ p }) {
  const [open, setOpen] = useState(false);
  const chip = pageStatusChip(p.status);
  const href = safeHttpUrl(p.url);
  const headings = Array.isArray(p.headings) ? p.headings : [];
  return (
    <>
      <tr className="border-t border-white/5 align-top">
        <td className="px-2 py-2 text-white/70">{p.rank ?? "—"}</td>
        <td className="px-2 py-2 text-white/80">{p.domain || "—"}</td>
        <td className="max-w-[10rem] break-all px-2 py-2">
          {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-sky-300 hover:underline">{p.url}</a> : <span className="text-white/50">{p.url || "—"}</span>}
        </td>
        <td className="px-2 py-2 text-white/70">{p.title || "—"}</td>
        <td className="px-2 py-2 text-white/70">{p.wordCount || "—"}</td>
        <td className="px-2 py-2">
          <StudioChip tone={chip.tone}>{chip.label}</StudioChip>
          {p.error && <div className="mt-1 text-[11px] text-rose-300/80">{p.error}</div>}
        </td>
        <td className="px-2 py-2">
          {headings.length > 0 ? (
            <button type="button" aria-expanded={open} className="inline-flex items-center gap-1 text-xs text-white/60 hover:text-white" onClick={() => setOpen((o) => !o)}>
              {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}{headings.length}
            </button>
          ) : <span className="text-white/30">—</span>}
        </td>
      </tr>
      {open && (
        <tr className="bg-white/[0.02]">
          <td colSpan={7} className="px-4 py-2">
            <ul className="space-y-0.5 text-xs text-white/70">
              {headings.map((h, i) => <li key={i}><span className="mr-2 uppercase text-white/40">{h.tag || "h"}</span>{h.text}</li>)}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
}

export default function CompetitorResearchPanel({ projectId, topicId, stageStatus }) {
  const [state, setState] = useState({ key: "", data: null, error: null, loading: false });
  const seq = useRef(0);
  const key = `${projectId}:${topicId}`;
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    if (!projectId || !topicId) return undefined;
    const mine = ++seq.current;
    const ctrl = new AbortController();
    setState({ key, data: null, error: null, loading: true });
    fetchCompetitors(projectId, topicId, { signal: ctrl.signal })
      .then((data) => { if (isCurrentResponse({ seq: mine, current: seq.current, key, currentKey: keyRef.current })) setState({ key, data, error: null, loading: false }); })
      .catch((e) => { if (e?.name !== "AbortError" && isCurrentResponse({ seq: mine, current: seq.current, key, currentKey: keyRef.current })) setState({ key, data: null, error: e.message || "Failed to load", loading: false }); });
    return () => { ctrl.abort(); };
  }, [projectId, topicId, stageStatus, key]);

  // Never render a response that belongs to a different topic/project.
  const fresh = state.key === key;
  const data = fresh ? state.data : null;
  const loading = !fresh || state.loading;
  const research = data?.research || null;
  const { pages, counts } = groupPages(data?.pages);
  const st = researchState({ stageStatus, research, pages, loadError: fresh ? state.error : null });
  const { rows: pageRows, pagerProps } = usePagedList(pages, { resetKey: String(pages.length) });
  const summary = normalizeSummary(research?.summary);
  const gaps = Array.isArray(research?.gaps) ? research.gaps.filter((g) => typeof g === "string" && g.trim()) : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <StudioChip tone={STATE_TONE[st.kind]}>{st.kind === "awaiting" ? "awaiting configuration" : st.kind}</StudioChip>
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-white/40" aria-label="Loading" />}
      </div>
      {st.kind !== "ready" && st.kind !== "none" && <p className={`text-sm ${st.kind === "failed" || st.kind === "error" ? "text-rose-300" : "text-white/70"}`}>{st.message}</p>}
      {st.kind === "none" && !loading && <p className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-white/50">{st.message}</p>}

      {pages.length > 0 && (
        <section>
          <h4 className="text-xs font-semibold text-white">Competitor pages ({counts.fetched} fetched, {counts.skipped} skipped, {counts.failed} failed)</h4>
          <div className="mt-2 overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-left text-xs">
              <thead className="text-white/40"><tr>{["Rank", "Domain", "URL", "Title", "Words", "Status", "Headings"].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody>{pageRows.map((p) => <PageRow key={p.id} p={p} />)}</tbody>
            </table>
          </div>
          <Pager {...pagerProps} className="mt-2" />
        </section>
      )}

      {research?.status === "ready" && (
        <div className="space-y-3">
          <h4 className="text-xs font-semibold text-white">Research summary</h4>
          {summary.isBaseline && (
            <p role="status" className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-200">
              <strong>AI baseline — no competitor data observed.</strong> {summary.baselineNote} It is replaced automatically with real competitor research once a SERP provider or manual competitor URLs are available.
            </p>
          )}
          {!summary.hasAny && <p className="text-sm text-white/50">The summary contains no details.</p>}
          <Block title="Covered subtopics" items={summary.coveredSubtopics} />
          <Block title="Common structure" items={summary.commonStructure} />
          <Block title="FAQs" items={summary.faqs} />
          {summary.depth && (
            <section>
              <h4 className="text-xs font-semibold text-white">Depth benchmark</h4>
              <p className="mt-1 text-sm text-white/70">
                {summary.depth.level || "—"}{summary.depth.notes ? ` — ${summary.depth.notes}` : ""}
                {summary.depth.words ? ` (words min ${summary.depth.words.min}, median ${summary.depth.words.median}, max ${summary.depth.words.max} across ${summary.depth.words.pages} pages)` : ""}
              </p>
            </section>
          )}
          <Block title="Content gaps" items={gaps} />
          {!gaps.length && <p className="text-sm text-white/40">No content gaps recorded.</p>}
        </div>
      )}
    </div>
  );
}
