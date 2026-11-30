import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FolderOpen, Loader2 } from "lucide-react";
import RelevanceBadge from "../keywords/RelevanceBadge.jsx";
import Pager from "../Pager.jsx";
import { RANGE_OPTIONS, describeSyncState, formatLastSynced, formatMetric, lostStatusLabel } from "../../lib/keywordIntelUi.js";
import {
  bucketSummary, cardsFromCounts, emptyTabTitle, rangeSelection, rowDisplay, shouldShowModuleLinks,
} from "../../lib/keywordBucketModel.js";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const INPUT = "rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-xs text-white/80";

function RangeSelect({ range, from, to, onChange }) {
  const [customMode, setCustomMode] = useState(range === "custom");
  const [draft, setDraft] = useState({ from, to });
  const [hint, setHint] = useState("");
  useEffect(() => {
    if (range === "custom") {
      setCustomMode(true);
      setDraft({ from, to });
      setHint("");
    }
  }, [range, from, to]);
  const today = new Date().toISOString().slice(0, 10);
  const apply = (selection, nextDraft) => {
    const result = rangeSelection(selection, nextDraft, today);
    setCustomMode(result.customMode);
    setHint(result.customMode ? result.hint || "" : "");
    if (result.write) onChange(result.write);
  };
  const setDate = (key, value) => {
    const next = { ...draft, [key]: value };
    setDraft(next);
    apply("custom", next);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor="kb-range">Date range</label>
      <select id="kb-range" value={customMode ? "custom" : range} onChange={(event) => apply(event.target.value, draft)} className={INPUT}>
        {RANGE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value} className="bg-[#171a2b]">{option.label}</option>
        ))}
      </select>
      {customMode && (
        <>
          <input type="date" aria-label="From date" value={draft.from} max={draft.to || undefined} onChange={(e) => setDate("from", e.target.value)} className={INPUT} />
          <input type="date" aria-label="To date" value={draft.to} min={draft.from || undefined} onChange={(e) => setDate("to", e.target.value)} className={INPUT} />
          {hint && <span className="text-[11px] text-amber-300" role="status">{hint}</span>}
        </>
      )}
    </div>
  );
}

function Panel({ title, body, children }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03]">
        <FolderOpen className="h-7 w-7 text-white/20" />
      </div>
      <p className="mt-4 text-sm font-medium text-white/60">{title}</p>
      {body && <p className="mt-1 max-w-sm text-xs text-white/35">{body}</p>}
      {children}
    </div>
  );
}

const ACTION = "mt-5 inline-flex items-center gap-1.5 rounded-full border border-brand-500/30 bg-brand-500/10 px-4 py-2 text-xs font-semibold text-brand-300 transition-all hover:bg-brand-500/20";

