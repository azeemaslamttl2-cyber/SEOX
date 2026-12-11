import { Fragment, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Search } from "lucide-react";
import { Card, Empty, SeverityChip } from "./ui.jsx";
import { formatBytes, formatMs, shortUrl } from "../../lib/gtmetrixFormat.js";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../Pager.jsx";

const SEVERITIES = ["all", "high", "medium", "low", "info"];

function impact(r) {
  const parts = [];
  if (r.savingsMs) parts.push(`≈ ${formatMs(r.savingsMs)} faster`);
  if (r.savingsBytes) parts.push(`≈ ${formatBytes(r.savingsBytes)} less data`);
  return parts.join(" · ") || null;
}

export default function GtmetrixRecommendations({ recommendations, report }) {
  const [q, setQ] = useState("");
  const [severity, setSeverity] = useState("all");
  const [category, setCategory] = useState("all");
  const [open, setOpen] = useState(null);

  const categories = useMemo(() => ["all", ...Array.from(new Set(recommendations.map((r) => r.category).filter(Boolean)))], [recommendations]);
  const counts = useMemo(() => Object.fromEntries(SEVERITIES.map((s) => [s, s === "all" ? recommendations.length : recommendations.filter((r) => r.severity === s).length])), [recommendations]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return recommendations.filter((r) => (severity === "all" || r.severity === severity)
      && (category === "all" || r.category === category)
      && (!needle || `${r.title} ${r.description} ${r.resourceUrl || ""} ${r.category}`.toLowerCase().includes(needle)));
  }, [recommendations, q, severity, category]);
  const { rows: pageRows, pagerProps } = usePagedList(rows, { resetKey: `${q}|${severity}|${category}|${report?.id ?? ""}` });

  if (!recommendations.length) {
    const notes = report?.notes || {};
    // The two reasons are different and the data tells them apart: Lighthouse audit data missing vs. every audit passed.
    const missing = notes.lighthouse === "not available" || Boolean(notes.fetch?.lighthouse);
    const counts = notes.lighthouseAudits;
    if (missing) {
      return (
        <Card title="Performance recommendations">
          <Empty icon={AlertCircle} title="Audit data is not available for this report">
            GTmetrix did not provide the Lighthouse audit data for this test{notes.fetch?.lighthouse ? ` (${notes.fetch.lighthouse})` : ""}, so individual recommendations cannot be listed. The scores and metrics on the Overview tab are unaffected. Running a new test usually fixes this.
          </Empty>
        </Card>
      );
    }
    return (
      <Card title="Performance recommendations">
        <Empty icon={CheckCircle2} title="All audits passed - nothing to fix">
          {counts?.evaluated ? `GTmetrix checked ${counts.evaluated} audits for this report and none failed. ` : "GTmetrix returned the full audit results for this report and none failed. "}
          {report?.performanceScore !== null && report?.performanceScore !== undefined && report.performanceScore >= 90 ? "That matches the strong performance score. " : ""}
          Informational diagnostics (such as long tasks or third-party usage) are not recommendations and are listed only when they carry measurable savings.
        </Empty>
      </Card>
    );
  }

  return (
    <Card title="Performance recommendations" subtitle="Audits from the GTmetrix / Lighthouse report that did not fully pass. Severity is derived from each audit's own score.">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/35" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search recommendations or resources" aria-label="Search recommendations" className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2 pl-9 pr-3 text-sm outline-none focus:border-brand-500/60" />
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category" className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-sm">
          {categories.map((c) => <option key={c} value={c}>{c === "all" ? "All categories" : c.replace(/-/g, " ")}</option>)}
        </select>
        <div className="flex gap-1" role="group" aria-label="Filter by severity">
          {SEVERITIES.map((s) => (
            <button key={s} type="button" onClick={() => setSeverity(s)} aria-pressed={severity === s} className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold capitalize transition ${severity === s ? "bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30" : "text-white/45 hover:bg-white/[0.05]"}`}>
              {s} <span className="tabular-nums opacity-70">{counts[s]}</span>
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-white/40">No recommendations match these filters.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wider text-white/40">
                <th className="w-8 py-2" /><th className="py-2 font-semibold">Recommendation</th><th className="py-2 font-semibold">Category</th><th className="py-2 font-semibold">Severity</th><th className="py-2 font-semibold">Affected resource</th><th className="py-2 font-semibold">Potential impact</th><th className="py-2 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r) => {
                const isOpen = open === r.id;
                return (
                  <Fragment key={r.id}>
                    <tr className="cursor-pointer border-b border-white/[0.05] align-top hover:bg-white/[0.03]" onClick={() => setOpen(isOpen ? null : r.id)}>
                      <td className="py-3 pl-1 text-white/40">
                        <button type="button" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} details for ${r.title}`} className="rounded p-0.5" onClick={(e) => { e.stopPropagation(); setOpen(isOpen ? null : r.id); }}>
                          {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                      </td>
                      <td className="max-w-[320px] py-3 pr-3"><div className="font-semibold">{r.title}</div>{r.displayValue && <div className="mt-0.5 text-xs text-white/45">{r.displayValue}</div>}</td>
                      <td className="py-3 pr-3 text-xs capitalize text-white/60">{(r.category || "other").replace(/-/g, " ")}</td>
                      <td className="py-3 pr-3"><SeverityChip severity={r.severity} /></td>
                      <td className="max-w-[240px] py-3 pr-3 text-xs text-white/55" title={r.resourceUrl || undefined}>{r.resourceUrl ? shortUrl(r.resourceUrl, 48) : "—"}</td>
                      <td className="py-3 pr-3 text-xs text-white/60">{impact(r) || "Not provided"}</td>
                      <td className="py-3 text-xs capitalize text-white/50">{r.status}</td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-white/[0.05] bg-white/[0.02]">
                        <td />
                        <td colSpan={6} className="space-y-3 py-4 pr-4 text-sm">
                          {r.description && <p className="text-white/70">{r.description}</p>}
                          {r.score !== null && <p className="text-xs text-white/45">Audit score: <span className="font-semibold tabular-nums text-white/70">{Math.round(r.score * 100)}%</span> (audit id <code className="rounded bg-white/5 px-1">{r.auditId}</code>)</p>}
                          {r.evidence?.items?.length > 0 && (
                            <div>
                              <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-white/40">Evidence from the report</div>
                              <ul className="space-y-1 text-xs">
                                {r.evidence.items.map((item, i) => (
                                  <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg bg-white/[0.03] px-3 py-1.5">
                                    <span className="min-w-0 flex-1 truncate" title={item.url || item.node || item.source || item.label}>{shortUrl(item.url || item.node || item.source || item.label || "Item", 90)}</span>
                                    {item.wastedBytes ? <span className="text-amber-300">wasted {formatBytes(item.wastedBytes)}</span> : null}
                                    {item.wastedMs ? <span className="text-amber-300">wasted {formatMs(item.wastedMs)}</span> : null}
                                    {item.totalBytes ? <span className="text-white/45">{formatBytes(item.totalBytes)}</span> : null}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          <Pager {...pagerProps} className="border-t border-white/10 px-3 py-3" />
        </div>
      )}
    </Card>
  );
}
