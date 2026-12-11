import { useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownRight, ArrowUpRight, GitCompareArrows, Loader2, Minus } from "lucide-react";
import { Card, Empty } from "./ui.jsx";
import { gtmetrixApi } from "../../lib/gtmetrixApi.js";
import { formatBytes, formatDate, formatDelta, formatMs, gradeTone } from "../../lib/gtmetrixFormat.js";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../Pager.jsx";

const shortDate = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }); };

function Trend({ title, data, lines, formatter, domain = [0, "auto"] }) {
  const hasData = data.some((row) => lines.some((l) => row[l.key] !== null && row[l.key] !== undefined));
  return (
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4">
      <div className="mb-2 text-xs font-bold text-white/70">{title}</div>
      {!hasData ? <p className="flex h-44 items-center justify-center text-xs text-white/35">Not provided in these reports</p> : (
        <div className="h-44" aria-label={`${title} over time`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
              <CartesianGrid strokeOpacity={0.08} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} width={46} tickFormatter={formatter} domain={domain} allowDecimals />
              <Tooltip formatter={(v, name) => [formatter ? formatter(v) : v, name]} labelFormatter={(_, p) => formatDate(p?.[0]?.payload?.date)} />
              {lines.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {lines.map((l) => <Line key={l.key} type="monotone" dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} connectNulls />)}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

const TILES = [
  ["performanceScore", "Performance score", (v) => `${Math.round(v)}%`],
  ["structureScore", "Structure score", (v) => `${Math.round(v)}%`],
  ["lcp", "Largest Contentful Paint", (v) => formatMs(v)],
  ["tbt", "Total Blocking Time", (v) => formatMs(v)],
  ["cls", "Cumulative Layout Shift", (v) => String(Math.round(v * 10000) / 10000)],
  ["pageBytes", "Page size", (v) => formatBytes(v)],
  ["pageRequests", "HTTP requests", (v) => String(v)],
];

/** With one saved report a trend line cannot be drawn, so show the real values instead of an empty-looking chart. */
function LatestValues({ report }) {
  return (
    <Card title="Latest result" subtitle={`From ${formatDate(report.date)}. Trend charts appear once there are at least two saved reports: run another test later to start one.`}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {TILES.map(([key, label, fmt]) => (
          <div key={key} className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-white/40">{label}</div>
            <div className="mt-1 font-display text-xl font-black tabular-nums">{report[key] === null || report[key] === undefined ? <span className="text-sm font-semibold text-white/35">Not provided</span> : fmt(report[key])}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

export default function GtmetrixHistory({ history, selectedId, onSelect }) {
  const [picked, setPicked] = useState([]); // report ids chosen for comparison
  const [comparison, setComparison] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const chart = useMemo(() => [...history].reverse().map((h) => ({ ...h, label: shortDate(h.date), sizeMb: h.pageBytes === null ? null : Math.round((h.pageBytes / 1048576) * 100) / 100 })), [history]);

  function toggle(id) {
    setComparison(null);
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id].slice(-2)));
  }

  async function compare() {
    if (picked.length !== 2) return;
    const [a, b] = picked.map((id) => history.find((h) => h.id === id)).sort((x, y) => new Date(x.date) - new Date(y.date));
    setBusy(true); setError("");
    try { setComparison(await gtmetrixApi.compare(a.id, b.id)); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  // Display paging only: the trend charts and the two-report comparison use every saved report.
  const { rows: pageHistory, pagerProps } = usePagedList(history, { resetKey: history[0]?.id ?? "" });

  if (history.length === 0) {
    return <Card title="Historical performance"><Empty title="No saved reports yet">Run a test to start building this website's performance history.</Empty></Card>;
  }

  return (
    <div className="space-y-5">
      {history.length < 2 && <LatestValues report={history[0]} />}
      {history.length >= 2 && <div className="grid gap-4 lg:grid-cols-2">
        <Trend title="Scores" data={chart} formatter={(v) => `${v}%`} domain={[0, 100]} lines={[{ key: "performanceScore", name: "Performance", color: "#10b981" }, { key: "structureScore", name: "Structure", color: "#6366f1" }]} />
        <Trend title="Largest Contentful Paint" data={chart} formatter={(v) => formatMs(v)} lines={[{ key: "lcp", name: "LCP", color: "#f59e0b" }]} />
        <Trend title="Total Blocking Time" data={chart} formatter={(v) => formatMs(v)} lines={[{ key: "tbt", name: "TBT", color: "#f43f5e" }]} />
        <Trend title="Cumulative Layout Shift" data={chart} formatter={(v) => String(v)} lines={[{ key: "cls", name: "CLS", color: "#8b5cf6" }]} />
        <Trend title="Page size (MB)" data={chart} formatter={(v) => `${v} MB`} lines={[{ key: "sizeMb", name: "Page size", color: "#06b6d4" }]} />
        <Trend title="HTTP requests" data={chart} formatter={(v) => String(v)} lines={[{ key: "pageRequests", name: "Requests", color: "#ec4899" }]} />
      </div>}

      <Card
        title="Saved reports"
        subtitle="Select two reports to compare them. Click a row's date to view that report in the other tabs."
        action={<button type="button" className="ui-button ui-button-primary" disabled={picked.length !== 2 || busy} onClick={compare}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitCompareArrows className="h-4 w-4" />} Compare selected ({picked.length}/2)</button>}
      >
        {error && <div className="app-alert app-alert-error mb-3">{error}</div>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-xs">
            <thead><tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wider text-white/40"><th className="w-8 py-2" /><th className="py-2 font-semibold">Date</th><th className="py-2 font-semibold">Grade</th><th className="py-2 text-right font-semibold">Perf.</th><th className="py-2 text-right font-semibold">Struct.</th><th className="py-2 text-right font-semibold">LCP</th><th className="py-2 text-right font-semibold">TBT</th><th className="py-2 text-right font-semibold">CLS</th><th className="py-2 text-right font-semibold">Size</th><th className="py-2 text-right font-semibold">Req.</th></tr></thead>
            <tbody>
              {pageHistory.map((h) => (
                <tr key={h.id} className={`border-b border-white/[0.05] ${h.id === selectedId ? "bg-brand-500/[0.06]" : ""}`}>
                  <td className="py-2"><input type="checkbox" checked={picked.includes(h.id)} onChange={() => toggle(h.id)} aria-label={`Select report from ${formatDate(h.date)} for comparison`} /></td>
                  <td className="py-2"><button type="button" className="font-semibold underline-offset-2 hover:underline" onClick={() => onSelect(h.id)}>{formatDate(h.date)}</button>{h.id === selectedId && <span className="ml-2 text-[10px] text-brand-300">viewing</span>}</td>
                  <td className="py-2 font-black" style={{ color: gradeTone(h.grade) }}>{h.grade || "—"}</td>
                  <td className="py-2 text-right tabular-nums">{h.performanceScore ?? "—"}</td>
                  <td className="py-2 text-right tabular-nums">{h.structureScore ?? "—"}</td>
                  <td className="py-2 text-right tabular-nums">{formatMs(h.lcp)}</td>
                  <td className="py-2 text-right tabular-nums">{formatMs(h.tbt)}</td>
                  <td className="py-2 text-right tabular-nums">{h.cls ?? "—"}</td>
                  <td className="py-2 text-right tabular-nums">{formatBytes(h.pageBytes)}</td>
                  <td className="py-2 text-right tabular-nums">{h.pageRequests ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager {...pagerProps} className="border-t border-white/10 px-3 py-3" />
        </div>
      </Card>

      {comparison && (
        <Card title="Report comparison" subtitle={`${formatDate(comparison.before.date)}  →  ${formatDate(comparison.after.date)}`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-xs">
              <thead><tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wider text-white/40"><th className="py-2 font-semibold">Metric</th><th className="py-2 text-right font-semibold">Before</th><th className="py-2 text-right font-semibold">After</th><th className="py-2 text-right font-semibold">Change</th><th className="py-2 text-right font-semibold">Result</th></tr></thead>
              <tbody>
                {comparison.rows.filter((r) => r.before !== null || r.after !== null).map((r) => {
                  const fmt = (v) => (v === null ? "—" : r.unit === "ms" ? formatMs(v) : r.unit === "bytes" ? formatBytes(v) : String(v));
                  const Icon = r.verdict === "better" ? ArrowUpRight : r.verdict === "worse" ? ArrowDownRight : Minus;
                  return (
                    <tr key={r.key} className="border-b border-white/[0.05]">
                      <td className="py-2 font-semibold">{r.label}</td>
                      <td className="py-2 text-right tabular-nums text-white/60">{fmt(r.before)}</td>
                      <td className="py-2 text-right tabular-nums">{fmt(r.after)}</td>
                      <td className="py-2 text-right tabular-nums text-white/60">{formatDelta(r)}</td>
                      <td className={`py-2 text-right font-semibold ${r.verdict === "better" ? "text-emerald-400" : r.verdict === "worse" ? "text-rose-400" : "text-white/35"}`}><span className="inline-flex items-center gap-1"><Icon className="h-3.5 w-3.5" />{r.verdict ? r.verdict : "n/a"}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
