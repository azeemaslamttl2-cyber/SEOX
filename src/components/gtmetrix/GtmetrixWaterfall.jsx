import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { Card, Empty } from "./ui.jsx";
import { gtmetrixApi } from "../../lib/gtmetrixApi.js";
import { RESOURCE_COLORS, formatBytes, formatMs, shortUrl } from "../../lib/gtmetrixFormat.js";

const TYPES = ["all", "document", "stylesheet", "script", "image", "font", "media", "other"];
const PHASES = [
  ["blocked", "Blocked", "#94a3b8"], ["dns", "DNS lookup", "#06b6d4"], ["connect", "Connection", "#f59e0b"],
  ["ssl", "SSL", "#a855f7"], ["send", "Send", "#6366f1"], ["wait", "Waiting (TTFB)", "#10b981"], ["receive", "Download", "#3b82f6"],
];

/**
 * Request waterfall built from the HAR file GTmetrix produced for the report (saved in the database - no new GTmetrix call).
 * Phases come straight from the HAR timings; a phase the browser did not record is simply not drawn.
 */
export default function GtmetrixWaterfall({ reportId, hasHar = true }) {
  const [type, setType] = useState("all");
  const [sort, setSort] = useState("seq");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null);

  useEffect(() => { setPage(1); setOpen(null); }, [reportId, type, sort]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    gtmetrixApi.report(reportId, { type: type === "all" ? "" : type, sort, page })
      .then((res) => { if (live) setData(res.waterfall); })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [reportId, type, sort, page]);

  const maxEnd = useMemo(() => Math.max(1, ...(data?.rows || []).map((r) => (r.startMs || 0) + (r.durationMs || 0))), [data]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  if (!hasHar && !loading && (!data || data.total === 0)) {
    return <Card title="Waterfall"><Empty title="No waterfall data for this report">GTmetrix did not provide a HAR file for this test, so request timings are not available.</Empty></Card>;
  }

  return (
    <Card title="Waterfall analysis" subtitle="Each request GTmetrix recorded, in load order. Click a row for its timing breakdown."
      action={(
        <div className="flex flex-wrap items-center gap-2">
          <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter by resource type" className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs">
            {TYPES.map((t) => <option key={t} value={t}>{t === "all" ? "All types" : t}</option>)}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort requests" className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs">
            <option value="seq">Load order</option><option value="duration">Slowest first</option><option value="size">Largest first</option>
          </select>
        </div>
      )}
    >
      {error && <div className="app-alert app-alert-error mb-3">{error}</div>}
      {loading && !data ? (
        <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-white/40" /></div>
      ) : !data || data.rows.length === 0 ? (
        <Empty title="No requests to show">{type === "all" ? "GTmetrix did not provide request data for this report." : "No requests of this type were recorded."}</Empty>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-white/45">
            {PHASES.map(([k, label, color]) => <span key={k} className="inline-flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: color }} />{label}</span>)}
          </div>
          <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
            <table className="w-full min-w-[820px] text-xs">
              <thead>
                <tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wider text-white/40">
                  <th className="py-2 font-semibold">Resource</th><th className="py-2 font-semibold">Type</th><th className="py-2 text-right font-semibold">Status</th><th className="py-2 text-right font-semibold">Size</th><th className="w-[34%] py-2 pl-4 font-semibold">Timeline</th><th className="py-2 text-right font-semibold">Time</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => {
                  const isOpen = open === r.seq;
                  const total = PHASES.reduce((n, [k]) => n + (r.timings?.[k] || 0), 0) || r.durationMs || 0;
                  const slow = (r.durationMs || 0) >= 1000;
                  const bad = r.status !== null && r.status >= 400;
                  return (
                    <Fragment key={r.seq}>
                      <tr className="cursor-pointer border-b border-white/[0.05] hover:bg-white/[0.03]" onClick={() => setOpen(isOpen ? null : r.seq)}>
                        <td className="max-w-[300px] py-2 pr-3" title={r.url}><span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: RESOURCE_COLORS[r.resourceType] || RESOURCE_COLORS.other }} />{shortUrl(r.url, 56)}</td>
                        <td className="py-2 pr-3 capitalize text-white/55">{r.resourceType || "—"}</td>
                        <td className={`py-2 text-right tabular-nums ${bad ? "font-bold text-rose-400" : "text-white/60"}`}>{r.status ?? "—"}</td>
                        <td className="py-2 text-right tabular-nums text-white/60">{formatBytes(r.transferBytes ?? r.sizeBytes)}</td>
                        <td className="py-2 pl-4">
                          <div className="relative h-3 rounded bg-white/[0.04]" aria-hidden="true">
                            <div className="absolute top-0 flex h-3 overflow-hidden rounded" style={{ left: `${((r.startMs || 0) / maxEnd) * 100}%`, width: `${Math.max(0.6, ((r.durationMs || 0) / maxEnd) * 100)}%` }}>
                              {total > 0 ? PHASES.map(([k, , color]) => (r.timings?.[k] ? <span key={k} style={{ width: `${(r.timings[k] / total) * 100}%`, background: color }} /> : null)) : <span className="w-full bg-white/30" />}
                            </div>
                          </div>
                        </td>
                        <td className={`py-2 text-right tabular-nums ${slow ? "font-bold text-amber-300" : "text-white/60"}`}>{formatMs(r.durationMs)}</td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-white/[0.05] bg-white/[0.02]">
                          <td colSpan={6} className="px-3 py-3">
                            <div className="break-all text-white/70">{r.url}</div>
                            <div className="mt-2 grid gap-2 sm:grid-cols-4">
                              {PHASES.map(([k, label]) => <div key={k} className="rounded-lg bg-white/[0.03] px-3 py-1.5"><div className="text-[10px] text-white/40">{label}</div><div className="font-semibold tabular-nums">{r.timings?.[k] === null || r.timings?.[k] === undefined ? "Not recorded" : formatMs(r.timings[k])}</div></div>)}
                              <div className="rounded-lg bg-white/[0.03] px-3 py-1.5"><div className="text-[10px] text-white/40">Starts at</div><div className="font-semibold tabular-nums">{formatMs(r.startMs)}</div></div>
                              <div className="rounded-lg bg-white/[0.03] px-3 py-1.5"><div className="text-[10px] text-white/40">Method</div><div className="font-semibold">{r.method || "—"}</div></div>
                              <div className="rounded-lg bg-white/[0.03] px-3 py-1.5"><div className="text-[10px] text-white/40">Uncompressed</div><div className="font-semibold tabular-nums">{formatBytes(r.sizeBytes)}</div></div>
                              <div className="rounded-lg bg-white/[0.03] px-3 py-1.5"><div className="text-[10px] text-white/40">Initiator</div><div className="truncate font-semibold" title={r.initiator || undefined}>{r.initiator ? shortUrl(r.initiator, 40) : "Not provided"}</div></div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-white/45">
            <span>{data.total.toLocaleString()} request{data.total === 1 ? "" : "s"}{data.total >= 500 ? " (first 500 stored)" : ""}</span>
            <div className="flex items-center gap-2">
              <button type="button" className="ui-button" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></button>
              <span className="tabular-nums">Page {page} of {pages}</span>
              <button type="button" className="ui-button" disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}
