import { ArrowDown, ArrowUp, ExternalLink } from "lucide-react";
import { badgeProps, columnsFor, declineNote, opportunityLabel } from "../../lib/keywordIntelExplorerModel.js";
import { formatMetric, lostStatusLabel, safeHttpUrl } from "../../lib/keywordIntelUi.js";
import RelevanceBadge from "./RelevanceBadge.jsx";

const OPPORTUNITY_TONE = { high: "text-emerald-300", medium: "text-amber-300", low: "text-white/50", muted: "text-white/30" };

function PageLink({ url }) {
  if (!url) return <span className="text-xs text-white/25">-</span>;
  let display = url;
  try { const u = new URL(url); display = `${u.pathname}${u.search}` || "/"; } catch { /* keep raw */ }
  const href = safeHttpUrl(url);
  if (!href) return <span className="inline-block max-w-[220px] truncate text-xs text-white/40" title={url}>{display}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={url}
      className="inline-flex max-w-[220px] items-center gap-1 text-xs text-white/40 hover:text-blue-300">
      <span className="truncate">{display}</span>
      <ExternalLink className="h-3 w-3 flex-shrink-0 opacity-50" aria-hidden="true" />
    </a>
  );
}

function Cell({ col, row, isAdmin, onOpenAdmin }) {
  switch (col.key) {
    case "keyword":
      return (
        <span className="text-sm text-blue-300" title={row.keyword}>
          {row.keyword}
          {isAdmin && row.overrideState ? <span className="ml-2 text-[10px] uppercase text-amber-300">override: {row.overrideState}</span> : null}
        </span>
      );
    case "firstObserved":
    case "lastSeenDate":
      return <span className="font-mono text-xs text-white/60">{row[col.key] || "-"}</span>;
    case "clicks": case "impressions": case "prevClicks": case "prevImpressions":
      return <span className="font-mono text-xs text-white/60">{formatMetric(col.key.replace("prev", "").toLowerCase(), row[col.key])}</span>;
    case "ctr": case "prevCtr":
      return <span className="font-mono text-xs text-white/60">{formatMetric("ctr", row[col.key])}</span>;
    case "position": case "prevPosition":
      return <span className="font-mono text-xs text-white/60">{formatMetric("position", row[col.key])}</span>;
    case "branded":
      return <span className={`text-xs ${row.isBranded ? "font-bold text-blue-300" : "text-white/40"}`}>{row.isBranded ? "Branded" : "Non-branded"}</span>;
    case "topPage": return <PageLink url={row.topPage} />;
    case "prevTopPage": return <PageLink url={row.prevTopPage} />;
    case "opportunity": {
      const o = opportunityLabel(row);
      return <span className={`text-xs ${OPPORTUNITY_TONE[o.tone]}`}>{o.label}</span>;
    }
    case "relevance":
      return (
        <span className="inline-flex items-center gap-2">
          <RelevanceBadge {...badgeProps(row, isAdmin)} />
          {row.relevanceScore != null ? <span className="font-mono text-[11px] text-white/40">{Math.round(row.relevanceScore)}</span> : null}
        </span>
      );
    case "status":
      return (
        <span className={`text-xs font-bold ${row.lostStatus === "declining" ? "text-amber-300" : "text-rose-300"}`}>
          {lostStatusLabel(row.lostStatus)}
          {declineNote(row) ? <span className="ml-1 font-normal text-white/40">({declineNote(row)})</span> : null}
        </span>
      );
    case "adminAction":
      return (
        <button className="ui-button gke-secondary" onClick={() => onOpenAdmin(row)} aria-label={`Relevance details for ${row.keyword}`}>
          Relevance
        </button>
      );
    default:
      return null;
  }
}

export default function KeywordIntelTable({ kind, rows, isAdmin, sort, dir, onSort, onOpenAdmin, caption }) {
  const columns = columnsFor(kind, isAdmin);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[900px] text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-white/[0.06] bg-white/[0.01]">
            {columns.map((col) => {
              const active = col.sort && col.sort === sort;
              return (
                <th
                  key={col.key}
                  scope="col"
                  aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
                  className={`px-4 py-2.5 ${col.numeric ? "text-right" : ""}`}
                >
                  {col.sort ? (
                    <button type="button" className="gke-th" onClick={() => onSort(col.sort)}>
                      {col.label}
                      {active ? (dir === "asc" ? <ArrowUp className="ml-1 inline h-3 w-3" aria-hidden="true" /> : <ArrowDown className="ml-1 inline h-3 w-3" aria-hidden="true" />) : null}
                    </button>
                  ) : <span className="gke-th">{col.label}</span>}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.keywordId ?? row.keyword}-${index}`} className="border-b border-white/[0.03] transition hover:bg-white/[0.02]">
              {columns.map((col) => (
                <td key={col.key} className={`px-4 py-3 align-middle ${col.numeric ? "text-right" : ""}`}>
                  <Cell col={col} row={row} isAdmin={isAdmin} onOpenAdmin={onOpenAdmin} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
