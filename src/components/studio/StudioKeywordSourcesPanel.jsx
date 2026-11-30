import { useEffect, useRef, useState } from "react";
import { Layers, ChevronRight, ChevronDown, AlertTriangle, Loader2, Search, Sparkles } from "lucide-react";
import { KEYWORD_SOURCES, keywordSourceCards, sourceShares, describeCollection, keywordSourceLabel } from "../../lib/studioOverviewModel.js";
import { fetchKeywordSources } from "../../lib/studioApi.js";

// One colour per source, used for the cards, the share bar and the keyword chips so they read as one system.
const STYLE = {
  project: { dot: "bg-emerald-400", chip: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300", short: "Search Console" },
  topic: { dot: "bg-sky-400", chip: "border-sky-500/30 bg-sky-500/10 text-sky-300", short: "Topic" },
  ubersuggest: { dot: "bg-violet-400", chip: "border-violet-500/30 bg-violet-500/10 text-violet-300", short: "Ubersuggest" },
  autocomplete: { dot: "bg-amber-400", chip: "border-amber-500/30 bg-amber-500/10 text-amber-300", short: "Autocomplete" },
};
const PAGE = 40;

const STATE_TEXT = { ok: null, partial: "Unavailable for some topics", unavailable: "Unavailable, continued without it", pending: "Not collected yet" };

function SourceCard({ card }) {
  const s = STYLE[card.key];
  const warn = card.state === "partial" || card.state === "unavailable";
  return (
    <li className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5">
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${s.dot}`} aria-hidden="true" />
        <span className="text-xs font-semibold text-white/80">{card.label}</span>
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-white">{card.count.toLocaleString("en-US")}</div>
      <p className={`mt-1 text-[11px] leading-snug ${warn ? "text-amber-300" : "text-white/40"}`}>{STATE_TEXT[card.state] || card.hint}</p>
    </li>
  );
}

function ShareBar({ perSource }) {
  const shares = sourceShares(perSource).filter((p) => p.percent > 0);
  if (!shares.length) return <div className="h-1.5 rounded-full bg-white/10" aria-hidden="true" />;
  return (
    <div className="flex h-1.5 overflow-hidden rounded-full bg-white/10" role="img" aria-label={shares.map((p) => `${keywordSourceLabel(p.key)} ${p.count}`).join(", ")}>
      {shares.map((p) => <span key={p.key} className={STYLE[p.key].dot} style={{ width: `${p.percent}%` }} title={`${keywordSourceLabel(p.key)}: ${p.count}`} />)}
    </div>
  );
}

function sourceTitle(sources) {
  return sources.map((s) => {
    const extra = s.category ? ` (${s.category} › ${s.modifier})` : s.data?.impressions != null ? ` (${s.data.impressions} impressions)` : s.role ? ` (${s.role})` : "";
    return `${keywordSourceLabel(s.source)}: ${s.original}${extra}`;
  }).join("\n");
}

function KeywordList({ detail }) {
  const [shown, setShown] = useState(PAGE);
  const list = detail.keywords || [];
  if (!list.length) return <p className="px-1 py-3 text-xs text-white/40">No keywords were collected for this topic.</p>;
  return (
    <div>
      <ul className="divide-y divide-white/5 rounded-lg border border-white/10 bg-black/10">
        {list.slice(0, shown).map((k, i) => {
          const names = [...new Set(k.sources.map((s) => s.source))];
          return (
            <li key={`${k.keyword}-${i}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2" title={sourceTitle(k.sources)}>
              <span className="min-w-0 break-words text-[13px] text-white/80">{k.keyword}</span>
              <span className="flex shrink-0 flex-wrap gap-1">
                {names.map((n) => (
                  <span key={n} className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${STYLE[n]?.chip || "border-white/10 text-white/50"}`}>{STYLE[n]?.short || n}</span>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
      {list.length > shown && (
        <button type="button" onClick={() => setShown((n) => n + PAGE)} className="mt-2 text-xs font-semibold text-brand-300 hover:underline">
          Show more ({list.length - shown} left)
        </button>
      )}
    </div>
  );
}

function TopicRow({ entry, open, onToggle, detail }) {
  const info = describeCollection(entry);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <li className="rounded-xl border border-white/10 bg-white/[0.02]">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-3 p-3.5 text-left transition hover:bg-white/[0.03]">
        <Chevron className="mt-0.5 h-4 w-4 shrink-0 text-white/40" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="truncate text-sm font-semibold text-white">{entry.topicName || `Topic #${entry.topicId}`}</span>
            <span className="text-xs tabular-nums text-white/50">{info.text}</span>
          </span>
          <span className="mt-2 block"><ShareBar perSource={entry.perSource} /></span>
          {info.degraded && (
            <span className="mt-2 flex items-start gap-1.5 text-[11px] text-amber-300">
              <AlertTriangle className="mt-px h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{info.unavailable.join(" and ")} unavailable; the collection was finalized without {info.unavailable.length > 1 ? "them" : "it"}.</span>
            </span>
          )}
        </span>
      </button>
      {open && (
        <div className="border-t border-white/5 px-3.5 pb-3.5 pt-3">
          {detail?.status === "loading" && <p className="flex items-center gap-2 text-xs text-white/50"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading keywords…</p>}
          {detail?.status === "error" && <p role="alert" className="text-xs text-rose-300">Could not load the keywords: {detail.error}</p>}
          {detail?.status === "ready" && <KeywordList detail={detail.data} />}
        </div>
      )}
    </li>
  );
}

/** Keywords retrieved for each topic from every source, combined and deduplicated before the writing step. */
export default function StudioKeywordSourcesPanel({ summary, projectId, collecting = false, loadDetail = fetchKeywordSources }) {
  const cards = keywordSourceCards(summary);
  const recent = summary?.recent || [];
  const [openId, setOpenId] = useState(null);
  const [details, setDetails] = useState({}); // topicId -> { status, data, error }
  const controllers = useRef(new Map()); // one request per topic, so opening another topic never cancels (and strands) a pending one

  const abortAll = () => { controllers.current.forEach((c) => c.abort()); controllers.current.clear(); };
  useEffect(() => { abortAll(); setOpenId(null); setDetails({}); }, [projectId]);
  useEffect(() => abortAll, []);

  const toggle = (topicId) => {
    if (openId === topicId) { setOpenId(null); return; }
    setOpenId(topicId);
    if (details[topicId]?.status === "ready" || details[topicId]?.status === "loading") return;
    const ctl = new AbortController();
    controllers.current.set(topicId, ctl);
    setDetails((d) => ({ ...d, [topicId]: { status: "loading" } }));
    loadDetail(projectId, topicId, { signal: ctl.signal })
      .then((data) => { if (!ctl.signal.aborted) setDetails((d) => ({ ...d, [topicId]: { status: "ready", data } })); })
      .catch((e) => { if (!ctl.signal.aborted) setDetails((d) => ({ ...d, [topicId]: { status: "error", error: e?.message || "Request failed" } })); })
      .finally(() => { if (controllers.current.get(topicId) === ctl) controllers.current.delete(topicId); });
  };

  const total = Number(summary?.total) || 0;
  return (
    <section className="rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5" aria-labelledby="ks-title">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300"><Layers className="h-[18px] w-[18px]" aria-hidden="true" /></span>
          <div>
            <h2 id="ks-title" className="text-sm font-semibold text-white">Keyword sources</h2>
            <p className="text-xs text-white/45">Existing keywords, Ubersuggest and Google Autocomplete are combined and deduplicated before any writing starts</p>
          </div>
        </div>
        {total > 0 && (
          <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-semibold text-white/70">
            {total.toLocaleString("en-US")} unique · {summary.topics} topic{summary.topics === 1 ? "" : "s"}
          </span>
        )}
      </header>

      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Keywords per source">
        {cards.map((c) => <SourceCard key={c.key} card={c} />)}
      </ul>

      {recent.length === 0 ? (
        <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-dashed border-white/10 py-8 text-center">
          {collecting ? <Loader2 className="mb-2 h-5 w-5 animate-spin text-violet-300" aria-hidden="true" /> : <Sparkles className="mb-2 h-5 w-5 text-white/20" aria-hidden="true" />}
          <p className="text-sm text-white/50">{collecting ? "Collecting keywords…" : "Keywords appear here once topics have been researched"}</p>
          <p className="mt-0.5 max-w-md text-xs text-white/30">Each topic's keyword set is collected from every source and finalized before its article prompt is written.</p>
        </div>
      ) : (
        <div className="mt-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-white/40"><Search className="h-3 w-3" aria-hidden="true" /> Latest topics</h3>
          <ul className="space-y-2.5">
            {recent.map((entry) => <TopicRow key={entry.topicId} entry={entry} open={openId === entry.topicId} onToggle={() => toggle(entry.topicId)} detail={details[entry.topicId]} />)}
          </ul>
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/35">
            {KEYWORD_SOURCES.map((s) => <span key={s.key} className="inline-flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${STYLE[s.key].dot}`} aria-hidden="true" />{s.label}</span>)}
          </p>
        </div>
      )}
    </section>
  );
}