function Skeleton() {
  return (
    <div className="space-y-3 px-6 py-5" role="status" aria-label="Loading keywords">
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-white/[0.05]" />)}
      </div>
      {[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-6 animate-pulse rounded bg-white/[0.04]" />)}
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="min-w-[88px]">
      <div className="text-[10px] uppercase tracking-wider text-white/35">{label}</div>
      <div className="text-sm font-semibold tabular-nums text-white/80">{Number(value).toLocaleString("en-US")}</div>
    </div>
  );
}

function KeywordRows({ tab, rows }) {
  const isLost = tab === "lost";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="bg-[#171a2b] text-[10px] uppercase tracking-wider text-white/40">
          <tr>
            <th scope="col" className="px-6 py-2 font-semibold">Keyword</th>
            {isLost && <th scope="col" className="px-3 py-2 font-semibold">Status</th>}
            <th scope="col" className="px-3 py-2 text-right font-semibold">{isLost ? "Prev. clicks" : "Clicks"}</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">{isLost ? "Prev. impressions" : "Impressions"}</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">{isLost ? "Prev. CTR" : "CTR"}</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">{isLost ? "Prev. position" : "Avg position"}</th>
            <th scope="col" className="px-3 py-2 font-semibold">Relevance</th>
            {tab === "new" && <th scope="col" className="hidden px-3 py-2 font-semibold lg:table-cell">First Observed</th>}
            {isLost && <th scope="col" className="hidden px-3 py-2 font-semibold lg:table-cell">Last observed</th>}
            <th scope="col" className="hidden px-6 py-2 font-semibold md:table-cell">Landing page</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const d = rowDisplay(tab, row);
            return (
              <tr key={row.keywordId ?? row.keyword} className="border-t border-white/5">
                <td className="px-6 py-2 text-white/80">{row.keyword}</td>
                {isLost && (
                  <td className="px-3 py-2 text-white/60">
                    {lostStatusLabel(d.status)}
                    {d.currentImpressions != null && <span className="block text-[10px] text-white/35">now {formatMetric("impressions", d.currentImpressions)} impr.</span>}
                  </td>
                )}
                <td className="px-3 py-2 text-right tabular-nums text-white/60">{formatMetric("clicks", d.clicks)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-white/60">{formatMetric("impressions", d.impressions)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-white/60">{formatMetric("ctr", d.ctr)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-white/60">{formatMetric("position", d.position)}</td>
                <td className="px-3 py-2"><RelevanceBadge category={row.relevanceCategory} overrideState={row.overrideState} score={row.relevanceScore} /></td>
                {tab === "new" && <td className="hidden px-3 py-2 text-white/50 lg:table-cell">{d.firstObserved || "-"}</td>}
                {isLost && <td className="hidden px-3 py-2 text-white/50 lg:table-cell">{d.lastObserved || "-"}</td>}
                <td className="hidden max-w-[220px] px-6 py-2 text-white/50 md:table-cell">
                  {d.landingPage ? <span className="block truncate" title={d.landingPage}>{d.landingPage}</span> : "-"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Three module cards, shown above the tabs on every tab. Counts come from the dashboard counts, never from displayed rows. */
export function KeywordModuleLinks({ gsc, tab, hasProject }) {
  const data = gsc.dashboard.status === "ready" ? gsc.dashboard.data : null;
  if (!shouldShowModuleLinks(data?.syncState, hasProject)) return null;
  const cards = cardsFromCounts(data?.counts, { range: gsc.range, from: gsc.from, to: gsc.to });
  return (
    <nav aria-label="Keyword modules" className="grid gap-3 border-b border-white/10 px-6 py-4 sm:grid-cols-3">
      {cards.map((c) => (
        <Link
          key={c.kind}
          to={c.href}
          aria-label={c.ariaLabel}
          className={`rounded-xl border px-4 py-3 transition-all hover:border-brand-500/40 hover:bg-white/[0.06] ${
            c.kind === tab ? "border-brand-500/40 bg-brand-500/10" : "border-white/10 bg-white/[0.03]"
          }`}
        >
          <div className="text-sm font-semibold text-white/85">{c.title}</div>
          <div className="mt-0.5 text-[11px] font-semibold text-brand-300">{c.cta}</div>
        </Link>
      ))}
    </nav>
  );
}

/** Search Console tabs of the Dashboard Keyword Bucket (range, cards, summary, paginated table, states). */
export default function KeywordBucketGscView({ gsc, tab }) {
  const { range, from, to, rangeReady, dashboard, list } = gsc;
  const data = dashboard.data;
  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-4">
      <RangeSelect range={range} from={from} to={to} onChange={gsc.setRange} />
      {dashboard.status === "ready" && data?.lastSyncedAt !== undefined && (
        <span className="text-[11px] text-white/35">Last synced {formatLastSynced(data.lastSyncedAt)}</span>
      )}
    </div>
  );

  if (!rangeReady) {
    return <>{header}<Panel title="Choose a start and end date" body="Pick both dates to load a custom range." /></>;
  }
  if (dashboard.status === "loading") return <>{header}<Skeleton /></>;
  if (dashboard.status === "error") {
    return (
      <>
        {header}
        <Panel title="Could not load keyword data" body={dashboard.error}>
          <button type="button" onClick={gsc.retryDashboard} className={ACTION}>Retry</button>
        </Panel>
      </>
    );
  }

  const state = describeSyncState(data?.syncState, { syncing: Boolean(data?.syncing), lastSyncedAt: data?.lastSyncedAt });
  if (data?.syncState !== "ready") {
    return (
      <>
        {header}
        <Panel title={state.title} body={state.body}>
          {(state.kind === "no_gsc" || state.kind === "no_property") && <Link to="/gsc" className={ACTION}>{state.kind === "no_property" ? "Open Search Console" : "Connect Search Console"}</Link>}
          {(state.kind === "syncing" || state.kind === "pending_classification") && (
            <Loader2 className="mt-4 h-4 w-4 animate-spin text-white/30" aria-hidden="true" />
          )}
        </Panel>
      </>
    );
  }

  const card = cardsFromCounts(data.counts, { range, from, to }).find((c) => c.kind === tab);
  const summary = bucketSummary(data);
  const rows = list?.rows || [];
  // The list's own total once loaded, the dashboard count while a page is loading (same server predicate).
  const total = Number(list?.total ?? card?.count) || 0;

  return (
    <>
      {header}
      <div className="mx-6 mt-4 flex flex-wrap gap-x-6 gap-y-3 rounded-xl border border-white/5 bg-white/[0.02] px-4 py-3" aria-label="Keyword summary">
        <Stat label="Total relevant" value={summary.totalRelevant} />
        <Stat label="Highly relevant" value={summary.highlyRelevant} />
        <Stat label="New" value={summary.new} />
        <Stat label="Low hanging" value={summary.lowHanging} />
        <Stat label="Lost" value={summary.lost} />
        <Stat label="Branded" value={summary.branded} />
        <Stat label="Non-branded" value={summary.nonBranded} />
        <Stat label={`Clicks (${summary.totalsLabel.toLowerCase()})`} value={summary.clicks} />
        <Stat label={`Impressions (${summary.totalsLabel.toLowerCase()})`} value={summary.impressions} />
      </div>

      <div className="mt-4">
        {list?.status === "error" ? (
          <Panel title="Could not load keywords" body={list.error}>
            <button type="button" onClick={gsc.retryList} className={ACTION}>Retry</button>
          </Panel>
        ) : !list || list.status === "loading" ? (
          <Skeleton />
        ) : rows.length === 0 ? (
          <Panel title={emptyTabTitle(tab)} body="Try a longer date range." />
        ) : (
          <KeywordRows tab={tab} rows={rows} />
        )}
        {total > 0 && (
          <Pager
            className="border-t border-white/5 px-6 py-3"
            total={total}
            page={gsc.page}
            pageSize={gsc.pageSize}
            onPage={gsc.setPage}
            onPageSize={gsc.setPageSize}
            disabled={!list || list.status === "loading"}
            label={`${card?.title || "Keywords"} pagination`}
          >
            {card && <Link to={card.href} className="font-semibold underline">Search and sort all</Link>}
          </Pager>
        )}
      </div>
    </>
  );
}
